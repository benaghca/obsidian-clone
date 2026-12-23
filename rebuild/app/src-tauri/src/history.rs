//! File recovery snapshots, outside the vault.
//!
//! A successful save can hand the text it wrote to a background worker. The
//! worker keeps at most one new snapshot of that note per interval, plus a
//! separate pre-change copy the first time a note is saved, so the safeguard
//! does not use up the periodic capture. Snapshots stay outside the vault.
//! History I/O never runs on the vault writer: the writer only enqueues, and
//! the queue is bounded. A failure is logged. The save has already finished.
//!
//! Layout, under the app config dir (never the vault):
//!
//! ```text
//! file-recovery/<vault-key>/notes/<vault-relative path>/<unix-ms>.snap
//! ```
//!
//! `<vault-key>` is the vault folder's name plus a hash of its path. Each
//! `.snap` file is the note's text (UTF-8, no BOM, LF). The id is when that
//! version was recorded. `clock` is the last periodic capture. `pending.snap`
//! is the latest text still waiting for its interval.

use std::collections::{BTreeMap, HashMap, VecDeque};
#[cfg(unix)]
use std::ffi::CString;
use std::ffi::OsStr;
// Windows reaches folders through `crate::win` only; the tests use `fs` on both.
#[cfg(unix)]
use std::fs;
use std::fs::File;
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
#[cfg(unix)]
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Default minutes between snapshots of one note (Obsidian's File recovery).
pub const DEFAULT_INTERVAL_MIN: u64 = 5;
/// Default days a snapshot is kept.
pub const DEFAULT_RETENTION_DAYS: u64 = 7;
pub const MIN_INTERVAL_MIN: i64 = 1;
pub const MAX_INTERVAL_MIN: i64 = 60;
pub const MIN_RETENTION_DAYS: i64 = 1;
pub const MAX_RETENTION_DAYS: i64 = 365;
pub const DEFAULT_INTERVAL_MS: u64 = DEFAULT_INTERVAL_MIN * 60 * 1000;
pub const DEFAULT_RETENTION_MS: u64 = DEFAULT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
/// All of one vault's snapshots, together, counting per-file overhead.
pub const DEFAULT_MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
/// A larger note is not snapshotted.
pub const DEFAULT_MAX_NOTE_BYTES: u64 = 1024 * 1024;
/// Counted against the cap for every snapshot, so an empty file is not free.
pub const DEFAULT_ENTRY_OVERHEAD: u64 = 4096;
/// Hard cap on how many snapshots one vault keeps.
pub const DEFAULT_MAX_ENTRIES: usize = 2048;
/// Raw bytes accepted onto the history queue before normalization. CRLF
/// shrinks, so this is above the stored cap and still bounded.
const HANDOFF_MAX: u64 = DEFAULT_MAX_NOTE_BYTES * 2;
/// Ordered history events held at once. Further saves of a note replace the
/// one already waiting. A rename or clear is never dropped to make room.
const QUEUE_CAP: usize = 32;
const PAGE_MAX: u32 = 100;
const MAINTAIN_EVERY: Duration = Duration::from_secs(30);

#[cfg(unix)]
const O_RDONLY: i32 = 0;
#[cfg(unix)]
const O_WRONLY: i32 = 1;
#[cfg(unix)]
const O_CREAT: i32 = 64;
#[cfg(unix)]
const O_EXCL: i32 = 128;
/// A fifo opened for reading without this flag waits until some writer opens it.
#[cfg(unix)]
const O_NONBLOCK: i32 = 2048;
#[cfg(unix)]
const O_NOFOLLOW: i32 = 131_072;
#[cfg(unix)]
const O_DIRECTORY: i32 = 65_536;
#[cfg(unix)]
const O_CLOEXEC: i32 = 524_288;
/// Metadata only. Classify uses this so a device node is not opened.
#[cfg(unix)]
const O_PATH: i32 = 0o10000000;
#[cfg(unix)]
const AT_FDCWD: i32 = -100;
#[cfg(unix)]
const AT_REMOVEDIR: i32 = 0x200;

#[cfg(unix)]
extern "C" {
    fn openat(dirfd: i32, pathname: *const i8, flags: i32, mode: u32) -> i32;
    fn mkdirat(dirfd: i32, pathname: *const i8, mode: u32) -> i32;
    fn unlinkat(dirfd: i32, pathname: *const i8, flags: i32) -> i32;
    fn renameat(olddirfd: i32, oldpath: *const i8, newdirfd: i32, newpath: *const i8) -> i32;
    // glibc 2.28+. Settings files (config_io) publish with RENAME_NOREPLACE or RENAME_EXCHANGE.
    fn renameat2(olddirfd: i32, oldpath: *const i8, newdirfd: i32, newpath: *const i8, flags: u32) -> i32;
    fn linkat(olddirfd: i32, oldpath: *const i8, newdirfd: i32, newpath: *const i8, flags: i32) -> i32;
}

#[cfg(unix)]
const RENAME_NOREPLACE: u32 = 1;
#[cfg(unix)]
const RENAME_EXCHANGE: u32 = 2;

#[derive(Clone, Debug)]
pub struct Policy {
    pub enabled: bool,
    pub interval_ms: u64,
    pub retention_ms: u64,
    pub max_total_bytes: u64,
    pub max_note_bytes: u64,
    pub entry_overhead: u64,
    pub max_entries: usize,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_ms: DEFAULT_INTERVAL_MS,
            retention_ms: DEFAULT_RETENTION_MS,
            max_total_bytes: DEFAULT_MAX_TOTAL_BYTES,
            max_note_bytes: DEFAULT_MAX_NOTE_BYTES,
            entry_overhead: DEFAULT_ENTRY_OVERHEAD,
            max_entries: DEFAULT_MAX_ENTRIES,
        }
    }
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct SnapshotInfo {
    pub id: u64,
    pub size: u64,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct SnapshotFile {
    pub path: String,
    /// Newest first.
    pub snapshots: Vec<SnapshotInfo>,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RecoveryNote {
    pub path: String,
    pub count: u64,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct NotePage {
    pub notes: Vec<RecoveryNote>,
    pub offset: u64,
    pub total: u64,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct RevisionPage {
    pub snapshots: Vec<SnapshotInfo>,
    pub offset: u64,
    pub total: u64,
}

/// Where one vault's snapshots live, and the vault they must not be written into.
pub struct Store {
    pub history_root: PathBuf,
    pub vault_root: PathBuf,
}

impl Store {
    pub fn new(config_dir: &Path, vault_root: &Path) -> Self {
        Self {
            history_root: config_dir.join("file-recovery").join(vault_key(vault_root)),
            vault_root: vault_root.to_path_buf(),
        }
    }

    #[cfg(test)]
    pub fn at(history_root: PathBuf, vault_root: PathBuf) -> Self {
        Self {
            history_root,
            vault_root,
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Markdown notes only, and not inside a hidden folder (`.trash`, `.grove`, `.obsidian`, …).
pub fn eligible(rel: &str) -> bool {
    if rel.len() > 1024 || rel.starts_with('/') || rel.contains('\\') || rel.contains('\0') {
        return false;
    }
    let base = rel.rsplit('/').next().unwrap_or(rel);
    if base.len() <= 3
        || !base
            .get(base.len() - 3..)
            .is_some_and(|ext| ext.eq_ignore_ascii_case(".md"))
    {
        return false;
    }
    rel.split('/')
        .all(|part| !part.is_empty() && part != "." && part != ".." && !part.starts_with('.'))
}

/// Settings from `.grove/`, or the defaults when a file is missing. In a vault with an
/// `.obsidian/` folder the on/off switch is Obsidian's core-plugins.json, in either of its
/// forms (a map of ids to booleans, or the older list of enabled ids). A symlinked
/// `.grove` or `.obsidian` is not followed. Invalid numbers are ignored.
pub fn policy_from_vault(vault_root: &Path) -> Policy {
    let mut policy = Policy::default();
    // Each settings file is read once. The old helpers re-read it per field.
    // Obsidian's switch in an Obsidian vault; .grove's otherwise. A file that can't be read
    // leaves history on (the default) rather than guessing.
    let plugins = match json_value(vault_root, "obsidian/core-plugins.json") {
        Err(err) if err == crate::fsutil::NO_OBSIDIAN => json_value(vault_root, "core-plugins.json").ok().flatten(),
        other => other.ok().flatten(),
    };
    match plugins {
        Some(serde_json::Value::Array(ids)) => {
            policy.enabled = ids.iter().any(|id| id.as_str() == Some("file-recovery"));
        }
        Some(map) => {
            if map.get("file-recovery").and_then(|value| value.as_bool()) == Some(false) {
                policy.enabled = false;
            }
        }
        None => {}
    }
    if let Some(file) = json_value(vault_root, "file-recovery.json").ok().flatten() {
        if let Some(mins) = file.get("interval").and_then(|value| value.as_i64()) {
            if (MIN_INTERVAL_MIN..=MAX_INTERVAL_MIN).contains(&mins) {
                policy.interval_ms = (mins as u64) * 60 * 1000;
            }
        }
        if let Some(days) = file.get("retention").and_then(|value| value.as_i64()) {
            if (MIN_RETENTION_DAYS..=MAX_RETENTION_DAYS).contains(&days) {
                policy.retention_ms = (days as u64) * 24 * 60 * 60 * 1000;
            }
        }
    }
    policy
}

/// Read the policy outside the vault write lock and remember whether history is on.
/// [`submit_save`] then checks only this cache. The worker reads the files again.
pub fn refresh_policy_cache(vault_root: &Path) {
    let enabled = policy_from_vault(vault_root).enabled;
    let mut guard = policy_cache().lock().unwrap_or_else(|e| e.into_inner());
    *guard = Some((vault_root.to_path_buf(), enabled));
}

fn cached_enabled(vault_root: &Path) -> bool {
    let guard = policy_cache().lock().unwrap_or_else(|e| e.into_inner());
    match guard.as_ref() {
        Some((root, enabled)) if root == vault_root => *enabled,
        // No cache yet: enqueue. The worker is the authority and skips when history is off.
        _ => true,
    }
}

fn policy_cache() -> &'static Mutex<Option<(PathBuf, bool)>> {
    static CACHE: OnceLock<Mutex<Option<(PathBuf, bool)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// The save already succeeded. `snapshot` may fail; that failure is logged and
/// does not change the returned result.
#[cfg(test)]
pub fn after_success<T>(
    saved: Result<T, String>,
    snapshot: impl FnOnce() -> Result<(), String>,
) -> Result<T, String> {
    let value = saved?;
    if let Err(err) = snapshot() {
        eprintln!("file recovery: {err}");
    }
    Ok(value)
}

/// Editor form of on-disk text: drop a leading BOM and turn CR/CRLF into LF.
pub fn normalize_editor(raw: &str) -> String {
    let raw = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    if !raw.contains('\r') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\r' {
            out.push('\n');
            i += 1;
            if i < bytes.len() && bytes[i] == b'\n' {
                i += 1;
            }
        } else {
            let ch = raw[i..].chars().next().unwrap_or('\u{fffd}');
            out.push(ch);
            i += ch.len_utf8();
        }
    }
    out
}

/// Queue one save. Called on the vault writer, before that write's reply, so
/// history stays in writer order. Returns immediately. A cached-off history and
/// oversize notes enqueue nothing. This does not read settings files.
pub fn submit_save(
    config_dir: PathBuf,
    vault_root: PathBuf,
    path: String,
    content: String,
    previous: Option<String>,
) {
    if !eligible(&path) || !cached_enabled(&vault_root) {
        return;
    }
    let content_ok = content.len() as u64 <= HANDOFF_MAX;
    let safeguard = safeguard_text(&content, previous);
    if !content_ok && safeguard.is_none() {
        return;
    }
    enqueue(Item::Save(SaveBody {
        config_dir,
        vault_root,
        path,
        content: if content_ok { Some(content) } else { None },
        safeguard,
    }));
}

/// The replaced body is kept only when it fits the handoff cap. Length is
/// checked before any byte compare, so an oversize previous note does not
/// walk the saved text.
fn safeguard_text(content: &str, previous: Option<String>) -> Option<String> {
    previous.filter(|prev| prev.len() as u64 <= HANDOFF_MAX && prev != content)
}

/// Queue a history move. Same ordering rule as [`submit_save`].
pub fn submit_rename(config_dir: PathBuf, vault_root: PathBuf, from: String, to: String) {
    enqueue(Item::Rename {
        config_dir,
        vault_root,
        from,
        to,
    });
}

/// Queue a clear after every history event the writer has already accepted.
/// `ack` fires when the delete has finished, so a save queued earlier cannot
/// land afterwards.
pub fn submit_clear(config_dir: PathBuf, vault_root: PathBuf, ack: Sender<Result<(), String>>) {
    enqueue(Item::Clear {
        config_dir,
        vault_root,
        ack: Some(ack),
    });
}

/// Queue an immediate snapshot of text the user is about to replace.
pub fn submit_preserve(
    config_dir: PathBuf,
    vault_root: PathBuf,
    path: String,
    text: String,
    ack: Sender<Result<(), String>>,
) {
    enqueue(Item::Preserve {
        config_dir,
        vault_root,
        path,
        text,
        ack: Some(ack),
    });
}

/// Queue age and size maintenance for one vault. Startup and the worker's
/// timer both use this. It does not wait for the scan.
pub fn submit_maintain(config_dir: PathBuf, vault_root: PathBuf) {
    enqueue(Item::Maintain {
        config_dir,
        vault_root,
    });
}

/// Record `new` when its interval is due. The first save of an existing note
/// also keeps `previous`, and that copy does not count as the periodic capture.
/// Text saved again inside the interval is remembered and written when it is due.
pub fn record(
    store: &Store,
    rel: &str,
    previous: Option<&str>,
    new: &str,
    now: u64,
    policy: &Policy,
) -> Result<(), String> {
    with_lock(|| record_locked(store, rel, previous, new, now, policy))
}

/// Promote due text, drop expired and over-cap snapshots, and return every note.
pub fn list(store: &Store, now: u64, policy: &Policy) -> Result<Vec<SnapshotFile>, String> {
    with_lock(|| {
        let mut rows = scan_locked(store, now, policy)?;
        let mut map: BTreeMap<String, Vec<SnapshotInfo>> = BTreeMap::new();
        for (path, id, size) in rows.drain(..) {
            map.entry(path).or_default().push(SnapshotInfo { id, size });
        }
        Ok(map
            .into_iter()
            .map(|(path, mut snapshots)| {
                snapshots.sort_by(|a, b| b.id.cmp(&a.id));
                SnapshotFile { path, snapshots }
            })
            .collect())
    })
}

pub fn list_notes(
    store: &Store,
    now: u64,
    policy: &Policy,
    offset: u32,
    limit: u32,
) -> Result<NotePage, String> {
    let files = list(store, now, policy)?;
    let total = files.len() as u64;
    let offset = offset as usize;
    let limit = clamp_page(limit);
    let notes = files
        .into_iter()
        .skip(offset)
        .take(limit)
        .map(|file| RecoveryNote {
            count: file.snapshots.len() as u64,
            path: file.path,
        })
        .collect();
    Ok(NotePage {
        notes,
        offset: offset as u64,
        total,
    })
}

pub fn list_revisions(
    store: &Store,
    now: u64,
    policy: &Policy,
    rel: &str,
    offset: u32,
    limit: u32,
) -> Result<RevisionPage, String> {
    let files = list(store, now, policy)?;
    let snapshots = files
        .into_iter()
        .find(|file| file.path == rel)
        .map(|file| file.snapshots)
        .unwrap_or_default();
    let total = snapshots.len() as u64;
    let offset = offset as usize;
    let limit = clamp_page(limit);
    let snapshots = snapshots.into_iter().skip(offset).take(limit).collect();
    Ok(RevisionPage {
        snapshots,
        offset: offset as u64,
        total,
    })
}

pub fn read(store: &Store, rel: &str, id: u64) -> Result<String, String> {
    with_lock(|| {
        confine(store)?;
        if !readable_rel(rel) {
            return Err(format!("not a note: {rel}"));
        }
        #[cfg(windows)]
        let raw = rel;
        let rel = encode_rel(rel);
        let root = match open_existing(&store.history_root)? {
            Some(dir) => dir,
            None => return Err(format!("no such snapshot: {rel} {id}")),
        };
        let notes = open_notes(&root, false)?;
        let Some(notes) = notes else {
            return Err(format!("no such snapshot: {rel} {id}"));
        };
        // Windows: a history an earlier Windows build wrote under the raw name is moved to the
        // encoded one first (S1208 SF review r9).
        // Best effort (S1208 SF review r12): a raw file it cannot move (another program has it
        // open) never makes the encoded snapshot, which listing published, unreadable.
        #[cfg(windows)]
        let _ = adopt_legacy(&notes, raw, &store.history_root);
        let note = open_rel(&notes, &rel, false)?;
        let Some(note) = note else {
            return Err(format!("no such snapshot: {rel} {id}"));
        };
        let name = format!("{id}.snap");
        match note.classify(OsStr::new(&name)).map_err(map_io)? {
            Kind::File => {}
            _ => return Err("snapshot path is not a real file".into()),
        }
        let text = read_file(&note, &name)?;
        if text.len() as u64 > DEFAULT_MAX_NOTE_BYTES {
            return Err("snapshot is too large".into());
        }
        Ok(text)
    })
}

/// Move snapshots when a note or a folder is renamed. A missing history is fine.
/// Deleting a note does not call this: its snapshots stay so it can be restored.
pub fn relocate(store: &Store, from: &str, to: &str) -> Result<(), String> {
    with_lock(|| relocate_locked(store, from, to))
}

pub fn clear(store: &Store) -> Result<(), String> {
    with_lock(|| clear_locked(store))
}

/// Write `text` now, even inside the interval. Used when a restore is about to
/// replace unsaved text and that text has to be durable first.
pub fn preserve(store: &Store, rel: &str, text: &str, now: u64, policy: &Policy) -> Result<(), String> {
    // Windows: the same, with the protection let go at once ([`preserve_guarded`]).
    #[cfg(windows)]
    return preserve_guarded(store, rel, text, now, policy).map(drop);
    #[cfg(not(windows))]
    with_lock(|| {
        if !eligible(rel) {
            return Err(format!("not a note: {rel}"));
        }
        let text = normalize_editor(text);
        if text.len() as u64 > policy.max_note_bytes {
            return Err("snapshot is too large".into());
        }
        confine(store)?;
        let root = open_creating(&store.history_root)?;
        let notes = open_notes(&root, true)?.ok_or("file recovery history is not a directory")?;
        let note = open_rel(&notes, rel, true)?.ok_or("snapshot path is not a directory")?;
        sweep_tmps(&note);
        if newest_text(&note)?.as_deref() != Some(text.as_str()) {
            write_text_snap(&note, now, &text)?;
            write_clock(&note, now)?;
        }
        prune_notes(&notes, now, policy, &store.history_root)?;
        Ok(())
    })
}

/// Windows [`preserve`] (S1208 SF review r8, r9), which returns the protection of the snapshot
/// that keeps `text` for the caller to hold until it is done with the version it set aside (a
/// restore: until it has released or put back that version). That snapshot is the newest one,
/// when it already holds `text` and is not past the retention, otherwise a new one; it is held
/// from when it is read or written ([`Safeguard`]): no other program can change, move or delete
/// it, nor move any folder from the drive down to it, and File recovery's own pruning, expiry and
/// merges leave it, while the returned value lives. The note's history is kept under its encoded
/// name, as [`read`] looks for it ([`adopt_legacy`]).
#[cfg(windows)]
pub fn preserve_guarded(store: &Store, rel: &str, text: &str, now: u64, policy: &Policy) -> Result<Safeguard, String> {
    with_lock(|| {
        if !eligible(rel) {
            return Err(format!("not a note: {rel}"));
        }
        let text = normalize_editor(text);
        if text.len() as u64 > policy.max_note_bytes {
            return Err("snapshot is too large".into());
        }
        confine(store)?;
        // The known total is let go before anything changes (S1208 SF review r12); the pruning
        // below counts it again.
        forget_ledger(&store.history_root);
        let root = open_creating(&store.history_root)?;
        let notes = open_notes(&root, true)?.ok_or("file recovery history is not a directory")?;
        let rel = adopt_legacy(&notes, rel, &store.history_root)?;
        let note = open_rel(&notes, &rel, true)?.ok_or("snapshot path is not a directory")?;
        sweep_tmps(&note, &store.history_root);
        let cutoff = now.saturating_sub(policy.retention_ms);
        let (id, file) = match newest_held(&note, cutoff)? {
            Some((id, file, newest)) if newest == text.as_bytes() => (id, file),
            _ => {
                let (id, file) = write_text_snap_held(&note, now, &text)?;
                write_clock(&note, now)?;
                (id, file)
            }
        };
        let guard = Safeguard::new(file, note, id)?;
        prune_notes(&notes, now, policy, &store.history_root)?;
        #[cfg(test)]
        crate::fsutil::fire_step("history-safeguard", Path::new(""));
        Ok(guard)
    })
}

/// Windows (S1208 SF review r9): a snapshot a restore relies on, protected while this lives: the
/// snapshot held (read and delete access, sharing reading only), its folder and every folder
/// above it held ([`Dir`]), and its folder's identity and its id registered, so that File
/// recovery's pruning, expiry and merges, on any thread, leave it ([`is_protected`]).
#[cfg(windows)]
pub struct Safeguard {
    _file: File,
    _note: Dir,
    folder: crate::win::Key,
    id: u64,
}

#[cfg(windows)]
impl Safeguard {
    fn new(file: File, note: Dir, id: u64) -> Result<Self, String> {
        let folder = ident(&note.file).map_err(map_io)?;
        protected().lock().unwrap_or_else(|e| e.into_inner()).push((folder, id));
        Ok(Self { _file: file, _note: note, folder, id })
    }
}

#[cfg(windows)]
impl Drop for Safeguard {
    fn drop(&mut self) {
        let mut list = protected().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(at) = list.iter().position(|item| *item == (self.folder, self.id)) {
            list.remove(at);
        }
    }
}

#[cfg(windows)]
fn protected() -> &'static Mutex<Vec<(crate::win::Key, u64)>> {
    static PROTECTED: OnceLock<Mutex<Vec<(crate::win::Key, u64)>>> = OnceLock::new();
    PROTECTED.get_or_init(|| Mutex::new(Vec::new()))
}

/// Windows: whether snapshot `id` in the folder whose identity is `folder` is a [`Safeguard`]'s.
#[cfg(windows)]
fn is_protected(folder: crate::win::Key, id: u64) -> bool {
    protected().lock().unwrap_or_else(|e| e.into_inner()).contains(&(folder, id))
}

/// Windows (S1208 SF review r9): the encoded name a note's history is kept under ([`encode_rel`],
/// as [`read`], [`list`] and [`relocate`] spell it), after moving there a history an earlier
/// Windows build wrote under the raw name (it wrote `~A.md`'s history at `~A.md`, where reading
/// looked for `~~A.md`). Only a raw name no encoded name can be is moved: one with a part that
/// starts with `~` but not `~~` or `~.`. A raw history of a note whose name starts with `~~` or
/// `~.` cannot be told from another note's encoded one and is left (listed under that name).
#[cfg(windows)]
fn adopt_legacy(notes: &Dir, rel: &str, root: &Path) -> Result<String, String> {
    let encoded = encode_rel(rel);
    let legacy = encoded != rel && safe_rel(rel) && rel.split('/').all(|part| !part.starts_with("~~") && !part.starts_with("~."));
    if legacy && open_rel(notes, rel, false)?.is_some() {
        // Merging can turn one counted entry into several (S1208 SF review r12).
        forget_ledger(root);
        relocate_in(notes, rel, &encoded, root)?;
    }
    Ok(encoded)
}

/// Promote due captures and prune. Runs even when recording is off, so disabled
/// history does not sit on disk past the retention. Promotion itself waits until
/// recording is on.
pub fn maintain(store: &Store, now: u64, policy: &Policy) -> Result<(), String> {
    with_lock(|| {
        let _ = scan_locked(store, now, policy)?;
        Ok(())
    })
}

#[cfg(not(windows))]
fn record_locked(
    store: &Store,
    rel: &str,
    previous: Option<&str>,
    new: &str,
    now: u64,
    policy: &Policy,
) -> Result<(), String> {
    if !policy.enabled || !eligible(rel) {
        return Ok(());
    }
    let previous = previous.map(normalize_editor);
    let new = normalize_editor(new);
    confine(store)?;
    let root = open_creating(&store.history_root)?;
    let notes = open_notes(&root, true)?.ok_or("file recovery history is not a directory")?;
    let note = open_rel(&notes, rel, true)?.ok_or("snapshot path is not a directory")?;
    sweep_tmps(&note);
    // A body nothing dates is kept whole before this save replaces or clears it (S1208 SF review
    // r22); it then counts apart, so the known total is counted again. When it cannot be kept
    // (review r23: a filesystem without RENAME_NOREPLACE), it stays in the slot, untouched, and
    // this save is a snapshot of its own instead of a pending version, so recording goes on.
    // Review r30: a body with a capture but no due time that can be read is treated the same way
    // (an earlier build's body with a due time alone is still dated by it). Keeping it changes no
    // timing: this save is timed by the clock, as on main.
    // Review r38: a body a merge may have left beside its times is kept whole the same way.
    // Review r40: until that recovery has succeeded and the marker is surely gone, or while
    // whether the slot holds a body cannot be told, the slot is neither cleared nor replaced:
    // this save is a snapshot of its own (`held_back`), as when a body cannot be kept.
    let slot = OsStr::new("pending.snap");
    let mut held_back = false;
    // Review r41: a recovery or keep that fails holds the slot back for this save whatever a
    // later look finds (a marker another program removed meanwhile releases nothing).
    if mark_state(&note) != Ok(false) {
        if let Err(err) = recover_merge(&note) {
            eprintln!("file recovery: {err}");
            held_back = true;
        }
        forget_ledger(&store.history_root);
        #[cfg(test)]
        crate::fsutil::fire_step("save-recovered", Path::new(""));
        held_back = held_back || mark_state(&note) != Ok(false);
    }
    // Review r41: whether the slot holds a body is told once, strictly, and that answer decides the
    // order of installation below (`filled`); a slot that cannot be told is held back.
    let mut filled = false;
    match lookup(&note, slot) {
        Err(err) => {
            eprintln!("file recovery: {err}");
            held_back = true;
        }
        Ok(Some(Kind::File))
            if !held_back
                && !(matches!(pending_captured(&note, policy.interval_ms), Ok(Some(_)))
                    && read_clock_file(&note, "pending.due").ok().flatten().is_some()) =>
        {
            held_back = match keep_undated(&note) {
                Ok(()) => lookup(&note, slot) != Ok(None),
                Err(err) => {
                    eprintln!("file recovery: a pending version nothing dates could not be kept whole ({err})");
                    true
                }
            };
            forget_ledger(&store.history_root);
        }
        Ok(Some(Kind::File)) => filled = true,
        _ => {}
    }
    let ids = snap_ids(&note)?;
    if let Some(prev) = previous.as_deref() {
        if prev != new.as_str()
            && ids.is_empty()
            && prev.len() as u64 <= policy.max_note_bytes
            && newest_text(&note)?.as_deref() != Some(prev)
        {
            write_text_snap(&note, now, prev)?;
            adjust_known(&store.history_root, None, Some(prev.len() as u64));
        }
    }
    if new.len() as u64 > policy.max_note_bytes {
        return Ok(());
    }
    if newest_text(&note)?.as_deref() == Some(new.as_str()) {
        if held_back {
            return Ok(());
        }
        let pending_before = counted_len(&store.history_root, &note, "pending.snap");
        clear_pending(&note)?;
        if let Some(old) = pending_before {
            adjust_known(&store.history_root, Some(old), None);
        }
        return Ok(());
    }
    let clock = read_clock(&note)?;
    let due = held_back || clock.is_none_or(|stamp| now.saturating_sub(stamp) >= policy.interval_ms);
    if due {
        write_text_snap(&note, now, &new)?;
        write_clock(&note, now)?;
        adjust_known(&store.history_root, None, Some(new.len() as u64));
        if !held_back {
            let pending_before = counted_len(&store.history_root, &note, "pending.snap");
            clear_pending(&note)?;
            if let Some(old) = pending_before {
                adjust_known(&store.history_root, Some(old), None);
            }
        }
    } else {
        let pending_before = counted_len(&store.history_root, &note, "pending.snap");
        let at = clock.unwrap_or(now).saturating_add(policy.interval_ms);
        // The body and both times are written and synced as temps before any is put in place
        // (S1208 SF review r33), so a failed write (no space, say) leaves the slot's body and its
        // own two times as they were; main did so only when the body write failed. No time record
        // is removed first (review r32). A temp a failed write leaves is removed where possible,
        // and the next save tries again ([`sweep_tmps`]). They are then renamed into place: into
        // an empty slot the times first, so old times never date the new text (review r25); over a
        // body the body first, then the due time and the capture, as main writes them (review
        // r35), so a failed rename or a stop leaves what main leaves there: the old body and times
        // before the first; the new body with both old times after it; the new body and due time
        // with the old capture after the second.
        let (due_text, at_text) = (at.to_string(), now.to_string());
        let mut staged: Vec<(String, &str)> = Vec::new();
        for (name, bytes) in [("pending.snap", new.as_bytes()), ("pending.due", due_text.as_bytes()), ("pending.at", at_text.as_bytes())] {
            match stage(&note, name, bytes) {
                Ok(tmp) => staged.push((tmp, name)),
                Err(err) => {
                    for (tmp, _) in &staged {
                        let _ = note.remove_file(OsStr::new(tmp));
                    }
                    return Err(err);
                }
            }
            #[cfg(test)]
            crate::fsutil::fire_step(["body-staged", "due-staged", "at-staged"][staged.len() - 1], Path::new(""));
        }
        if !filled {
            staged.rotate_left(1);
        }
        for (tmp, name) in &staged {
            note.rename_child(OsStr::new(tmp), &note, OsStr::new(name)).map_err(map_io)?;
            #[cfg(test)]
            crate::fsutil::fire_step(
                match *name {
                    "pending.snap" => "body-placed",
                    "pending.due" => "due-placed",
                    _ => "at-placed",
                },
                Path::new(""),
            );
        }
        adjust_known(&store.history_root, pending_before, Some(new.len() as u64));
    }
    Ok(())
}

/// Windows [`record_locked`] (S1208 SF review r9). The note's history is kept under its encoded
/// name ([`adopt_legacy`]). The pending body is held from before the decision ([`take_pending`])
/// until it is replaced or removed through that hold, so a body put there after it was read is
/// never removed or replaced unseen: a new pending body replaces exactly the one held
/// ([`replace_held`]), or goes in only while none is there ([`publish_new`]). Its capture and due
/// times are in its own header ([`body_bytes`]; S1208 SF review r14), written with it.
#[cfg(windows)]
fn record_locked(
    store: &Store,
    rel: &str,
    previous: Option<&str>,
    new: &str,
    now: u64,
    policy: &Policy,
) -> Result<(), String> {
    if !policy.enabled || !eligible(rel) {
        return Ok(());
    }
    let previous = previous.map(normalize_editor);
    let new = normalize_editor(new);
    confine(store)?;
    let root = open_creating(&store.history_root)?;
    let notes = open_notes(&root, true)?.ok_or("file recovery history is not a directory")?;
    let rel = adopt_legacy(&notes, rel, &store.history_root)?;
    let note = open_rel(&notes, &rel, true)?.ok_or("snapshot path is not a directory")?;
    sweep_tmps(&note, &store.history_root);
    let ids = snap_ids(&note)?;
    if let Some(prev) = previous.as_deref() {
        if prev != new.as_str()
            && ids.is_empty()
            && prev.len() as u64 <= policy.max_note_bytes
            && newest_text(&note)?.as_deref() != Some(prev)
        {
            write_text_snap(&note, now, prev)?;
            adjust_known(&store.history_root, None, Some(prev.len() as u64));
        }
    }
    if new.len() as u64 > policy.max_note_bytes {
        return Ok(());
    }
    // A pending body that cannot be held (S1208 SF review r19: busy, or refused), or held but not
    // moved out of the way (review r20), is left where it is for a later pass, and this recording
    // is published as a snapshot now, so nothing waits.
    let publish_now = |why: &str| -> Result<(), String> {
        eprintln!("file recovery: a pending version is left at {} ({why}); this version is kept as a snapshot", path_in(&note, PENDING));
        let (_, published) = write_snap_held(&note, now, new.as_bytes())?;
        adjust_known(&store.history_root, None, Some(new.len() as u64));
        write_clock(&note, now)?;
        drop(published);
        Ok(())
    };
    let mut body = match take_pending(&note) {
        Ok(body) => body,
        Err(err) => return publish_now(&err),
    };
    let mut pending_before = match body.as_ref().map(File::metadata) {
        Some(Ok(md)) => Some(md.len()),
        Some(Err(_)) => {
            forget_ledger(&store.history_root);
            None
        }
        None => None,
    };
    // A pending body that is not a usable capture of this note's (S1208 SF review r11, r14, r15,
    // r17: no header proves it, or it is too large or not text) is moved, whole and as found, to a
    // damaged file before anything reuses its slot ([`keep_whole`]); one that cannot be read is set
    // aside unread for the sweep to try again ([`set_aside`]; review r18). Nothing about it stops
    // the recording. A usable one is an earlier capture this recording supersedes, as on Linux.
    if let Some(file) = body.take() {
        match read_frame(&file) {
            Ok(Some(found)) if usable(&found).is_some() => body = Some(file),
            found => {
                forget_ledger(&store.history_root);
                pending_before = None;
                let kept = match found {
                    Err(_) => set_aside(&note, &file),
                    Ok(_) => keep_whole(&note, file, now, DAMAGED),
                };
                if let Err(err) = kept {
                    return publish_now(&err);
                }
            }
        }
    }
    // The newest snapshot, when it already holds the text, stays held until the pending body is
    // removed (S1208 SF review r10), as promotion keeps its snapshot; one another program has open
    // is not trusted as the copy, and the text is recorded again.
    if let Some((_, newest, text)) = newest_held(&note, 0)? {
        if text == new.as_bytes() {
            #[cfg(test)]
            crate::fsutil::fire_step("record-duplicate", Path::new(""));
            clear_counted(&note, body, &store.history_root, pending_before)?;
            drop(newest);
            return Ok(());
        }
    }
    let clock = read_clock(&note)?;
    let due = clock.is_none_or(|stamp| now.saturating_sub(stamp) >= policy.interval_ms);
    if due {
        let (_, published) = write_snap_held(&note, now, new.as_bytes())?;
        // Counted as soon as it is in (S1208 SF review r11), before anything after can fail.
        adjust_known(&store.history_root, None, Some(new.len() as u64));
        write_clock(&note, now)?;
        clear_counted(&note, body, &store.history_root, pending_before)?;
        drop(published);
    } else {
        let at = clock.unwrap_or(now).saturating_add(policy.interval_ms);
        // The capture's times are in the body itself (S1208 SF review r14: [`body_bytes`]), put in
        // with it in one step, so no record beside it can name another body or go stale.
        let bytes = body_bytes(Times { at: now, due: at }, new.as_bytes());
        let (published, left) = match body {
            Some(old) => replace_held(&note, PENDING, old, &bytes)?,
            None => (publish_new(&note, PENDING, &bytes)?, false),
        };
        // An earlier version that could not be removed stays beside it, counted by the next walk.
        if left {
            forget_ledger(&store.history_root);
        } else {
            adjust_known(&store.history_root, pending_before, Some(bytes.len() as u64));
        }
        // An earlier build's records, no longer read.
        remove_records(&note);
        drop(published);
    }
    Ok(())
}

fn relocate_locked(store: &Store, from: &str, to: &str) -> Result<(), String> {
    if from.is_empty() || from == to {
        return Ok(());
    }
    if !readable_rel(from) || !readable_rel(to) {
        return Err(format!("invalid snapshot path: {from}"));
    }
    #[cfg(windows)]
    let raw_from = from;
    let from = encode_rel(from);
    let to = encode_rel(to);
    if from == to {
        return Ok(());
    }
    confine(store)?;
    let Some(root) = open_existing(&store.history_root)? else {
        return Ok(());
    };
    let Some(notes) = open_notes(&root, false)? else {
        return Ok(());
    };
    // Windows: a history an earlier Windows build kept under the raw name moves too (S1208 SF
    // review r9).
    #[cfg(windows)]
    {
        // A merge can turn one counted entry into several (S1208 SF review r12).
        forget_ledger(&store.history_root);
        adopt_legacy(&notes, raw_from, &store.history_root)?;
        relocate_in(&notes, &from, &to, &store.history_root)
    }
    #[cfg(not(windows))]
    relocate_in(&notes, &from, &to)
}

#[cfg(not(windows))]
fn relocate_in(notes: &Dir, from: &str, to: &str) -> Result<(), String> {
    let Some(src) = open_rel(notes, from, false)? else {
        return Ok(());
    };
    let src_parent = parent_rel(notes, from)?;
    let src_name = OsStr::new(from.rsplit('/').next().unwrap_or(from)).to_os_string();
    if src_parent.classify(&src_name).map_err(map_io)? != Kind::Dir {
        return Err("file recovery refused to follow a symlink".into());
    }
    let dst_parent = parent_rel_create(notes, to)?;
    let dst_name = OsStr::new(to.rsplit('/').next().unwrap_or(to)).to_os_string();
    move_history(&src, &src_parent, &src_name, &dst_parent, &dst_name)
}

/// Windows (S1208 SF review r8): the history folder is opened once, here, held so that no other
/// program can move or delete it ([`Dir::pin_dir_child`]), and every step after goes through that
/// handle: it is moved by it, or merged from it and removed by it only once empty.
#[cfg(windows)]
fn relocate_in(notes: &Dir, from: &str, to: &str, root: &Path) -> Result<(), String> {
    if !safe_rel(from) {
        return Err(format!("invalid snapshot path: {from}"));
    }
    let src_parent = match from.rsplit_once('/') {
        Some((parent, _)) => match open_rel(notes, parent, false)? {
            Some(dir) => dir,
            None => return Ok(()),
        },
        None => notes.try_clone().map_err(map_io)?,
    };
    let src_name = OsStr::new(from.rsplit('/').next().unwrap_or(from)).to_os_string();
    let src = match src_parent.pin_dir_child(&src_name) {
        Ok(dir) => dir,
        Err(err) if is_missing(&err) => return Ok(()),
        Err(err) => return Err(map_io(err)),
    };
    sweep_tmps(&src, root);
    let dst_parent = parent_rel_create(notes, to)?;
    let dst_name = OsStr::new(to.rsplit('/').next().unwrap_or(to)).to_os_string();
    move_history(src, &src_name, &dst_parent, &dst_name)
}

/// Move a note's or folder's history `src` (`src_name` in `src_parent`) to `dst_name` in
/// `dst_parent`, merging it into a history already there.
///
/// On a volume that ignores case (Windows, macOS) `a.md` and `A.md` name one folder. Merging that
/// folder into itself and clearing the source would erase every snapshot and pending revision
/// (S1208 SF review r1), so when the destination is the source itself only its name changes.
#[cfg(not(windows))]
fn move_history(src: &Dir, src_parent: &Dir, src_name: &OsStr, dst_parent: &Dir, dst_name: &OsStr) -> Result<(), String> {
    match dst_parent.classify(dst_name) {
        Err(e) if is_missing(&e) => {
            rename_at(src_parent, src_name, dst_parent, dst_name).map_err(map_io)?;
            Ok(())
        }
        Err(e) => Err(map_io(e)),
        Ok(Kind::Symlink) | Ok(Kind::Other) => Err("file recovery refused to follow a symlink".into()),
        Ok(Kind::File) => Err("snapshot destination is not a directory".into()),
        Ok(Kind::Dir) => {
            let dst = dst_parent.open_dir_child(dst_name).map_err(map_io)?;
            if ident(&src.file).map_err(map_io)? == ident(&dst.file).map_err(map_io)? {
                if src_name != dst_name {
                    rename_at(src_parent, src_name, dst_parent, dst_name).map_err(map_io)?;
                }
                return Ok(());
            }
            merge_dirs(src, &dst)?;
            if src_parent.same_dir(src_name, src)? {
                remove_if_empty(src_parent, src_name)?;
            }
            Ok(())
        }
    }
}

/// Windows [`move_history`] (S1208 SF review r8): `src` is the pinned history folder
/// ([`relocate_in`]). A missing destination: `src` moves there through its handle, never
/// replacing. A destination that is `src` itself (the same identity, read without opening it for
/// anything but its attributes): only its name changes, through the handle. Otherwise its entries
/// are merged into the destination ([`merge_moving`]), and `src` is removed through its handle only
/// when nothing is left in it: an entry Grove did not move or match (something put there meanwhile,
/// or not file recovery's) stays, and so does the folder.
#[cfg(windows)]
fn move_history(src: Dir, src_name: &OsStr, dst_parent: &Dir, dst_name: &OsStr) -> Result<(), String> {
    match dst_parent.classify(dst_name) {
        Err(e) if is_missing(&e) => src.move_to(dst_parent, dst_name).map_err(map_io),
        Err(e) => Err(map_io(e)),
        Ok(Kind::Symlink) | Ok(Kind::Other) => Err("file recovery refused to follow a symlink".into()),
        Ok(Kind::File) => Err("snapshot destination is not a directory".into()),
        Ok(Kind::Dir) => {
            if crate::win::key_at(&dst_parent.file, dst_name).map_err(map_io)? == ident(&src.file).map_err(map_io)? {
                if src_name != dst_name {
                    src.move_to(dst_parent, dst_name).map_err(map_io)?;
                }
                return Ok(());
            }
            let dst = dst_parent.open_dir_child(dst_name).map_err(map_io)?;
            merge_moving(&src, &dst)?;
            crate::win::dispose_if_empty(&src.file).map_err(map_io)?;
            Ok(())
        }
    }
}

/// Windows (S1208 SF review r8, r9): merge the pinned folder `src` into `dst`, entry by entry as
/// listed with their identities. A folder is pinned, checked to be the one listed, and moved by
/// its handle when `dst` has none of that name, else merged the same way and removed through its
/// handle once empty. A file of file recovery's is held ([`crate::win::hold_file_at`]: no other
/// program can write to it, move it or delete it), checked to be the one listed, and either moved
/// by its handle (when `dst` has none) or read through it and merged; each file merged is removed
/// through the hold it was read with, once every entry is done. The copy in `dst` each one is
/// removed on the strength of (the matching file, or the one just written) is held too until
/// then, so it cannot be replaced or removed first (review r9); one that cannot be held leaves
/// the source file where it is. The pending body and its time records are merged as one
/// ([`merge_pending`]). Anything else is left.
#[cfg(windows)]
fn merge_moving(src: &Dir, dst: &Dir) -> Result<(), String> {
    // An earlier build's raw pending body or a set-aside one, in the destination and in this source
    // folder (S1208 SF review r15, r16: nested ones included, as each merged folder comes here
    // under its hold), is kept first, so only framed bodies meet here and none stays behind.
    sweep_found(dst, None);
    sweep_found(src, None);
    let mut merged = Vec::new();
    let mut guards = Vec::new();
    let mut body = None;
    // Every snapshot whose number the destination does not have moves first, keeping its number;
    // only then do the ones whose number is taken get fresh ones (S1208 SF review r11), so no fresh
    // number is one another source snapshot had (as listed before an earlier history is adopted).
    let (taken, free): (Vec<_>, Vec<_>) = crate::win::list_ids_at(&src.file)
        .map_err(map_io)?
        .into_iter()
        .partition(|listed| matches!(listed.kind(), crate::win::ChildKind::File) && listed.name.to_string_lossy().strip_suffix(".snap").is_some_and(|id| id.parse::<u64>().is_ok()) && dst.classify(&listed.name).is_ok());
    for listed in free.into_iter().chain(taken) {
        match listed.kind() {
            crate::win::ChildKind::Link => {}
            crate::win::ChildKind::Folder => {
                let child = Dir::pinned(crate::win::pin_folder_at(&src.file, &listed.name, Some(&listed)).map_err(map_io)?);
                match dst.classify(&listed.name) {
                    Err(err) if is_missing(&err) => child.move_to(dst, &listed.name).map_err(map_io)?,
                    Ok(Kind::Dir) => {
                        let child_dst = dst.open_dir_child(&listed.name).map_err(map_io)?;
                        merge_moving(&child, &child_dst)?;
                        drop(child_dst);
                        crate::win::dispose_if_empty(&child.file).map_err(map_io)?;
                    }
                    Ok(Kind::Symlink) | Ok(Kind::Other) => return Err("file recovery refused to follow a symlink".into()),
                    Ok(_) => return Err("snapshot destination is not a directory".into()),
                    Err(err) => return Err(map_io(err)),
                }
            }
            crate::win::ChildKind::File if listed.name == PENDING => body = Some(listed),
            crate::win::ChildKind::File if PENDING_NAMES.iter().any(|name| listed.name == *name) => {}
            // A damaged or kept file moves with the history (S1208 SF review r16, r19), under its
            // number or the next free one, never over another.
            crate::win::ChildKind::File if [DAMAGED, KEPT].iter().any(|ext| listed.name.to_string_lossy().ends_with(ext)) => {
                let label = listed.name.to_string_lossy().into_owned();
                let ext = if label.ends_with(DAMAGED) { DAMAGED } else { KEPT };
                let id = label.strip_suffix(ext).and_then(|id| id.parse::<u64>().ok());
                match (id, crate::win::hold_file_at(&src.file, &listed.name, Some(&listed))) {
                    (Some(id), Ok(held)) => keep_whole(dst, held, id, ext)?,
                    (_, Err(err)) if !(is_missing(&err) || busy(&err) || err.kind() == io::ErrorKind::Other) => return Err(map_io(err)),
                    _ => {}
                }
            }
            crate::win::ChildKind::File => {
                if let Some((held, kept)) = merge_held(src, dst, &listed)? {
                    merged.push(held);
                    guards.extend(kept);
                }
            }
        }
    }
    let records = merge_pending(src, dst, body.as_ref(), &mut merged, &mut guards)?;
    #[cfg(test)]
    crate::fsutil::fire_step("history-merged", Path::new(""));
    // Tests: a merge that stops after the destination is written, before the source goes (S1208 SF
    // review r12), to be run again.
    #[cfg(test)]
    if let Some(err) = crate::fsutil::injected("history-dispose") {
        return Err(map_io(err));
    }
    for held in merged {
        crate::win::dispose(&held).map_err(map_io)?;
    }
    // The old folder's earlier-build records go only after its body has (S1208 SF review r11), and
    // only while it has none.
    #[cfg(test)]
    if let Some(err) = crate::fsutil::injected("history-records") {
        return Err(map_io(err));
    }
    if records {
        remove_pending_records(src);
    }
    drop(guards);
    Ok(())
}

/// The pending body and its records, which a merge treats as one ([`merge_pending`]); an earlier
/// build's raw `pending.snap` among them, which the sweep makes a numbered snapshot and a merge
/// leaves where it is.
#[cfg(windows)]
const PENDING_NAMES: [&str; 5] = ["pending.snap", PENDING, "pending.of", "pending.at", "pending.due"];

/// Windows (S1208 SF review r15): the name of the pending body, framed ([`body_bytes`]). Its own
/// name, so a file there is never an earlier build's raw `pending.snap` or note text that happens
/// to look like a frame, and so Linux, which reads only `pending.snap`, never takes it for text.
#[cfg(windows)]
const PENDING: &str = "pending.frame";

/// The name ending of a file kept whole that holds no usable note text (S1208 SF review r16): a
/// framed pending body whose header does not prove it, or one too large or not text. Never listed,
/// read, previewed or restored as a snapshot, and never removed automatically: it counts toward the
/// budget on Windows, and getting it back means taking the file, byte for byte, from the note's
/// history folder.
const DAMAGED: &str = ".damaged";

/// S1208 SF review r19: a file kept whole under `{n}.kept` because File recovery could not prove
/// that removing it was safe: a Windows version taken in on Linux (its text is then also a
/// snapshot), a name a move left on both sides, a duplicate of a snapshot, or a file found at a
/// name while it was being retired. Never listed, read, restored or removed automatically; kept
/// apart from the budget and counted with the damaged files ([`report_apart`]); carried along by a
/// merge. Its bytes are as found: note text, a framed body ([`BODY_MAGIC`]) or a time record.
const KEPT: &str = ".kept";
/// Linux (S1208 SF review r22): the name a merge claims a pending body under ([`claim_pending`]).
/// It ends in [`KEPT`], so every build keeps it apart and never removes it. One a Linux pass finds
/// was left by a stopped merge, whose checks did not survive the stop: it is kept whole
/// ([`recover_claim`]; review r23), never put back beside time records it may not belong to.
const CLAIM: &str = "pending.claim.kept";

/// Windows: an earlier build's pending records (S1208 SF review r14: the times are now in the body,
/// [`body_bytes`]), no longer read, removed with their body.
#[cfg(windows)]
const PENDING_RECORDS: [&str; 3] = ["pending.of", "pending.at", "pending.due"];

/// Windows: one file of `src` ([`merge_moving`]), as [`merge_file`] merges it, through a hold on
/// the file listed. `Some`: the hold of a file that was merged (read and matched or copied), for
/// the caller to remove, with the holds of the files in `dst` that keep its text; `None`: it was
/// moved, it is not file recovery's, or the copy in `dst` could not be held, and it was left.
#[cfg(windows)]
fn merge_held(src: &Dir, dst: &Dir, listed: &crate::win::Listed) -> Result<Option<(File, Vec<File>)>, String> {
    let name = listed.name.as_os_str();
    let label = name.to_string_lossy();
    let snap_id = label.strip_suffix(".snap").and_then(|id| id.parse::<u64>().ok());
    if snap_id.is_none() && label != "clock" {
        return Ok(None);
    }
    let held = crate::win::hold_file_at(&src.file, name, Some(listed)).map_err(map_io)?;
    match dst.classify(name) {
        Err(err) if is_missing(&err) => {
            crate::win::rename_handle(&held, &dst.file, name, false).map_err(map_io)?;
            Ok(None)
        }
        Err(err) => Err(map_io(err)),
        Ok(Kind::Symlink) | Ok(Kind::Other) => Err("file recovery refused to follow a symlink".into()),
        Ok(Kind::Dir) => Err("snapshot destination is not a file".into()),
        Ok(Kind::File) if label == "clock" => {
            let src_clock = read_held(&held)?.trim().parse::<u64>().ok();
            let dst_clock = read_clock_file(dst, "clock")?;
            let merged = match (src_clock, dst_clock) {
                (Some(a), Some(b)) => Some(a.max(b)),
                (Some(a), None) => Some(a),
                (None, dst_only) => dst_only,
            };
            if let Some(value) = merged {
                if dst_clock != Some(value) {
                    write_clock(dst, value)?;
                }
            }
            Ok(Some((held, Vec::new())))
        }
        Ok(Kind::File) => {
            let id = snap_id.ok_or_else(|| "snapshot path is not a file".to_string())?;
            // Compared and copied as bytes (S1208 SF review r11): a version that is not valid
            // UTF-8 is neither matched to another nor rewritten with replacement characters.
            let src_bytes = read_held_bytes(&held)?;
            let dst_file = match crate::win::hold_file_at(&dst.file, name, None) {
                Ok(file) => file,
                Err(err) if busy(&err) => return Ok(None),
                Err(err) => return Err(map_io(err)),
            };
            if read_held_bytes(&dst_file)? == src_bytes {
                return Ok(Some((held, vec![dst_file])));
            }
            // A fresh id when the timestamps collide; that snapshot is held until the source goes.
            let (_, written) = write_snap_held(dst, id, &src_bytes)?;
            Ok(Some((held, vec![written])))
        }
    }
}

/// Windows (S1208 SF review r9, r10, r11, r12, r14, r15): the pending body of `src` merged into
/// `dst`, as one decision. The source body is the one `src`'s listing saw (`listed`), held and
/// checked to be it; a body put there since is left with the old folder. The destination body is
/// held from before it is read ([`take_pending`]). Each body's times are in its own header
/// ([`body_bytes`]), so they move with its bytes:
/// - a body that is not [`usable`] (no header proves it, too large, not text) is moved, whole, to a
///   damaged file of `dst` ([`keep_whole`], [`DAMAGED`]), the source's straight from the old folder;
/// - with no body left in `dst`, the source body moves in only while the name is free (a body that
///   got there first stays, and so does the source);
/// - with the same text, `dst` keeps the later capture;
/// - with different text, `dst`'s text is kept as a snapshot under its capture, or a snapshot no
///   older that already holds it ([`copy_since`], so a retry makes no second copy), and the body
///   replaced, only as the body read ([`replace_held`]), by the source's bytes.
///
/// One that cannot be read is set aside unread in `dst` ([`set_aside`]; review r18). The source body is left for the caller to
/// remove ([`merge_moving`]) while the body or snapshot in `dst` that keeps its text is held
/// (`guards`). `true`: the source's earlier-build records are no body's once that is done, for the
/// caller to remove then ([`remove_pending_records`]).
#[cfg(windows)]
fn merge_pending(src: &Dir, dst: &Dir, listed: Option<&crate::win::Listed>, merged: &mut Vec<File>, guards: &mut Vec<File>) -> Result<bool, String> {
    let Some(listed) = listed else {
        return Ok(true);
    };
    let body = match crate::win::hold_file_at(&src.file, OsStr::new(PENDING), Some(listed)) {
        Ok(body) => body,
        // Gone, changed, or busy since the listing: left with the old folder.
        Err(err) if is_missing(&err) || busy(&err) || err.kind() == io::ErrorKind::Other || err.kind() == io::ErrorKind::InvalidInput => return Ok(false),
        Err(err) => return Err(map_io(err)),
    };
    let now = now_ms();
    // The same test as everywhere (S1208 SF review r17, [`usable`]): one that fails it, however
    // large, is moved whole to a damaged file of `dst`, and the other side merges as if alone.
    // One that cannot be read is set aside unread in `dst` (S1208 SF review r18, [`set_aside`]), for
    // the sweep there to try again; it stops nothing else.
    let src_found = match read_frame(&body) {
        Ok(found) => found,
        Err(_) => {
            set_aside(dst, &body)?;
            return Ok(true);
        }
    };
    let Some((src_found, s)) = src_found.and_then(|found| usable(&found).map(|times| (found, times))) else {
        keep_whole(dst, body, now, DAMAGED)?;
        return Ok(true);
    };
    // A destination body that cannot be held (S1208 SF review r20) leaves the source's with the old
    // folder, as one that cannot be held there does.
    let Ok(mut dst_body) = take_pending(dst) else {
        return Ok(false);
    };
    let mut dst_found = None;
    if let Some(file) = dst_body.take() {
        match read_frame(&file) {
            Ok(found) => match found.and_then(|found| usable(&found).map(|times| (times, found.content))) {
                Some(found) => {
                    dst_found = Some(found);
                    dst_body = Some(file);
                }
                None => keep_whole(dst, file, now, DAMAGED)?,
            },
            Err(_) => set_aside(dst, &file)?,
        }
    }
    let (Some(dst_body), Some((d, dst_content))) = (dst_body, dst_found) else {
        remove_records(dst);
        match crate::win::rename_handle(&body, &dst.file, OsStr::new(PENDING), false) {
            Ok(()) => {}
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => return Ok(false),
            Err(err) => return Err(map_io(err)),
        }
        guards.push(body);
        return Ok(true);
    };
    if src_found.content == dst_content {
        if s.at > d.at {
            guards.push(replace_held(dst, PENDING, dst_body, &src_found.raw())?.0);
        } else {
            guards.push(dst_body);
        }
    } else {
        // The destination pending may belong to a deleted note. Keep it as a snapshot, then the
        // note being renamed owns the pending slot.
        let copy = copy_since(dst, &dst_content, d.at, guards)?.1;
        guards.push(copy);
        // Tests: a merge that stops before the destination body is replaced (S1208 SF review r14).
        #[cfg(test)]
        if let Some(err) = crate::fsutil::injected("merge-replace") {
            return Err(map_io(err));
        }
        guards.push(replace_held(dst, PENDING, dst_body, &src_found.raw())?.0);
    }
    remove_records(dst);
    merged.push(body);
    Ok(true)
}

/// S1208 SF review r17: the one test a framed body (Windows' slot, an aside of it, or one Linux
/// imports) must pass before its text is published as a snapshot: a header that proves it, and
/// note text (UTF-8) within [`DEFAULT_MAX_NOTE_BYTES`]. `None`: it is kept whole as [`DAMAGED`].
fn usable(found: &Found) -> Option<Times> {
    let times = found.times?;
    (found.content.len() as u64 <= DEFAULT_MAX_NOTE_BYTES && std::str::from_utf8(&found.content).is_ok()).then_some(times)
}

/// S1208 SF review r17: a framed file, held or opened as `file`, read whole. `Ok(None)`: it is
/// larger than any body File recovery writes, so it is kept whole without being read. An error
/// (a read that failed) leaves it where it is for a later pass, never marked damaged.
fn read_frame(file: &File) -> Result<Option<Found>, String> {
    if file.metadata().map_err(|e| e.to_string())?.len() > DEFAULT_MAX_NOTE_BYTES + HEADER_MAX {
        return Ok(None);
    }
    #[cfg(test)]
    if let Some(err) = crate::fsutil::injected("frame-read") {
        return Err(map_io(err));
    }
    read_body(file).map(Some)
}

/// The capture and due times a pending body's header gives (S1208 SF review r11, r14). Linux reads
/// one only to take in a Windows pending body ([`import_entry`]).
#[derive(Clone, Copy)]
#[cfg_attr(not(windows), allow(dead_code))]
struct Times {
    at: u64,
    due: u64,
}

/// Windows (S1208 SF review r11): FNV-1a over `bytes`. A header carries it with their length; a
/// match tells a header from one written for other text or cut short, and nothing more: it is not
/// cryptographic, so text made to match it can pass.
fn seal(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3))
}

/// How a Windows pending body's header starts ([`body_bytes`]). Only a file at a framed name
/// ([`PENDING`] or one set aside from it) is ever read for one (S1208 SF review r15, r16): the
/// file name tells a frame from note text, which may itself start with these bytes.
const BODY_MAGIC: &[u8] = b"\0grove-pending 1 ";

/// Windows: the most a header ([`body_bytes`]) takes, which a body may be larger than its text by.
const HEADER_MAX: u64 = 128;

/// Windows (S1208 SF review r14): a pending body as File recovery writes it: a header with its
/// capture and due times and the length and checksum ([`seal`]) of `content`, then `content`.
/// The times are part of the body itself, written with it in one step, so whatever has these
/// bytes has this capture's times: a copy of the file, the file put back, or rewritten back to
/// them, is that capture's bytes again, and no record beside it can go stale or name another
/// body.
#[cfg(windows)]
fn body_bytes(times: Times, content: &[u8]) -> Vec<u8> {
    let mut out = format!("\0grove-pending 1 {} {} {} {:016x}\n", times.at, times.due, content.len(), seal(content)).into_bytes();
    out.extend_from_slice(content);
    out
}

/// Windows: a pending body as read ([`parse_body`]): its times when its header proves them, and
/// its text.
struct Found {
    times: Option<Times>,
    content: Vec<u8>,
}

#[cfg(windows)]
impl Found {
    /// The bytes of a body with these times and text ([`body_bytes`]); without times, the text.
    fn raw(&self) -> Vec<u8> {
        match self.times {
            Some(times) => body_bytes(times, &self.content),
            None => self.content.clone(),
        }
    }
}

/// Windows: the times and length a header at the start of `bytes` gives, unchecked against the
/// text (for a first look, [`peek_times`]); `None` when it does not start with one.
fn header_of(bytes: &[u8]) -> Option<(Times, usize, u64, usize)> {
    let rest = bytes.strip_prefix(BODY_MAGIC)?;
    let end = rest.iter().take(HEADER_MAX as usize).position(|byte| *byte == b'\n')?;
    let line = std::str::from_utf8(&rest[..end]).ok()?;
    let mut parts = line.split(' ');
    let at = parts.next()?.parse().ok()?;
    let due = parts.next()?.parse().ok()?;
    let len = parts.next()?.parse().ok()?;
    let sealed = u64::from_str_radix(parts.next()?, 16).ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((Times { at, due }, len, sealed, BODY_MAGIC.len() + end + 1))
}

/// Windows (S1208 SF review r14): a pending body's bytes as its times and text. The times count
/// only when the header is whole and the text after it has the length and checksum it gives;
/// otherwise the body is unproven (an earlier build's, another program's, or cut short) and its
/// text is all of its bytes, kept as found.
///
/// A body whose header proves it is still published only when [`usable`] says so.
fn parse_body(bytes: Vec<u8>) -> Found {
    if let Some((times, len, sealed, start)) = header_of(&bytes) {
        let content = &bytes[start..];
        if content.len() == len && seal(content) == sealed {
            return Found { times: Some(times), content: content.to_vec() };
        }
    }
    Found { times: None, content: bytes }
}

/// The pending body `file` holds, read through that hold ([`parse_body`]); Linux too, for an
/// imported one (S1208 SF review r17).
fn read_body(file: &File) -> Result<Found, String> {
    read_held_capped(file, DEFAULT_MAX_NOTE_BYTES + HEADER_MAX).map(parse_body)
}

/// Windows: the times the header of the pending body `listed` in `dir` gives, read through an open
/// that shares everything and is checked to be the entry listed (a first look that never gets in
/// another program's way; the decision is made again on the whole body, held). Read whole and
/// proven ([`usable`]; S1208 SF review r20), so a body whose header reads but whose text does not
/// is never taken for a capture. `None`: not proven, or it cannot be read.
#[cfg(windows)]
fn peek_times(dir: &Dir, listed: &crate::win::Listed) -> Option<Times> {
    let bytes = crate::win::peek_listed(&dir.file, listed, (DEFAULT_MAX_NOTE_BYTES + HEADER_MAX) as usize + 1).ok()??;
    usable(&parse_body(bytes))
}

/// Windows: `dir`'s pending records from earlier builds (`pending.of`, `pending.at`,
/// `pending.due`), by name. They are no longer read (S1208 SF review r14), so one that cannot be
/// removed (another program has it open) is logged and left, and nothing waits on it.
#[cfg(windows)]
fn remove_records(dir: &Dir) {
    for name in PENDING_RECORDS {
        if dir.classify(OsStr::new(name)).ok() == Some(Kind::File) {
            if let Err(err) = dir.remove_file(OsStr::new(name)) {
                eprintln!("file recovery: an earlier build's record {name} stays ({})", map_io(err));
            }
        }
    }
}

/// Windows (S1208 SF review r11, r12, r15): a copy of `content` (a proven capture's text) as a
/// snapshot as of `at`, unless a snapshot numbered `at` or later already holds exactly it (checked
/// through a hold), which then stands in: no older than the capture, it lasts as long as the
/// capture would, and a retry after a later step failed finds the copy it made, whatever was
/// published since. A snapshot this call already holds (`held`, such as a merge's copy of the same
/// number; S1208 SF review r16) is read through that hold instead, as a second hold would be
/// refused. Only a snapshot of the same size is read. The snapshot's number and the snapshot,
/// held, with the bytes added, if any.
#[cfg(windows)]
fn copy_since(dir: &Dir, content: &[u8], at: u64, held: &[File]) -> Result<(u64, File, Option<u64>), String> {
    let same = |file: &File| file.metadata().is_ok_and(|md| md.len() == content.len() as u64) && read_held_bytes(file).ok().as_deref() == Some(content);
    let listing = crate::win::list_ids_at(&dir.file).map_err(map_io)?;
    let mut ids: Vec<(u64, &crate::win::Listed)> = listing
        .iter()
        .filter(|listed| matches!(listed.kind(), crate::win::ChildKind::File))
        .filter_map(|listed| Some((listed.name.to_str()?.strip_suffix(".snap")?.parse::<u64>().ok()?, listed)))
        .filter(|(id, _)| *id >= at)
        .collect();
    ids.sort_by(|a, b| b.0.cmp(&a.0));
    for (id, listed) in ids {
        if let Some(file) = held.iter().find(|file| crate::win::has_key(file, listed.key()).unwrap_or(false)) {
            if same(file) {
                return Ok((id, file.try_clone().map_err(|e| e.to_string())?, None));
            }
            continue;
        }
        match crate::win::hold_file_at(&dir.file, &listed.name, Some(listed)) {
            Ok(file) => {
                if same(&file) {
                    return Ok((id, file, None));
                }
            }
            Err(err) if is_missing(&err) || busy(&err) || err.kind() == io::ErrorKind::Other || err.kind() == io::ErrorKind::InvalidInput => {}
            Err(err) => return Err(map_io(err)),
        }
    }
    let (id, file) = write_snap_held(dir, at, content)?;
    Ok((id, file, Some(content.len() as u64)))
}

/// Windows (S1208 SF review r15, r16): a file File recovery cannot read as a proven pending body,
/// held as `body`, moved through that hold, whole and as found, to the first free `{id}{ext}` from
/// `from` in `dir`: a move, never a copy, so a retry finds nothing left to move and nothing is made
/// twice. `ext` is [`DAMAGED`] for any file at a framed name ([`PENDING`], or one set aside from
/// it) whose header does not prove it, and for anything that is not note text within the limit
/// ([`whole_ext`]); a damaged file is never a snapshot, so no preview or restore ever writes it
/// into a note.
#[cfg(windows)]
fn keep_whole(dir: &Dir, body: File, from: u64, ext: &str) -> Result<(), String> {
    let mut id = from;
    for _ in 0..1000 {
        match crate::win::rename_handle(&body, &dir.file, OsStr::new(&format!("{id}{ext}")), false) {
            Ok(()) => {
                if ext == DAMAGED {
                    damaged_logged(&path_in(dir, &format!("{id}{ext}")));
                } else if ext == KEPT {
                    kept_logged(&path_in(dir, &format!("{id}{ext}")));
                }
                return Ok(());
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => id = id.saturating_add(1),
            Err(err) => return Err(map_io(err)),
        }
    }
    Err("no free snapshot number".into())
}

/// S1208 SF review r17, r18: the space taken by files kept apart from the snapshots
/// ([`ChargeKind::Leftover`]) under `root`, logged with every maintenance that finds any, so it can
/// be found and dealt with by hand. Nothing removes them, and the budget does not count them. When
/// they take more than the history's own limit (`limit`), the log says so, every pass, as a
/// warning to clear them by hand (WINDOWS.md, "Files kept apart"); their bytes are still kept.
fn report_apart(root: &Path, apart: &[Charge], limit: u64) {
    if apart.is_empty() {
        return;
    }
    let bytes = apart.iter().fold(0u64, |sum, charge| sum.saturating_add(charge.bytes));
    eprintln!("file recovery: {} files ({bytes} bytes: damaged, set-aside or kept files, or pending versions with no capture time) are kept apart from the snapshots under {}", apart.len(), root.display());
    if bytes > limit {
        eprintln!("file recovery: warning: the files kept apart under {} take more than the history limit ({limit} bytes); nothing removes them, so look through them and delete them by hand", root.display());
    }
}

/// S1208 SF review r17, r18: a file with no usable note text was kept, byte for byte, at `path`
/// (its full path where the system gives one, [`path_in`]); said where, so it can be found.
fn damaged_logged(path: &str) {
    eprintln!("file recovery: a pending version with no usable note text is kept, byte for byte, at {path}");
}

/// S1208 SF review r19: a file was kept whole at `path` ([`KEPT`]) rather than removed; said
/// where, so it can be found.
fn kept_logged(path: &str) {
    eprintln!("file recovery: a file is kept whole, rather than removed, at {path}");
}

/// S1208 SF review r18: the entry `name` of `dir` as a full path for a log line: the path the
/// system gives for the open folder, or `name` alone when it gives none.
fn path_in(dir: &Dir, name: &str) -> String {
    #[cfg(not(windows))]
    let folder = fs::read_link(format!("/proc/self/fd/{}", dir.raw())).ok();
    #[cfg(windows)]
    let folder = crate::win::final_path(&dir.file).ok();
    match folder {
        Some(folder) => folder.join(name).display().to_string(),
        None => name.to_string(),
    }
}

/// Windows (S1208 SF review r18): a pending body that could not be read, held as `body`, moved
/// unread through that hold to a set-aside name of this process's in `dir`
/// (`.pending.frame.old-{n}.{pid}.{PC}.tmp`), which every sweep tries again ([`keep_old_body`]), so
/// its slot is free and nothing else waits on it.
#[cfg(windows)]
fn set_aside(dir: &Dir, body: &File) -> Result<(), String> {
    let tag = crate::fsutil::machine_tag().unwrap_or("unknown");
    let mut n = now_ms();
    for _ in 0..1000 {
        let name = format!(".{PENDING}.old-{n}.{}.{tag}.tmp", std::process::id());
        match crate::win::rename_handle(body, &dir.file, OsStr::new(&name), false) {
            Ok(()) => {
                eprintln!("file recovery: a pending version that could not be read is kept at {} for a later pass", path_in(dir, &name));
                return Ok(());
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => n = n.saturating_add(1),
            Err(err) => return Err(map_io(err)),
        }
    }
    Err("no free name to set a pending version aside".into())
}

/// Windows (S1208 SF review r16, r17): what an earlier build's raw pending body (or its set-aside
/// copy), held as `file`, is kept as: a snapshot when it is note text within the limit, as those
/// builds wrote it, otherwise [`DAMAGED`]. An error (a read that failed) leaves it for a later
/// pass, never marked damaged.
#[cfg(windows)]
fn whole_ext(file: &File) -> Result<&'static str, String> {
    if file.metadata().map_err(|e| e.to_string())?.len() > DEFAULT_MAX_NOTE_BYTES {
        return Ok(DAMAGED);
    }
    #[cfg(test)]
    if let Some(err) = crate::fsutil::injected("frame-read") {
        return Err(map_io(err));
    }
    let bytes = read_held_bytes(file)?;
    Ok(if std::str::from_utf8(&bytes).is_ok() { ".snap" } else { DAMAGED })
}

/// Windows (S1208 SF review r13): remove the pending body `body` holds and its records, the known
/// total adjusted as soon as the body is gone (`before`: its counted size).
#[cfg(windows)]
fn clear_counted(dir: &Dir, body: Option<File>, root: &Path, before: Option<u64>) -> Result<(), String> {
    if let Some(body) = body {
        crate::win::dispose(&body).map_err(map_io)?;
        if let Some(old) = before {
            adjust_known(root, Some(old), None);
        }
    }
    remove_records(dir);
    Ok(())
}

/// Windows: `dir`'s earlier-build pending records, by name, only while it has no pending body.
#[cfg(windows)]
fn remove_pending_records(dir: &Dir) {
    let none = |name: &str| matches!(dir.classify(OsStr::new(name)), Err(ref err) if is_missing(err));
    if none(PENDING) && none("pending.snap") {
        remove_records(dir);
    }
}

/// Windows: another program has the file open in a way Grove's hold cannot share (a sharing
/// violation).
#[cfg(windows)]
fn busy(err: &io::Error) -> bool {
    err.raw_os_error() == Some(crate::win::ERROR_SHARING_VIOLATION)
}

fn clear_locked(store: &Store) -> Result<(), String> {
    confine(store)?;
    // A partial delete must not leave a known total that no longer matches the tree.
    forget_ledger(&store.history_root);
    let Some(parent_path) = store.history_root.parent() else {
        return Err("file recovery path escapes".into());
    };
    let Some(name) = store.history_root.file_name() else {
        return Err("file recovery path escapes".into());
    };
    let parent = match open_existing(parent_path)? {
        Some(dir) => dir,
        None => {
            reset_ledger(&store.history_root);
            return Ok(());
        }
    };
    #[cfg(not(windows))]
    let opened = parent.open_dir_child(name);
    // Windows: held from this first open until it is removed through the same handle, so it
    // cannot be moved while it is emptied (S1208 SF review r7).
    #[cfg(windows)]
    let opened = parent.pin_dir_child(name);
    let child = match opened {
        Ok(dir) => dir,
        Err(e) if is_missing(&e) => {
            reset_ledger(&store.history_root);
            return Ok(());
        }
        Err(e) if is_not_dir(&e) => {
            return Err("file recovery history path is a symlink".into());
        }
        Err(e) => return Err(map_io(e)),
    };
    #[cfg(not(windows))]
    {
        clear_contents(&child)?;
        if parent.same_dir(name, &child)? {
            parent.unlink(name, true).map_err(map_io)?;
        }
    }
    #[cfg(windows)]
    child.remove_pinned().map_err(map_io)?;
    reset_ledger(&store.history_root);
    Ok(())
}

fn scan_locked(store: &Store, now: u64, policy: &Policy) -> Result<Vec<(String, u64, u64)>, String> {
    confine(store)?;
    let Some(root) = open_existing(&store.history_root)? else {
        return Ok(Vec::new());
    };
    let Some(notes) = open_notes(&root, false)? else {
        return Ok(Vec::new());
    };
    let cutoff = now.saturating_sub(policy.retention_ms);
    // Windows: the known total is let go before expiry, promotion or a recovery changes anything
    // (S1208 SF review r11); the pruning walk below counts it again.
    #[cfg(windows)]
    forget_ledger(&store.history_root);
    // One removal decision per entry for the whole call (S1208 SF review r13).
    #[cfg(windows)]
    let _pass = Pass::begin();
    expire_tree(&notes, cutoff, policy.interval_ms)?;
    #[cfg(all(test, windows))]
    crate::fsutil::fire_step("expiry-passed", Path::new(""));
    #[cfg(windows)]
    if policy.enabled {
        promote_all(&notes, now, policy)?;
    }
    #[cfg(windows)]
    prune_notes(&notes, now, policy, &store.history_root)?;
    // Linux (S1208 SF review r41, r42): the pending body of a note whose promotion did not finish,
    // or that the walk could not reach, is left out of this pass's budget, so a body still beside
    // a copy of itself is never charged twice; the note's snapshots still count.
    #[cfg(not(windows))]
    {
        let mut unsettled = Vec::new();
        if policy.enabled {
            promote_all(&notes, "", now, policy, &mut unsettled)?;
        }
        prune_notes_except(&notes, now, policy, &store.history_root, &unsettled)?;
    }
    let Some(notes) = open_notes(&root, false)? else {
        return Ok(Vec::new());
    };
    let mut rows = Vec::new();
    #[cfg(not(windows))]
    collect(&notes, "", &mut rows)?;
    // Windows (S1208 SF review r10): a note's history under both an earlier build's raw name and
    // the encoded one lists each snapshot number once, as the encoded one's, which is the one a
    // read of that number returns once the raw history has been moved in ([`adopt_legacy`]).
    // Review r12: every raw history is moved in first (best effort), and a row is published only
    // from the encoded names and only under the file name a read opens, so each listed id reads
    // the version listed.
    #[cfg(windows)]
    {
        let mut raw = Vec::new();
        legacy_notes(&notes, "", false, &mut raw)?;
        raw.sort_by_key(|rel| std::cmp::Reverse(rel.matches('/').count()));
        for rel in raw {
            let _ = adopt_legacy(&notes, &rel, &store.history_root);
        }
        let mut marked = Vec::new();
        collect_marked(&notes, "", false, &mut marked)?;
        rows.extend(marked.into_iter().filter(|(_, _, _, legacy)| !legacy).map(|(rel, id, size, _)| (rel, id, size)));
    }
    Ok(rows)
}

/// Windows (S1208 SF review r13, r14: done by the listing walk, [`collect_marked`]): the numbered
/// snapshot `listed` in `dir`, whose name is not its number's (`id`) own (`01000.snap`,
/// `+1000.snap`; a merge keeps a name it finds), moved through a hold on the file listed to
/// `{id}.snap`, or when that is taken the next free number above it (never an older one). The
/// number it then has; `None` when it cannot be held or moved, logged, and it is not listed until
/// it can be.
#[cfg(windows)]
fn canonical_name(dir: &Dir, listed: &crate::win::Listed, id: u64) -> Option<u64> {
    let moved = (|| -> io::Result<u64> {
        let held = crate::win::hold_file_at(&dir.file, &listed.name, Some(listed))?;
        let mut next = id;
        loop {
            match crate::win::rename_handle(&held, &dir.file, OsStr::new(&format!("{next}.snap")), false) {
                Ok(()) => return Ok(next),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists && next < u64::MAX => next += 1,
                Err(err) => return Err(err),
            }
        }
    })();
    moved.map_err(|err| eprintln!("file recovery: a snapshot stays under {} and is not listed ({err})", listed.name.to_string_lossy())).ok()
}

/// Windows (S1208 SF review r12): the raw names (as an earlier Windows build wrote them, so as
/// [`adopt_legacy`] takes them) of the note histories that sit below a raw folder name (a part
/// that starts with `~` but not `~~` or `~.`) and hold a file.
#[cfg(windows)]
fn legacy_notes(dir: &Dir, rel: &str, legacy: bool, out: &mut Vec<String>) -> Result<(), String> {
    let mut files = false;
    for listed in crate::win::list_ids_at(&dir.file).map_err(map_io)? {
        let label = listed.name.to_string_lossy().into_owned();
        if label.starts_with('.') {
            continue;
        }
        match listed.kind() {
            crate::win::ChildKind::Link => {}
            crate::win::ChildKind::Folder => {
                if let Some(child) = dir.open_listed_child(&listed)? {
                    let child_rel = if rel.is_empty() { label.clone() } else { format!("{rel}/{label}") };
                    let raw = label.starts_with('~') && !label.starts_with("~~") && !label.starts_with("~.");
                    legacy_notes(&child, &child_rel, legacy || raw, out)?;
                }
            }
            crate::win::ChildKind::File => files = true,
        }
    }
    if legacy && files && !rel.is_empty() {
        out.push(rel.to_string());
    }
    Ok(())
}

/// Windows [`collect`], each row marked with whether it comes from below a folder an earlier
/// Windows build named raw (a part that starts with `~` but not `~~` or `~.`).
#[cfg(windows)]
fn collect_marked(dir: &Dir, rel: &str, legacy: bool, out: &mut Vec<(String, u64, u64, bool)>) -> Result<(), String> {
    // Entries as listed, each size through an attributes-only open checked to be the entry listed
    // (S1208 SF review r11): no sharing mode refuses it, so a snapshot another program has open
    // never fails the listing.
    for listed in crate::win::list_ids_at(&dir.file).map_err(map_io)? {
        let label = listed.name.to_string_lossy().into_owned();
        if label.starts_with('.') {
            continue;
        }
        let shown = decode_rel_part(&label);
        match listed.kind() {
            crate::win::ChildKind::Link => {}
            crate::win::ChildKind::Folder => {
                if let Some(child) = dir.open_listed_child(&listed)? {
                    let child_rel = if rel.is_empty() { shown } else { format!("{rel}/{shown}") };
                    let raw = label.starts_with('~') && !label.starts_with("~~") && !label.starts_with("~.");
                    collect_marked(&child, &child_rel, legacy || raw, out)?;
                }
            }
            crate::win::ChildKind::File if !rel.is_empty() => {
                // Only `{id}.snap` as a read names it (`01000.snap` is not 1000's; review r12): one
                // under another name for its number is given its own first (review r13, r14).
                if let Some(id) = label.strip_suffix(".snap").and_then(|s| s.parse::<u64>().ok()) {
                    if let Some(size) = crate::win::listed_len(&dir.file, &listed).map_err(map_io)? {
                        let id = if label == format!("{id}.snap") { Some(id) } else { canonical_name(dir, &listed, id) };
                        if let Some(id) = id {
                            out.push((rel.to_string(), id, size, legacy));
                        }
                    }
                }
            }
            crate::win::ChildKind::File => {}
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn promote_all(dir: &Dir, rel: &str, now: u64, policy: &Policy, unsettled: &mut Vec<String>) -> Result<(), String> {
    let names = dir.entries().map_err(map_io)?;
    // A note whose promotion fails is logged and left as it is (S1208 SF review r20, as on
    // Windows); the others, and the pruning after, still run. Review r41: it is named in
    // `unsettled`, whose pending bodies this pass's budget leaves out ([`prune_notes_except`]);
    // review r42: so is a folder whose kind cannot be told, with all beneath it.
    if names.iter().any(|name| name == "pending.snap" || name == CLAIM) {
        if let Err(err) = promote_one(dir, now, policy) {
            eprintln!("file recovery: a pending version in {} was left for a later pass ({err})", path_in(dir, ""));
            unsettled.push(rel.to_string());
        }
    }
    for name in names {
        let label = name.to_string_lossy();
        if label == "." || label == ".." {
            continue;
        }
        let child_rel = if rel.is_empty() { label.into_owned() } else { format!("{rel}/{label}") };
        match lookup(dir, &name) {
            Ok(Some(Kind::Dir)) => {
                let child = dir.open_dir_child(&name).map_err(map_io)?;
                promote_all(&child, &child_rel, now, policy, unsettled)?;
            }
            Ok(_) => {}
            Err(err) => {
                eprintln!("file recovery: the notes in {} were left for a later pass ({err})", path_in(dir, &name.to_string_lossy()));
                unsettled.push(child_rel);
            }
        }
    }
    Ok(())
}

/// Windows [`promote_all`] (S1208 SF review r9): the folders as listed with their identities, each
/// walked into only while it is the folder listed ([`Dir::open_listed_child`]).
#[cfg(windows)]
fn promote_all(dir: &Dir, now: u64, policy: &Policy) -> Result<(), String> {
    let listing = crate::win::list_ids_at(&dir.file).map_err(map_io)?;
    // A note whose promotion fails is logged and left as it is (S1208 SF review r13); the others,
    // and the pruning after, still run.
    if listing.iter().any(|listed| listed.name == PENDING) {
        if let Err(err) = promote_one(dir, now, policy) {
            eprintln!("file recovery: a pending version was left as it is ({err})");
        }
    }
    for listed in listing {
        if matches!(listed.kind(), crate::win::ChildKind::Folder) {
            match dir.open_listed_child(&listed) {
                Ok(Some(child)) => {
                    if let Err(err) = promote_all(&child, now, policy) {
                        eprintln!("file recovery: a folder was left as it is ({err})");
                    }
                }
                Ok(None) => {}
                Err(err) => eprintln!("file recovery: a folder was left as it is ({err})"),
            }
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn promote_one(dir: &Dir, now: u64, policy: &Policy) -> Result<(), String> {
    // A claim a stopped merge left is kept whole first (S1208 SF review r22, r23). One that cannot
    // be moved is logged with its path and stays, and the slot beside it is promoted anyway
    // (review r24): the two are separate files.
    if let Err(err) = recover_claim(dir) {
        eprintln!("file recovery: {err}");
    }
    // A body a merge may have left beside its times is kept whole first (S1208 SF review r38);
    // while it cannot be, it stays in the slot, undated.
    recover_merge(dir)?;
    // A body that cannot be looked up is not taken for none (S1208 SF review r41): the note is
    // left for a later pass, and out of this pass's budget.
    if lookup(dir, OsStr::new("pending.snap"))? != Some(Kind::File) {
        return Ok(());
    }
    // A body with no capture time that can be used (none came with it, or its record cannot be
    // read or holds no number) is kept whole under a kept name (S1208 SF review r22): nothing
    // dates it, so it is never cleared as a copy, never numbered now ahead of dated history, and
    // never left in the slot for the next save to replace.
    let captured = match pending_captured(dir, policy.interval_ms) {
        Ok(Some(captured)) => captured,
        Ok(None) | Err(_) => return keep_undated(dir),
    };
    // A body with a capture but no due time, or one that holds no number, is left pending, as
    // main leaves it (S1208 SF review r32): nothing is published early or late, and the clock stays.
    // A save keeps it whole before replacing or clearing it ([`record_locked`]). Saves no longer
    // leave one (review r32). A due record that cannot be read at all is kept whole now.
    let due = match read_clock_file(dir, "pending.due") {
        Ok(Some(due)) => due,
        Ok(None) => return Ok(()),
        Err(_) => return keep_undated(dir),
    };
    if now < due {
        return Ok(());
    }
    // A capture that is already past retention is deleted, not published under a fresh id.
    if captured < now.saturating_sub(policy.retention_ms) {
        clear_pending(dir)?;
        return Ok(());
    }
    #[cfg(test)]
    if fault_once(OsStr::new("pending.snap"), true) {
        return Err(format!("{} could not be read (a test fault)", path_in(dir, "pending.snap")));
    }
    let text = match read_file_opt(dir, "pending.snap")? {
        Some(text) => text,
        None => {
            clear_pending(dir)?;
            return Ok(());
        }
    };
    // Not published twice only when a copy at least as recent holds it (S1208 SF review r23, as a
    // merge): an older snapshot with the same text expires first. When that older one is the
    // newest snapshot (which main would let stand for it), it is moved up to the capture instead
    // of copied (review r37), so the text takes one place in the budget, as on main. The clock is
    // set only when the newest snapshot holds other text, as on main (review r34), so a copy kept
    // for retention never delays the next save.
    if text.len() as u64 <= policy.max_note_bytes {
        // Whether it is listed and whether the newest snapshot holds it come from one strict scan
        // (review r40). When either cannot be settled (a snapshot cannot be looked up or read),
        // the body is kept whole, outside the list and the budget (review r38), never listed a
        // second time, and the clock stays.
        let (listed, newest_holds) = match listed_from(dir, captured, text.as_bytes()) {
            Ok(answer) => answer,
            Err(err) => {
                eprintln!("file recovery: {err}");
                return keep_undated(dir);
            }
        };
        if !listed {
            write_text_snap(dir, captured, &text)?;
        }
        if !newest_holds {
            write_clock(dir, now)?;
        }
    }
    clear_pending(dir)?;
    Ok(())
}

/// Windows (S1208 SF review r8, r9, r16): the pending body ([`PENDING`]) is held from before it is
/// judged ([`take_pending`]), read through that hold, published, and removed through the same
/// hold, so a body put at its name after the read is never removed unpublished. The snapshot that keeps
/// its text (the newest, when it holds that text already, or the one just written) is held until
/// the body is removed, so it cannot be replaced or removed first.
#[cfg(windows)]
fn promote_one(dir: &Dir, now: u64, policy: &Policy) -> Result<(), String> {
    // Held before anything is read (S1208 SF review r10); a body another program has open is left
    // for a later pass rather than failing the listing.
    let body = match take_pending_io(dir) {
        Ok(Some(body)) => body,
        Ok(None) => return Ok(()),
        Err(err) if busy(&err) => return Ok(()),
        Err(err) => return Err(map_io(err)),
    };
    #[cfg(test)]
    crate::fsutil::fire_step("pending-held", Path::new(""));
    // Not a usable capture (S1208 SF review r11, r14, r15, r17: no header proves it, or it is too
    // large or not text, [`usable`]): it is moved, whole and as found, to a damaged file.
    let Some((found, times)) = read_frame(&body)?.and_then(|found| usable(&found).map(|times| (found, times))) else {
        return keep_whole(dir, body, now, DAMAGED);
    };
    // A usable one over this vault's own limit is not published; it waits, and never stops the
    // listing (S1208 SF review r12). Retention and the budget can still remove it, as any proven
    // capture (review r13).
    let limit = policy.max_note_bytes.min(DEFAULT_MAX_NOTE_BYTES);
    if found.content.len() as u64 > limit || now < times.due {
        return Ok(());
    }
    // A capture its header proves is already past retention is deleted, not published under a
    // fresh id; but never on a drive without usable change times, where File recovery removes
    // nothing automatically (S1208 SF review r15), and never one an earlier step of this call left.
    if times.at < now.saturating_sub(policy.retention_ms) {
        let folder = ident(&dir.file).map_err(map_io)?;
        let key = crate::win::file_key(&body).map_err(map_io)?;
        if crate::win::version_mark(&body).is_err() || declined(folder, OsStr::new(PENDING), key) {
            return Ok(());
        }
        return clear_pending_held(dir, Some(body)).inspect_err(|_| decline(folder, OsStr::new(PENDING), key));
    }
    // A snapshot numbered from the capture on that already holds the text stands in for the copy
    // (S1208 SF review r12, r15), so a retry after a later step failed makes no second one.
    let (_, kept, added) = copy_since(dir, &found.content, times.at, &[])?;
    if added.is_some() {
        #[cfg(test)]
        if let Some(err) = crate::fsutil::injected("promote-clock") {
            return Err(map_io(err));
        }
        write_clock(dir, now)?;
    }
    clear_pending_held(dir, Some(body))?;
    drop(kept);
    Ok(())
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ChargeKind {
    Snap,
    Pending,
    /// A file kept apart from the snapshots (S1208 SF review r13, r16, r17): a pending body set aside
    /// and not yet taken back, a damaged file, an earlier build's raw body not yet moved, or on Linux
    /// a Windows body not yet taken in. Never removed automatically; its space is reported with
    /// every maintenance ([`report_apart`]) but kept out of the budget, so it never pushes snapshots
    /// out.
    Leftover,
}

#[cfg(windows)]
thread_local! {
    /// Windows (S1208 SF review r13): within one maintenance call ([`scan_locked`]), the entries
    /// (folder identity and name) a removal left because they changed after they were listed or
    /// counted. No later step of the same call removes them; the next call judges them afresh.
    static DECLINED: std::cell::RefCell<Option<Declined>> = const { std::cell::RefCell::new(None) };
}

/// Windows ([`DECLINED`]): the entries left, by folder and name, and by the file's own identity
/// (S1208 SF review r14), so a file left and then moved to another name, numbered or not, is not
/// judged afresh under that name in the same call.
#[cfg(windows)]
#[derive(Default)]
struct Declined {
    slots: std::collections::HashSet<(crate::win::Key, std::ffi::OsString)>,
    files: std::collections::HashSet<crate::win::Key>,
}

/// Windows: the declined entries are kept from when this is made until it is dropped
/// ([`DECLINED`]).
#[cfg(windows)]
struct Pass;

#[cfg(windows)]
impl Pass {
    fn begin() -> Self {
        DECLINED.with(|declined| *declined.borrow_mut() = Some(Default::default()));
        Pass
    }
}

#[cfg(windows)]
impl Drop for Pass {
    fn drop(&mut self) {
        DECLINED.with(|declined| *declined.borrow_mut() = None);
    }
}

/// Windows: note that `name` in the folder `folder`, which was the file `file`, was left
/// ([`DECLINED`]).
#[cfg(windows)]
fn decline(folder: crate::win::Key, name: &OsStr, file: crate::win::Key) {
    DECLINED.with(|declined| {
        if let Some(set) = declined.borrow_mut().as_mut() {
            set.slots.insert((folder, name.to_os_string()));
            set.files.insert(file);
        }
    });
}

/// Windows: whether `name` in `folder`, or the file `file` under whatever name, was left earlier in
/// this call ([`DECLINED`]).
#[cfg(windows)]
fn declined(folder: crate::win::Key, name: &OsStr, file: crate::win::Key) -> bool {
    DECLINED.with(|declined| declined.borrow().as_ref().is_some_and(|set| set.files.contains(&file) || set.slots.contains(&(folder, name.to_os_string()))))
}

#[derive(Clone)]
struct Charge {
    rel: String,
    id: u64,
    bytes: u64,
    kind: ChargeKind,
    /// Windows: the identities of the folder and the file counted (S1208 SF review r8), which a
    /// removal checks first.
    #[cfg(windows)]
    keys: (crate::win::Key, crate::win::Key),
    /// Windows: the size and `ChangeTime` counted (S1208 SF review r11, r12: the change time moves
    /// with any rewrite, also one that puts the last-written time back), which a removal checks
    /// again through a hold that keeps writers out.
    #[cfg(windows)]
    stamp: (u64, i64),
}

/// Age, bytes, and entry count. Pending files and clocks count. Dot-prefixed
/// directories are walked, so a renamed history tree cannot hide snapshots.
/// The full walk runs on maintenance and list. A save updates the ledger only
/// when that total is already known.
#[cfg(not(windows))]
fn prune_notes(notes: &Dir, now: u64, policy: &Policy, history_root: &Path) -> Result<(), String> {
    prune_notes_except(notes, now, policy, history_root, &[])
}

/// Linux [`prune_notes`], with the pending bodies of the notes in `unsettled` (folders relative to
/// `notes`, with all beneath them, whose promotion did not finish in this pass; S1208 SF review
/// r41, r42) left out of the budget: neither counted nor evicted, so a body still beside a copy of
/// itself is never charged twice. Their snapshots, and the space of kept and damaged files, still
/// count as ever (review r42). The known total is then let go, for the next full walk to count
/// again.
#[cfg(not(windows))]
fn prune_notes_except(notes: &Dir, now: u64, policy: &Policy, history_root: &Path, unsettled: &[String]) -> Result<(), String> {
    let cutoff = now.saturating_sub(policy.retention_ms);
    expire_tree(notes, cutoff, policy.interval_ms)?;
    drop_obsolete_meta(notes)?;
    let mut charges = Vec::new();
    account_tree(notes, "", &mut charges, policy.interval_ms)?;
    let under = |rel: &str| unsettled.iter().any(|top| top.is_empty() || rel == top || rel.strip_prefix(top.as_str()).is_some_and(|rest| rest.starts_with('/')));
    charges.retain(|charge| !(charge.kind == ChargeKind::Pending && under(&charge.rel)));
    let (apart, mut charges): (Vec<_>, Vec<_>) = charges.into_iter().partition(|charge| charge.kind == ChargeKind::Leftover);
    report_apart(history_root, &apart, policy.max_total_bytes);
    charges.sort_by_key(|charge| charge.id);
    let mut total: u64 = charges.iter().map(|charge| charge.bytes.saturating_add(policy.entry_overhead)).sum();
    let mut count = charges.len();
    let mut drop = Vec::new();
    let mut index = 0;
    while index < charges.len() && (total > policy.max_total_bytes || count > policy.max_entries) {
        total = total.saturating_sub(charges[index].bytes.saturating_add(policy.entry_overhead));
        drop.push(charges[index].clone());
        count = count.saturating_sub(1);
        index += 1;
    }
    for charge in drop {
        let Some(dir) = walk_rel(notes, &charge.rel)? else { continue };
        match charge.kind {
            ChargeKind::Leftover => {}
            ChargeKind::Pending => clear_pending(&dir)?,
            ChargeKind::Snap => {
                let name = format!("{}.snap", charge.id);
                if dir.classify(OsStr::new(&name)).ok() == Some(Kind::File) {
                    dir.remove_file(OsStr::new(&name)).map_err(map_io)?;
                }
            }
        }
    }
    drop_obsolete_meta(notes)?;
    remove_empty(notes)?;
    if unsettled.is_empty() {
        remember_ledger(history_root, &charges[index..]);
    } else {
        forget_ledger(history_root);
    }
    Ok(())
}

/// Windows [`prune_notes`] (S1208 SF review r8, r9). The same budget, but each removal is checked
/// against what was counted: the folder walked to again must be the folder counted, and the
/// snapshot or pending body removed must be the file counted (by identity, read in the class the
/// listing gave, through the handle that removes it); anything else is left, and the remembered
/// total is then marked unknown, for the next full walk to count again. A snapshot a restore
/// relies on ([`Safeguard`]) is never removed for the budget, and a pending body another program
/// has open is left.
#[cfg(windows)]
fn prune_notes(notes: &Dir, now: u64, policy: &Policy, history_root: &Path) -> Result<(), String> {
    let cutoff = now.saturating_sub(policy.retention_ms);
    expire_tree(notes, cutoff, policy.interval_ms)?;
    drop_obsolete_meta(notes)?;
    let mut charges = Vec::new();
    let mut complete = true;
    account_tree(notes, "", &mut charges, &mut complete)?;
    let (apart, mut charges): (Vec<_>, Vec<_>) = charges.into_iter().partition(|charge| charge.kind == ChargeKind::Leftover);
    report_apart(history_root, &apart, policy.max_total_bytes);
    charges.sort_by_key(|charge| charge.id);
    let mut total: u64 = charges.iter().map(|charge| charge.bytes.saturating_add(policy.entry_overhead)).sum();
    let mut count = charges.len();
    // A known total is let go before anything is removed (S1208 SF review r10), so an error part
    // way leaves it unknown, never wrong; it is known again below only when the walk counted
    // everything and every removal it chose was made.
    if total > policy.max_total_bytes || count > policy.max_entries {
        forget_ledger(history_root);
    }
    #[cfg(test)]
    crate::fsutil::fire_step("prune-chosen", Path::new(""));
    let mut skipped = !complete;
    let mut kept = Vec::new();
    // Oldest first, each removal tried as it is chosen (S1208 SF review r12): one that is left
    // (protected, busy, changed since it was counted, or a pending body no header proves) stays
    // counted, and the next one is tried instead.
    for charge in charges {
        let over = total > policy.max_total_bytes || count > policy.max_entries;
        let protected = (charge.kind == ChargeKind::Snap && is_protected(charge.keys.0, charge.id)) || charge.kind == ChargeKind::Leftover;
        if over && !protected && remove_charge(notes, &charge)? {
            total = total.saturating_sub(charge.bytes.saturating_add(policy.entry_overhead));
            count = count.saturating_sub(1);
        } else {
            skipped |= over && !protected;
            // A pending version that could not be removed (busy, changed, or unreadable) never
            // makes pruning remove a snapshot in its place (S1208 SF review r19): it leaves the
            // total, as files kept apart do.
            if over && !protected && charge.kind == ChargeKind::Pending {
                total = total.saturating_sub(charge.bytes.saturating_add(policy.entry_overhead));
                count = count.saturating_sub(1);
            }
            kept.push(charge);
        }
    }
    drop_obsolete_meta(notes)?;
    remove_empty(notes)?;
    if skipped {
        forget_ledger(history_root);
    } else {
        remember_ledger(history_root, &kept);
    }
    Ok(())
}

/// Windows ([`prune_notes`]): remove what `charge` counted, held so that nothing can write to it,
/// and only while it is that: the folder and file counted (identities), the size and change time
/// counted, and for a pending body a whole header with the capture it was sorted by (S1208 SF
/// review r11, r12, r14). A removal that fails, or a file it leaves, is left for the rest of the
/// call too ([`decline`]; review r15). `false`: it was left.
#[cfg(windows)]
fn remove_charge(notes: &Dir, charge: &Charge) -> Result<bool, String> {
    let Some(dir) = walk_rel(notes, &charge.rel)? else {
        return Ok(false);
    };
    if ident(&dir.file).map_err(map_io)? != charge.keys.0 {
        return Ok(false);
    }
    let name = match charge.kind {
        ChargeKind::Pending => PENDING.to_string(),
        ChargeKind::Snap => format!("{}.snap", charge.id),
        ChargeKind::Leftover => return Ok(false),
    };
    if declined(charge.keys.0, OsStr::new(&name), charge.keys.1) {
        return Ok(false);
    }
    let left = || {
        decline(charge.keys.0, OsStr::new(&name), charge.keys.1);
        Ok(false)
    };
    let held = match crate::win::hold_file_at(&dir.file, OsStr::new(&name), None) {
        Ok(held) => held,
        // Gone, not a file, or another program has it open: left for a later pass.
        Err(err) if is_missing(&err) || busy(&err) || err.kind() == io::ErrorKind::InvalidInput => return left(),
        Err(err) => {
            let _ = left();
            return Err(map_io(err));
        }
    };
    let same = crate::win::has_key(&held, charge.keys.1).unwrap_or(false) && stamp_of(&held) == Some(charge.stamp);
    if !same {
        return left();
    }
    match charge.kind {
        ChargeKind::Pending => {
            // The same test as publication (S1208 SF review r18, [`usable`]): one that fails it
            // leaves the budget by moving whole to a damaged file, never by removal; one that
            // cannot be read is left.
            let found = match read_frame(&held) {
                Ok(found) => found,
                Err(_) => return left(),
            };
            let proven = match found.as_ref().and_then(usable) {
                Some(times) => times.at == charge.id,
                None => {
                    if let Err(err) = keep_whole(&dir, held, now_ms(), DAMAGED) {
                        let _ = left();
                        return Err(err);
                    }
                    return Ok(true);
                }
            };
            if !proven {
                return left();
            }
            // A failure leaves it for the rest of the call too (S1208 SF review r15).
            if let Err(err) = clear_pending_held(&dir, Some(held)) {
                let _ = left();
                return Err(err);
            }
        }
        ChargeKind::Snap => {
            if let Err(err) = crate::win::dispose(&held) {
                let _ = left();
                return Err(map_io(err));
            }
        }
        ChargeKind::Leftover => return Ok(false),
    }
    Ok(true)
}

/// Windows: the size and version mark of the open file `file` ([`Charge`]'s `stamp`); `None` when
/// either cannot be read or the drive gives no usable change times ([`crate::win::version_mark`];
/// S1208 SF review r13), which matches nothing, so nothing there is removed automatically.
#[cfg(windows)]
fn stamp_of(file: &File) -> Option<(u64, i64)> {
    Some((file.metadata().ok()?.len(), crate::win::version_mark(file).ok()?))
}

/// Byte and entry totals for one history root. Unknown totals are not scanned
/// on the save path; list and maintenance reconcile the tree and mark them known.
struct Ledger {
    bytes: u64,
    entries: usize,
    known: bool,
}

fn ledgers() -> &'static Mutex<HashMap<PathBuf, Ledger>> {
    static LEDGERS: OnceLock<Mutex<HashMap<PathBuf, Ledger>>> = OnceLock::new();
    LEDGERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn remember_ledger(root: &Path, charges: &[Charge]) {
    let bytes = charges.iter().fold(0u64, |sum, charge| sum.saturating_add(charge.bytes));
    ledgers().lock().unwrap_or_else(|e| e.into_inner()).insert(
        root.to_path_buf(),
        Ledger {
            bytes,
            entries: charges.len(),
            known: true,
        },
    );
}

fn forget_ledger(root: &Path) {
    if let Some(ledger) = ledgers().lock().unwrap_or_else(|e| e.into_inner()).get_mut(root) {
        ledger.known = false;
    }
}

fn reset_ledger(root: &Path) {
    ledgers().lock().unwrap_or_else(|e| e.into_inner()).insert(
        root.to_path_buf(),
        Ledger {
            bytes: 0,
            entries: 0,
            known: true,
        },
    );
}

/// `before` is the pending body being replaced or removed. `after` is the body
/// just written. A missing ledger, or one marked unknown, is left alone.
fn adjust_known(root: &Path, before: Option<u64>, after: Option<u64>) {
    let mut map = ledgers().lock().unwrap_or_else(|e| e.into_inner());
    let Some(ledger) = map.get_mut(root) else { return };
    if !ledger.known {
        return;
    }
    match (before, after) {
        (Some(old), Some(new)) => {
            ledger.bytes = ledger.bytes.saturating_sub(old).saturating_add(new);
        }
        (Some(old), None) => {
            ledger.bytes = ledger.bytes.saturating_sub(old);
            ledger.entries = ledger.entries.saturating_sub(1);
        }
        (None, Some(new)) => {
            ledger.bytes = ledger.bytes.saturating_add(new);
            ledger.entries = ledger.entries.saturating_add(1);
        }
        (None, None) => {}
    }
}

/// Length of a snapshot file. A stat failure marks the ledger unknown instead of
/// guessing that the file is absent.
#[cfg(not(windows))]
fn counted_len(root: &Path, dir: &Dir, name: &str) -> Option<u64> {
    match file_len(dir, OsStr::new(name)) {
        Ok(len) => len,
        Err(_) => {
            forget_ledger(root);
            None
        }
    }
}

#[cfg(not(windows))]
fn pending_captured(dir: &Dir, interval_ms: u64) -> Result<Option<u64>, String> {
    Ok(pending_dating(dir, interval_ms)?.map(|dating| dating.captured))
}

/// Linux: what dates `dir`'s pending body, from one read of the record that applies (S1208 SF
/// review r45), so no two answers about it can come from different reads.
#[cfg(not(windows))]
struct Dating {
    /// The capture: its record, or for an older body with only a due time, the due time less the
    /// interval (the due time itself when the interval is zero).
    captured: u64,
    /// Where the budget sorts the body: its capture record, or 0 when it has none, as on the
    /// round base, so an older body with only a due time goes first.
    sort_key: u64,
}

#[cfg(not(windows))]
fn pending_dating(dir: &Dir, interval_ms: u64) -> Result<Option<Dating>, String> {
    // Only a capture record that is absent falls back to the due time (S1208 SF review r21): one
    // that is there but cannot be read, or holds no number, is an error, so no other record can
    // date the body. Callers then leave it alone: expiry keeps it, the budget keeps it apart.
    if let Some(text) = read_file_opt(dir, "pending.at")? {
        let at = text.trim().parse::<u64>().map_err(|_| "a pending capture time holds no number".to_string())?;
        return Ok(Some(Dating { captured: at, sort_key: at }));
    }
    // Older pending files stored only the due time.
    let Some(due) = read_clock_file(dir, "pending.due")? else {
        return Ok(None);
    };
    Ok(Some(Dating { captured: due.saturating_sub(interval_ms), sort_key: 0 }))
}

/// Linux (S1208 SF review r15, r16): whether `label` is a file only a Windows build writes, which a
/// history copied over may carry: its pending body (`pending.frame`), a pending body it set aside
/// ([`old_body_owner`], also how a claim of this import is named), or a [`DAMAGED`] file. None is
/// swept as a temporary file or left behind by a merge; native Linux histories have none.
#[cfg(not(windows))]
fn windows_entry(label: &str) -> bool {
    label == "pending.frame" || label.ends_with(DAMAGED) || old_body_owner(label).is_some_and(|(stem, _)| is_old_body(stem))
}

/// Linux (S1208 SF review r16): each Windows pending body or set-aside one in `dir` taken in
/// ([`import_entry`]); in expiry, so `dir` is also where they go. One that fails is logged and left
/// as it is, for a later pass, and the walk goes on.
#[cfg(not(windows))]
fn import_windows(dir: &Dir) {
    let Ok(names) = dir.entries() else { return };
    for name in names {
        let label = name.to_string_lossy();
        if windows_entry(&label) && !label.ends_with(DAMAGED) && dir.classify(&name).ok() == Some(Kind::File) {
            if let Err(err) = import_entry(dir, &name, dir) {
                eprintln!("file recovery: a pending version copied from Windows stays at {label} ({err})");
            }
        }
    }
}

/// Linux (S1208 SF review r15, r16): the Windows file `name` of `dir` taken into `into`.
/// - It is claimed first: renamed, never over another file, to a set-aside name of this process,
///   so a file put at its name meanwhile stays for a later pass, and one this stops on stays under
///   a name the next pass takes in again.
/// - A framed one (`pending.frame` or set aside from it) that is [`usable`] gives its text, never
///   its header, to a snapshot under the capture, unless a snapshot numbered from the capture on
///   already holds exactly those bytes (so it lasts as long as the capture would). Published
///   without replacing any file and the folder flushed. The claim itself is then moved whole to a
///   [`KEPT`] file of `into`, never removed (S1208 SF review r19: no check can prove that the
///   snapshot and the claim stay as read until a removal).
/// - A raw one set aside by an earlier Windows build, when it is note text within the limit, is
///   itself moved to a snapshot numbered from now (S1208 SF review r17); when its file is already
///   one of `into`'s snapshots (a move that stopped after its link), to a [`KEPT`] file instead, so
///   nothing is published twice and nothing is removed (review r19).
/// - Anything else (a header that does not prove it, too large, not text) is moved whole, byte for
///   byte, to a [`DAMAGED`] file of `into`, as Windows keeps one; a damaged file merged from
///   another history is moved likewise, under its number or the next free one. A read that fails
///   is no reason: the claim then stays for the next pass (review r17).
#[cfg(not(windows))]
fn import_entry(dir: &Dir, name: &OsStr, into: &Dir) -> Result<(), String> {
    let label = name.to_string_lossy().into_owned();
    let now = now_ms();
    if let Some(id) = label.strip_suffix(DAMAGED) {
        return move_free(dir, name, into, id.parse::<u64>().unwrap_or(now), DAMAGED);
    }
    let framed = label == "pending.frame" || label.starts_with(".pending.frame.old");
    let tag = crate::fsutil::machine_tag().unwrap_or("linux");
    let kind = if framed { "frame" } else { "snap" };
    let mut n = now;
    let claim = loop {
        let claim = std::ffi::OsString::from(format!(".pending.{kind}.old-{n}.{}.{tag}.tmp", std::process::id()));
        match dir.rename_noreplace_to(name, dir, &claim) {
            Ok(()) => break claim,
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => n = n.saturating_add(1),
            Err(err) => return Err(map_io(err)),
        }
    };
    #[cfg(test)]
    crate::fsutil::fire_step("import-claimed", Path::new(&label));
    // A read that fails leaves the claim for a later pass (S1208 SF review r17); only a file that
    // is too large, or whose bytes are not a usable body, is damaged.
    let file = dir.open_file(&claim).map_err(map_io)?;
    if framed {
        let Some((times, content)) = read_frame(&file)?.and_then(|found| usable(&found).map(|times| (times, found.content))) else {
            drop(file);
            return move_free(dir, &claim, into, now, DAMAGED);
        };
        drop(file);
        if find_since(into, times.at, &content)?.is_none() {
            publish_snap(into, times.at, &content)?;
        }
        flush(into)?;
        #[cfg(test)]
        crate::fsutil::fire_step("import-published", Path::new(&label));
        return move_free(dir, &claim, into, times.at, KEPT);
    }
    // A raw one (S1208 SF review r17) has no capture time: its own file is moved, whole, to a
    // fresh snapshot numbered from now, never matched to an older one, so it lasts the whole
    // retention from when it was found and a retry finds nothing left to publish twice.
    let mine = ident(&file).map_err(map_io)?;
    let linked = file.metadata().map_err(|e| e.to_string())?.nlink() > 1
        && snap_ids(into)?.iter().any(|id| ident_at(into, OsStr::new(&format!("{id}.snap"))) == Some(mine));
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let text = len <= DEFAULT_MAX_NOTE_BYTES && std::str::from_utf8(&read_held_capped(&file, DEFAULT_MAX_NOTE_BYTES)?).is_ok();
    drop(file);
    let ext = if linked {
        KEPT
    } else if text {
        ".snap"
    } else {
        DAMAGED
    };
    move_free(dir, &claim, into, now, ext)
}

/// Linux (S1208 SF review r16, r18): a snapshot of `dir` numbered `at` or later that holds exactly
/// `content` (compared as bytes), its name and the file, open.
#[cfg(not(windows))]
fn find_since(dir: &Dir, at: u64, content: &[u8]) -> Result<Option<(std::ffi::OsString, File)>, String> {
    for id in snap_ids(dir)?.into_iter().rev().take_while(|id| *id >= at) {
        let name = std::ffi::OsString::from(format!("{id}.snap"));
        let Ok(file) = dir.open_file(&name) else { continue };
        if file.metadata().is_ok_and(|md| md.len() == content.len() as u64) && read_held_capped(&file, DEFAULT_MAX_NOTE_BYTES).ok().as_deref() == Some(content) {
            return Ok(Some((name, file)));
        }
    }
    Ok(None)
}

/// Linux (S1208 SF review r23, r37 to r39): whether a snapshot of `dir` numbered `at` or later holds
/// exactly `content`, once the newest snapshot is moved up to `at` (or the first
/// free number after it) when it holds `content` but is older. So a text main would not publish
/// again, because the newest snapshot holds it, is listed from its later capture without a second
/// copy that could push distinct history out of the budget. The move is a rename, never over
/// another file; a newest snapshot replaced in between moves as it is, and the answer is then
/// `false`. A snapshot that cannot be looked up, opened or read is an error, never taken for one
/// that holds other text (review r38, r39), before the move as well as after it, which checks the
/// very number it moved to ([`move_free_at`]): the caller then keeps what it holds, rather than
/// listing a second copy that could push distinct history out. Also answers whether the newest
/// snapshot held `content` before any move (review r40), from the same strict scan, so the caller
/// never judges that from a lookup that skipped or misread a snapshot.
#[cfg(not(windows))]
fn listed_from(dir: &Dir, at: u64, content: &[u8]) -> Result<(bool, bool), String> {
    let ids = snap_ids_strict(dir)?;
    let Some(&newest) = ids.last() else { return Ok((false, false)) };
    let newest_holds = snap_strict(dir, newest, content)? == Some(true);
    for &id in ids.iter().rev().take_while(|id| **id >= at) {
        if snap_strict(dir, id, content)? == Some(true) {
            return Ok((true, newest_holds));
        }
    }
    if !newest_holds {
        return Ok((false, false));
    }
    #[cfg(test)]
    crate::fsutil::fire_step("newest-moving", Path::new(""));
    let id = move_free_at(dir, OsStr::new(&format!("{newest}.snap")), dir, at, ".snap")?;
    #[cfg(test)]
    crate::fsutil::fire_step("newest-moved", Path::new(""));
    let found = match snap_strict(dir, id, content) {
        Ok(Some(holds)) => Ok(holds),
        Ok(None) => Err(format!("{} is gone just after a move", path_in(dir, &format!("{id}.snap")))),
        Err(err) => Err(err),
    };
    #[cfg(test)]
    crate::fsutil::fire_step("newest-checked", Path::new(""));
    found.map(|listed| (listed, true))
}

/// Linux (S1208 SF review r39): the ids of `dir`'s numbered snapshots, strictly: a name whose
/// lookup fails is an error, never skipped as [`snap_ids`] skips it.
#[cfg(not(windows))]
fn snap_ids_strict(dir: &Dir) -> Result<Vec<u64>, String> {
    let mut ids = Vec::new();
    for name in dir.entries().map_err(map_io)? {
        let Some(id) = name.to_string_lossy().strip_suffix(".snap").and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        if lookup(dir, &name)? == Some(Kind::File) {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    Ok(ids)
}

/// Linux (S1208 SF review r39): whether `{id}.snap` of `dir` holds exactly `content`; `None` when
/// there is no file there. A lookup, open or read that fails is an error, never a mismatch.
#[cfg(not(windows))]
fn snap_strict(dir: &Dir, id: u64, content: &[u8]) -> Result<Option<bool>, String> {
    let name = format!("{id}.snap");
    let failed = |err: io::Error| format!("{} could not be read ({})", path_in(dir, &name), map_io(err));
    if lookup(dir, OsStr::new(&name))? != Some(Kind::File) {
        return Ok(None);
    }
    #[cfg(test)]
    if fault_once(OsStr::new(&name), true) {
        return Err(failed(io::Error::other("a test fault")));
    }
    let file = match dir.open_file(OsStr::new(&name)) {
        Ok(file) => file,
        Err(err) if is_missing(&err) => return Ok(None),
        Err(err) => return Err(failed(err)),
    };
    if file.metadata().map_err(failed)?.len() != content.len() as u64 {
        return Ok(Some(false));
    }
    Ok(Some(read_held_capped(&file, DEFAULT_MAX_NOTE_BYTES)? == content))
}

/// Linux (S1208 SF review r16, r18): `content` as a snapshot of `dir` at the first free number
/// from `at`, staged and then renamed in without replacing any file there; its name and the file,
/// open.
#[cfg(not(windows))]
fn publish_snap(dir: &Dir, at: u64, content: &[u8]) -> Result<(std::ffi::OsString, File), String> {
    let tmp = std::ffi::OsString::from(format!(".import.{}.tmp", std::process::id()));
    let _ = dir.remove_file(&tmp);
    let mut file = dir.create_new(&tmp).map_err(map_io)?;
    let staged = file.write_all(content).and_then(|()| file.sync_all());
    drop(file);
    if let Err(err) = staged {
        let _ = dir.remove_file(&tmp);
        return Err(err.to_string());
    }
    let held = dir.open_file(&tmp).map_err(map_io)?;
    let mut id = at;
    loop {
        let name = std::ffi::OsString::from(format!("{id}.snap"));
        match dir.rename_noreplace(&tmp, &name) {
            Ok(()) => return Ok((name, held)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists && id < u64::MAX => id += 1,
            Err(err) => {
                let _ = dir.remove_file(&tmp);
                return Err(map_io(err));
            }
        }
    }
}

/// Linux (S1208 SF review r24): `dir` flushed after a move to `path` that is already made. A
/// failure is logged with where the file now is; it is not the move's failure.
#[cfg(not(windows))]
fn flush_after(dir: &Dir, path: &str) {
    if let Err(err) = flush(dir) {
        eprintln!("file recovery: {path} is in place, but its folder could not be flushed ({err})");
    }
}

/// Linux (S1208 SF review r16, r18, r19, r24): the file `name` of `dir` moved to the first free
/// `{id}{ext}` from `from` in `to`, never over another file, and then both folders flushed; a
/// flush that fails is logged, not returned ([`flush_after`]). A taken number that is already this
/// very file (an earlier move stopped after its link) is not given it a second time: `name` then
/// goes to a [`KEPT`] file of `to`, never removed.
#[cfg(not(windows))]
fn move_free(dir: &Dir, name: &OsStr, to: &Dir, from: u64, ext: &str) -> Result<(), String> {
    move_free_at(dir, name, to, from, ext).map(drop)
}

/// Linux (S1208 SF review r39): [`move_free`], answering the number now holding the file: the
/// `{id}{ext}` it went to, or, when it was already at a taken `{id}{ext}` (and went on to a kept
/// file), that number.
#[cfg(not(windows))]
fn move_free_at(dir: &Dir, name: &OsStr, to: &Dir, from: u64, ext: &str) -> Result<u64, String> {
    let mut id = from;
    loop {
        let target = format!("{id}{ext}");
        match dir.rename_noreplace_to(name, to, OsStr::new(&target)) {
            Ok(()) => {
                let path = path_in(to, &target);
                if ext == DAMAGED {
                    damaged_logged(&path);
                } else if ext == KEPT {
                    kept_logged(&path);
                }
                flush_after(to, &path);
                flush_after(dir, &path);
                return Ok(id);
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists && id < u64::MAX => {
                let here = ident_at(dir, name);
                if ext != KEPT && here.is_some() && ident_at(to, OsStr::new(&target)) == here {
                    move_free(dir, name, to, id, KEPT)?;
                    return Ok(id);
                }
                id += 1;
            }
            Err(err) => return Err(map_io(err)),
        }
    }
}

#[cfg(not(windows))]
fn expire_tree(dir: &Dir, cutoff: u64, interval_ms: u64) -> Result<(), String> {
    import_windows(dir);
    let names = dir.entries().map_err(map_io)?;
    // A body whose times cannot be read is not expired (S1208 SF review r20): promotion keeps it
    // whole (review r22). Nor is one a merge may have left beside its times (review r38): it is
    // kept whole first, or, while it cannot be, left undated.
    let settled = match recover_merge(dir) {
        Ok(()) => mark_state(dir) == Ok(false),
        Err(err) => {
            eprintln!("file recovery: {err}");
            false
        }
    };
    if settled && dir.classify(OsStr::new("pending.snap")).ok() == Some(Kind::File) {
        if pending_captured(dir, interval_ms).ok().flatten().is_some_and(|at| at < cutoff) {
            clear_pending(dir)?;
        }
    }
    for name in names {
        let label = name.to_string_lossy();
        if skip_walk(&label) {
            continue;
        }
        match dir.classify(&name) {
            Err(err) if is_missing(&err) => continue,
            Err(err) => return Err(map_io(err)),
            Ok(Kind::Dir) => {
                let child = dir.open_dir_child(&name).map_err(map_io)?;
                expire_tree(&child, cutoff, interval_ms)?;
            }
            Ok(Kind::File) => {
                if let Some(id) = label.strip_suffix(".snap").and_then(|text| text.parse::<u64>().ok()) {
                    if id < cutoff {
                        dir.remove_file(&name).map_err(map_io)?;
                    }
                }
            }
            Ok(Kind::Symlink) | Ok(Kind::Other) => {}
        }
    }
    Ok(())
}

/// Windows [`expire_tree`] (S1208 SF review r8, r11): entries as listed with their identities; a
/// folder walked into must be the folder listed (one put at its name since is skipped), a
/// snapshot past the retention is removed only while it is the file listed, and a pending body
/// only while it is the body listed and its header proves it past the retention. This PC's
/// leftovers of stopped Grove processes are dealt with on the way ([`sweep_found`]).
#[cfg(windows)]
fn expire_tree(dir: &Dir, cutoff: u64, interval_ms: u64) -> Result<(), String> {
    sweep_found(dir, None);
    let listing = crate::win::list_ids_at(&dir.file).map_err(map_io)?;
    let folder = ident(&dir.file).map_err(map_io)?;
    if let Err(err) = expire_pending(dir, &listing, folder, cutoff) {
        eprintln!("file recovery: a pending version was left as it is ({err})");
    }
    for listed in listing {
        let label = listed.name.to_string_lossy();
        if skip_walk(&label) {
            continue;
        }
        match listed.kind() {
            // A folder that fails is logged and left (S1208 SF review r13); the rest go on.
            crate::win::ChildKind::Folder => match dir.open_listed_child(&listed) {
                Ok(Some(child)) => {
                    if let Err(err) = expire_tree(&child, cutoff, interval_ms) {
                        eprintln!("file recovery: a folder was left as it is ({err})");
                    }
                }
                Ok(None) => {}
                Err(err) => eprintln!("file recovery: a folder was left as it is ({err})"),
            },
            crate::win::ChildKind::File => {
                if let Some(id) = label.strip_suffix(".snap").and_then(|text| text.parse::<u64>().ok()) {
                    if id < cutoff && !is_protected(folder, id) && !declined(folder, &listed.name, listed.key()) {
                        // Held so that nothing can write to it, and removed only while it is the
                        // file listed with the change time listed (its version mark; S1208 SF review
                        // r12, r13). That catches a rewrite in a later tick of the drive's clock, not
                        // one within the same tick.
                        #[cfg(test)]
                        crate::fsutil::fire_step("expiry-snap-listed", Path::new(&listed.name));
                        // Whatever stops it (changed, gone, busy) leaves it for the rest of this call
                        // under any name, by its identity too ([`decline`]; review r14).
                        // A failure of any kind, the removal's own included, leaves it too, before
                        // the error goes up (review r15).
                        let removed = match crate::win::hold_file_at(&dir.file, &listed.name, Some(&listed)) {
                            Ok(held) if crate::win::version_mark(&held).ok() == Some(listed.change()) => crate::win::dispose(&held).map(|()| true),
                            Ok(_) => Ok(false),
                            Err(err) if err.kind() == io::ErrorKind::Other || is_missing(&err) || busy(&err) || err.kind() == io::ErrorKind::InvalidInput => Ok(false),
                            Err(err) => Err(err),
                        };
                        match removed {
                            Ok(true) => {}
                            Ok(false) => decline(folder, &listed.name, listed.key()),
                            Err(err) => {
                                decline(folder, &listed.name, listed.key());
                                return Err(map_io(err));
                            }
                        }
                    }
                }
            }
            crate::win::ChildKind::Link => {}
        }
    }
    Ok(())
}

/// Windows [`expire_tree`]: the pending body of `dir`, as `listing` saw it, removed only when its
/// own header proves it past the retention (S1208 SF review r9, r11, r14). Its age is read first
/// through an open that shares everything (a fresh body another program has open is never held
/// here); an expired one is then held only while it is the body the listing saw, and read whole
/// through that hold, and removed only when its header still proves it. One left is left for the
/// rest of this call ([`decline`]).
#[cfg(windows)]
fn expire_pending(dir: &Dir, listing: &[crate::win::Listed], folder: crate::win::Key, cutoff: u64) -> Result<(), String> {
    let Some(listed) = listing.iter().find(|listed| listed.name == PENDING && matches!(listed.kind(), crate::win::ChildKind::File)) else {
        return Ok(());
    };
    if declined(folder, &listed.name, listed.key()) || !peek_times(dir, listed).is_some_and(|times| times.at < cutoff) {
        return Ok(());
    }
    #[cfg(test)]
    crate::fsutil::fire_step("expiry-aged", Path::new(""));
    // Removed only on a drive with usable change times (S1208 SF review r15: elsewhere nothing is
    // removed automatically), and a failure of any kind leaves it for the rest of the call.
    let removed = match crate::win::hold_file_at(&dir.file, &listed.name, Some(listed)) {
        Ok(body) => {
            #[cfg(test)]
            crate::fsutil::fire_step("expiry-held", Path::new(""));
            // The same test as publication (S1208 SF review r18, [`usable`]): one that fails it is
            // moved whole to a damaged file, never removed; one that cannot be read is left.
            match read_frame(&body) {
                Ok(found) => match found.as_ref().and_then(usable) {
                    Some(times) if times.at < cutoff && crate::win::version_mark(&body).is_ok() => clear_pending_held(dir, Some(body)).map(|()| true),
                    Some(_) => Ok(false),
                    None => keep_whole(dir, body, now_ms(), DAMAGED).map(|()| true),
                },
                Err(_) => Ok(false),
            }
        }
        Err(err) if err.kind() == io::ErrorKind::Other || is_missing(&err) || busy(&err) || err.kind() == io::ErrorKind::InvalidInput => Ok(false),
        Err(err) => Err(map_io(err)),
    };
    match removed {
        Ok(true) => Ok(()),
        Ok(false) => {
            decline(folder, &listed.name, listed.key());
            Ok(())
        }
        Err(err) => {
            decline(folder, &listed.name, listed.key());
            Err(err)
        }
    }
}

/// Windows [`account_tree`] (S1208 SF review r8): each charge carries the identities of its folder
/// and its file as listed, for [`prune_notes`] to check before it removes anything. An entry
/// listed but no longer there as listed when counted (a folder or file replaced since) clears
/// `complete` (review r10), so the total is not remembered as known.
#[cfg(windows)]
fn account_tree(dir: &Dir, rel: &str, out: &mut Vec<Charge>, complete: &mut bool) -> Result<(), String> {
    let folder = ident(&dir.file).map_err(map_io)?;
    let mut pending: Option<(std::fs::Metadata, crate::win::Key, i64)> = None;
    let mut pending_id: Option<u64> = None;
    // A size that cannot be read (S1208 SF review r20) is logged and left uncounted, never a reason
    // to stop: the walk is then incomplete, and the next one counts it again.
    let meta = |listed: &crate::win::Listed| match crate::win::listed_meta(&dir.file, listed) {
        Ok(md) => md,
        Err(err) => {
            eprintln!("file recovery: the size of {} could not be read ({err})", path_in(dir, &listed.name.to_string_lossy()));
            None
        }
    };
    for listed in crate::win::list_ids_at(&dir.file).map_err(map_io)? {
        let label = listed.name.to_string_lossy().into_owned();
        if skip_walk(&label) {
            continue;
        }
        match listed.kind() {
            crate::win::ChildKind::Link => {}
            crate::win::ChildKind::Folder => {
                match dir.open_listed_child(&listed)? {
                    Some(child) => {
                        let child_rel = if rel.is_empty() { label } else { format!("{rel}/{label}") };
                        account_tree(&child, &child_rel, out, complete)?;
                    }
                    None => *complete = false,
                }
            }
            crate::win::ChildKind::File if old_body_owner(&label).is_some() => {
                // A pending body set aside and not yet taken back (S1208 SF review r13): counted,
                // never removed for the budget.
                match meta(&listed) {
                    Some(md) => out.push(Charge { rel: rel.to_string(), id: u64::MAX, bytes: md.len(), kind: ChargeKind::Leftover, keys: (folder, listed.key()), stamp: (md.len(), listed.change()) }),
                    None => *complete = false,
                }
            }
            crate::win::ChildKind::File if !rel.is_empty() => {
                // Sizes are read through an open checked to be the entry listed (S1208 SF review r9).
                if let Some(id) = label.strip_suffix(".snap").and_then(|text| text.parse::<u64>().ok()) {
                    match meta(&listed) {
                        Some(md) => out.push(Charge { rel: rel.to_string(), id, bytes: md.len(), kind: ChargeKind::Snap, keys: (folder, listed.key()), stamp: (md.len(), listed.change()) }),
                        None => *complete = false,
                    }
                } else if label == "pending.snap" || label.ends_with(DAMAGED) || label.ends_with(KEPT) {
                    // An earlier build's raw body the sweep could not move yet (S1208 SF review r15),
                    // or a damaged file (r16): counted, never removed for the budget.
                    match meta(&listed) {
                        Some(md) => out.push(Charge { rel: rel.to_string(), id: u64::MAX, bytes: md.len(), kind: ChargeKind::Leftover, keys: (folder, listed.key()), stamp: (md.len(), listed.change()) }),
                        None => *complete = false,
                    }
                } else if label == PENDING {
                    pending = meta(&listed).map(|md| (md, listed.key(), listed.change()));
                    *complete &= pending.is_some();
                    // Sorted by the capture its header gives; the removal checks that the header,
                    // read whole, proves it (S1208 SF review r11, r14).
                    pending_id = peek_times(dir, &listed).map(|times| times.at);
                }
            }
            crate::win::ChildKind::File => {}
        }
    }
    if let Some((md, key, change)) = pending {
        // A body no header proves, or larger than any body File recovery writes, is kept apart
        // (S1208 SF review r18): it is never removed for the budget, so it must not push snapshots
        // out in its place; promotion moves it whole to a damaged file.
        let apart = pending_id.is_none() || md.len() > DEFAULT_MAX_NOTE_BYTES + HEADER_MAX;
        out.push(Charge {
            rel: rel.to_string(),
            id: if apart { u64::MAX } else { pending_id.unwrap_or(u64::MAX) },
            bytes: md.len(),
            kind: if apart { ChargeKind::Leftover } else { ChargeKind::Pending },
            keys: (folder, key),
            stamp: (md.len(), change),
        });
    }
    Ok(())
}

/// `interval_ms` is the policy's, with which promotion infers the capture of a body that has only
/// a due time (S1208 SF review r44), so [`represented`] asks what promotion will.
#[cfg(not(windows))]
fn account_tree(dir: &Dir, rel: &str, out: &mut Vec<Charge>, interval_ms: u64) -> Result<(), String> {
    let names = dir.entries().map_err(map_io)?;
    let mut pending_bytes: Option<u64> = None;
    // This folder's own snapshots, as (id, bytes), for [`represented`] (review r44).
    let mut own: Vec<(u64, u64)> = Vec::new();
    for name in names {
        let label = name.to_string_lossy();
        if skip_walk(&label) {
            continue;
        }
        match dir.classify(&name).map_err(map_io)? {
            Kind::Symlink | Kind::Other => {}
            Kind::Dir => {
                let child = dir.open_dir_child(&name).map_err(map_io)?;
                let child_rel = if rel.is_empty() { label.into_owned() } else { format!("{rel}/{label}") };
                account_tree(&child, &child_rel, out, interval_ms)?;
            }
            Kind::File if !rel.is_empty() => {
                if let Some(id) = label.strip_suffix(".snap").and_then(|text| text.parse::<u64>().ok()) {
                    if let Some(bytes) = file_len(dir, &name)? {
                        own.push((id, bytes));
                        out.push(Charge { rel: rel.to_string(), id, bytes, kind: ChargeKind::Snap });
                    }
                } else if label == "pending.snap" {
                    pending_bytes = file_len(dir, &name)?;
                } else if windows_entry(&label) || label.ends_with(KEPT) {
                    // Kept apart, never removed (S1208 SF review r17, r19): its space is reported,
                    // read without opening it, so one Grove may not read stops nothing.
                    if let Some(bytes) = entry_len(dir, &name) {
                        out.push(Charge { rel: rel.to_string(), id: u64::MAX, bytes, kind: ChargeKind::Leftover });
                    }
                }
            }
            Kind::File => {}
        }
    }
    if let Some(bytes) = pending_bytes {
        // A body with no capture time that can be read is kept apart from the budget until
        // promotion keeps it whole (S1208 SF review r20 to r22): nothing dates it, so nothing may
        // evict it.
        // Review r45: its sort key and its capture come from one read ([`pending_dating`]); a
        // read that fails leaves it apart. A body with only a due time sorts first (key 0), as
        // on the round base.
        #[cfg(test)]
        crate::fsutil::fire_step("pending-accounted", Path::new(""));
        let (dating, kind) = match pending_dating(dir, interval_ms).ok().flatten() {
            Some(dating) if mark_state(dir) == Ok(false) => (Some(dating), ChargeKind::Pending),
            _ => (None, ChargeKind::Leftover),
        };
        // A dated body a snapshot already stands for takes no place of its own (review r43),
        // judged from the capture promotion infers (review r44).
        match dating {
            Some(dating) if represented(dir, dating.captured, bytes, &own) => {}
            Some(dating) => out.push(Charge { rel: rel.to_string(), id: dating.sort_key, bytes, kind }),
            None => out.push(Charge { rel: rel.to_string(), id: u64::MAX, bytes, kind }),
        }
    }
    Ok(())
}

/// Linux (S1208 SF review r43, r44): whether `dir`'s dated pending body (captured `at`, as promotion
/// infers it, `bytes` long) is already held by one of `dir`'s own snapshots (`own`, as (id, bytes))
/// that its promotion would let stand for it ([`listed_from`]): one numbered from the capture on,
/// or the newest. Promotion then adds no
/// entry, so the budget never charges that text twice, in whatever call it runs (a pass with
/// recording off, which promotes nothing, or a restore's preserve), and never evicts other history
/// for it. When the body or a snapshot of the same size cannot be read, the body is not charged
/// either: the budget then errs toward keeping history, and the next walk counts again.
#[cfg(not(windows))]
fn represented(dir: &Dir, at: u64, bytes: u64, own: &[(u64, u64)]) -> bool {
    let newest = own.iter().map(|(id, _)| *id).max();
    let mut body: Option<String> = None;
    for &(id, _) in own.iter().filter(|(id, len)| *len == bytes && (*id >= at || Some(*id) == newest)) {
        let text = match &body {
            Some(text) => text,
            None => match read_file_opt(dir, "pending.snap") {
                Ok(Some(text)) => body.insert(text),
                Ok(None) => return false,
                Err(_) => return true,
            },
        };
        match snap_strict(dir, id, text.as_bytes()) {
            Ok(Some(true)) | Err(_) => return true,
            Ok(_) => {}
        }
    }
    false
}

/// A note directory with no snapshot and no pending body does not keep a clock.
fn drop_obsolete_meta(dir: &Dir) -> Result<(), String> {
    let names = dir.entries().map_err(map_io)?;
    let mut snaps = false;
    let mut pending = false;
    let mut children = Vec::new();
    for name in &names {
        let label = name.to_string_lossy();
        if skip_walk(&label) {
            continue;
        }
        match dir.classify(name).map_err(map_io)? {
            Kind::Dir => children.push(name.clone()),
            Kind::File if label == "pending.snap" || label == CLAIM || (cfg!(windows) && label == "pending.frame") => pending = true,
            Kind::File if label.strip_suffix(".snap").is_some_and(|id| id.parse::<u64>().is_ok()) => snaps = true,
            _ => {}
        }
    }
    #[cfg(not(windows))]
    let meta = ["clock", "pending.due", "pending.at"].as_slice();
    #[cfg(windows)]
    let meta = ["clock", "pending.of", "pending.due", "pending.at"].as_slice();
    if !snaps && !pending {
        for name in meta.iter().copied() {
            if dir.classify(OsStr::new(name)).ok() == Some(Kind::File) {
                // Windows (S1208 SF review r14): one another program has open is logged and left,
                // and the rest of the walk goes on.
                #[cfg(windows)]
                if let Err(err) = dir.remove_file(OsStr::new(name)) {
                    eprintln!("file recovery: an old record {name} stays ({})", map_io(err));
                }
                #[cfg(not(windows))]
                dir.remove_file(OsStr::new(name)).map_err(map_io)?;
            }
        }
    }
    for name in children {
        #[cfg(windows)]
        match dir.open_dir_child(&name).map_err(map_io).and_then(|child| drop_obsolete_meta(&child)) {
            Ok(()) => {}
            Err(err) => eprintln!("file recovery: a folder's old records stay ({err})"),
        }
        #[cfg(not(windows))]
        {
            let child = dir.open_dir_child(&name).map_err(map_io)?;
            drop_obsolete_meta(&child)?;
        }
    }
    Ok(())
}

fn skip_walk(label: &str) -> bool {
    label == "." || label == ".."
}

/// Descend `rel`, including a component that starts with `.`. `.` and `..` are refused.
fn walk_rel(notes: &Dir, rel: &str) -> Result<Option<Dir>, String> {
    if rel.is_empty() {
        return Ok(Some(notes.try_clone().map_err(map_io)?));
    }
    let mut dir = notes.try_clone().map_err(map_io)?;
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return Err(format!("invalid snapshot path: {rel}"));
        }
        match dir.open_dir_child(OsStr::new(part)) {
            Ok(child) => dir = child,
            Err(err) if is_missing(&err) || is_not_dir(&err) => return Ok(None),
            Err(err) => return Err(map_io(err)),
        }
    }
    Ok(Some(dir))
}

fn confine(store: &Store) -> Result<(), String> {
    if !store.history_root.is_absolute()
        || store
            .history_root
            .components()
            .any(|c| matches!(c, Component::ParentDir | Component::CurDir))
    {
        return Err("file recovery path escapes".into());
    }
    if store.history_root == store.vault_root || store.history_root.starts_with(&store.vault_root) {
        return Err("file recovery refused to write inside the vault".into());
    }
    Ok(())
}

fn open_existing(path: &Path) -> Result<Option<Dir>, String> {
    match open_chain(path, false) {
        Ok(dir) => Ok(Some(dir)),
        Err(err) if is_absent_msg(&err) => Ok(None),
        Err(err) => Err(err),
    }
}

fn open_creating(path: &Path) -> Result<Dir, String> {
    open_chain(path, true)
}

fn open_chain(path: &Path, create: bool) -> Result<Dir, String> {
    if !path.is_absolute() {
        return Err("file recovery path escapes".into());
    }
    #[cfg(unix)]
    let mut dir = Dir::root()?;
    #[cfg(windows)]
    let mut dir = Dir::anchor(path)?;
    for component in path.components() {
        match component {
            Component::RootDir => {}
            // Windows: the drive or share, already opened by `Dir::anchor`.
            #[cfg(windows)]
            Component::Prefix(_) => {}
            Component::Normal(name) => dir = step(&dir, name, create)?,
            _ => return Err("file recovery path escapes".into()),
        }
    }
    Ok(dir)
}

fn step(parent: &Dir, name: &OsStr, create: bool) -> Result<Dir, String> {
    match parent.open_dir_child(name) {
        Ok(child) => Ok(child),
        // A symlink opened with O_DIRECTORY|O_NOFOLLOW is ENOTDIR here, and ELOOP
        // on other kernels. A real file is ENOTDIR too. Either way, do not descend.
        Err(err) if is_not_dir(&err) => Err("file recovery refused to follow a symlink".into()),
        Err(err) if is_missing(&err) && create => {
            parent.mkdir(name).map_err(map_io)?;
            match parent.open_dir_child(name) {
                Ok(child) => Ok(child),
                Err(err) if is_not_dir(&err) => Err("file recovery refused to follow a symlink".into()),
                Err(err) => Err(map_io(err)),
            }
        }
        Err(err) => Err(map_io(err)),
    }
}

fn open_notes(root: &Dir, create: bool) -> Result<Option<Dir>, String> {
    match step(root, OsStr::new("notes"), create) {
        Ok(dir) => Ok(Some(dir)),
        Err(err) if !create && is_absent_msg(&err) => Ok(None),
        Err(err) => Err(err),
    }
}

fn open_rel(notes: &Dir, rel: &str, create: bool) -> Result<Option<Dir>, String> {
    if !safe_rel(rel) {
        return Err(format!("invalid snapshot path: {rel}"));
    }
    let mut dir = notes.try_clone().map_err(map_io)?;
    for part in rel.split('/') {
        match step(&dir, OsStr::new(part), create) {
            Ok(child) => dir = child,
            Err(err) if !create && is_absent_msg(&err) => return Ok(None),
            Err(err) => return Err(err),
        }
    }
    Ok(Some(dir))
}

#[cfg(not(windows))]
fn parent_rel(notes: &Dir, rel: &str) -> Result<Dir, String> {
    match rel.rsplit_once('/') {
        Some((parent, _)) => open_rel(notes, parent, false)?.ok_or_else(|| "snapshot path is not a directory".into()),
        None => notes.try_clone().map_err(map_io),
    }
}

fn parent_rel_create(notes: &Dir, rel: &str) -> Result<Dir, String> {
    match rel.rsplit_once('/') {
        Some((parent, _)) => {
            open_rel(notes, parent, true)?.ok_or_else(|| "snapshot path is not a directory".into())
        }
        None => notes.try_clone().map_err(map_io),
    }
}

fn safe_rel(rel: &str) -> bool {
    !rel.is_empty()
        && rel.len() <= 1024
        && !rel.starts_with('/')
        && !rel.contains('\\')
        && !rel.contains('\0')
        && rel
            .split('/')
            .all(|part| !part.is_empty() && part != "." && part != ".." && !part.starts_with('.'))
}

/// A vault path that may contain a hidden component. New snapshots still use
/// [`eligible`], which refuses those. A rename keeps the history under an
/// encoded name so it stays listed and inside the cap.
fn readable_rel(rel: &str) -> bool {
    !rel.is_empty()
        && rel.len() <= 1024
        && !rel.starts_with('/')
        && !rel.contains('\\')
        && !rel.contains('\0')
        && rel.split('/').all(|part| !part.is_empty() && part != "." && part != "..")
}

fn encode_part(part: &str) -> String {
    if let Some(rest) = part.strip_prefix('~') {
        format!("~~{rest}")
    } else if let Some(rest) = part.strip_prefix('.') {
        format!("~.{rest}")
    } else {
        part.to_string()
    }
}

fn decode_part(part: &str) -> String {
    if let Some(rest) = part.strip_prefix("~~") {
        format!("~{rest}")
    } else if let Some(rest) = part.strip_prefix("~.") {
        format!(".{rest}")
    } else {
        part.to_string()
    }
}

fn encode_rel(rel: &str) -> String {
    rel.split('/').map(encode_part).collect::<Vec<_>>().join("/")
}

fn decode_rel_part(label: &str) -> String {
    decode_part(label)
}

#[cfg(not(windows))]
fn collect(dir: &Dir, rel: &str, out: &mut Vec<(String, u64, u64)>) -> Result<(), String> {
    for name in dir.entries().map_err(map_io)? {
        let label = name.to_string_lossy();
        if label.starts_with('.') {
            continue;
        }
        let shown = decode_rel_part(&label);
        match dir.classify(&name).map_err(map_io)? {
            Kind::Symlink | Kind::Other => continue,
            Kind::Dir => {
                let child = dir.open_dir_child(&name).map_err(map_io)?;
                let child_rel = if rel.is_empty() {
                    shown
                } else {
                    format!("{rel}/{shown}")
                };
                collect(&child, &child_rel, out)?;
            }
            Kind::File if !rel.is_empty() => {
                if let Some(id) = label.strip_suffix(".snap").and_then(|s| s.parse::<u64>().ok()) {
                    if let Some(size) = file_len(dir, &name)? {
                        out.push((rel.to_string(), id, size));
                    }
                }
            }
            Kind::File => {}
        }
    }
    Ok(())
}

fn snap_ids(dir: &Dir) -> Result<Vec<u64>, String> {
    let mut ids = Vec::new();
    for name in dir.entries().map_err(map_io)? {
        let label = name.to_string_lossy();
        let Some(id) = label.strip_suffix(".snap").and_then(|s| s.parse::<u64>().ok()) else {
            continue;
        };
        if dir.classify(&name).ok() == Some(Kind::File) {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    Ok(ids)
}

fn newest_text(dir: &Dir) -> Result<Option<String>, String> {
    let ids = snap_ids(dir)?;
    let Some(id) = ids.last() else {
        return Ok(None);
    };
    read_file_opt(dir, &format!("{id}.snap"))
}

/// Windows ([`preserve_guarded`]; S1208 SF review r8, r9): the newest snapshot, its id, held
/// ([`crate::win::hold_file_at`]) and read through the hold, unless it is older than `cutoff`
/// (pruning would remove it), there is none, or another program has it open so that it cannot be
/// held (the caller then writes a snapshot of its own).
#[cfg(windows)]
fn newest_held(dir: &Dir, cutoff: u64) -> Result<Option<(u64, File, Vec<u8>)>, String> {
    let ids = snap_ids(dir)?;
    let Some(&id) = ids.last() else {
        return Ok(None);
    };
    if id < cutoff {
        return Ok(None);
    }
    match crate::win::hold_file_at(&dir.file, OsStr::new(&format!("{id}.snap")), None) {
        Ok(file) => {
            let bytes = read_held_bytes(&file)?;
            Ok(Some((id, file, bytes)))
        }
        Err(err) if is_missing(&err) || busy(&err) => Ok(None),
        Err(err) => Err(map_io(err)),
    }
}

/// Windows: the text of the open file `file`, through that handle, as [`read_file_opt`] reads a
/// snapshot (S1208 SF review r8).
#[cfg(windows)]
fn read_held(file: &File) -> Result<String, String> {
    read_held_bytes(file).map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
}

/// Windows: the bytes of the open file `file`, from its start, through that handle (S1208 SF
/// review r11: compared and copied as they are).
#[cfg(windows)]
fn read_held_bytes(file: &File) -> Result<Vec<u8>, String> {
    read_held_capped(file, DEFAULT_MAX_NOTE_BYTES)
}

/// [`read_held_bytes`], at most `cap` bytes (a pending body may take a header more,
/// [`HEADER_MAX`]); Linux reads a Windows pending body with it (S1208 SF review r16).
fn read_held_capped(file: &File, cap: u64) -> Result<Vec<u8>, String> {
    let mut reader = file;
    io::Seek::seek(&mut reader, io::SeekFrom::Start(0)).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    io::Read::take(reader, cap.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > cap {
        return Err("snapshot is too large".into());
    }
    Ok(bytes)
}

#[cfg(not(windows))]
fn write_text_snap(dir: &Dir, now: u64, text: &str) -> Result<u64, String> {
    let mut id = now;
    loop {
        let name = format!("{id}.snap");
        match dir.classify(OsStr::new(&name)) {
            Err(err) if is_missing(&err) => {
                write_bytes(dir, &name, text.as_bytes())?;
                return Ok(id);
            }
            Ok(Kind::File) => {
                let next = id.saturating_add(1);
                if next == id {
                    return Err("snapshot id overflow".into());
                }
                id = next;
            }
            Ok(Kind::Symlink) => return Err("snapshot path is a symlink".into()),
            Ok(_) => return Err("snapshot path is not a file".into()),
            Err(err) => return Err(map_io(err)),
        }
    }
}

/// Windows (S1208 SF review r7): the text is staged once, in a temp held from its creation
/// ([`stage_bytes`]), and published through that handle under the first free id from `now`, never
/// over a snapshot: an id taken after it was checked moves on to the next. A failure removes the
/// temp through its handle.
#[cfg(windows)]
fn write_text_snap(dir: &Dir, now: u64, text: &str) -> Result<u64, String> {
    write_text_snap_held(dir, now, text).map(|(id, _)| id)
}

/// Windows [`write_text_snap`], which also returns the snapshot's handle, still held: while it is
/// open no other program can write to it, move it or delete it (S1208 SF review r8).
#[cfg(windows)]
fn write_text_snap_held(dir: &Dir, now: u64, text: &str) -> Result<(u64, File), String> {
    write_snap_held(dir, now, text.as_bytes())
}

/// Windows [`write_text_snap_held`] for bytes as they are.
#[cfg(windows)]
fn write_snap_held(dir: &Dir, now: u64, bytes: &[u8]) -> Result<(u64, File), String> {
    let staged = stage_bytes(dir, &format!("{now}.snap"), bytes)?;
    let fail = |err: String| -> Result<(u64, File), String> {
        let _ = crate::win::dispose(&staged);
        Err(err)
    };
    let mut id = now;
    loop {
        let name = format!("{id}.snap");
        match dir.classify(OsStr::new(&name)) {
            Err(err) if is_missing(&err) => match dir.publish(&staged, OsStr::new(&name), false) {
                Ok(()) => return Ok((id, staged)),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {}
                Err(err) => return fail(map_io(err)),
            },
            Ok(Kind::File) => {}
            Ok(Kind::Symlink) => return fail("snapshot path is a symlink".into()),
            Ok(_) => return fail("snapshot path is not a file".into()),
            Err(err) => return fail(map_io(err)),
        }
        let next = id.saturating_add(1);
        if next == id {
            return fail("snapshot id overflow".into());
        }
        id = next;
    }
}

fn write_clock(dir: &Dir, now: u64) -> Result<(), String> {
    write_bytes(dir, "clock", now.to_string().as_bytes())
}

fn read_clock(dir: &Dir) -> Result<Option<u64>, String> {
    read_clock_file(dir, "clock")
}

fn read_clock_file(dir: &Dir, name: &str) -> Result<Option<u64>, String> {
    Ok(read_file_opt(dir, name)?
        .and_then(|text| text.trim().parse::<u64>().ok()))
}

/// Windows (S1208 SF review r8, r15): the pending body ([`PENDING`]), when it is a file, held as
/// [`crate::win::hold_file_at`] holds one, from before it is judged until it is removed through
/// the hold ([`clear_pending_held`]); `None` when there is none.
#[cfg(windows)]
fn take_pending(dir: &Dir) -> Result<Option<File>, String> {
    take_pending_io(dir).map_err(map_io)
}

/// Windows: [`take_pending`] with the error as it came, so a caller can tell a busy body ([`busy`]).
#[cfg(windows)]
fn take_pending_io(dir: &Dir) -> io::Result<Option<File>> {
    match crate::win::hold_file_at(&dir.file, OsStr::new(PENDING), None) {
        Ok(file) => Ok(Some(file)),
        Err(err) if is_missing(&err) || err.kind() == io::ErrorKind::InvalidInput => Ok(None),
        Err(err) => Err(err),
    }
}

/// Windows: remove the pending body `body` holds, through that hold, and the pending times.
#[cfg(windows)]
fn clear_pending_held(dir: &Dir, body: Option<File>) -> Result<(), String> {
    if let Some(body) = body {
        crate::win::dispose(&body).map_err(map_io)?;
    }
    remove_records(dir);
    Ok(())
}

/// Windows: put `bytes` at `name` in `dir` in place of exactly the file `old` holds (S1208 SF
/// review r8: a pending body is replaced only as the body that was read), returning the new file,
/// still held. Staged in a held temp; `old` is then moved through its hold to a temp name of this
/// process's (review r9: kept until the new one is in), the new one put in only while the name is
/// free, and only then `old` removed through its hold. When the new one cannot go in, `old` goes
/// back (when that fails too, it stays at the temp name, and the error says so). A crash in
/// between leaves `old` at that temp name, which [`sweep_tmps`] keeps as a numbered snapshot once
/// this process is gone ([`keep_old_body`]; never removed). Each call's temp name is its own
/// (`.{name}.old-{n}.{pid}.{PC}.tmp`; S1208 SF review r11), so one left behind never blocks the next.
/// With the new file: whether `old` stayed at that name.
#[cfg(windows)]
fn replace_held(dir: &Dir, name: &str, old: File, bytes: &[u8]) -> Result<(File, bool), String> {
    static ASIDES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let staged = stage_bytes(dir, name, bytes)?;
    let n = ASIDES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let aside = format!(".{name}.old-{n}.{}.{}.tmp", std::process::id(), crate::fsutil::machine_tag().unwrap_or("unknown"));
    if let Err(err) = crate::win::rename_handle(&old, &dir.file, OsStr::new(&aside), false) {
        let _ = crate::win::dispose(&staged);
        return Err(map_io(err));
    }
    match dir.publish(&staged, OsStr::new(name), false) {
        Ok(()) => {
            // A removal that fails leaves `old` at the temp name for the sweep, and says so
            // (`true`; S1208 SF review r14), for the caller's count.
            let left = crate::win::dispose(&old).is_err();
            Ok((staged, left))
        }
        Err(err) => {
            let _ = crate::win::dispose(&staged);
            Err(match crate::win::rename_handle(&old, &dir.file, OsStr::new(name), false) {
                Ok(()) => format!("{}; the earlier version was put back", map_io(err)),
                Err(back) => format!("{}; the earlier version is kept at {aside} ({back})", map_io(err)),
            })
        }
    }
}

/// Windows (S1208 SF review r9): `bytes` put at `name` in `dir` only while nothing has that name
/// (staged in a held temp, [`stage_bytes`]), returning the new file, still held. A file that
/// appeared there since it was found missing stays, and this fails.
#[cfg(windows)]
fn publish_new(dir: &Dir, name: &str, bytes: &[u8]) -> Result<File, String> {
    let staged = stage_bytes(dir, name, bytes)?;
    match dir.publish(&staged, OsStr::new(name), false) {
        Ok(()) => Ok(staged),
        Err(err) => {
            let _ = crate::win::dispose(&staged);
            Err(map_io(err))
        }
    }
}

#[cfg(not(windows))]
fn clear_pending(dir: &Dir) -> Result<(), String> {
    for name in ["pending.snap", "pending.due", "pending.at"] {
        if dir.classify(OsStr::new(name)).ok() == Some(Kind::File) {
            dir.remove_file(OsStr::new(name)).map_err(map_io)?;
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn write_bytes(dir: &Dir, name: &str, bytes: &[u8]) -> Result<(), String> {
    let tmp = stage(dir, name, bytes)?;
    dir.rename_child(OsStr::new(&tmp), dir, OsStr::new(name))
        .map_err(map_io)?;
    Ok(())
}

/// Linux: `bytes` written and synced in a new temp for `name` (removed on a failed write where
/// possible, and otherwise left for a later sweep to try again, [`sweep_tmps`]),
/// whose name is returned; nothing at `name` is touched yet.
#[cfg(not(windows))]
fn stage(dir: &Dir, name: &str, bytes: &[u8]) -> Result<String, String> {
    match dir.classify(OsStr::new(name)) {
        Ok(Kind::Symlink) => return Err("file recovery refused to follow a symlink".into()),
        Ok(Kind::Dir) => return Err("snapshot path is not a file".into()),
        Ok(Kind::File) | Ok(Kind::Other) | Err(_) => {}
    }
    let tmp = format!(".{}.{}.tmp", name.trim_start_matches('.'), std::process::id());
    let mut file = dir.create_new(OsStr::new(&tmp)).map_err(map_io)?;
    if let Err(err) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        drop(file);
        let _ = dir.remove_file(OsStr::new(&tmp));
        return Err(err.to_string());
    }
    Ok(tmp)
}

/// Windows (S1208 SF review r7): `bytes` staged in a temp held from its creation ([`stage_bytes`])
/// and put at `name` through that handle, so what is published is what Grove wrote; a failure
/// removes the temp through its handle, never a file at its name.
#[cfg(windows)]
fn write_bytes(dir: &Dir, name: &str, bytes: &[u8]) -> Result<(), String> {
    match dir.classify(OsStr::new(name)) {
        Ok(Kind::Symlink) => return Err("file recovery refused to follow a symlink".into()),
        Ok(Kind::Dir) => return Err("snapshot path is not a file".into()),
        Ok(Kind::File) | Ok(Kind::Other) | Err(_) => {}
    }
    let staged = stage_bytes(dir, name, bytes)?;
    if let Err(err) = dir.publish(&staged, OsStr::new(name), true) {
        let _ = crate::win::dispose(&staged);
        return Err(map_io(err));
    }
    Ok(())
}

/// Windows: `bytes` in a new temp for `name`, created only while its name is free and held from
/// then on ([`Dir::create_held`]: no other program can write to it, rename it or delete it while
/// Grove has it), written and flushed. A failure after it was made removes it through its handle.
#[cfg(windows)]
fn stage_bytes(dir: &Dir, name: &str, bytes: &[u8]) -> Result<File, String> {
    // This process and this PC in the name (S1208 SF review r8), so that only a temp of this PC's
    // that its process left is ever swept ([`sweep_tmps`]).
    let tmp = format!(".{}.{}.{}.tmp", name.trim_start_matches('.'), std::process::id(), crate::fsutil::machine_tag().unwrap_or("unknown"));
    let file = dir.create_held(OsStr::new(&tmp)).map_err(map_io)?;
    let written = (|| {
        (&file).write_all(bytes)?;
        file.sync_all()
    })();
    if let Err(err) = written {
        let _ = crate::win::dispose(&file);
        return Err(err.to_string());
    }
    #[cfg(test)]
    crate::fsutil::fire_step("history-staged", Path::new(&tmp));
    Ok(file)
}

fn read_file(dir: &Dir, name: &str) -> Result<String, String> {
    read_file_opt(dir, name)?.ok_or_else(|| format!("no such snapshot: {name}"))
}

fn read_file_opt(dir: &Dir, name: &str) -> Result<Option<String>, String> {
    #[cfg(all(test, not(windows)))]
    if fault_once(OsStr::new(name), true) {
        return Err(format!("{name} could not be read (a test fault)"));
    }
    match dir.classify(OsStr::new(name)) {
        Err(err) if is_missing(&err) => Ok(None),
        Err(err) => Err(map_io(err)),
        Ok(Kind::File) => {
            let mut file = dir.open_file(OsStr::new(name)).map_err(map_io)?;
            let len = file.metadata().map_err(|e| e.to_string())?.len();
            if len > DEFAULT_MAX_NOTE_BYTES {
                return Err("snapshot is too large".into());
            }
            let mut bytes = Vec::new();
            io::Read::take(&mut file, DEFAULT_MAX_NOTE_BYTES.saturating_add(1))
                .read_to_end(&mut bytes)
                .map_err(|e| e.to_string())?;
            if bytes.len() as u64 > DEFAULT_MAX_NOTE_BYTES {
                return Err("snapshot is too large".into());
            }
            Ok(Some(String::from_utf8_lossy(&bytes).into_owned()))
        }
        Ok(_) => Err("snapshot path is not a real file".into()),
    }
}

#[cfg(not(windows))]
fn file_len(dir: &Dir, name: &OsStr) -> Result<Option<u64>, String> {
    match dir.open_file(name) {
        Ok(file) => Ok(Some(file.metadata().map_err(|e| e.to_string())?.len())),
        Err(err) if is_missing(&err) || is_eloop(&err) => Ok(None),
        Err(err) => Err(map_io(err)),
    }
}

/// Linux: one file of `src`'s history merged into `dst`'s (S1208 SF review r18: by moving it,
/// never by copying it and then removing it, so no file is ever removed for having been copied):
/// - a numbered snapshot moves to its number in `dst`, or to the first free one after it;
/// - the pending body moves in through [`merge_pending_body`];
/// - a Windows file ([`windows_entry`]) is taken in by [`import_entry`];
/// - the time records (`clock`, `pending.at`, `pending.due`) hold no note text: [`merge_dirs`]
///   merges and retires them;
/// - anything else stays where it is.
#[cfg(not(windows))]
fn merge_file(src: &Dir, dst: &Dir, name: &OsStr) -> Result<(), String> {
    let label = name.to_string_lossy();
    if windows_entry(&label) {
        return import_entry(src, name, dst);
    }
    if label == "pending.snap" {
        return merge_pending_body(src, dst);
    }
    // A claim a stopped merge left is never judged again (S1208 SF review r23): carried whole as a
    // kept file.
    if label == CLAIM {
        return move_free(src, name, dst, now_ms(), KEPT);
    }
    if let Some(id) = label.strip_suffix(KEPT).and_then(|id| id.parse::<u64>().ok()) {
        return move_free(src, name, dst, id, KEPT);
    }
    match label.strip_suffix(".snap").and_then(|id| id.parse::<u64>().ok()) {
        // A snapshot whose number `dst` has with exactly its bytes is not listed twice (as on
        // main; S1208 SF review r19): it is kept whole as a [`KEPT`] file instead, outside the
        // list and the budget, so it never pushes other text out.
        Some(id) => {
            let same = bytes_of(src, name).is_some_and(|bytes| bytes_of(dst, name) == Some(bytes));
            move_free(src, name, dst, id, if same { KEPT } else { ".snap" })
        }
        None => Ok(()),
    }
}

/// Linux (S1208 SF review r19): the bytes of the file `name` of `dir`, within the note limit;
/// `None` when it cannot be read.
#[cfg(not(windows))]
fn bytes_of(dir: &Dir, name: &OsStr) -> Option<Vec<u8>> {
    read_held_capped(&dir.open_file(name).ok()?, DEFAULT_MAX_NOTE_BYTES).ok()
}

/// Linux (S1208 SF review r21 to r23): a pending body claimed for a merge, renamed in one step to
/// [`CLAIM`] in its folder, where nothing else writes and nothing removes it, and tied to its
/// records. Only a tied claim is ever held: one that is not is kept whole at once.
#[cfg(not(windows))]
struct Claimed {
    /// Its capture.
    number: u64,
    /// Its bytes, read from the claim.
    bytes: Vec<u8>,
    /// Its capture and due records' bytes as they were tied to it (`None`: no such record), so
    /// nothing read later dates it (S1208 SF review r36).
    records: [Option<Vec<u8>>; 2],
}

/// Linux (S1208 SF review r36): the bytes of the record `name` of `dir`, `Ok(None)` when there is
/// none; `Err` when it is there but cannot be read, which is never taken for a missing record.
#[cfg(not(windows))]
fn record_of(dir: &Dir, name: &OsStr) -> Result<Option<Vec<u8>>, ()> {
    match dir.open_file(name) {
        Ok(file) => read_held_capped(&file, DEFAULT_MAX_NOTE_BYTES).map(Some).map_err(|_| ()),
        Err(err) if is_missing(&err) => Ok(None),
        Err(_) => Err(()),
    }
}

/// Linux (S1208 SF review r38): the marker a merge puts in a pending slot before it touches the
/// slot ([`take_slot`]), removed once the slot holds a body and times known to be tied together.
/// One found later was left by a merge that stopped or could not finish ([`recover_merge`]).
#[cfg(not(windows))]
const MERGING: &str = "pending.merge";

/// Linux (S1208 SF review r39): what is at `name` in `dir`, `Ok(None)` only when nothing is there.
/// A lookup that fails is `Err`, never taken for absence.
#[cfg(not(windows))]
fn lookup(dir: &Dir, name: &OsStr) -> Result<Option<Kind>, String> {
    let failed = |why: String| format!("{} could not be looked up ({why})", path_in(dir, &name.to_string_lossy()));
    #[cfg(test)]
    if LOOKUP_FAULTS.with(|faults| faults.borrow().iter().any(|fault| OsStr::new(fault) == name)) || fault_once(name, false) {
        return Err(failed("a test fault".into()));
    }
    match dir.classify(name) {
        Ok(kind) => Ok(Some(kind)),
        Err(err) if is_missing(&err) => Ok(None),
        Err(err) => Err(failed(map_io(err))),
    }
}

/// Linux (S1208 SF review r38, r39): whether `dir`'s slot carries a merge's marker ([`MERGING`]),
/// so that no time record beside its body can be trusted to date it. Anything at that name counts.
/// `Err` when that cannot be told (review r39): callers then treat the slot as marked.
#[cfg(not(windows))]
fn mark_state(dir: &Dir) -> Result<bool, String> {
    Ok(lookup(dir, OsStr::new(MERGING))?.is_some())
}

/// Linux (S1208 SF review r38): a merge's marker ([`MERGING`]) found in `dir` means a merge stopped,
/// or could not finish, while installing a pending body: a body in the slot (the incoming one, or
/// one another program put there) may stand beside the merge's times, or beside none of its own.
/// Nothing dates it: it is kept whole under a numbered kept name ([`keep_undated`]), whatever its
/// times say. With no body, the slot's time records are retired. The marker goes only once that is
/// done; until then nothing dates, expires, evicts, clears or replaces the body ([`mark_state`];
/// review r40: a save then writes a snapshot of its own). A lookup of the marker or the body that
/// fails leaves everything as it is (review r39), for the next pass. Once a
/// body is kept whole, retiring the records beside it is best effort ([`keep_undated`]: one that
/// cannot be looked up stays, beside an empty slot), and the marker then goes (review r40); with no
/// body, each record must be retired, or surely absent, before the marker goes.
#[cfg(not(windows))]
fn recover_merge(dir: &Dir) -> Result<(), String> {
    if !mark_state(dir)? {
        return Ok(());
    }
    let slot = OsStr::new("pending.snap");
    match lookup(dir, slot)? {
        Some(Kind::File) => {
            keep_undated(dir)?;
            if lookup(dir, slot)?.is_some() {
                return Err(format!("a pending version stays at {} beside a merge's times", path_in(dir, "pending.snap")));
            }
        }
        Some(_) => return Err(format!("{} is not a file, so the slot stays marked", path_in(dir, "pending.snap"))),
        None => {
            for name in ["pending.at", "pending.due"].map(OsStr::new) {
                if lookup(dir, name)?.is_none() {
                    continue;
                }
                let held = ident_at(dir, name).ok_or_else(|| format!("{} could not be looked up", path_in(dir, &name.to_string_lossy())))?;
                drop_name(dir, name, held).map_err(map_io)?;
                if lookup(dir, name)?.is_some() {
                    return Err(format!("a time record stays at {} beside a marked slot", path_in(dir, &name.to_string_lossy())));
                }
            }
        }
    }
    match dir.remove_file(OsStr::new(MERGING)) {
        Err(err) if !is_missing(&err) => return Err(map_io(err)),
        _ => {}
    }
    flush_after(dir, &path_in(dir, MERGING));
    Ok(())
}

/// Linux (S1208 SF review r22, r23): a claim ([`CLAIM`]) found in `dir` is one a stopped merge left.
/// Whether it was tied to the records beside it did not survive the stop, so it is kept whole under
/// a numbered kept name, never put back where those records could date it.
#[cfg(not(windows))]
fn recover_claim(dir: &Dir) -> Result<(), String> {
    let claim = OsStr::new(CLAIM);
    if dir.classify(claim).ok() != Some(Kind::File) {
        return Ok(());
    }
    match to_kept(dir, claim) {
        Ok(Some(kept)) => {
            let path = path_in(dir, &kept.to_string_lossy());
            kept_logged(&path);
            flush_after(dir, &path);
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(err) => Err(format!("a pending version waits at {} ({})", path_in(dir, CLAIM), map_io(err))),
    }
}

/// Linux (S1208 SF review r23, r24): a claim still in `dir` after a merge's move failed, kept whole
/// under a numbered kept name before the error is returned, so no claim is left to be judged later.
/// It never goes back to the slot (review r24): its records may have been rewritten since they were
/// checked. Says where it went.
#[cfg(not(windows))]
fn settle_claim(dir: &Dir) -> String {
    if dir.classify(OsStr::new(CLAIM)).ok() != Some(Kind::File) {
        return String::new();
    }
    match recover_claim(dir) {
        Ok(()) => "; the pending version is kept whole (logged above)".to_string(),
        Err(err) => format!("; {err}"),
    }
}

/// Linux (S1208 SF review r22): `dir`'s pending body, which nothing dates, kept whole under a
/// numbered kept name ([`to_kept`]), and the time records read beside it retired ([`drop_name`]).
#[cfg(not(windows))]
fn keep_undated(dir: &Dir) -> Result<(), String> {
    let records = ["pending.at", "pending.due"].map(|name| (name, ident_at(dir, OsStr::new(name))));
    let Some(kept) = to_kept(dir, OsStr::new("pending.snap")).map_err(map_io)? else { return Ok(()) };
    let path = path_in(dir, &kept.to_string_lossy());
    kept_logged(&path);
    flush_after(dir, &path);
    for (name, held) in records {
        if let Some(held) = held {
            if let Err(err) = drop_name(dir, OsStr::new(name), held) {
                eprintln!("file recovery: a time record stays at {} ({err})", path_in(dir, name));
            }
        }
    }
    Ok(())
}

/// Linux (S1208 SF review r21 to r23): `dir`'s pending body claimed ([`Claimed`]); `None` when there
/// is none, or when it is not tied to its records. A claim a stopped merge left is kept whole first
/// ([`recover_claim`]). The body is tied to its records only when, once claimed, it and both records
/// are the same files with the same bytes as read before: a sync or restore that rewrites them in
/// place keeps their identities but not their bytes. A record that is there but cannot be read
/// breaks the tie (review r36). One that is not tied is kept whole under a numbered kept name of
/// `dir` at once (review r23), so no later pass can date it by those records.
#[cfg(not(windows))]
fn claim_pending(dir: &Dir) -> Result<Option<Claimed>, String> {
    recover_claim(dir)?;
    recover_merge(dir)?;
    let (slot, claim) = (OsStr::new("pending.snap"), OsStr::new(CLAIM));
    let records = ["pending.at", "pending.due"].map(OsStr::new);
    let Some(body) = ident_at(dir, slot) else { return Ok(None) };
    let times = records.map(|name| ident_at(dir, name));
    let seen = (bytes_of(dir, slot), records.map(|name| record_of(dir, name)));
    let at = pending_captured(dir, 0).ok().flatten();
    #[cfg(test)]
    crate::fsutil::fire_step("pending-dated", Path::new(""));
    match dir.rename_noreplace_to(slot, dir, claim) {
        Ok(()) => {}
        Err(err) if is_missing(&err) => return Ok(None),
        Err(err) => return Err(format!("a pending version stays at {} ({})", path_in(dir, "pending.snap"), map_io(err))),
    }
    let bytes = bytes_of(dir, claim);
    let tied = ident_at(dir, claim) == Some(body)
        && records.map(|name| ident_at(dir, name)) == times
        && bytes.is_some()
        && bytes == seen.0
        && seen.1.iter().all(Result::is_ok)
        && records.map(|name| record_of(dir, name)) == seen.1;
    match (at, bytes, seen.1) {
        (Some(number), Some(bytes), [Ok(at), Ok(due)]) if tied => Ok(Some(Claimed { number, bytes, records: [at, due] })),
        _ => {
            recover_claim(dir)?;
            Ok(None)
        }
    }
}

/// Linux (S1208 SF review r18 to r23, r36, r37): `src`'s pending body merged into `dst`, as main:
/// the incoming body takes `dst`'s slot with its own times ([`take_slot`]; review r35), so it is
/// published, and the clock set, when main would. It is claimed first ([`claim_pending`]); one not
/// tied to its records is kept whole there and then (review r22, r23), and `dst`'s slot is left as
/// it is. `dst`'s own pending body, claimed too, leaves the slot first (review r36). Main published
/// it unless the newest snapshot held its text, whatever that snapshot's age. Here it is published,
/// moved whole to a snapshot of `dst` under its capture, unless it holds the incoming text (which
/// main kept with the incoming times) or a snapshot of `dst` numbered from its capture on holds it
/// byte for byte (review r21). An older newest snapshot that holds it is first moved up to its
/// capture ([`listed_from`]; review r37), so it takes one place in the budget, as on main. A body
/// left unpublished stays whole as a [`KEPT`] file. When a move fails, each claim still there is
/// kept whole before the error is returned ([`settle_claim`]; review r23, r24), and the error says
/// where it went. `dst`'s times are retired before the incoming body's go in ([`take_slot`]).
#[cfg(not(windows))]
fn merge_pending_body(src: &Dir, dst: &Dir) -> Result<(), String> {
    let claim = OsStr::new(CLAIM);
    let Some(mine) = claim_pending(src)? else { return Ok(()) };
    let theirs = match claim_pending(dst) {
        Ok(theirs) => theirs,
        Err(err) => return Err(format!("{err}{}", settle_claim(src))),
    };
    #[cfg(test)]
    crate::fsutil::fire_step("merge-claimed", Path::new(""));
    let moved = (|| -> Result<(), String> {
        if let Some(theirs) = &theirs {
            // A body whose listing cannot be settled is kept whole (S1208 SF review r38).
            let held = theirs.bytes == mine.bytes || listed_from(dst, theirs.number, &theirs.bytes).map_or(true, |(listed, _)| listed);
            move_free(dst, claim, dst, theirs.number, if held { KEPT } else { ".snap" })?;
        }
        take_slot(src, dst, &mine)
    })();
    if let Err(err) = moved {
        let theirs_went = if theirs.is_some() { settle_claim(dst) } else { String::new() };
        return Err(format!("{err}{theirs_went}{}", settle_claim(src)));
    }
    Ok(())
}

/// Linux (S1208 SF review r35 to r38): `src`'s claimed pending body put in `dst`'s empty slot with
/// its own times, as main moved them. The times are the bytes tied to it when it was claimed, never
/// read again (review r36). Nothing in the slot is written over (review r37), and the slot carries
/// a marker ([`MERGING`]) from before its first change until the body and its times are known to
/// be tied together (review r38), so a stop or a failure at any point leaves a slot recovery keeps
/// whole rather than dates ([`recover_merge`]):
/// - a slot that holds a body is left as it is, and the merge fails;
/// - the marker is put in, and the slot's time records retired, each only while it is the file read
///   ([`drop_name`]); one that stays (put there meanwhile) fails the merge;
/// - the incoming times go in without replacing a file, then the body, never over another file;
/// - the body and the records are then checked to be the very files put there, holding the bytes
///   tied to the body (review r39), or, for a record the body lacked, surely absent. A record
///   another program put there meanwhile, or rewrote in place, breaks that tie, and the incoming
///   body is kept whole ([`keep_undated`]).
///
/// When a step fails, a body found in the slot by then may stand beside the incoming times: it is
/// kept whole; with surely none, the incoming times placed are retired; a slot whose state cannot
/// be told stays marked (review r39). The marker goes only once that is done. The claim in `src` is settled by the caller. `src`'s records are retired with the rest of
/// its times ([`merge_dirs`]).
#[cfg(not(windows))]
fn take_slot(src: &Dir, dst: &Dir, mine: &Claimed) -> Result<(), String> {
    let slot = OsStr::new("pending.snap");
    let taken = || format!("another pending version is at {}", path_in(dst, "pending.snap"));
    match dst.classify(slot) {
        Err(err) if is_missing(&err) => {}
        Err(err) => return Err(map_io(err)),
        Ok(_) => return Err(taken()),
    }
    #[cfg(test)]
    crate::fsutil::fire_step("slot-vacant", Path::new(""));
    drop(dst.create_new(OsStr::new(MERGING)).map_err(map_io)?);
    flush(dst)?;
    let records = ["pending.due", "pending.at"];
    let body = ident_at(src, OsStr::new(CLAIM));
    let mut placed: Vec<(&str, (u64, u64))> = Vec::new();
    let result = (|| -> Result<(), String> {
        for name in records.map(OsStr::new) {
            if let Some(held) = ident_at(dst, name) {
                drop_name(dst, name, held).map_err(map_io)?;
            }
            if dst.classify(name).is_ok() {
                return Err(format!("a time record was put at {} during the merge", path_in(dst, &name.to_string_lossy())));
            }
        }
        for (name, record) in records.into_iter().zip([&mine.records[1], &mine.records[0]]) {
            let Some(bytes) = record else { continue };
            let tmp = stage(dst, name, bytes)?;
            let held = ident_at(dst, OsStr::new(&tmp));
            if let Err(err) = dst.rename_noreplace(OsStr::new(&tmp), OsStr::new(name)) {
                let _ = dst.remove_file(OsStr::new(&tmp));
                return Err(map_io(err));
            }
            #[cfg(test)]
            crate::fsutil::fire_step("slot-time-placed", Path::new(name));
            placed.extend(held.map(|held| (name, held)));
        }
        #[cfg(test)]
        crate::fsutil::fire_step("slot-times-copied", Path::new(""));
        src.rename_noreplace_to(OsStr::new(CLAIM), dst, slot).map_err(map_io)?;
        let tied = body.is_some()
            && ident_at(dst, slot) == body
            && record_of(dst, slot) == Ok(Some(mine.bytes.clone()))
            && records.into_iter().zip([&mine.records[1], &mine.records[0]]).all(|(name, record)| {
                let here = ident_at(dst, OsStr::new(name));
                // The very file put there, still holding the bytes tied to the body (review r39:
                // a record rewritten in place keeps its identity, not its bytes).
                match record {
                    Some(_) => {
                        here.is_some()
                            && placed.iter().any(|(placed, held)| *placed == name && Some(*held) == here)
                            && record_of(dst, OsStr::new(name)) == Ok(record.clone())
                    }
                    None => lookup(dst, OsStr::new(name)) == Ok(None),
                }
            });
        if tied {
            Ok(())
        } else {
            Err(format!("a time record beside the pending version at {} changed during the merge", path_in(dst, "pending.snap")))
        }
    })();
    // A body in the slot by then is kept whole; only a slot known to be empty has the incoming
    // times retired, and a slot whose state cannot be told stays marked (review r39).
    let state = if result.is_err() { lookup(dst, slot) } else { Ok(None) };
    let found = matches!(state, Ok(Some(_)));
    let settled = match (&result, state) {
        (Ok(()), _) => Ok(()),
        (Err(_), Ok(Some(Kind::File))) => keep_undated(dst).and_then(|()| match lookup(dst, slot)? {
            None => Ok(()),
            Some(_) => Err(taken()),
        }),
        (Err(_), Ok(Some(_))) => Err(taken()),
        (Err(_), Ok(None)) => placed.iter().try_for_each(|(name, held)| drop_name(dst, OsStr::new(name), *held).map(drop).map_err(map_io)),
        (Err(_), Err(err)) => Err(err),
    };
    let left = match settled {
        Ok(()) => match dst.remove_file(OsStr::new(MERGING)) {
            Err(err) if !is_missing(&err) => format!("; the slot stays marked for recovery ({})", map_io(err)),
            _ => {
                flush_after(dst, &path_in(dst, "pending.snap"));
                String::new()
            }
        },
        Err(err) => format!("; the slot stays marked for recovery, which keeps its version whole ({err})"),
    };
    match result {
        Ok(()) if left.is_empty() => Ok(()),
        Ok(()) => Err(format!("the pending version is in place at {}{left}", path_in(dst, "pending.snap"))),
        Err(err) if found && left.is_empty() => Err(format!("{err}; the pending version found in the slot is kept whole")),
        Err(err) => Err(format!("{err}{left}")),
    }
}

/// Linux: `src`'s history merged into `dst`'s (S1208 SF review r17, r18). Each note-text file the
/// listing saw is moved in ([`merge_file`]), so nothing is left to remove for it; one put at its
/// name meanwhile is a new file, which stays. A failure is logged, with the full path of what
/// stays, and the rest go on; the first one is returned at the end. A kept or damaged file that
/// appeared in `src` during the merge is carried in by one more pass (S1208 SF review r20); one
/// that still cannot move stays in the earlier history, logged with its path. The time records (`clock` taken as the later of the two) are retired
/// with [`drop_name`], only while each is the file read, and `pending.at` and `pending.due` only
/// once the pending body is no longer in `src`. A symlink or other entry that is not a file or
/// folder is left where it is (S1208 SF review r19). A merged subfolder goes only once empty.
#[cfg(not(windows))]
fn merge_dirs(src: &Dir, dst: &Dir) -> Result<(), String> {
    let names = src.entries().map_err(map_io)?;
    #[cfg(test)]
    crate::fsutil::fire_step("merge-listed", Path::new(""));
    let mut first: Option<String> = None;
    let mut records = Vec::new();
    for name in names.iter().cloned() {
        let label = name.to_string_lossy().into_owned();
        if skip_walk(&label) {
            continue;
        }
        let kind = match src.classify(&name) {
            Ok(kind) => kind,
            Err(err) => {
                eprintln!("file recovery: an entry stays in the earlier history at {} ({err})", path_in(src, &label));
                first.get_or_insert(map_io(err));
                continue;
            }
        };
        match kind {
            // Left where it is (S1208 SF review r19): a removal by name could take a file put there
            // since; the old folder then stays.
            Kind::Symlink | Kind::Other => {}
            // A subfolder that fails is logged and the rest go on (S1208 SF review r19).
            Kind::Dir => {
                if let Err(err) = merge_child(src, dst, &name) {
                    eprintln!("file recovery: a folder stays in the earlier history at {} ({err})", path_in(src, &label));
                    first.get_or_insert(err);
                }
            }
            Kind::File if matches!(label.as_str(), "clock" | "pending.at" | "pending.due") => {
                let Some(held) = ident_at(src, &name) else { continue };
                if label == "clock" {
                    if let Err(err) = merge_clock(src, dst) {
                        eprintln!("file recovery: a history's clock stays at {} ({err})", path_in(src, &label));
                        first.get_or_insert(err);
                        continue;
                    }
                }
                records.push((name, held));
            }
            Kind::File => {
                if let Err(err) = merge_file(src, dst, &name) {
                    // A pending version's error names where it went (S1208 SF review r22, r23).
                    if label == "pending.snap" {
                        eprintln!("file recovery: a pending version was not merged ({err})");
                    } else {
                        eprintln!("file recovery: a version stays in the earlier history at {} ({err})", path_in(src, &label));
                    }
                    if !windows_entry(&label) {
                        first.get_or_insert(err);
                    }
                }
                #[cfg(test)]
                crate::fsutil::fire_step("merge-moved", Path::new(&label));
            }
        }
    }
    let late = src.entries().unwrap_or_else(|err| {
        eprintln!("file recovery: the earlier history at {} could not be listed again for files made during the merge ({err})", path_in(src, ""));
        Vec::new()
    });
    for name in late {
        let label = name.to_string_lossy().into_owned();
        if !names.contains(&name) && (label.ends_with(KEPT) || label.ends_with(DAMAGED)) && src.classify(&name).ok() == Some(Kind::File) {
            if let Err(err) = merge_file(src, dst, &name) {
                eprintln!("file recovery: a file made during the merge, {}, was not carried in ({err})", path_in(src, &label));
            }
        }
    }
    let body_left = ["pending.snap", CLAIM].iter().any(|name| src.classify(OsStr::new(name)).ok() == Some(Kind::File));
    for (name, held) in records {
        if name != "clock" && body_left {
            continue;
        }
        // A record that cannot be retired stays (it holds no note text), and so does the folder.
        if let Err(err) = drop_name(src, &name, held) {
            eprintln!("file recovery: a time record stays in the earlier history at {} ({err})", path_in(src, &name.to_string_lossy()));
        }
    }
    first.map_or(Ok(()), Err)
}

/// Linux: the subfolder `name` of `src` merged into `dst`: moved there when `dst` has none (a
/// plain rename of the folder, not flushed), otherwise merged entry by entry ([`merge_dirs`]) and
/// removed once empty.
#[cfg(not(windows))]
fn merge_child(src: &Dir, dst: &Dir, name: &OsStr) -> Result<(), String> {
    match dst.classify(name) {
        Err(err) if is_missing(&err) => rename_at(src, name, dst, name).map_err(map_io),
        Ok(Kind::Dir) => {
            let child_src = src.open_dir_child(name).map_err(map_io)?;
            let child_dst = dst.open_dir_child(name).map_err(map_io)?;
            merge_dirs(&child_src, &child_dst)?;
            if src.same_dir(name, &child_src)? {
                remove_if_empty(src, name)?;
            }
            Ok(())
        }
        Ok(Kind::Symlink) | Ok(Kind::Other) => Err("file recovery refused to follow a symlink".into()),
        Ok(_) => Err("snapshot destination is not a directory".into()),
        Err(err) => Err(map_io(err)),
    }
}

/// Linux: `dst`'s clock set to the later of the two clocks.
#[cfg(not(windows))]
fn merge_clock(src: &Dir, dst: &Dir) -> Result<(), String> {
    let src_clock = read_clock_file(src, "clock")?;
    let dst_clock = read_clock_file(dst, "clock")?;
    let merged = match (src_clock, dst_clock) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) => Some(a),
        (None, dst_only) => dst_only,
    };
    if let Some(value) = merged {
        if dst_clock != Some(value) {
            write_clock(dst, value)?;
        }
    }
    Ok(())
}

/// Linux (S1208 SF review r18): the device and inode of the entry `name` of `dir` as it is now (any
/// kind, never followed); `None` when there is none.
#[cfg(not(windows))]
fn ident_at(dir: &Dir, name: &OsStr) -> Option<(u64, u64)> {
    let fd = dir.open_at(name, O_PATH | O_NOFOLLOW | O_CLOEXEC).ok()?;
    ident(&unsafe { File::from_raw_fd(fd) }).ok()
}

/// Linux (S1208 SF review r18): `dir`'s entries flushed to disk. A filesystem that cannot flush a
/// folder (EINVAL, ENOTSUP) is no reason to stop or to retry forever.
#[cfg(not(windows))]
fn flush(dir: &Dir) -> Result<(), String> {
    match dir.sync() {
        Ok(()) => Ok(()),
        Err(err) if matches!(err.raw_os_error(), Some(22) | Some(95)) => Ok(()),
        Err(err) => Err(map_io(err)),
    }
}

/// Linux (S1208 SF review r18, r19): the time record `name` of `dir` removed only while it is the
/// file `held` (device, inode); it is used for nothing else, as a record holds no note text.
/// Whatever is at `name` is first taken, in one step, to a [`KEPT`] name ([`to_kept`]), so the file
/// judged is the file removed, never one put at `name` after the check. One that is not `held`
/// goes back (a link, which never replaces), or, when `name` was taken meanwhile, stays as that
/// kept file, logged with its path. `Ok(false)`: nothing removed.
#[cfg(not(windows))]
fn drop_name(dir: &Dir, name: &OsStr, held: (u64, u64)) -> io::Result<bool> {
    let Some(kept) = to_kept(dir, name)? else { return Ok(false) };
    if ident_at(dir, &kept) == Some(held) {
        dir.unlink(&kept, false)?;
        return Ok(true);
    }
    let (a, b) = (c_name(&kept)?, c_name(name)?);
    if unsafe { linkat(dir.raw(), a.as_ptr(), dir.raw(), b.as_ptr(), 0) } == 0 {
        dir.unlink(&kept, false)?;
    } else {
        kept_logged(&path_in(dir, &kept.to_string_lossy()));
    }
    Ok(false)
}

/// Linux (S1208 SF review r19, r20): the entry `name` of `dir` renamed, in one step and never over
/// another file, to the first free `{n}.kept` of `dir` from now ([`KEPT`]); its new name, or `None`
/// when there was nothing at `name`. Without RENAME_NOREPLACE it fails ([`no_noreplace`]) and
/// `name` stays: a check and then a rename could replace a file put at the kept name in between.
#[cfg(not(windows))]
fn to_kept(dir: &Dir, name: &OsStr) -> io::Result<Option<std::ffi::OsString>> {
    let mut n = now_ms();
    loop {
        let kept = std::ffi::OsString::from(format!("{n}{KEPT}"));
        let (a, b) = (c_name(name)?, c_name(&kept)?);
        let Err(err) = noreplace_at(dir, &a, dir, &b) else { return Ok(Some(kept)) };
        match err.raw_os_error() {
            Some(2) => return Ok(None),
            Some(17) => n = n.saturating_add(1),
            Some(22) | Some(38) | Some(95) => return Err(no_noreplace()),
            _ => return Err(err),
        }
    }
}

/// Linux (S1208 SF review r20): renameat2 with RENAME_NOREPLACE. Tests can make it answer as a
/// filesystem without it would ([`refuse_noreplace_here`]).
#[cfg(not(windows))]
fn noreplace_at(from_dir: &Dir, from: &std::ffi::CStr, to_dir: &Dir, to: &std::ffi::CStr) -> io::Result<()> {
    #[cfg(test)]
    if REFUSE_NOREPLACE.with(|refuse| refuse.get()) {
        return Err(io::Error::from_raw_os_error(22));
    }
    if unsafe { renameat2(from_dir.raw(), from.as_ptr(), to_dir.raw(), to.as_ptr(), RENAME_NOREPLACE) } == 0 {
        return Ok(());
    }
    Err(io::Error::last_os_error())
}

#[cfg(all(test, not(windows)))]
thread_local! {
    static REFUSE_NOREPLACE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static LOOKUP_FAULTS: std::cell::RefCell<Vec<&'static str>> = const { std::cell::RefCell::new(Vec::new()) };
    static ONCE_FAULTS: std::cell::RefCell<Vec<(&'static str, bool)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Tests (Linux, S1208 SF review r40): on this thread, the next strict lookup ([`lookup`]) of each
/// name, or the next strict read of a snapshot ([`snap_strict`]) when `read`, fails once.
#[cfg(all(test, not(windows)))]
fn fail_once_here(faults: &[(&'static str, bool)]) {
    ONCE_FAULTS.with(|once| *once.borrow_mut() = faults.to_vec());
}

/// Tests: whether a one-shot fault for `name` (a read when `read`) is due, using it up.
#[cfg(all(test, not(windows)))]
fn fault_once(name: &OsStr, read: bool) -> bool {
    ONCE_FAULTS.with(|once| {
        let mut once = once.borrow_mut();
        let hit = once.iter().position(|(fault, kind)| OsStr::new(fault) == name && *kind == read);
        hit.map(|at| once.remove(at)).is_some()
    })
}

/// Tests (Linux, S1208 SF review r39): on this thread, strict lookups ([`lookup`], [`snap_strict`])
/// of these names fail, as an I/O error would, until set again.
#[cfg(all(test, not(windows)))]
fn fail_lookups_here(names: &[&'static str]) {
    LOOKUP_FAULTS.with(|faults| *faults.borrow_mut() = names.to_vec());
}

/// Tests (Linux): this thread's no-replace renames answer as on a filesystem without them.
#[cfg(all(test, not(windows)))]
fn refuse_noreplace_here(refuse: bool) {
    REFUSE_NOREPLACE.with(|cell| cell.set(refuse));
}

/// Linux (S1208 SF review r20): the error for a move this filesystem cannot make without risking
/// another file; what was to move stays where it is.
#[cfg(not(windows))]
fn no_noreplace() -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, "this filesystem cannot move a file without risk of replacing another, so it stays where it is")
}

/// Linux (S1208 SF review r19): the size of the entry `name` of `dir`, read without opening it
/// for reading (so a file Grove may not read is still counted); `None` when it cannot be had.
#[cfg(not(windows))]
fn entry_len(dir: &Dir, name: &OsStr) -> Option<u64> {
    let fd = dir.open_at(name, O_PATH | O_NOFOLLOW | O_CLOEXEC).ok()?;
    unsafe { File::from_raw_fd(fd) }.metadata().ok().map(|md| md.len())
}

/// Linux (S1208 SF review r17): remove the folder `name` of `dir` only when it is empty.
#[cfg(not(windows))]
fn remove_if_empty(dir: &Dir, name: &OsStr) -> Result<(), String> {
    match dir.unlink(name, true) {
        Ok(()) => Ok(()),
        Err(err) if matches!(err.raw_os_error(), Some(39) | Some(17)) => Ok(()),
        Err(err) => Err(map_io(err)),
    }
}

#[cfg(not(windows))]
fn clear_contents(dir: &Dir) -> Result<(), String> {
    for name in dir.entries().map_err(map_io)? {
        match dir.classify(&name).map_err(map_io)? {
            Kind::Symlink | Kind::File | Kind::Other => {
                dir.unlink(&name, false).map_err(map_io)?;
            }
            Kind::Dir => {
                let child = dir.open_dir_child(&name).map_err(map_io)?;
                clear_contents(&child)?;
                if dir.same_dir(&name, &child)? {
                    dir.unlink(&name, true).map_err(map_io)?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(not(windows))]
fn remove_empty(dir: &Dir) -> Result<(), String> {
    for name in dir.entries().map_err(map_io)? {
        if dir.classify(&name).ok() == Some(Kind::Dir) {
            let child = dir.open_dir_child(&name).map_err(map_io)?;
            remove_empty(&child)?;
            if child.entries().map_err(map_io)?.is_empty() && dir.same_dir(&name, &child)? {
                dir.unlink(&name, true).map_err(map_io)?;
            }
        }
    }
    Ok(())
}

/// Windows (S1208 SF review r7, r8): each folder the listing saw is opened relative to `dir`,
/// checked to be the folder listed, and held so that it cannot be moved while it is emptied; it is
/// removed through that handle only while empty (an entry that arrives first keeps it). A folder
/// put at a listed name since makes this fail; one that is in use (by Grove itself, holding a
/// note's history while it stores a snapshot, or by another program) is left for later.
#[cfg(windows)]
fn remove_empty(dir: &Dir) -> Result<(), String> {
    for listed in crate::win::list_ids_at(&dir.file).map_err(map_io)? {
        if !matches!(listed.kind(), crate::win::ChildKind::Folder) {
            continue;
        }
        let child = match crate::win::pin_folder_at(&dir.file, &listed.name, Some(&listed)) {
            Ok(file) => Dir::pinned(file),
            Err(err) if err.raw_os_error() == Some(crate::win::ERROR_SHARING_VIOLATION) => continue,
            Err(err) => return Err(map_io(err)),
        };
        remove_empty(&child)?;
        if child.entries().map_err(map_io)?.is_empty() {
            crate::win::dispose_if_empty(&child.file).map_err(map_io)?;
        }
    }
    Ok(())
}

/// Windows (S1208 SF review r8): only temps this PC's Grove made (`.{name}.{pid}.{PC}.tmp`,
/// [`stage_bytes`], for a name File recovery stages) whose process is gone, each removed only while
/// it is the file listed. Temps of another PC, of a live Grove, or named otherwise stay. A pending
/// body a stopped replacement left ([`keep_old_body`]) is kept instead (its text as a snapshot, or
/// the whole file as a damaged one), and the known total of `root` let go before one is (S1208 SF
/// review r11, r12, r17).
#[cfg(windows)]
fn sweep_tmps(dir: &Dir, root: &Path) {
    sweep_found(dir, Some(root));
}

/// Windows [`sweep_tmps`] (`root`: the known total to let go before a leftover becomes a snapshot;
/// maintenance lets it go first and passes none). Also run by every maintenance pass
/// ([`expire_tree`]; S1208 SF review r11), so a leftover is retried there, not only when its note is
/// next written. A pending body set aside ([`is_old_body`]) is kept ([`keep_old_body`]) when nothing may
/// still put it back (review r12): this process's (File recovery works under one lock, so none of
/// its own is in use here), or one of a process that is gone, of this PC's tag, another PC's, or
/// none that can be read. One of a live process here is left; every one left is logged with its
/// size. `true` when one was kept.
#[cfg(windows)]
fn sweep_found(dir: &Dir, root: Option<&Path>) -> bool {
    let tag = crate::fsutil::machine_tag();
    let Ok(listing) = crate::win::list_ids_at(&dir.file) else { return false };
    let mut found = false;
    for listed in listing {
        if !matches!(listed.kind(), crate::win::ChildKind::File) {
            continue;
        }
        let label = listed.name.to_string_lossy().into_owned();
        // An earlier build's raw pending body (S1208 SF review r15): kept whole as a snapshot, as
        // found; this build never writes one, so nothing may still put it back.
        if label == "pending.snap" {
            if let Some(root) = root {
                forget_ledger(root);
            }
            found |= keep_old_body(dir, &listed);
            continue;
        }
        if let Some((stem, pid)) = old_body_owner(&label) {
            let local = tag.is_some_and(|tag| label.ends_with(&format!(".{tag}.tmp")));
            let live = pid.is_some_and(|pid| pid != std::process::id() && local && crate::fsutil::process_alive(pid));
            if live || !is_old_body(stem) {
                left_behind(&listed, dir, &"its process may still be using it");
                continue;
            }
            if let Some(root) = root {
                forget_ledger(root);
            }
            found |= keep_old_body(dir, &listed);
            continue;
        }
        let Some((stem, pid, machine)) = history_temp_owner(&label) else { continue };
        let ours = tag == Some(machine) && pid != std::process::id() && !crate::fsutil::process_alive(pid);
        if ours && is_staged_name(stem) {
            let _ = crate::win::remove_file_at(&dir.file, &listed.name, Some(&listed));
        }
    }
    found
}

/// The name part and process of a pending body [`replace_held`] set aside
/// (`.pending.frame.old….{pid}.{PC}.tmp`, or an earlier build's `.pending.snap.old…`), read loosely
/// so that one of another PC, or with a tag that cannot be read, is still found (S1208 SF review
/// r12, r16: Linux too, which must neither sweep one away nor leave one behind in a merge); `None`
/// for any other name.
fn old_body_owner(label: &str) -> Option<(&str, Option<u32>)> {
    let core = label.strip_prefix('.')?.strip_suffix(".tmp")?;
    let mut parts = core.rsplitn(3, '.');
    let _machine = parts.next()?;
    let pid = parts.next()?;
    let stem = parts.next()?;
    (stem.starts_with("pending.snap.old") || stem.starts_with("pending.frame.old")).then(|| (stem, pid.parse::<u32>().ok()))
}

/// Windows: whether `stem` is a name [`stage_bytes`] stages for File recovery (S1208 SF review
/// r12: the sweep removes only those): a numbered snapshot, the pending body, or a record.
#[cfg(windows)]
fn is_staged_name(stem: &str) -> bool {
    matches!(stem, "pending.snap" | "pending.frame" | "pending.of" | "pending.at" | "pending.due" | "clock")
        || stem.strip_suffix(".snap").is_some_and(|id| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()))
}

/// Windows (S1208 SF review r12): log a pending body set aside that stays where it is, with its
/// size, so that one File recovery cannot take back is never silent.
#[cfg(windows)]
fn left_behind(listed: &crate::win::Listed, dir: &Dir, why: &dyn std::fmt::Display) {
    let size = crate::win::listed_len(&dir.file, listed).ok().flatten().map_or_else(|| "unknown size".to_string(), |len| format!("{len} bytes"));
    eprintln!("file recovery: an earlier pending version ({size}) stays at {} ({why})", listed.name.to_string_lossy());
}

/// Windows: whether `stem` is the name part [`replace_held`] gives a pending body it sets aside:
/// `pending.snap.old` (an earlier build's raw body) or `pending.frame.old` (a framed one; S1208 SF
/// review r15), then `-` and digits (r11) or nothing (r9, r10). Linux too (review r16).
fn is_old_body(stem: &str) -> bool {
    ["pending.snap.old", "pending.frame.old"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|rest| rest.is_empty() || rest.strip_prefix('-').is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit())))
    })
}

/// Windows ([`sweep_tmps`]; S1208 SF review r10, r11, r15, r16): the old pending body `listed` that
/// a stopped [`replace_held`] left (or an earlier build's raw `pending.snap`), held while it is
/// that file. A framed one ([`PENDING`]'s) whose header proves its capture gives its text, never
/// its header, to a snapshot under that capture ([`copy_since`]: a snapshot from then on that
/// holds it already stands in, so a pass after one that could not remove the old body makes no
/// second copy), and the old body is removed through the hold only once that snapshot is in. A
/// framed one its header does not prove is moved whole to a [`DAMAGED`] file; a raw one to a
/// snapshot when it is note text within the limit ([`whole_ext`]), otherwise to a damaged file:
/// from the first free number from now, as when it was captured is not known (its file time may
/// be a sync program's). Left as it is, and
/// logged, when it cannot be held, copied or moved; the next pass tries again. `true` when a
/// snapshot now keeps it.
#[cfg(windows)]
fn keep_old_body(dir: &Dir, listed: &crate::win::Listed) -> bool {
    let left = |why: &dyn std::fmt::Display| {
        left_behind(listed, dir, why);
        false
    };
    let held = match crate::win::hold_file_at(&dir.file, &listed.name, Some(listed)) {
        Ok(held) => held,
        Err(err) => return left(&err),
    };
    let framed = listed.name.to_string_lossy().starts_with(".pending.frame.old");
    if framed {
        let found = match read_frame(&held) {
            Ok(found) => found,
            Err(err) => return left(&err),
        };
        if let Some((times, content)) = found.and_then(|found| usable(&found).map(|times| (times, found.content))) {
            return match copy_since(dir, &content, times.at, &[]) {
                Ok(_) => match crate::win::dispose(&held) {
                    Ok(()) => true,
                    Err(err) => {
                        left_behind(listed, dir, &format!("its text is kept as a snapshot; the old file could not be removed ({err})"));
                        true
                    }
                },
                Err(err) => left(&err),
            };
        }
    }
    #[cfg(test)]
    crate::fsutil::fire_step("old-body-held", Path::new(""));
    let id = now_ms();
    #[cfg(test)]
    crate::fsutil::fire_step("old-body-id", Path::new(&format!("{id}.snap")));
    let ext = if framed {
        DAMAGED
    } else {
        match whole_ext(&held) {
            Ok(ext) => ext,
            Err(err) => return left(&err),
        }
    };
    match keep_whole(dir, held, id, ext) {
        Ok(()) => true,
        Err(err) => left(&err),
    }
}

/// The name, process and PC of a Windows history temp, when `label` is exactly [`stage_bytes`]'s
/// `.{name}.{pid}.{PC}.tmp` with a PC tag (`w` and hex digits).
#[cfg(windows)]
fn history_temp_owner(label: &str) -> Option<(&str, u32, &str)> {
    let rest = label.strip_prefix('.')?.strip_suffix(".tmp")?;
    let (rest, machine) = rest.rsplit_once('.')?;
    let (stem, pid) = rest.rsplit_once('.')?;
    let tagged = machine.len() == 17 && machine.starts_with('w') && machine[1..].bytes().all(|b| b.is_ascii_hexdigit());
    if stem.is_empty() || !tagged || pid.is_empty() || !pid.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((stem, pid.parse().ok()?, machine))
}

/// Linux: one attempt to remove the temps a stopped or failed write left in `dir`. A listing or a
/// removal that fails is ignored, and the next save of the note tries again (S1208 SF review r35).
#[cfg(not(windows))]
fn sweep_tmps(dir: &Dir) {
    let Ok(names) = dir.entries() else { return };
    for name in names {
        let label = name.to_string_lossy();
        // A pending body a Windows build set aside, or an import's claim, is kept for expiry to take
        // in (S1208 SF review r16), never swept.
        if label.starts_with('.') && label.ends_with(".tmp") && !windows_entry(&label) && dir.classify(&name).ok() == Some(Kind::File)
        {
            let _ = dir.remove_file(&name);
        }
    }
}

fn clamp_page(limit: u32) -> usize {
    limit.clamp(1, PAGE_MAX) as usize
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Dir,
    File,
    Symlink,
    /// A device node or fifo. Windows folders hold neither, so its `classify` never says so.
    #[cfg_attr(windows, allow(dead_code))]
    Other,
}

/// A directory held open by descriptor; children are opened relative to it, never
/// following a symlink. Settings files (`config_io`) use it too. On Windows the descriptor is a
/// folder handle, and children are reached through it with `NtCreateFile` ([`crate::win`]), never
/// by a path that would be resolved again (S1208 SF review r1).
pub(crate) struct Dir {
    file: File,
    /// Windows: the folder this one was opened from, kept open (and so held, as this one is) for
    /// as long as this one is (S1208 SF review r8): no folder from the anchor down can be moved or
    /// deleted by another program while Grove works below it.
    #[cfg(windows)]
    up: Option<std::rc::Rc<Dir>>,
}

#[cfg(not(windows))]
impl Dir {
    fn same_dir(&self, name: &OsStr, child: &Dir) -> Result<bool, String> {
        let again = match self.open_dir_child(name) {
            Ok(dir) => dir,
            Err(err) if is_missing(&err) || is_not_dir(&err) => return Ok(false),
            Err(err) => return Err(map_io(err)),
        };
        let left = ident(&again.file).map_err(|e| e.to_string())?;
        let right = ident(&child.file).map_err(|e| e.to_string())?;
        Ok(left == right)
    }
}

#[cfg(unix)]
impl Dir {
    fn root() -> Result<Self, String> {
        let fd = unsafe { openat(AT_FDCWD, c"/".as_ptr().cast(), O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC, 0) };
        if fd < 0 {
            return Err(map_io(io::Error::last_os_error()));
        }
        Ok(Self {
            file: unsafe { File::from_raw_fd(fd) },
        })
    }

    /// The vault folder itself, by path (the trusted anchor; it may be reached through a symlink).
    pub(crate) fn open_path(path: &Path) -> io::Result<Self> {
        let c = c_name(path.as_os_str())?;
        let fd = unsafe { openat(AT_FDCWD, c.as_ptr(), O_RDONLY | O_DIRECTORY | O_CLOEXEC, 0) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self {
            file: unsafe { File::from_raw_fd(fd) },
        })
    }

    /// Flush the folder's entries (a rename into it) to disk.
    pub(crate) fn sync(&self) -> io::Result<()> {
        self.file.sync_all()
    }

    fn raw(&self) -> i32 {
        self.file.as_raw_fd()
    }

    fn try_clone(&self) -> io::Result<Self> {
        Ok(Self {
            file: self.file.try_clone()?,
        })
    }

    pub(crate) fn open_dir_child(&self, name: &OsStr) -> io::Result<Self> {
        let fd = self.open_at(name, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)?;
        Ok(Self {
            file: unsafe { File::from_raw_fd(fd) },
        })
    }

    pub(crate) fn mkdir(&self, name: &OsStr) -> io::Result<()> {
        let c = c_name(name)?;
        let rc = unsafe { mkdirat(self.raw(), c.as_ptr(), 0o755) };
        if rc < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::AlreadyExists {
                return Ok(());
            }
            return Err(err);
        }
        Ok(())
    }

    pub(crate) fn classify(&self, name: &OsStr) -> io::Result<Kind> {
        // O_PATH does not open the inode, so a device node or a fifo cannot
        // block or invoke a driver. O_NOFOLLOW plus O_PATH yields the symlink
        // itself on Linux; other kernels return ELOOP. Neither is a file.
        match self.open_at(name, O_PATH | O_NOFOLLOW | O_CLOEXEC) {
            Ok(fd) => {
                let file = unsafe { File::from_raw_fd(fd) };
                let kind = file.metadata()?.file_type();
                if kind.is_symlink() {
                    Ok(Kind::Symlink)
                } else if kind.is_dir() {
                    Ok(Kind::Dir)
                } else if kind.is_file() {
                    Ok(Kind::File)
                } else {
                    Ok(Kind::Other)
                }
            }
            Err(err) if is_eloop(&err) => Ok(Kind::Symlink),
            Err(err) => Err(err),
        }
    }

    pub(crate) fn entries(&self) -> io::Result<Vec<std::ffi::OsString>> {
        let proc = format!("/proc/self/fd/{}", self.raw());
        let mut names = Vec::new();
        for entry in fs::read_dir(proc)? {
            names.push(entry?.file_name());
        }
        Ok(names)
    }

    pub(crate) fn unlink(&self, name: &OsStr, directory: bool) -> io::Result<()> {
        let c = c_name(name)?;
        let flags = if directory { AT_REMOVEDIR } else { 0 };
        if unsafe { unlinkat(self.raw(), c.as_ptr(), flags) } < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::NotFound {
                return Ok(());
            }
            return Err(err);
        }
        Ok(())
    }

    pub(crate) fn rename_child(&self, from: &OsStr, to_dir: &Dir, to: &OsStr) -> io::Result<()> {
        rename_at(self, from, to_dir, to)
    }

    /// Rename `from` to `to` in this folder only if `to` doesn't exist (EEXIST otherwise), in one
    /// step. For a `from` no other program writes (a temp of this process's) only: a filesystem
    /// without RENAME_NOREPLACE gets a hard link (which also never replaces) and then `from`
    /// removed, as on main.
    pub(crate) fn rename_noreplace(&self, from: &OsStr, to: &OsStr) -> io::Result<()> {
        let (a, b) = (c_name(from)?, c_name(to)?);
        let Err(err) = noreplace_at(self, &a, self, &b) else { return Ok(()) };
        if !matches!(err.raw_os_error(), Some(22) | Some(38) | Some(95)) {
            return Err(err);
        }
        if unsafe { linkat(self.raw(), a.as_ptr(), self.raw(), b.as_ptr(), 0) } < 0 {
            return Err(io::Error::last_os_error());
        }
        self.unlink(from, false)
    }

    /// [`Dir::rename_noreplace`] into the folder `to_dir`, for any `from` (S1208 SF review r16,
    /// r20): a filesystem without RENAME_NOREPLACE fails it ([`no_noreplace`]) and `from` stays
    /// where it is, as it was. No fallback can retire `from` there without risking a file put at
    /// its name, or at a kept name, in between.
    pub(crate) fn rename_noreplace_to(&self, from: &OsStr, to_dir: &Dir, to: &OsStr) -> io::Result<()> {
        let (a, b) = (c_name(from)?, c_name(to)?);
        let Err(err) = noreplace_at(self, &a, to_dir, &b) else { return Ok(()) };
        if matches!(err.raw_os_error(), Some(22) | Some(38) | Some(95)) {
            return Err(no_noreplace());
        }
        Err(err)
    }

    /// Swap `a` and `b` in this folder in one step. `Ok(false)` when the filesystem can't.
    pub(crate) fn exchange(&self, a: &OsStr, b: &OsStr) -> io::Result<bool> {
        let (x, y) = (c_name(a)?, c_name(b)?);
        if unsafe { renameat2(self.raw(), x.as_ptr(), self.raw(), y.as_ptr(), RENAME_EXCHANGE) } == 0 {
            return Ok(true);
        }
        let err = io::Error::last_os_error();
        if matches!(err.raw_os_error(), Some(22) | Some(38) | Some(95)) {
            return Ok(false);
        }
        Err(err)
    }

    pub(crate) fn create_new(&self, name: &OsStr) -> io::Result<File> {
        let fd = self.open_at(name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC)?;
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    pub(crate) fn open_file(&self, name: &OsStr) -> io::Result<File> {
        let fd = self.open_at(name, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)?;
        let file = unsafe { File::from_raw_fd(fd) };
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
        }
        Ok(file)
    }

    /// Remove the file `name`: `unlinkat`, as before.
    pub(crate) fn remove_file(&self, name: &OsStr) -> io::Result<()> {
        self.unlink(name, false)
    }

    fn open_at(&self, name: &OsStr, flags: i32) -> io::Result<i32> {
        let c = c_name(name)?;
        let fd = unsafe { openat(self.raw(), c.as_ptr(), flags, 0o644) };
        if fd < 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(fd)
        }
    }
}

#[cfg(windows)]
impl Dir {
    /// The drive or share `path` is on (`C:\`, `\\server\share\`), where a chain starts.
    fn anchor(path: &Path) -> Result<Self, String> {
        let mut root = PathBuf::new();
        for component in path.components() {
            match component {
                Component::Prefix(_) | Component::RootDir => root.push(component.as_os_str()),
                _ => break,
            }
        }
        Self::open_path(&root).map_err(map_io)
    }

    /// The vault folder itself, by path (the trusted anchor; it may be reached through a link).
    pub(crate) fn open_path(path: &Path) -> io::Result<Self> {
        Ok(Self {
            file: crate::win::open_folder(path)?,
            up: None,
        })
    }

    /// A folder opened to be moved or removed through its handle ([`crate::win::pin_folder_at`]).
    fn pinned(file: File) -> Self {
        Self { file, up: None }
    }

    /// Move this folder (opened with `DELETE` access) to `name` in `to`, through its handle, never
    /// replacing (S1208 SF review r8).
    fn move_to(&self, to: &Dir, name: &OsStr) -> io::Result<()> {
        crate::win::rename_handle(&self.file, &to.file, name, false)
    }

    /// The folder `listed` in this one, held as [`Self::open_dir_child`] holds one, only while it
    /// is the folder listed (S1208 SF review r8); `None` when it is gone or is another folder now.
    fn open_listed_child(&self, listed: &crate::win::Listed) -> Result<Option<Self>, String> {
        match crate::win::hold_listed_folder_at(&self.file, listed) {
            Ok(file) => Ok(Some(Self { file, up: Some(std::rc::Rc::new(self.try_clone().map_err(map_io)?)) })),
            Err(err) if is_missing(&err) || err.kind() == io::ErrorKind::Other => Ok(None),
            Err(err) => Err(map_io(err)),
        }
    }

    /// Windows cannot flush a folder's entries (`FlushFileBuffers` needs a folder opened for
    /// writing), so a rename is as durable as NTFS's own journal makes it. The files are flushed
    /// before they are renamed.
    pub(crate) fn sync(&self) -> io::Result<()> {
        Ok(())
    }

    fn try_clone(&self) -> io::Result<Self> {
        Ok(Self {
            file: self.file.try_clone()?,
            up: self.up.clone(),
        })
    }

    /// The folder `name` in this one, held (S1208 SF review r8: [`crate::win::hold_folder_at`],
    /// so no other program can move or delete it while it is open), with this one kept open above
    /// it.
    pub(crate) fn open_dir_child(&self, name: &OsStr) -> io::Result<Self> {
        Ok(Self {
            file: crate::win::hold_folder_at(&self.file, name)?,
            up: Some(std::rc::Rc::new(self.try_clone()?)),
        })
    }

    pub(crate) fn mkdir(&self, name: &OsStr) -> io::Result<()> {
        match crate::win::create_folder_at(&self.file, name) {
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Ok(()),
            other => other,
        }
    }

    /// The entry itself, never what a link or junction leads to.
    pub(crate) fn classify(&self, name: &OsStr) -> io::Result<Kind> {
        Ok(match crate::win::classify_at(&self.file, name)? {
            crate::win::ChildKind::Link => Kind::Symlink,
            crate::win::ChildKind::Folder => Kind::Dir,
            crate::win::ChildKind::File => Kind::File,
        })
    }

    pub(crate) fn entries(&self) -> io::Result<Vec<std::ffi::OsString>> {
        crate::win::list_at(&self.file)
    }

    /// Remove the file `name` when it is one, through the handle it is told apart with
    /// ([`crate::win::remove_file_at`]; S1208 SF review r7): a folder, a link or nothing there is
    /// left.
    pub(crate) fn remove_file(&self, name: &OsStr) -> io::Result<()> {
        crate::win::remove_file_at(&self.file, name, None).map(drop)
    }

    /// The entries in this folder with their identities ([`crate::win::list_ids_at`]).
    pub(crate) fn listed(&self) -> io::Result<Vec<crate::win::Listed>> {
        crate::win::list_ids_at(&self.file)
    }

    /// Remove the file `listed` only while it is the file listed ([`crate::win::remove_file_at`];
    /// S1208 SF review r8). `Ok(false)`: it was left.
    pub(crate) fn remove_listed_file(&self, listed: &crate::win::Listed) -> io::Result<bool> {
        crate::win::remove_file_at(&self.file, &listed.name, Some(listed))
    }

    /// A new file `name` for writing, only while nothing has the name, held from then on: no other
    /// program can write to it, rename it or delete it while it is open ([`crate::win::create_held_at`];
    /// S1208 SF review r7). Published with [`Self::publish`] or removed with [`crate::win::dispose`].
    pub(crate) fn create_held(&self, name: &OsStr) -> io::Result<File> {
        crate::win::create_held_at(&self.file, name)
    }

    /// Give the open file `file` ([`Self::create_held`]) the name `name` in this folder through its
    /// handle; `replace` replaces a file there, otherwise one there is `AlreadyExists`.
    pub(crate) fn publish(&self, file: &File, name: &OsStr, replace: bool) -> io::Result<()> {
        crate::win::rename_handle(file, &self.file, name, replace)
    }

    /// The folder `name`, opened to be removed ([`crate::win::pin_folder_at`]): never through a
    /// link, and no other program can move or delete it while it is open.
    fn pin_dir_child(&self, name: &OsStr) -> io::Result<Self> {
        Ok(Self::pinned(crate::win::pin_folder_at(&self.file, name, None)?))
    }

    /// Empty this folder ([`Self::pin_dir_child`]) and remove it, through its handle
    /// ([`crate::win::remove_children`]).
    fn remove_pinned(self) -> io::Result<()> {
        crate::win::remove_children(&self.file, Path::new(""))?;
        crate::win::dispose(&self.file)
    }

    pub(crate) fn open_file(&self, name: &OsStr) -> io::Result<File> {
        let file = crate::win::open_file_at(&self.file, name)?;
        if !file.metadata()?.is_file() {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
        }
        Ok(file)
    }
}

#[cfg(unix)]
fn rename_at(from_dir: &Dir, from: &OsStr, to_dir: &Dir, to: &OsStr) -> io::Result<()> {
    let left = c_name(from)?;
    let right = c_name(to)?;
    if unsafe { renameat(from_dir.raw(), left.as_ptr(), to_dir.raw(), right.as_ptr()) } < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(unix)]
fn c_name(name: &OsStr) -> io::Result<CString> {
    CString::new(name.as_bytes()).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "nul in name"))
}

#[cfg(unix)]
fn ident(file: &File) -> io::Result<(u64, u64)> {
    let meta = file.metadata()?;
    Ok((meta.dev(), meta.ino()))
}

/// Windows: the full identity ([`crate::win::file_key`]: 128 bits where the file system has them,
/// a placeholder id refused), never the 64-bit index alone (S1208 SF review r8).
#[cfg(windows)]
fn ident(file: &File) -> io::Result<crate::win::Key> {
    crate::win::file_key(file)
}

pub(crate) fn is_missing(err: &io::Error) -> bool {
    err.kind() == io::ErrorKind::NotFound || err.raw_os_error() == Some(2)
}

#[cfg(unix)]
fn is_eloop(err: &io::Error) -> bool {
    err.raw_os_error() == Some(40)
}

/// Windows: a link or junction [`crate::win`] refused to follow.
#[cfg(windows)]
fn is_eloop(err: &io::Error) -> bool {
    err.raw_os_error() == Some(crate::win::ERROR_CANT_RESOLVE_FILENAME)
}

/// O_DIRECTORY|O_NOFOLLOW on a symlink is ENOTDIR (20) on this kernel and ELOOP
/// (40) on others. A regular file is also ENOTDIR. Neither may be treated as missing.
#[cfg(unix)]
pub(crate) fn is_not_dir(err: &io::Error) -> bool {
    is_eloop(err) || err.raw_os_error() == Some(20)
}

/// Windows: a link or junction, or a file where a folder was opened ([`crate::win`]).
#[cfg(windows)]
pub(crate) fn is_not_dir(err: &io::Error) -> bool {
    is_eloop(err) || err.raw_os_error() == Some(crate::win::ERROR_DIRECTORY)
}

fn map_io(err: io::Error) -> String {
    if is_not_dir(&err) {
        "file recovery refused to follow a symlink".into()
    } else {
        err.to_string()
    }
}

fn is_absent_msg(err: &str) -> bool {
    err.ends_with("(os error 2)") || err.contains("No such file") || cfg!(windows) && err.ends_with("(os error 3)")
}

/// A settings file's JSON through the same anchored, no-link reads as the config commands
/// (`config_io`): `Ok(None)` when missing or not JSON, `Err` when it can't be read.
fn json_value(vault_root: &Path, name: &str) -> Result<Option<serde_json::Value>, String> {
    Ok(crate::config_io::read(vault_root, name)?.and_then(|text| serde_json::from_str(&text).ok()))
}

fn vault_key(vault: &Path) -> String {
    let raw = vault.to_string_lossy();
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in raw.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    let name: String = vault
        .file_name()
        .map(|n| {
            n.to_string_lossy()
                .chars()
                .map(|c| {
                    if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                        c
                    } else {
                        '_'
                    }
                })
                .take(40)
                .collect()
        })
        .unwrap_or_default();
    let name = if name.is_empty() { "vault".to_string() } else { name };
    format!("{name}-{hash:016x}")
}

fn with_lock<T>(f: impl FnOnce() -> T) -> T {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

static LOCK: Mutex<()> = Mutex::new(());

struct SaveBody {
    config_dir: PathBuf,
    vault_root: PathBuf,
    path: String,
    content: Option<String>,
    safeguard: Option<String>,
}

enum Item {
    Save(SaveBody),
    Rename {
        config_dir: PathBuf,
        vault_root: PathBuf,
        from: String,
        to: String,
    },
    Clear {
        config_dir: PathBuf,
        vault_root: PathBuf,
        ack: Option<Sender<Result<(), String>>>,
    },
    Preserve {
        config_dir: PathBuf,
        vault_root: PathBuf,
        path: String,
        text: String,
        ack: Option<Sender<Result<(), String>>>,
    },
    Maintain {
        config_dir: PathBuf,
        vault_root: PathBuf,
    },
}

struct Shared {
    items: VecDeque<Item>,
    wake: SyncSender<()>,
}

/// True once `now` has reached `deadline`. An early wake must not move `deadline`.
fn maintenance_ready(now: Instant, deadline: Instant) -> bool {
    now >= deadline
}

fn next_maintenance(now: Instant) -> Instant {
    now + MAINTAIN_EVERY
}

fn enqueue(item: Item) {
    let Some(shared) = shared() else {
        fail_ack(item, "file recovery: snapshot worker is gone");
        return;
    };
    let displaced = {
        let mut guard = shared.lock().unwrap_or_else(|e| e.into_inner());
        let displaced = push_item(&mut guard.items, item);
        let _ = guard.wake.try_send(());
        displaced
    };
    // Dropped after the lock, so a stalled worker cannot pin every replaced body.
    drop(displaced);
}

fn fail_ack(item: Item, err: &str) {
    match item {
        Item::Clear { ack, .. } | Item::Preserve { ack, .. } => {
            if let Some(ack) = ack {
                let _ = ack.send(Err(err.into()));
            }
        }
        _ => eprintln!("{err}"),
    }
}

fn take_text(displaced: &mut Vec<String>, text: Option<String>) {
    if let Some(text) = text {
        displaced.push(text);
    }
}

/// Returns the note bodies this call displaced. The caller drops them after releasing the queue lock.
fn push_item(items: &mut VecDeque<Item>, mut item: Item) -> Vec<String> {
    let mut displaced = Vec::new();
    if let Item::Save(save) = item {
        if let Some(index) = coalesce_index(items, &save) {
            if let Some(Item::Save(existing)) = items.get_mut(index) {
                take_text(&mut displaced, existing.content.take());
                take_text(&mut displaced, existing.safeguard.take());
                existing.content = save.content;
                existing.safeguard = save.safeguard;
                existing.config_dir = save.config_dir;
                existing.vault_root = save.vault_root;
            }
            return displaced;
        }
        item = Item::Save(save);
    }
    if let Item::Maintain { vault_root, .. } = &item {
        if let Some(index) = items.iter().position(|queued| {
            matches!(queued, Item::Maintain { vault_root: root, .. } if root == vault_root)
        }) {
            items.remove(index);
        }
    }
    while items.len() >= QUEUE_CAP {
        if let Some(index) = items.iter().position(|queued| matches!(queued, Item::Save(_))) {
            if let Some(Item::Save(save)) = items.remove(index) {
                take_text(&mut displaced, save.content);
                take_text(&mut displaced, save.safeguard);
            }
            continue;
        }
        match item {
            Item::Save(_) => {
                eprintln!("file recovery: dropped a snapshot; history queue is full");
            }
            Item::Maintain { .. } => {}
            other => fail_ack(other, "file recovery queue is full"),
        }
        return displaced;
    }
    items.push_back(item);
    displaced
}

fn coalesce_index(items: &VecDeque<Item>, save: &SaveBody) -> Option<usize> {
    for (index, item) in items.iter().enumerate().rev() {
        match item {
            Item::Save(existing)
                if existing.vault_root == save.vault_root && existing.path == save.path =>
            {
                return Some(index);
            }
            Item::Rename { vault_root, from, to, .. }
                if vault_root == &save.vault_root && path_hits(&save.path, from, to) =>
            {
                return None;
            }
            Item::Clear { vault_root, .. } if vault_root == &save.vault_root => return None,
            Item::Preserve { vault_root, path, .. }
                if vault_root == &save.vault_root && path == &save.path =>
            {
                return None;
            }
            _ => {}
        }
    }
    None
}

fn path_hits(path: &str, from: &str, to: &str) -> bool {
    let under = |prefix: &str| path == prefix || path.starts_with(&format!("{prefix}/"));
    under(from) || under(to)
}

fn shared() -> Option<&'static Mutex<Shared>> {
    static SHARED: OnceLock<Option<Mutex<Shared>>> = OnceLock::new();
    SHARED
        .get_or_init(|| {
            let (wake, rx) = mpsc::sync_channel(1);
            match std::thread::Builder::new()
                .name("file-recovery".into())
                .spawn(move || worker(rx))
            {
                Ok(_) => Some(Mutex::new(Shared {
                    items: VecDeque::new(),
                    wake,
                })),
                Err(err) => {
                    eprintln!("file recovery: {err}");
                    None
                }
            }
        })
        .as_ref()
}

fn run_maintenance(seen: &[(PathBuf, PathBuf)]) {
    for (config_dir, vault_root) in seen {
        let store = Store::new(config_dir, vault_root);
        let policy = policy_from_vault(vault_root);
        if let Err(err) = maintain(&store, now_ms(), &policy) {
            eprintln!("file recovery: {err}");
        }
    }
}

fn worker(rx: Receiver<()>) {
    let mut seen: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut deadline = next_maintenance(Instant::now());
    loop {
        let now = Instant::now();
        let wait = if maintenance_ready(now, deadline) {
            Duration::ZERO
        } else {
            deadline.saturating_duration_since(now)
        };
        let woken = rx.recv_timeout(wait);
        loop {
            let next = {
                let shared = shared().expect("worker started");
                let mut guard = shared.lock().unwrap_or_else(|e| e.into_inner());
                guard.items.pop_front()
            };
            let Some(item) = next else { break };
            remember(&mut seen, &item);
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| apply_item(item)));
            // A queue that keeps refilling still promotes and expires once the deadline is due.
            // An early wake leaves `deadline` where it is.
            if maintenance_ready(Instant::now(), deadline) {
                run_maintenance(&seen);
                deadline = next_maintenance(Instant::now());
            }
        }
        if maintenance_ready(Instant::now(), deadline) {
            run_maintenance(&seen);
            deadline = next_maintenance(Instant::now());
        }
        if matches!(woken, Err(mpsc::RecvTimeoutError::Disconnected)) {
            break;
        }
    }
}

fn remember(seen: &mut Vec<(PathBuf, PathBuf)>, item: &Item) {
    let pair = match item {
        Item::Save(save) => (save.config_dir.clone(), save.vault_root.clone()),
        Item::Rename { config_dir, vault_root, .. }
        | Item::Clear { config_dir, vault_root, .. }
        | Item::Preserve { config_dir, vault_root, .. }
        | Item::Maintain { config_dir, vault_root, .. } => (config_dir.clone(), vault_root.clone()),
    };
    if !seen.contains(&pair) {
        seen.push(pair);
    }
}

fn apply_item(item: Item) {
    let result = match item {
        Item::Save(save) => apply_save(save),
        Item::Rename { config_dir, vault_root, from, to } => {
            relocate(&Store::new(&config_dir, &vault_root), &from, &to)
        }
        Item::Clear { config_dir, vault_root, ack } => {
            let result = clear(&Store::new(&config_dir, &vault_root));
            if let Some(ack) = ack {
                let _ = ack.send(result);
            }
            return;
        }
        Item::Preserve { config_dir, vault_root, path, text, ack } => {
            let store = Store::new(&config_dir, &vault_root);
            let policy = policy_from_vault(&vault_root);
            let result = preserve(&store, &path, &text, now_ms(), &policy);
            if let Some(ack) = ack {
                let _ = ack.send(result);
            }
            return;
        }
        Item::Maintain { config_dir, vault_root } => {
            let store = Store::new(&config_dir, &vault_root);
            let policy = policy_from_vault(&vault_root);
            maintain(&store, now_ms(), &policy)
        }
    };
    if let Err(err) = result {
        eprintln!("file recovery: {err}");
    }
}

fn apply_save(save: SaveBody) -> Result<(), String> {
    let store = Store::new(&save.config_dir, &save.vault_root);
    let policy = policy_from_vault(&save.vault_root);
    let now = now_ms();
    match (save.content, save.safeguard) {
        (None, None) => Ok(()),
        (Some(content), previous) => record(&store, &save.path, previous.as_deref(), &content, now, &policy),
        // The note itself was over the handoff cap. Keep the replaced text only.
        (None, Some(previous)) => record(&store, &save.path, Some(&previous), &previous, now, &policy),
    }
}

#[cfg(test)]
fn take_items(items: &mut VecDeque<Item>) -> Vec<Item> {
    items.drain(..).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::tmp_dir;

    /// Tests: the numbers of the damaged files ([`DAMAGED`]) in `folder` holding exactly `bytes`
    /// (S1208 SF review r16).
    fn damaged_holding(folder: &Path, bytes: impl AsRef<[u8]>) -> Vec<u64> {
        let mut ids: Vec<u64> = fs::read_dir(folder)
            .unwrap()
            .flatten()
            .filter_map(|entry| {
                let id = entry.file_name().to_str()?.strip_suffix(DAMAGED)?.parse::<u64>().ok()?;
                (fs::read(entry.path()).ok()? == bytes.as_ref()).then_some(id)
            })
            .collect();
        ids.sort();
        ids
    }

    /// Tests: the pending body's name (S1208 SF review r15: framed bodies have their own on Windows).
    #[cfg(windows)]
    const SLOT: &str = PENDING;
    #[cfg(not(windows))]
    const SLOT: &str = "pending.snap";
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::symlink;

    fn fast() -> Policy {
        Policy {
            interval_ms: 0,
            retention_ms: 365 * 24 * 60 * 60 * 1000,
            ..Policy::default()
        }
    }

    fn files_under(root: &Path) -> Vec<String> {
        let mut out = Vec::new();
        fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
            let Ok(rd) = fs::read_dir(dir) else { return };
            for entry in rd.flatten() {
                let path = entry.path();
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if meta.file_type().is_symlink() {
                    out.push(format!("link:{rel}"));
                } else if meta.is_dir() {
                    out.push(format!("dir:{rel}"));
                    walk(root, &path, out);
                } else {
                    out.push(rel);
                }
            }
        }
        walk(root, root, &mut out);
        out.sort();
        out
    }

    fn texts(store: &Store, rel: &str, now: u64, policy: &Policy) -> Vec<String> {
        let files = list(store, now, policy).unwrap();
        let Some(file) = files.into_iter().find(|f| f.path == rel) else {
            return Vec::new();
        };
        file.snapshots
            .into_iter()
            .map(|s| read(store, rel, s.id).unwrap())
            .collect()
    }

    #[test]
    fn latest_text_is_captured_when_due_and_the_safeguard_does_not_use_the_interval() {
        let vault = tmp_dir("fr-interval-v");
        let hist = tmp_dir("fr-interval-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy {
            interval_ms: DEFAULT_INTERVAL_MS,
            ..fast()
        };
        let t0 = 1_700_000_000_000;
        record(&store, "A.md", Some("A"), "B", t0, &policy).unwrap();
        let first = texts(&store, "A.md", t0, &policy);
        assert!(first.contains(&"A".to_string()), "safeguard of the replaced text: {first:?}");
        assert!(first.contains(&"B".to_string()), "the saved text is captured immediately when nothing periodic exists yet: {first:?}");
        record(&store, "A.md", Some("B"), "C", t0 + 60_000, &policy).unwrap();
        record(&store, "A.md", Some("C"), "D", t0 + 120_000, &policy).unwrap();
        let waiting = texts(&store, "A.md", t0 + 120_000, &policy);
        assert!(!waiting.contains(&"C".to_string()) && !waiting.contains(&"D".to_string()), "{waiting:?}");
        maintain(&store, t0 + DEFAULT_INTERVAL_MS, &policy).unwrap();
        let due = texts(&store, "A.md", t0 + DEFAULT_INTERVAL_MS, &policy);
        assert!(due.contains(&"D".to_string()), "the trailing capture is the latest text, not the one discarded inside the window: {due:?}");
        assert!(!due.contains(&"C".to_string()), "{due:?}");
        record(&store, "A.md", Some("D"), "D", t0 + DEFAULT_INTERVAL_MS * 3, &policy).unwrap();
        let again = texts(&store, "A.md", t0 + DEFAULT_INTERVAL_MS * 3, &policy);
        assert_eq!(again.iter().filter(|text| text.as_str() == "D").count(), 1);
    }

    #[test]
    fn age_prunes_snapshots_older_than_retention() {
        let vault = tmp_dir("fr-age-v");
        let hist = tmp_dir("fr-age-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = 30 * day;
        let policy = Policy {
            interval_ms: 0,
            retention_ms: 7 * day,
            ..fast()
        };
        record(&store, "A.md", Some("old"), "old", now - 8 * day, &policy).unwrap();
        record(&store, "A.md", Some("mid"), "mid", now - day, &policy).unwrap();
        record(&store, "A.md", Some("new"), "new", now, &policy).unwrap();
        assert_eq!(texts(&store, "A.md", now, &policy), vec!["new".to_string(), "mid".to_string()]);
    }

    #[test]
    fn size_cap_drops_the_oldest_snapshots_and_empty_ones_are_not_free() {
        let vault = tmp_dir("fr-size-v");
        let hist = tmp_dir("fr-size-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy {
            interval_ms: 0,
            max_total_bytes: 25,
            max_note_bytes: 100,
            entry_overhead: 0,
            ..fast()
        };
        let body = |c: char| c.to_string().repeat(10);
        for (i, c) in ['a', 'b', 'c', 'd'].into_iter().enumerate() {
            let text = body(c);
            record(&store, "A.md", Some(&text), &text, (i as u64) + 1, &policy).unwrap();
        }
        let files = list(&store, 10, &policy).unwrap();
        let snaps = &files[0].snapshots;
        let total: u64 = snaps.iter().map(|s| s.size).sum();
        assert!(total <= 25, "{total}");
        assert_eq!(texts(&store, "A.md", 10, &policy), vec![body('d'), body('c')]);

        let empty = Policy {
            interval_ms: 0,
            max_total_bytes: DEFAULT_ENTRY_OVERHEAD,
            entry_overhead: DEFAULT_ENTRY_OVERHEAD,
            max_entries: 8,
            ..fast()
        };
        record(&store, "Empty.md", None, "", 20, &empty).unwrap();
        record(&store, "Other.md", None, "", 21, &empty).unwrap();
        let files = list(&store, 30, &empty).unwrap();
        let empty_files: Vec<_> = files.into_iter().filter(|f| f.path == "Empty.md" || f.path == "Other.md").collect();
        let kept: u64 = empty_files.iter().map(|f| f.snapshots.len() as u64).sum();
        assert_eq!(kept, 1, "two empty snapshots cost two overhead units");
    }

    #[test]
    fn entry_cap_drops_the_oldest_even_when_bytes_fit() {
        let vault = tmp_dir("fr-entries-v");
        let hist = tmp_dir("fr-entries-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy {
            interval_ms: 0,
            max_total_bytes: 10_000_000,
            entry_overhead: 0,
            max_entries: 2,
            ..fast()
        };
        for i in 1..=4 {
            let text = format!("n{i}");
            record(&store, "A.md", Some(&text), &text, i, &policy).unwrap();
        }
        assert_eq!(texts(&store, "A.md", 10, &policy), vec!["n4".to_string(), "n3".to_string()]);
    }

    #[test]
    fn rename_moves_a_note_and_a_folder_and_merges() {
        let vault = tmp_dir("fr-rename-v");
        let hist = tmp_dir("fr-rename-h");
        let before = files_under(&vault.path);
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = fast();
        record(&store, "A.md", Some("from-a"), "na", 1, &policy).unwrap();
        record(&store, "Sub/C.md", Some("from-c"), "nc", 2, &policy).unwrap();
        relocate(&store, "A.md", "Sub/B.md").unwrap();
        assert!(texts(&store, "A.md", 10, &policy).is_empty());
        let moved = texts(&store, "Sub/B.md", 10, &policy);
        assert!(moved.contains(&"from-a".to_string()) && moved.contains(&"na".to_string()), "{moved:?}");
        relocate(&store, "Sub", "Other").unwrap();
        assert!(texts(&store, "Other/B.md", 10, &policy).contains(&"from-a".to_string()));
        assert!(texts(&store, "Other/C.md", 10, &policy).contains(&"from-c".to_string()));
        assert!(texts(&store, "Sub/B.md", 10, &policy).is_empty());

        record(&store, "Left.md", Some("left"), "x", 3, &policy).unwrap();
        record(&store, "Right.md", Some("right"), "y", 4, &policy).unwrap();
        relocate(&store, "Left.md", "Right.md").unwrap();
        let right = texts(&store, "Right.md", 10, &policy);
        assert!(right.contains(&"left".to_string()) && right.contains(&"right".to_string()), "{right:?}");
        assert_eq!(files_under(&vault.path), before, "rename must not write in the vault");
    }

    /// Snapshots and pending text of `A.md` (two snapshots and a pending revision) and of
    /// `Sub/B.md` (two snapshots), for the case-only rename tests.
    fn history_with_pending(store: &Store) {
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        record(store, "A.md", Some("first"), "second", 1, &slow).unwrap();
        record(store, "A.md", Some("second"), "third", 2, &slow).unwrap();
        record(store, "Sub/B.md", Some("b1"), "b2", 3, &slow).unwrap();
    }

    /// Tests: the text of the pending body at `path`; on Windows without its header (S1208 SF review
    /// r14, [`body_bytes`]).
    fn read_pending(path: &Path) -> io::Result<String> {
        #[cfg(windows)]
        return fs::read(path).map(|bytes| String::from_utf8_lossy(&parse_body(bytes).content).into_owned());
        #[cfg(not(windows))]
        fs::read_to_string(path)
    }

    fn pending_text(hist: &Path, rel: &str) -> String {
        read_pending(&hist.join("notes").join(rel).join(SLOT)).unwrap()
    }

    #[test]
    fn a_history_moved_onto_itself_keeps_its_snapshots_and_pending_text() {
        // S1208 SF review r1: on a volume that ignores case, renaming `a.md` to `A.md` finds the
        // source folder as its own destination, and merging it into itself then clearing the
        // source erased it. Linux has one name per folder, so the move here reaches that folder
        // by its own name, which is the case that rename meets.
        let vault = tmp_dir("fr-self-v");
        let hist = tmp_dir("fr-self-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        history_with_pending(&store);
        let before = files_under(&hist.path);
        assert!(before.iter().any(|f| f.ends_with("A.md/pending.snap")), "{before:?}");
        let root = open_existing(&store.history_root).unwrap().unwrap();
        let notes = open_notes(&root, false).unwrap().unwrap();
        for name in ["A.md", "Sub"] {
            #[cfg(not(windows))]
            {
                let src = open_rel(&notes, name, false).unwrap().unwrap();
                move_history(&src, &notes, OsStr::new(name), &notes, OsStr::new(name)).unwrap();
            }
            #[cfg(windows)]
            move_history(notes.pin_dir_child(OsStr::new(name)).unwrap(), OsStr::new(name), &notes, OsStr::new(name)).unwrap();
        }
        assert_eq!(files_under(&hist.path), before);
        assert_eq!(pending_text(&hist.path, "A.md"), "third");
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        assert_eq!(texts(&store, "A.md", 3, &slow), vec!["second".to_string(), "first".to_string()]);
        assert_eq!(texts(&store, "Sub/B.md", 4, &slow), vec!["b2".to_string(), "b1".to_string()]);
    }

    /// Windows (NTFS ignores case): a case-only rename of a note and of a folder keeps every
    /// snapshot and the pending text under the new spelling. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_case_only_rename_keeps_the_history_on_windows() {
        let vault = tmp_dir("fr-case-v");
        let hist = tmp_dir("fr-case-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        history_with_pending(&store);
        relocate(&store, "A.md", "a.md").unwrap();
        relocate(&store, "Sub", "sub").unwrap();
        let names = fs::read_dir(hist.path.join("notes")).unwrap().map(|e| e.unwrap().file_name()).collect::<Vec<_>>();
        assert!(names.contains(&"a.md".into()) && names.contains(&"sub".into()), "{names:?}");
        assert_eq!(pending_text(&hist.path, "a.md"), "third");
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        assert_eq!(texts(&store, "a.md", 3, &slow), vec!["second".to_string(), "first".to_string()]);
        assert_eq!(texts(&store, "sub/B.md", 4, &slow), vec!["b2".to_string(), "b1".to_string()]);
    }

    /// Windows: a junction anywhere in the history's chain is refused, and nothing is written or
    /// deleted where it leads (S1208 SF review r1). Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_junction_in_the_history_is_refused_on_windows() {
        let vault = tmp_dir("fr-junction-v");
        let hist = tmp_dir("fr-junction-h");
        let outside = tmp_dir("fr-junction-out");
        fs::create_dir_all(outside.path.join("A.md")).unwrap();
        fs::write(outside.path.join("A.md/1.snap"), "outside").unwrap();
        crate::fsutil::junction(&outside.path, &hist.path.join("notes"));
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let before = files_under(&outside.path);
        assert!(record(&store, "A.md", Some("old"), "new", 1, &fast()).is_err());
        assert!(relocate(&store, "A.md", "B.md").is_err());
        assert!(list(&store, 2, &fast()).is_err());
        assert_eq!(files_under(&outside.path), before);
        // A clear refuses it (a junction is removed as a file, which Windows refuses for a folder
        // link), and neither the junction nor what it leads to is touched (S1208 SF review r2).
        assert!(clear(&store).is_err());
        assert_eq!(files_under(&outside.path), before);
        assert_eq!(fs::read_to_string(outside.path.join("A.md/1.snap")).unwrap(), "outside");
        assert!(fs::symlink_metadata(hist.path.join("notes")).is_ok());
    }

    /// Windows: a folder handle keeps its place when a folder above it is moved and a junction
    /// put in its stead; Windows may also refuse that move while the handle is open. Either way
    /// nothing reaches the junction's target (S1208 SF review r1). Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_folder_handle_ignores_a_junction_put_above_it_on_windows() {
        let hist = tmp_dir("fr-swap-h");
        let outside = tmp_dir("fr-swap-out");
        fs::create_dir_all(outside.path.join("b")).unwrap();
        fs::create_dir_all(hist.path.join("a/b")).unwrap();
        let held = open_existing(&hist.path.join("a/b")).unwrap().unwrap();
        let moved = fs::rename(hist.path.join("a"), hist.path.join("moved")).is_ok();
        if moved {
            crate::fsutil::junction(&outside.path, &hist.path.join("a"));
        }
        let mut file = held.create_held(OsStr::new("x")).unwrap();
        file.write_all(b"x").unwrap();
        held.mkdir(OsStr::new("y")).unwrap();
        held.publish(&file, OsStr::new("z"), false).unwrap();
        drop(file);
        assert_eq!(held.entries().unwrap().len(), 2);
        held.remove_file(OsStr::new("z")).unwrap();
        let home = hist.path.join(if moved { "moved/b" } else { "a/b" });
        assert!(home.join("y").is_dir() && !home.join("z").exists());
        assert!(files_under(&outside.path) == vec!["dir:b".to_string()], "{:?}", files_under(&outside.path));
    }

    #[test]
    fn deleted_notes_keep_their_snapshots_outside_the_vault() {
        let vault = tmp_dir("fr-delete-v");
        let hist = tmp_dir("fr-delete-h");
        let note = vault.path.join("A.md");
        fs::write(&note, "live").unwrap();
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let before = files_under(&vault.path);
        record(&store, "A.md", Some("saved"), "live", 5, &fast()).unwrap();
        assert_eq!(files_under(&vault.path), before, "a snapshot must not add a file in the vault");
        fs::remove_file(&note).unwrap();
        let kept = texts(&store, "A.md", 10, &fast());
        assert!(kept.contains(&"saved".to_string()) && kept.contains(&"live".to_string()), "{kept:?}");
        assert!(files_under(&vault.path).iter().all(|p| !p.ends_with(".snap")));
        assert!(!hist.path.starts_with(&vault.path));
    }

    #[cfg(unix)]
    #[test]
    fn nothing_is_written_through_a_symlink_or_inside_the_vault() {
        let vault = tmp_dir("fr-link-v");
        let hist = tmp_dir("fr-link-h");
        fs::write(vault.path.join("A.md"), "note").unwrap();
        fs::write(vault.path.join("secret"), "secret").unwrap();
        let before = files_under(&vault.path);

        let inside = Store::at(vault.path.join("snaps"), vault.path.clone());
        let err = record(&inside, "A.md", Some("x"), "y", 1, &fast()).unwrap_err();
        assert!(err.contains("inside the vault"), "{err}");
        assert!(!vault.path.join("snaps").exists());

        let link = hist.path.join("linked");
        symlink(vault.path.join("leak"), &link).unwrap();
        let via = Store::at(link, vault.path.clone());
        assert!(record(&via, "A.md", Some("x"), "y", 1, &fast()).is_err());
        assert!(!vault.path.join("leak").exists());

        let parent = hist.path.join("jump");
        symlink(&vault.path, &parent).unwrap();
        let nested = Store::at(parent.join("child"), vault.path.clone());
        assert!(record(&nested, "A.md", Some("x"), "y", 1, &fast()).is_err());

        let real = Store::at(hist.path.join("real"), vault.path.clone());
        fs::create_dir_all(real.history_root.join("notes")).unwrap();
        symlink(&vault.path, real.history_root.join("notes").join("A.md")).unwrap();
        assert!(record(&real, "A.md", Some("x"), "y", 1, &fast()).is_err());

        let planted = hist.path.join("planted");
        let store = Store::at(planted, vault.path.clone());
        record(&store, "A.md", Some("ok"), "ok", 7, &fast()).unwrap();
        let snap = store.history_root.join("notes").join("A.md").join("9.snap");
        symlink(vault.path.join("secret"), &snap).unwrap();
        assert!(record(&store, "A.md", Some("next"), "y", 9, &fast()).is_err());
        assert_eq!(fs::read_to_string(vault.path.join("secret")).unwrap(), "secret");
        assert!(fs::symlink_metadata(&snap).unwrap().file_type().is_symlink());

        record(&store, "../A.md", Some("nope"), "y", 9, &fast()).unwrap();
        record(&store, "pic.png", Some("nope"), "y", 9, &fast()).unwrap();
        record(&store, ".trash/A.md", Some("nope"), "y", 9, &fast()).unwrap();
        assert_eq!(files_under(&vault.path), before);
        assert_eq!(read(&store, "A.md", 7).unwrap(), "ok");
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_ancestors_are_not_followed_and_sentinels_stay() {
        let vault = tmp_dir("fr-anc-v");
        let scratch = tmp_dir("fr-anc-s");
        let outside = tmp_dir("fr-anc-out");
        fs::create_dir_all(outside.path.join("file-recovery").join("notes")).unwrap();
        fs::write(outside.path.join("sentinel"), "stay").unwrap();
        fs::write(outside.path.join("file-recovery").join("notes").join("keep"), "stay").unwrap();
        let config = scratch.path.join("config");
        fs::create_dir(&config).unwrap();
        symlink(outside.path.join("file-recovery"), config.join("file-recovery")).unwrap();
        let store = Store::new(&config, &vault.path);
        assert!(record(&store, "A.md", Some("x"), "y", 1, &fast()).is_err());
        assert!(list(&store, 10, &fast()).is_err());
        assert!(clear(&store).is_err());
        assert_eq!(fs::read_to_string(outside.path.join("sentinel")).unwrap(), "stay");
        assert_eq!(fs::read_to_string(outside.path.join("file-recovery").join("notes").join("keep")).unwrap(), "stay");

        let real = Store::at(scratch.path.join("real"), vault.path.clone());
        record(&real, "Kept.md", Some("kept"), "kept", 2, &fast()).unwrap();
        let target = tmp_dir("fr-anc-notes");
        fs::write(target.path.join("sentinel"), "stay").unwrap();
        fs::create_dir_all(target.path.join("A.md")).unwrap();
        fs::write(target.path.join("A.md").join("1.snap"), "secret").unwrap();
        symlink(&target.path, real.history_root.join("notes").join("Sub")).unwrap();
        assert!(record(&real, "Sub/A.md", Some("x"), "y", 3, &fast()).is_err());
        assert!(relocate(&real, "Sub", "Other").is_err());
        assert!(relocate(&real, "Sub/A.md", "B.md").is_err());
        list(&real, 10, &fast()).unwrap();
        assert_eq!(fs::read_to_string(target.path.join("sentinel")).unwrap(), "stay");
        assert_eq!(fs::read_to_string(target.path.join("A.md").join("1.snap")).unwrap(), "secret");
        assert!(texts(&real, "Kept.md", 10, &fast()).contains(&"kept".to_string()));

        let notes_target = tmp_dir("fr-anc-notelink");
        fs::write(notes_target.path.join("sentinel"), "stay").unwrap();
        fs::create_dir_all(notes_target.path.join("A.md")).unwrap();
        fs::write(notes_target.path.join("A.md").join("4.snap"), "secret").unwrap();
        let linked = Store::at(scratch.path.join("linked-notes"), vault.path.clone());
        fs::create_dir_all(&linked.history_root).unwrap();
        symlink(&notes_target.path, linked.history_root.join("notes")).unwrap();
        assert!(list(&linked, 10, &fast()).is_err());
        assert!(record(&linked, "A.md", Some("x"), "y", 4, &fast()).is_err());
        clear(&linked).unwrap();
        assert_eq!(fs::read_to_string(notes_target.path.join("sentinel")).unwrap(), "stay");
        assert_eq!(fs::read_to_string(notes_target.path.join("A.md").join("4.snap")).unwrap(), "secret");
    }

    #[test]
    fn a_failing_snapshot_does_not_fail_the_save() {
        let vault = tmp_dir("fr-fail-v");
        let note = vault.path.join("A.md");
        let blocked = tmp_dir("fr-fail-h");
        let blocker = blocked.path.join("not-a-dir");
        fs::write(&blocker, "blocked").unwrap();
        let store = Store::at(blocker, vault.path.clone());
        let save = fs::write(&note, "saved").map_err(|e| e.to_string());
        let result = after_success(save, || record(&store, "A.md", Some("old"), "saved", 1, &fast()));
        assert!(result.is_ok());
        assert_eq!(fs::read_to_string(&note).unwrap(), "saved");
        assert_eq!(files_under(&vault.path), vec!["A.md".to_string()]);
    }

    #[cfg(unix)]
    #[test]
    fn clear_removes_history_and_refuses_a_symlink() {
        let vault = tmp_dir("fr-clear-v");
        let hist = tmp_dir("fr-clear-h");
        let store = Store::at(hist.path.join("h"), vault.path.clone());
        record(&store, "A.md", Some("keep"), "n", 1, &fast()).unwrap();
        clear(&store).unwrap();
        assert!(texts(&store, "A.md", 10, &fast()).is_empty());

        let target = tmp_dir("fr-clear-target");
        fs::write(target.path.join("secret"), "secret").unwrap();
        let link = hist.path.join("alias");
        symlink(&target.path, &link).unwrap();
        let aliased = Store::at(link, vault.path.clone());
        assert!(clear(&aliased).is_err());
        assert_eq!(fs::read_to_string(target.path.join("secret")).unwrap(), "secret");
    }

    #[test]
    fn saves_coalesce_and_clear_stays_after_earlier_saves() {
        let mut items = VecDeque::new();
        let vault = PathBuf::from("/tmp/vault");
        let config = PathBuf::from("/tmp/config");
        let first = push_item(&mut items, Item::Save(SaveBody {
            config_dir: config.clone(),
            vault_root: vault.clone(),
            path: "A.md".into(),
            content: Some("one".into()),
            safeguard: Some("zero".into()),
        }));
        assert!(first.is_empty());
        let displaced = push_item(&mut items, Item::Save(SaveBody {
            config_dir: config.clone(),
            vault_root: vault.clone(),
            path: "A.md".into(),
            content: Some("two".into()),
            safeguard: None,
        }));
        assert_eq!(items.len(), 1);
        assert!(displaced.iter().any(|text| text == "one"), "the replaced body is moved, not cloned: {displaced:?}");
        assert!(displaced.iter().any(|text| text == "zero"), "{displaced:?}");
        drop(displaced);
        push_item(&mut items, Item::Rename {
            config_dir: config.clone(),
            vault_root: vault.clone(),
            from: "A.md".into(),
            to: "B.md".into(),
        });
        push_item(&mut items, Item::Save(SaveBody {
            config_dir: config.clone(),
            vault_root: vault.clone(),
            path: "A.md".into(),
            content: Some("three".into()),
            safeguard: None,
        }));
        let (ack_tx, ack_rx) = mpsc::channel();
        push_item(&mut items, Item::Clear {
            config_dir: config,
            vault_root: vault,
            ack: Some(ack_tx),
        });
        let applied = take_items(&mut items);
        assert!(matches!(applied[0], Item::Save(_)));
        if let Item::Save(save) = &applied[0] {
            assert_eq!(save.content.as_deref(), Some("two"));
        }
        assert!(matches!(applied[1], Item::Rename { .. }));
        assert!(matches!(applied[2], Item::Save(_)));
        assert!(matches!(applied[3], Item::Clear { .. }));
        drop(applied);
        // The acknowledgement sender was dropped with the unapplied clear, so
        // the receiver sees a disconnect rather than a success that raced ahead.
        assert!(ack_rx.try_recv().is_err());
    }

    #[test]
    fn an_ordered_clear_drops_snapshots_queued_before_it() {
        let vault = tmp_dir("fr-order-v");
        let config = tmp_dir("fr-order-c");
        let mut items = VecDeque::new();
        push_item(&mut items, Item::Save(SaveBody {
            config_dir: config.path.clone(),
            vault_root: vault.path.clone(),
            path: "A.md".into(),
            content: Some("after".into()),
            safeguard: Some("before".into()),
        }));
        push_item(&mut items, Item::Rename {
            config_dir: config.path.clone(),
            vault_root: vault.path.clone(),
            from: "A.md".into(),
            to: "B.md".into(),
        });
        let (ack_tx, ack_rx) = mpsc::channel();
        push_item(&mut items, Item::Clear {
            config_dir: config.path.clone(),
            vault_root: vault.path.clone(),
            ack: Some(ack_tx),
        });
        push_item(&mut items, Item::Save(SaveBody {
            config_dir: config.path.clone(),
            vault_root: vault.path.clone(),
            path: "A.md".into(),
            content: Some("later".into()),
            safeguard: None,
        }));
        for item in take_items(&mut items) {
            apply_item(item);
        }
        assert!(ack_rx.recv_timeout(Duration::from_secs(2)).unwrap().is_ok());
        let store = Store::new(&config.path, &vault.path);
        let policy = Policy::default();
        let left = texts(&store, "A.md", now_ms().saturating_add(1), &policy);
        let right = texts(&store, "B.md", now_ms().saturating_add(1), &policy);
        assert!(left.contains(&"later".to_string()), "a save queued after clear is kept: {left:?}");
        assert!(!left.iter().any(|t| t == "before" || t == "after"), "{left:?}");
        assert!(right.is_empty(), "the renamed history was cleared: {right:?}");
    }

    #[test]
    fn normalize_editor_strips_a_bom_and_crlf_off_the_save_path() {
        assert_eq!(normalize_editor("\u{feff}before\r\nline\r\n"), "before\nline\n");
        assert_eq!(normalize_editor("plain\n"), "plain\n");
    }

    #[cfg(unix)]
    #[test]
    fn policy_reads_settings_and_does_not_follow_a_symlinked_grove() {
        let vault = tmp_dir("fr-policy");
        let grove = vault.path.join(".grove");
        fs::create_dir(&grove).unwrap();
        fs::write(grove.join("core-plugins.json"), r#"{"file-recovery": false, "other": true}"#).unwrap();
        fs::write(grove.join("file-recovery.json"), r#"{"interval": 12, "retention": 9}"#).unwrap();
        let policy = policy_from_vault(&vault.path);
        assert!(!policy.enabled);
        assert_eq!(policy.interval_ms, 12 * 60 * 1000);
        assert_eq!(policy.retention_ms, 9 * 24 * 60 * 60 * 1000);
        fs::write(grove.join("file-recovery.json"), r#"{"interval": 0, "retention": 9999}"#).unwrap();
        let policy = policy_from_vault(&vault.path);
        assert_eq!(policy.interval_ms, DEFAULT_INTERVAL_MS);
        assert_eq!(policy.retention_ms, DEFAULT_RETENTION_MS);

        let outside = tmp_dir("fr-policy-out");
        fs::create_dir(outside.path.join(".grove")).unwrap();
        fs::write(outside.path.join(".grove").join("core-plugins.json"), r#"{"file-recovery": false}"#).unwrap();
        fs::remove_dir_all(&grove).unwrap();
        symlink(outside.path.join(".grove"), &grove).unwrap();
        assert!(policy_from_vault(&vault.path).enabled);

        let store = Store::at(tmp_dir("fr-policy-h").path.clone(), vault.path.clone());
        record(&store, "A.md", Some("x"), "y", 1, &policy_from_vault(&vault.path)).unwrap();
        let off = Policy { enabled: false, ..fast() };
        record(&store, "B.md", Some("nope"), "y", 2, &off).unwrap();
        assert!(texts(&store, "B.md", 10, &fast()).is_empty());
    }

    #[test]
    fn policy_follows_obsidian_core_plugins_in_either_form() {
        let vault = tmp_dir("fr-policy-obsidian");
        let obsidian = vault.path.join(".obsidian");
        let grove = vault.path.join(".grove");
        fs::create_dir(&obsidian).unwrap();
        fs::create_dir(&grove).unwrap();
        // .grove's switch no longer counts once the vault is Obsidian's.
        fs::write(grove.join("core-plugins.json"), r#"{"file-recovery": false}"#).unwrap();
        assert!(policy_from_vault(&vault.path).enabled, "no core-plugins.json: on, as in Obsidian");
        fs::write(obsidian.join("core-plugins.json"), r#"{"file-explorer": true, "file-recovery": false}"#).unwrap();
        assert!(!policy_from_vault(&vault.path).enabled);
        fs::write(obsidian.join("core-plugins.json"), r#"{"file-recovery": true}"#).unwrap();
        assert!(policy_from_vault(&vault.path).enabled);
        fs::write(obsidian.join("core-plugins.json"), r#"["file-explorer", "global-search"]"#).unwrap();
        assert!(!policy_from_vault(&vault.path).enabled, "the list form names what is on");
        fs::write(obsidian.join("core-plugins.json"), r#"["file-explorer", "file-recovery"]"#).unwrap();
        assert!(policy_from_vault(&vault.path).enabled);
        // The interval and retention stay Grove's own.
        fs::write(grove.join("file-recovery.json"), r#"{"interval": 12}"#).unwrap();
        assert_eq!(policy_from_vault(&vault.path).interval_ms, 12 * 60 * 1000);
    }

    #[test]
    fn write_note_keeps_the_raw_text_it_replaced() {
        let dir = tmp_dir("fr-basis");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "before\r\nline\r\n").unwrap();
        vault.write_note("A.md", "after\n").unwrap();
        let (path, previous) = vault.take_recovery_previous().unwrap();
        assert_eq!(path, "A.md");
        assert_eq!(previous.as_deref(), Some("before\r\nline\r\n"));
        vault.create_note("Bom.md", "\u{feff}before\n").unwrap();
        vault.write_note("Bom.md", "after\n").unwrap();
        assert_eq!(vault.take_recovery_previous().unwrap().1.as_deref(), Some("\u{feff}before\n"));
        vault.write_note("New.md", "fresh\n").unwrap();
        assert_eq!(vault.take_recovery_previous().unwrap().1, None);
    }

    #[test]
    fn a_snapshot_is_written_off_the_caller_and_not_in_the_vault() {
        let vault = tmp_dir("fr-async-v");
        let cfg = tmp_dir("fr-async-c");
        fs::write(vault.path.join("A.md"), "now").unwrap();
        let before = files_under(&vault.path);
        submit_save(cfg.path.clone(), vault.path.clone(), "A.md".into(), "now".into(), Some("before".into()));
        let store = Store::new(&cfg.path, &vault.path);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut found = false;
        while std::time::Instant::now() < deadline {
            let got = texts(&store, "A.md", now_ms().saturating_add(1_000), &Policy::default());
            if got.iter().any(|t| t == "before") && got.iter().any(|t| t == "now") {
                found = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        }
        assert!(found, "background snapshot did not land");
        assert_eq!(fs::read_to_string(vault.path.join("A.md")).unwrap(), "now");
        assert_eq!(files_under(&vault.path), before);
        assert!(!store.history_root.starts_with(&vault.path));
    }

    #[test]
    fn a_too_large_note_is_skipped() {
        let vault = tmp_dir("fr-big-v");
        let hist = tmp_dir("fr-big-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy { max_note_bytes: 4, ..fast() };
        record(&store, "A.md", Some("hello"), "hello", 1, &policy).unwrap();
        assert!(texts(&store, "A.md", 10, &policy).is_empty());
        record(&store, "A.md", Some("hello"), "x", 2, &policy).unwrap();
        assert_eq!(texts(&store, "A.md", 10, &policy), vec!["x".to_string()]);
    }

    #[test]
    fn pages_do_not_return_every_note_or_revision() {
        let vault = tmp_dir("fr-page-v");
        let hist = tmp_dir("fr-page-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = fast();
        for i in 0..5 {
            let path = format!("N{i}.md");
            let text = format!("t{i}");
            record(&store, &path, Some(&text), &text, i + 1, &policy).unwrap();
        }
        for i in 10..15 {
            let text = format!("r{i}");
            record(&store, "N0.md", Some(&text), &text, i, &policy).unwrap();
        }
        let notes = list_notes(&store, 20, &policy, 1, 2).unwrap();
        assert_eq!(notes.total, 5);
        assert_eq!(notes.notes.len(), 2);
        assert_eq!(notes.offset, 1);
        let revisions = list_revisions(&store, 20, &policy, "N0.md", 1, 2).unwrap();
        assert!(revisions.total > 2, "{}", revisions.total);
        assert_eq!(revisions.snapshots.len(), 2);
        assert_eq!(revisions.offset, 1);
    }

    #[test]
    fn an_early_wake_does_not_move_the_maintenance_deadline() {
        let start = Instant::now();
        let deadline = next_maintenance(start);
        let early = start + Duration::from_secs(1);
        assert!(!maintenance_ready(early, deadline));
        assert_eq!(deadline, start + MAINTAIN_EVERY);
        assert!(maintenance_ready(deadline, deadline));
    }

    #[test]
    fn a_disabled_cache_does_not_read_the_policy_file_on_save() {
        let vault = tmp_dir("fr-cache-v");
        let cfg = tmp_dir("fr-cache-c");
        let grove = vault.path.join(".grove");
        fs::create_dir(&grove).unwrap();
        let plugins = grove.join("core-plugins.json");
        fs::write(&plugins, r#"{"file-recovery": false}"#).unwrap();
        refresh_policy_cache(&vault.path);
        fs::remove_file(&plugins).unwrap();
        assert!(std::process::Command::new("mkfifo").arg(&plugins).status().unwrap().success());
        let (tx, rx) = mpsc::channel();
        let root = vault.path.clone();
        let config = cfg.path.clone();
        std::thread::spawn(move || {
            submit_save(config, root, "A.md".into(), "text".into(), None);
            let _ = tx.send(());
        });
        assert!(rx.recv_timeout(Duration::from_secs(2)).is_ok(), "submit_save read the policy file");
    }

    #[test]
    fn renaming_onto_existing_history_keeps_colliding_snapshots_and_both_pendings() {
        let vault = tmp_dir("fr-merge2-v");
        let hist = tmp_dir("fr-merge2-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy { interval_ms: 60_000, ..fast() };
        let t = 5_000u64;
        record(&store, "Gone.md", None, "dest-snap", t, &policy).unwrap();
        record(&store, "Gone.md", Some("dest-snap"), "dest-pending", t + 1, &policy).unwrap();
        record(&store, "Live.md", None, "src-snap", t, &policy).unwrap();
        record(&store, "Live.md", Some("src-snap"), "src-pending", t + 1, &policy).unwrap();
        relocate(&store, "Live.md", "Gone.md").unwrap();
        let snaps = texts(&store, "Gone.md", t + 10, &policy);
        assert!(snaps.contains(&"dest-snap".to_string()), "{snaps:?}");
        assert!(snaps.contains(&"src-snap".to_string()), "{snaps:?}");
        assert!(snaps.contains(&"dest-pending".to_string()), "{snaps:?}");
        let pending = store.history_root.join("notes").join("Gone.md").join(SLOT);
        #[cfg(windows)]
        assert_eq!(fs::read_to_string(pending).unwrap(), "src-pending");
        // Linux (S1208 SF review r36): as on main, the destination's pending version is a snapshot
        // and the incoming one takes the slot with its own times, published when main would.
        #[cfg(not(windows))]
        {
            assert_eq!(fs::read_to_string(&pending).unwrap(), "src-pending");
            let slot = pending.parent().unwrap();
            assert_eq!(fs::read_to_string(slot.join("pending.at")).unwrap(), (t + 1).to_string());
            assert_eq!(fs::read_to_string(slot.join("pending.due")).unwrap(), (t + 60_000).to_string());
            assert_eq!(snapshots_holding(slot, "dest-pending").len(), 1, "{:?}", files_under(slot));
        }
        assert!(!store.history_root.join("notes").join("Live.md").exists());
    }

    #[test]
    fn dot_directories_pending_and_clocks_stay_inside_the_budget() {
        let vault = tmp_dir("fr-dot-v");
        let hist = tmp_dir("fr-dot-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = 30 * day;
        let policy = Policy {
            interval_ms: 60_000,
            retention_ms: 7 * day,
            max_entries: 1,
            ..fast()
        };
        record(&store, "Old.md", None, "old", now - day, &policy).unwrap();
        record(&store, "New.md", None, "new", now, &policy).unwrap();
        let notes = store.history_root.join("notes");
        let hidden = notes.join(".hidden").join("Old.md");
        fs::create_dir_all(&hidden).unwrap();
        fs::write(hidden.join(format!("{}.snap", now - day)), "hidden").unwrap();
        fs::write(hidden.join("clock"), (now - day).to_string()).unwrap();
        let live = notes.join("New.md");
        plant_pending(&live, "stale", Some(now - 8 * day), None);
        let off = Policy { enabled: false, ..policy };
        maintain(&store, now, &off).unwrap();
        assert!(!hidden.join(format!("{}.snap", now - day)).exists(), "a dot directory is not exempt from the cap");
        assert!(!hidden.join("clock").exists(), "a clock does not outlive its snapshots");
        assert!(!live.join(SLOT).exists(), "pending expires while recording is off");
        assert_eq!(texts(&store, "New.md", now, &fast()), vec!["new".to_string()]);
    }

    #[test]
    fn a_fifo_in_history_does_not_block_listing() {
        let vault = tmp_dir("fr-fifo-hist-v");
        let hist = tmp_dir("fr-fifo-hist-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        record(&store, "A.md", None, "ok", 1, &fast()).unwrap();
        let fifo = store.history_root.join("notes").join("A.md").join("blocked");
        assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
        let (tx, rx) = mpsc::channel();
        let again = Store::at(store.history_root.clone(), store.vault_root.clone());
        std::thread::spawn(move || {
            let result = list(&again, 10, &fast());
            let _ = tx.send(result.is_ok());
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).ok(), Some(true), "list blocked on a fifo");
    }

    #[test]
    fn a_fifo_preview_returns_without_blocking() {
        let dir = tmp_dir("fr-fifo-preview");
        let vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        let fifo = dir.path.join("Pipe.md");
        assert!(std::process::Command::new("mkfifo").arg(&fifo).status().unwrap().success());
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            let result = vault.read_note_preview("Pipe.md", 100);
            let _ = tx.send(result.is_err());
        });
        assert_eq!(rx.recv_timeout(Duration::from_secs(2)).ok(), Some(true), "preview blocked on a fifo");
    }

    #[test]
    fn a_restore_save_keeps_a_newer_disk_version() {
        let dir = tmp_dir("fr-disk-v");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "old").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        fs::write(dir.path.join("A.md"), "newer").unwrap();
        match vault.write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Ok(())).unwrap() {
            crate::vault::NoteWrite::Conflict { preserved, .. } => assert_eq!(preserved.as_deref(), Some("newer")),
            crate::vault::NoteWrite::Saved => panic!("the newer file was overwritten"),
        }
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "newer");
        let version = vault.note_version("A.md").unwrap().unwrap();
        assert!(matches!(
            vault.write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Ok(())).unwrap(),
            crate::vault::NoteWrite::Saved
        ));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "restored");
        assert!(vault.serves(dir.path.to_str().unwrap()));
        assert!(!vault.serves("/tmp/other-vault"));
        assert!(!vault.serves(""));
    }

    fn grove_temps(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains("grove-tmp"))
            .collect()
    }

    #[test]
    fn exchange_keeps_a_file_replaced_after_the_identity_check() {
        let dir = tmp_dir("fr-xchg");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "seen").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        let mut kept = Vec::new();
        crate::fsutil::before_rename(Some(Box::new(|path| {
            fs::write(path, "unseen").unwrap();
        })));
        let result = vault
            .write_note_expected("A.md", "restored", Some(version), &[], &mut |rel, text| {
                assert_eq!(rel, "A.md");
                kept.push(text.to_string());
                Ok(())
            })
            .unwrap();
        assert!(matches!(result, crate::vault::NoteWrite::Saved));
        assert_eq!(kept, vec!["unseen".to_string()]);
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "restored");
        assert!(grove_temps(&dir.path).is_empty(), "{:?}", grove_temps(&dir.path));
    }

    #[test]
    fn a_failed_preserve_puts_the_displaced_file_back() {
        let dir = tmp_dir("fr-xchg-back");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "seen").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        crate::fsutil::before_rename(Some(Box::new(|path| {
            fs::write(path, "unseen").unwrap();
        })));
        let result = vault
            .write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Err("full".into()))
            .unwrap();
        assert!(matches!(result, crate::vault::NoteWrite::Conflict { preserved: None, .. }));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "unseen");
        assert!(grove_temps(&dir.path).is_empty(), "{:?}", grove_temps(&dir.path));
    }

    #[test]
    fn an_approved_crlf_body_is_not_preserved_again() {
        let dir = tmp_dir("fr-xchg-ok");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "a\nb").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        let mut called = false;
        crate::fsutil::before_rename(Some(Box::new(|path| {
            fs::write(path, "a\r\nb").unwrap();
        })));
        let result = vault
            .write_note_expected("A.md", "restored", Some(version), &["a\nb".into()], &mut |_, _| {
                called = true;
                Ok(())
            })
            .unwrap();
        assert!(!called);
        assert!(matches!(result, crate::vault::NoteWrite::Saved));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "restored");
    }

    /// S1208 SF review r1, r2: the restore Windows takes, with no exchange (the note moved aside,
    /// held, judged as the exchange judges the file it displaces, and the restored bytes put in
    /// only while the path is free). Linux reaches it through a refused exchange, Windows directly;
    /// the other writer's version is put in place through the `before-aside` step, which both
    /// reach. The outcomes of the exchange tests above, a file created meanwhile kept, a failed
    /// publication put back, a failed rollback reported with the aside's name, and no temp or
    /// aside left otherwise.
    #[test]
    fn a_restore_without_an_exchange_moves_the_note_aside_and_judges_it() {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                crate::fsutil::refuse_exchange(None);
                crate::fsutil::before_rename(None);
                crate::fsutil::on_step("restore-aside", None);
                crate::fsutil::on_step("before-aside", None);
                crate::fsutil::fail_step("publish-staged", None);
                crate::fsutil::fail_step("aside-back", None);
                crate::fsutil::fail_step("aside-hold", None);
            }
        }
        let _reset = Reset;
        let leftovers = |dir: &Path| {
            let mut out = grove_temps(dir);
            out.extend(fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.contains("grove-aside")));
            out
        };
        let restore = |label: &str, hook: Option<&'static str>, approved: &[String], keep: Result<(), String>| {
            let dir = tmp_dir(label);
            let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
            vault.create_note("A.md", "seen").unwrap();
            let version = vault.note_version("A.md").unwrap().unwrap();
            crate::fsutil::refuse_exchange(Some(95));
            if let Some(text) = hook {
                crate::fsutil::on_step("before-aside", Some(Box::new(move |path| fs::write(path, text).unwrap())));
            }
            let mut kept = Vec::new();
            let result = vault
                .write_note_expected("A.md", "restored", Some(version), approved, &mut |rel, text| {
                    assert_eq!(rel, "A.md");
                    kept.push(text.to_string());
                    keep.clone()
                })
                .unwrap();
            crate::fsutil::refuse_exchange(None);
            let on_disk = fs::read_to_string(dir.path.join("A.md")).unwrap();
            assert!(leftovers(&dir.path).is_empty(), "{label}: {:?}", leftovers(&dir.path));
            (result, kept, on_disk)
        };
        // Nothing else wrote: restored.
        let (result, kept, on_disk) = restore("fr-move-plain", None, &[], Ok(()));
        assert!(matches!(result, crate::vault::NoteWrite::Saved));
        assert!(kept.is_empty());
        assert_eq!(on_disk, "restored");
        // Replaced after the identity check: that version is stored, then restored over.
        let (result, kept, on_disk) = restore("fr-move-unseen", Some("unseen"), &[], Ok(()));
        assert!(matches!(result, crate::vault::NoteWrite::Saved));
        assert_eq!(kept, vec!["unseen".to_string()]);
        assert_eq!(on_disk, "restored");
        // ...and when it cannot be stored, it goes back where it was.
        let (result, _, on_disk) = restore("fr-move-back", Some("unseen"), &[], Err("full".into()));
        assert!(matches!(result, crate::vault::NoteWrite::Conflict { preserved: None, version: Some(_) }));
        assert_eq!(on_disk, "unseen");
        // A text the editor already holds is not stored again.
        let (result, kept, on_disk) = restore("fr-move-crlf", Some("a\r\nb"), &["a\nb".into()], Ok(()));
        assert!(matches!(result, crate::vault::NoteWrite::Saved));
        assert!(kept.is_empty());
        assert_eq!(on_disk, "restored");

        // A note created at the path while it was empty stays; the version set aside is stored.
        let dir = tmp_dir("fr-move-taken");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "seen").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        crate::fsutil::refuse_exchange(Some(95));
        crate::fsutil::on_step("restore-aside", Some(Box::new(|path| fs::write(path, "theirs").unwrap())));
        let mut kept = Vec::new();
        let result = vault
            .write_note_expected("A.md", "restored", Some(version), &[], &mut |_, text| {
                kept.push(text.to_string());
                Ok(())
            })
            .unwrap();
        assert!(matches!(result, crate::vault::NoteWrite::Conflict { preserved: None, version: None }));
        assert_eq!(kept, vec!["seen".to_string()]);
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "theirs");
        assert!(leftovers(&dir.path).is_empty(), "{:?}", leftovers(&dir.path));

        // Publication fails: the note goes back as it was, and the error says so.
        let dir = tmp_dir("fr-move-publish");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "seen").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        crate::fsutil::refuse_exchange(Some(95));
        crate::fsutil::fail_step("publish-staged", Some(5));
        let err = vault.write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Ok(())).err().unwrap();
        assert!(err.contains("put back as it was"), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "seen");
        assert!(leftovers(&dir.path).is_empty(), "{:?}", leftovers(&dir.path));

        // ...and when even the move back fails, the error names the aside, which keeps the note.
        let dir = tmp_dir("fr-move-stuck");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "seen").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        crate::fsutil::refuse_exchange(Some(95));
        crate::fsutil::fail_step("publish-staged", Some(5));
        crate::fsutil::fail_step("aside-back", Some(5));
        let err = vault.write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Ok(())).err().unwrap();
        let asides: Vec<String> = leftovers(&dir.path).into_iter().filter(|n| n.contains("grove-aside")).collect();
        assert_eq!(asides.len(), 1, "{:?}", leftovers(&dir.path));
        assert!(err.contains("could not be put back") && err.contains(&asides[0]), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join(&asides[0])).unwrap(), "seen");
        assert!(!dir.path.join("A.md").exists());
        assert!(grove_temps(&dir.path).is_empty(), "{:?}", grove_temps(&dir.path));

        // S1208 SF review r3: the aside cannot be held. Put back, with the error itself.
        let dir = tmp_dir("fr-move-unheld");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "seen").unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        crate::fsutil::refuse_exchange(Some(95));
        crate::fsutil::fail_step("aside-hold", Some(5));
        let err = vault.write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Ok(())).err().unwrap();
        // Windows holds before it moves: the note was never moved (S1208 SF review r6).
        let undone = if cfg!(windows) { "left as it was" } else { "put back as it was" };
        assert!(err.contains("could not be held") && err.contains(undone), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "seen");
        assert!(leftovers(&dir.path).is_empty(), "{:?}", leftovers(&dir.path));
    }

    #[test]
    fn create_note_noreplace_leaves_a_file_that_appears_before_rename() {
        let dir = tmp_dir("fr-noreplace");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        crate::fsutil::before_rename(Some(Box::new(|path| {
            fs::write(path, "external").unwrap();
        })));
        let err = vault.create_note("A.md", "ours").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "external");
        assert!(grove_temps(&dir.path).is_empty(), "{:?}", grove_temps(&dir.path));
    }

    #[test]
    fn an_overdue_pending_is_deleted_and_not_published_as_now() {
        let vault = tmp_dir("fr-overdue-v");
        let hist = tmp_dir("fr-overdue-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = 30 * day;
        let policy = Policy {
            interval_ms: 60_000,
            retention_ms: 7 * day,
            ..fast()
        };
        let note = store.history_root.join("notes").join("A.md");
        fs::create_dir_all(&note).unwrap();
        plant_pending(&note, "stale", Some(now - 10 * day), Some(now - 9 * day));
        maintain(&store, now, &policy).unwrap();
        assert!(!note.join(SLOT).exists());
        assert!(!note.join(format!("{now}.snap")).exists());
        let snaps: Vec<String> = fs::read_dir(&note)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.ends_with(".snap"))
            .collect();
        assert!(snaps.is_empty(), "{snaps:?}");
    }

    #[test]
    fn a_due_pending_promotes_under_its_capture_time() {
        let vault = tmp_dir("fr-capture-v");
        let hist = tmp_dir("fr-capture-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = 30 * day;
        let captured = now - day;
        let policy = Policy {
            interval_ms: 60_000,
            retention_ms: 7 * day,
            ..fast()
        };
        let note = store.history_root.join("notes").join("A.md");
        fs::create_dir_all(&note).unwrap();
        plant_pending(&note, "body", Some(captured), Some(now - 1000));
        maintain(&store, now, &policy).unwrap();
        assert_eq!(fs::read_to_string(note.join(format!("{captured}.snap"))).unwrap(), "body");
        assert_eq!(fs::read_to_string(note.join("clock")).unwrap(), now.to_string());
        assert!(!note.join(SLOT).exists());
        assert!(!note.join(format!("{now}.snap")).exists());
    }

    #[test]
    fn a_rename_into_a_hidden_folder_stays_listed_and_a_dot_tmp_dir_is_capped() {
        let vault = tmp_dir("fr-hide-v");
        let hist = tmp_dir("fr-hide-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        record(&store, "Live.md", None, "body", 100, &fast()).unwrap();
        relocate(&store, "Live.md", ".hidden/Live.md").unwrap();
        let encoded = store.history_root.join("notes").join("~.hidden").join("Live.md");
        assert!(encoded.join("100.snap").is_file());
        let listed = texts(&store, ".hidden/Live.md", 1_000, &fast());
        assert!(listed.contains(&"body".to_string()), "{listed:?}");
        let archive = store.history_root.join("notes").join(".archive.tmp").join("Old.md");
        fs::create_dir_all(&archive).unwrap();
        fs::write(archive.join("50.snap"), "old").unwrap();
        let policy = Policy {
            max_entries: 1,
            retention_ms: 10_000,
            ..fast()
        };
        maintain(&store, 200, &policy).unwrap();
        assert!(!archive.join("50.snap").exists(), "a .archive.tmp directory is walked and capped");
        assert!(encoded.join("100.snap").is_file(), "the newer hidden history stays");
    }

    #[test]
    fn merging_pending_keeps_the_newer_capture_time() {
        let vault = tmp_dir("fr-merge-time-v");
        let hist = tmp_dir("fr-merge-time-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = 30 * day;
        let policy = Policy {
            interval_ms: 60_000,
            retention_ms: 7 * day,
            ..fast()
        };
        let notes = store.history_root.join("notes");
        let src = notes.join("Live.md");
        let dst = notes.join("Gone.md");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        plant_pending(&src, "fresh", Some(now - day), Some(now + 5 * day));
        fs::write(src.join("clock"), (now - day).to_string()).unwrap();
        plant_pending(&dst, "stale", Some(now - 10 * day), Some(now + 9 * day));
        fs::write(dst.join("clock"), (now - 20 * day).to_string()).unwrap();
        relocate(&store, "Live.md", "Gone.md").unwrap();
        assert!(!src.exists());
        let gone = notes.join("Gone.md");
        // Linux (S1208 SF review r36): as on main, the incoming pending version takes the slot with
        // its own times.
        #[cfg(not(windows))]
        {
            assert_eq!(fs::read_to_string(gone.join(SLOT)).unwrap(), "fresh");
            assert_eq!(fs::read_to_string(gone.join("pending.at")).unwrap(), (now - day).to_string());
            assert_eq!(fs::read_to_string(gone.join("pending.due")).unwrap(), (now + 5 * day).to_string());
        }
        #[cfg(windows)]
        assert_eq!(read_pending(&gone.join(SLOT)).unwrap(), "fresh");
        // Windows: its times move with it, in its header (S1208 SF review r14).
        #[cfg(windows)]
        assert_eq!(fs::read(gone.join(SLOT)).unwrap(), body_bytes(Times { at: now - day, due: now + 5 * day }, b"fresh"));
        assert_eq!(fs::read_to_string(gone.join("clock")).unwrap(), (now - day).to_string());
        maintain(&store, now, &policy).unwrap();
        #[cfg(windows)]
        assert_eq!(read_pending(&gone.join(SLOT)).unwrap(), "fresh");
        #[cfg(not(windows))]
        assert_eq!(fs::read_to_string(gone.join(SLOT)).unwrap(), "fresh");
        assert!(!gone.join(format!("{now}.snap")).exists());
    }

    #[test]
    fn push_item_returns_displaced_bodies_for_the_caller_to_drop() {
        let mut items = VecDeque::new();
        let vault = PathBuf::from("/tmp/vault");
        let config = PathBuf::from("/tmp/config");
        for i in 0..QUEUE_CAP {
            let displaced = push_item(&mut items, Item::Save(SaveBody {
                config_dir: config.clone(),
                vault_root: vault.clone(),
                path: format!("N{i}.md"),
                content: Some(format!("body{i}")),
                safeguard: None,
            }));
            assert!(displaced.is_empty(), "{displaced:?}");
        }
        let displaced = push_item(&mut items, Item::Save(SaveBody {
            config_dir: config,
            vault_root: vault,
            path: "extra.md".into(),
            content: Some("extra".into()),
            safeguard: None,
        }));
        assert_eq!(displaced, vec!["body0".to_string()]);
        assert_eq!(items.len(), QUEUE_CAP);
    }

    #[test]
    fn an_oversize_previous_is_rejected_by_length() {
        let big = "x".repeat((HANDOFF_MAX as usize) + 1);
        assert!(safeguard_text("short", Some(big)).is_none());
        assert!(safeguard_text("same", Some("same".into())).is_none());
        assert_eq!(safeguard_text("new", Some("old".into())).as_deref(), Some("old"));
    }

    /// S1208 SF review r7 (Windows): a snapshot File recovery keeps (here before a restore) is
    /// staged in a temp no other program can write to, rename or delete, and is published through
    /// its handle under an id nothing has, never over a snapshot that appeared at its id after the
    /// check: that one stays, and the text goes to the next id. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_preserved_snapshot_is_held_until_published_and_never_replaces_one_on_windows() {
        let hist = tmp_dir("hist-held");
        let vault = tmp_dir("hist-held-vault");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let tried = std::rc::Rc::new(std::cell::Cell::new(0));
        let (seen, root) = (std::rc::Rc::clone(&tried), hist.path.clone());
        crate::fsutil::on_step(
            "history-staged",
            Some(Box::new(move |tmp| {
                let name = tmp.file_name().unwrap().to_string_lossy().into_owned();
                let rel = files_under(&root).into_iter().find(|f| f.ends_with(&format!("/{name}"))).expect("the staged temp");
                let temp = root.join(&rel);
                assert!(fs::OpenOptions::new().write(true).open(&temp).is_err(), "written");
                assert!(fs::rename(&temp, temp.with_file_name("moved.snap")).is_err(), "renamed");
                assert!(fs::remove_file(&temp).is_err(), "removed");
                fs::write(temp.with_file_name("1000.snap"), "planted").unwrap();
                seen.set(seen.get() + 1);
            })),
        );
        preserve(&store, "A.md", "kept\n", 1000, &fast()).unwrap();
        crate::fsutil::on_step("history-staged", None);
        assert_eq!(tried.get(), 1);
        let files = files_under(&hist.path);
        let snap = |id: u64| files.iter().find(|f| f.ends_with(&format!("/{id}.snap"))).map(|f| fs::read_to_string(hist.path.join(f)).unwrap());
        assert_eq!(snap(1000).as_deref(), Some("planted"));
        assert_eq!(snap(1001).as_deref(), Some("kept\n"));
        assert!(!files.iter().any(|f| f.ends_with(".tmp") || f.ends_with("moved.snap")), "{files:?}");
    }

    /// S1208 SF review r8 (Windows): a merge removes only the source files it merged, each through
    /// the hold it read it with (no other program can change one in between), and leaves the source
    /// folder when something it did not merge is in it. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_merged_history_removes_only_what_it_merged_on_windows() {
        let vault = tmp_dir("fr-merge-v");
        let hist = tmp_dir("fr-merge-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "a one\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "b one\n", 1000, &fast()).unwrap();
        let src = hist.path.join("notes").join("A.md");
        let tried = std::rc::Rc::new(std::cell::Cell::new(false));
        let (seen, folder) = (std::rc::Rc::clone(&tried), src.clone());
        crate::fsutil::on_step(
            "history-merged",
            Some(Box::new(move |_| {
                let snap = folder.join("1000.snap");
                assert!(fs::OpenOptions::new().write(true).open(&snap).is_err(), "written");
                assert!(fs::remove_file(&snap).is_err(), "removed");
                assert!(fs::rename(&snap, folder.join("moved.snap")).is_err(), "renamed");
                fs::write(folder.join("2000.snap"), "added after the listing\n").unwrap();
                seen.set(true);
            })),
        );
        relocate(&store, "A.md", "B.md").unwrap();
        crate::fsutil::on_step("history-merged", None);
        assert!(tried.get());
        assert!(!src.join("1000.snap").exists() && !src.join("clock").exists());
        assert_eq!(fs::read_to_string(src.join("2000.snap")).unwrap(), "added after the listing\n");
        let dst = hist.path.join("notes").join("B.md");
        assert_eq!(fs::read_to_string(dst.join("1000.snap")).unwrap(), "b one\n");
        assert_eq!(fs::read_to_string(dst.join("1001.snap")).unwrap(), "a one\n");
    }

    /// S1208 SF review r8 (Windows): promotion holds the pending body from before it is judged until
    /// it is removed, so no other program can replace it in between. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_body_is_held_from_its_read_until_it_is_removed_on_windows() {
        let vault = tmp_dir("fr-pend-v");
        let hist = tmp_dir("fr-pend-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        history_with_pending(&store);
        let pending = hist.path.join("notes").join("A.md").join(SLOT);
        let tried = std::rc::Rc::new(std::cell::Cell::new(false));
        let (seen, body) = (std::rc::Rc::clone(&tried), pending.clone());
        crate::fsutil::on_step(
            "pending-held",
            Some(Box::new(move |_| {
                assert!(fs::OpenOptions::new().write(true).open(&body).is_err(), "written");
                assert!(fs::remove_file(&body).is_err(), "removed");
                assert!(fs::rename(&body, body.with_file_name("moved.snap")).is_err(), "renamed");
                seen.set(true);
            })),
        );
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        maintain(&store, 10 * DEFAULT_INTERVAL_MS, &slow).unwrap();
        crate::fsutil::on_step("pending-held", None);
        assert!(tried.get());
        assert!(!pending.exists());
        assert!(texts(&store, "A.md", 10 * DEFAULT_INTERVAL_MS, &slow).contains(&"third".to_string()));
    }

    /// S1208 SF review r8 (Windows): while a restore's version is stored, the note's history folder
    /// and every folder above it are held (none can be moved, so the snapshot cannot land in a
    /// folder moved out of File recovery), the snapshot itself is held, and pruning keeps it even
    /// when the budget has no room. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_restore_safeguard_stays_held_attached_and_unpruned_on_windows() {
        let vault = tmp_dir("fr-guard-v");
        let hist = tmp_dir("fr-guard-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "older\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        let tried = std::rc::Rc::new(std::cell::Cell::new(false));
        let (seen, at) = (std::rc::Rc::clone(&tried), folder.clone());
        crate::fsutil::on_step(
            "history-safeguard",
            Some(Box::new(move |_| {
                assert!(fs::rename(&at, at.with_file_name("moved")).is_err(), "the note's history moved");
                let notes = at.parent().unwrap();
                assert!(fs::rename(notes, notes.with_file_name("notes-moved")).is_err(), "the notes folder moved");
                let snap = at.join("2000.snap");
                assert!(fs::OpenOptions::new().write(true).open(&snap).is_err(), "written");
                assert!(fs::remove_file(&snap).is_err(), "removed");
                seen.set(true);
            })),
        );
        let tight = Policy { max_total_bytes: 0, max_entries: 0, ..fast() };
        preserve(&store, "A.md", "safeguard\n", 2000, &tight).unwrap();
        crate::fsutil::on_step("history-safeguard", None);
        assert!(tried.get());
        assert_eq!(fs::read_to_string(folder.join("2000.snap")).unwrap(), "safeguard\n");
        assert!(!folder.join("1000.snap").exists(), "the budget was not applied to the rest");
    }

    /// S1208 SF review r8 (Windows): the history temp sweep removes only temps this PC's Grove made
    /// whose process is gone. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn the_history_temp_sweep_takes_only_this_pcs_dead_temps_on_windows() {
        let vault = tmp_dir("fr-tmp-v");
        let hist = tmp_dir("fr-tmp-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        let tag = crate::fsutil::machine_tag().expect("this PC has a tag");
        let other = if tag == "w0000000000000000" { "w0000000000000001" } else { "w0000000000000000" };
        let dead = format!(".1000.snap.{}.{tag}.tmp", u32::MAX);
        let left = [
            format!(".1000.snap.{}.{tag}.tmp", std::process::id()),
            format!(".1000.snap.{}.{other}.tmp", u32::MAX),
            format!(".1000.snap.{}.tmp", u32::MAX),
            ".notes.tmp".to_string(),
        ];
        fs::write(folder.join(&dead), "temp").unwrap();
        for name in &left {
            fs::write(folder.join(name), "temp").unwrap();
        }
        preserve(&store, "A.md", "two\n", 2000, &fast()).unwrap();
        assert!(!folder.join(&dead).exists());
        assert!(left.iter().all(|name| folder.join(name).exists()), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r9 (Windows): a source snapshot merged because the destination already holds
    /// its text is removed only while that destination copy is held: at the `history-merged` step
    /// (just before the sources go) the copy cannot be written to, removed or replaced. Compiled,
    /// not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_merge_holds_the_destination_copy_until_the_source_is_removed_on_windows() {
        let vault = tmp_dir("fr-mergedst-v");
        let hist = tmp_dir("fr-mergedst-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "same\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "same\n", 1000, &fast()).unwrap();
        let dst = hist.path.join("notes").join("B.md");
        let tried = std::rc::Rc::new(std::cell::Cell::new(false));
        let (seen, copy) = (std::rc::Rc::clone(&tried), dst.join("1000.snap"));
        crate::fsutil::on_step(
            "history-merged",
            Some(Box::new(move |_| {
                assert!(fs::OpenOptions::new().write(true).open(&copy).is_err(), "written");
                assert!(fs::remove_file(&copy).is_err(), "removed");
                fs::write(copy.with_file_name("other.snap"), "x").unwrap();
                assert!(fs::rename(copy.with_file_name("other.snap"), &copy).is_err(), "replaced");
                seen.set(true);
            })),
        );
        relocate(&store, "A.md", "B.md").unwrap();
        crate::fsutil::on_step("history-merged", None);
        assert!(tried.get());
        assert!(!hist.path.join("notes").join("A.md").exists());
        assert_eq!(fs::read_to_string(dst.join("1000.snap")).unwrap(), "same\n");
    }

    /// S1208 SF review r9, r14 (Windows): a pending body merges with its times (its header). The
    /// destination's own pending body, which has no header, is kept as a damaged file; the source's
    /// body moves in byte for byte. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_body_merges_with_its_own_times_on_windows() {
        let vault = tmp_dir("fr-pendtime-v");
        let hist = tmp_dir("fr-pendtime-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        record(&store, "A.md", Some("a1"), "a2", 1, &slow).unwrap();
        record(&store, "A.md", Some("a2"), "a3", 2, &slow).unwrap();
        record(&store, "B.md", Some("b1"), "b2", 3, &slow).unwrap();
        record(&store, "B.md", Some("b2"), "b3", 4, &slow).unwrap();
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        // The destination's body without its header: nothing proves its capture (S1208 SF review r14).
        let raw = fs::read(src.join(SLOT)).unwrap();
        fs::write(dst.join(SLOT), "b3").unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        assert_eq!(read_pending(&dst.join(SLOT)).unwrap(), "a3");
        assert_eq!(fs::read(dst.join(SLOT)).unwrap(), raw);
        // Kept whole as a damaged file, never a snapshot (S1208 SF review r16).
        assert_eq!(damaged_holding(&dst, "b3").len(), 1, "{:?}", files_under(&hist.path));
        assert!(!texts(&store, "B.md", 10, &slow).contains(&"b3".to_string()));
        assert!(!src.exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r9 (Windows): a note whose name starts with `~` keeps its history where
    /// reading looks for it (the encoded name), and a history an earlier Windows build wrote under
    /// the raw name is moved there and read. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_tilde_note_history_is_written_where_it_is_read_on_windows() {
        let vault = tmp_dir("fr-tilde-v");
        let hist = tmp_dir("fr-tilde-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "~A.md", "tilde\n", 1000, &fast()).unwrap();
        assert_eq!(read(&store, "~A.md", 1000).unwrap(), "tilde\n");
        assert!(hist.path.join("notes").join("~~A.md").join("1000.snap").exists());
        let legacy = hist.path.join("notes").join("~F").join("~B.md");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join("2000.snap"), "legacy\n").unwrap();
        assert_eq!(read(&store, "~F/~B.md", 2000).unwrap(), "legacy\n");
        assert!(hist.path.join("notes").join("~~F").join("~~B.md").join("2000.snap").exists());
        assert!(!legacy.exists());
    }

    /// Tests: set the last-written time of `path` to `ms` (milliseconds since 1970).
    #[cfg(windows)]
    fn age_file(path: &Path, ms: u64) {
        let file = fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(UNIX_EPOCH + std::time::Duration::from_millis(ms)).unwrap();
    }

    /// S1208 SF review r10 (Windows): an old pending body a stopped replacement left at its temp name
    /// is never removed by the sweep: once its process is gone it is kept as a numbered snapshot,
    /// also when `pending.snap` is taken by another body, and it stays where it is when it cannot be
    /// moved (another program has it open). Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn an_old_pending_body_left_by_a_stopped_replacement_is_never_removed_on_windows() {
        let vault = tmp_dir("fr-oldbody-v");
        let hist = tmp_dir("fr-oldbody-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let start = now_ms();
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        let tag = crate::fsutil::machine_tag().expect("this PC has a tag");
        // The name is taken by another body: the old one becomes a snapshot.
        fs::write(folder.join(SLOT), "B").unwrap();
        let old = folder.join(format!(".pending.snap.old.{}.{tag}.tmp", u32::MAX));
        fs::write(&old, "A").unwrap();
        age_file(&old, 5000);
        preserve(&store, "A.md", "two\n", 2000, &fast()).unwrap();
        assert!(!old.exists());
        assert_eq!(read_pending(&folder.join(SLOT)).unwrap(), "B");
        // Under the time it was found (review r11), not its file time.
        let ids = snapshots_holding(&folder, "A");
        assert!(ids.len() == 1 && ids[0] >= start, "{ids:?}");
        // It cannot be moved (open without sharing deletion): it stays.
        let stuck = folder.join(format!(".pending.snap.old.{}.{tag}.tmp", u32::MAX - 1));
        fs::write(&stuck, "C").unwrap();
        {
            use std::os::windows::fs::OpenOptionsExt;
            let _open = fs::OpenOptions::new().read(true).share_mode(1).open(&stuck).unwrap();
            preserve(&store, "A.md", "three\n", 3000, &fast()).unwrap();
        }
        assert_eq!(fs::read_to_string(&stuck).unwrap(), "C");
    }

    /// S1208 SF review r10 (Windows): expiry removes a pending body only while it is the body its
    /// listing saw: one put at its name after the age was read stays (kept whole, r16),
    /// even with an old modified time (as a sync program may keep). Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn expiry_leaves_a_pending_body_put_in_after_its_age_was_read_on_windows() {
        let vault = tmp_dir("fr-expsub-v");
        let hist = tmp_dir("fr-expsub-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        record(&store, "A.md", Some("a1"), "a2", now - 3 * day, &policy).unwrap();
        record(&store, "A.md", Some("a2"), "a3", now - 3 * day + 1, &policy).unwrap();
        let body = hist.path.join("notes").join("A.md").join(SLOT);
        age_file(&body, now - 3 * day);
        let (at, tried) = (body.clone(), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&tried);
        crate::fsutil::on_step(
            "expiry-aged",
            Some(Box::new(move |_| {
                let other = at.with_file_name("other.tmp");
                fs::write(&other, "B").unwrap();
                age_file(&other, now - 3 * day);
                fs::rename(&other, &at).unwrap();
                seen.set(true);
            })),
        );
        maintain(&store, now, &policy).unwrap();
        crate::fsutil::on_step("expiry-aged", None);
        assert!(tried.get());
        // Not removed by any later pass either (S1208 SF review r11, r16): no header proves it, so
        // it is kept whole as a damaged file as of this maintenance.
        let folder = body.parent().unwrap().to_path_buf();
        let ids = damaged_holding(&folder, "B");
        assert!(!body.exists() && ids.len() == 1 && ids[0] >= now, "{ids:?} {:?}", files_under(&hist.path));
        maintain(&store, now + 1, &policy).unwrap();
        assert_eq!(damaged_holding(&folder, "B"), ids);
        assert!(snapshots_holding(&folder, "B").is_empty());
    }

    /// S1208 SF review r10 (Windows): a recording whose text the newest snapshot already holds keeps
    /// that snapshot held until the pending body is removed. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_duplicate_recording_holds_its_snapshot_until_the_pending_body_goes_on_windows() {
        let vault = tmp_dir("fr-dup-v");
        let hist = tmp_dir("fr-dup-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        record(&store, "A.md", Some("x0"), "x1", 1, &slow).unwrap();
        record(&store, "A.md", Some("x1"), "p", 2, &slow).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        assert!(folder.join(SLOT).exists());
        let snap = fs::read_dir(&folder)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .find(|path| path.extension().is_some_and(|ext| ext == "snap") && path.file_stem().is_some_and(|stem| stem != "pending") && fs::read_to_string(path).unwrap() == "x1")
            .expect("a snapshot holds x1");
        let tried = std::rc::Rc::new(std::cell::Cell::new(false));
        let (seen, held) = (std::rc::Rc::clone(&tried), snap.clone());
        crate::fsutil::on_step(
            "record-duplicate",
            Some(Box::new(move |_| {
                let snap = &held;
                assert_eq!(fs::read_to_string(&snap).unwrap(), "x1");
                assert!(fs::OpenOptions::new().write(true).open(&snap).is_err(), "written");
                assert!(fs::remove_file(&snap).is_err(), "removed");
                seen.set(true);
            })),
        );
        record(&store, "A.md", Some("p"), "x1", 3, &slow).unwrap();
        crate::fsutil::on_step("record-duplicate", None);
        assert!(tried.get());
        assert!(!folder.join(SLOT).exists());
        assert_eq!(fs::read_to_string(&snap).unwrap(), "x1");
    }

    /// Tests: a pending body with its time records, as a recording leaves them; on Windows the
    /// times are in the body's header instead (S1208 SF review r14, [`body_bytes`]).
    fn plant_pending(note: &Path, body: &str, at: Option<u64>, due: Option<u64>) {
        fs::write(note.join(SLOT), body).unwrap();
        #[cfg(windows)]
        if let Some(at) = at {
            fs::write(note.join(SLOT), body_bytes(Times { at, due: due.unwrap_or(at) }, body.as_bytes())).unwrap();
        }
        if let Some(at) = at {
            fs::write(note.join("pending.at"), at.to_string()).unwrap();
        }
        if let Some(due) = due {
            fs::write(note.join("pending.due"), due.to_string()).unwrap();
        }
    }

    /// Tests: the identity of the file at `path` (S1208 SF review r12: what a pending record names).
    #[cfg(windows)]
    fn key_of(path: &Path) -> crate::win::Key {
        crate::win::file_key(&fs::File::open(path).unwrap()).unwrap()
    }

    /// Tests: put `text` in the file at `path` in place (the same file, so the same identity), after
    /// a pause long enough for the drive's clock to move, and put its last-written time back.
    #[cfg(windows)]
    fn rewrite_in_place(path: &Path, text: &str) {
        let modified = fs::metadata(path).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(50));
        let file = fs::OpenOptions::new().write(true).truncate(true).open(path).unwrap();
        (&file).write_all(text.as_bytes()).unwrap();
        file.set_modified(modified).unwrap();
    }

    /// Tests (Linux): every numbered snapshot's id in `folder`, oldest first.
    #[cfg(not(windows))]
    fn snap_ids_in(folder: &Path) -> Vec<u64> {
        let mut ids: Vec<u64> = fs::read_dir(folder)
            .unwrap()
            .flatten()
            .filter_map(|entry| entry.file_name().to_string_lossy().strip_suffix(".snap")?.parse::<u64>().ok())
            .collect();
        ids.sort_unstable();
        ids
    }

    /// Tests: the ids of the numbered snapshots in `folder` that hold `text`, oldest first.
    fn snapshots_holding(folder: &Path, text: &str) -> Vec<u64> {
        let mut ids: Vec<u64> = fs::read_dir(folder)
            .unwrap()
            .flatten()
            .filter_map(|entry| {
                let id = entry.file_name().to_string_lossy().strip_suffix(".snap")?.parse::<u64>().ok()?;
                (fs::read(entry.path()).ok()? == text.as_bytes()).then_some(id)
            })
            .collect();
        ids.sort_unstable();
        ids
    }

    /// S1208 SF review r11 (Windows): a pending body put in place of an expired one before
    /// maintenance lists anything, its record left as it was, is never removed on that record's
    /// age: it is kept whole as a damaged file as of then (r16). Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_body_put_in_place_of_an_expired_one_is_kept_on_windows() {
        let vault = tmp_dir("fr-bodyonly-v");
        let hist = tmp_dir("fr-bodyonly-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        record(&store, "A.md", Some("a1"), "a2", now - 3 * day, &policy).unwrap();
        record(&store, "A.md", Some("a2"), "a3", now - 3 * day + 1, &policy).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        assert_eq!(read_pending(&folder.join(SLOT)).unwrap(), "a3");
        fs::write(folder.join(SLOT), "B").unwrap();
        maintain(&store, now, &policy).unwrap();
        let ids = damaged_holding(&folder, "B");
        assert!(ids.len() == 1 && ids[0] >= now, "{ids:?} {:?}", files_under(&hist.path));
        assert!(snapshots_holding(&folder, "a3").is_empty());
    }

    /// S1208 SF review r11 (Windows): a recording whose text the newest snapshot holds keeps a
    /// pending body it did not record (put there in place of its own), whole, as a damaged file
    /// (r16) before it clears the slot. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_duplicate_recording_keeps_a_pending_body_it_did_not_record_on_windows() {
        let vault = tmp_dir("fr-dupsub-v");
        let hist = tmp_dir("fr-dupsub-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let slow = Policy { interval_ms: DEFAULT_INTERVAL_MS, ..fast() };
        record(&store, "A.md", Some("x0"), "x1", 1, &slow).unwrap();
        record(&store, "A.md", Some("x1"), "p", 2, &slow).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        fs::write(folder.join(SLOT), "q").unwrap();
        record(&store, "A.md", Some("p"), "x1", 3, &slow).unwrap();
        // Kept first, whole, as a damaged file (S1208 SF review r16); the save duplicates the
        // newest snapshot, so the slot is cleared.
        assert_eq!(damaged_holding(&folder, "q").len(), 1, "{:?}", files_under(&hist.path));
        assert!(snapshots_holding(&folder, "q").is_empty());
        assert!(!folder.join(SLOT).exists());
        // A body it recorded itself is superseded as before, not kept.
        record(&store, "A.md", Some("x1"), "p2", 4, &slow).unwrap();
        record(&store, "A.md", Some("p2"), "q", 5, &slow).unwrap();
        assert!(snapshots_holding(&folder, "p2").is_empty());
        assert!(damaged_holding(&folder, "p2").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(read_pending(&folder.join(SLOT)).unwrap(), "q");
    }

    /// S1208 SF review r11 (Windows): a pending body a stopped replacement left, with a file time
    /// long past the retention (as a sync program may keep), is kept for the whole retention from
    /// when it was found; when the number it would take is taken it takes the next, and both stay;
    /// another dead process's temp whose name only ends in `.old` is not taken for one (nor, being
    /// no name File recovery stages, removed). Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_recovered_pending_body_is_kept_for_the_whole_retention_on_windows() {
        let vault = tmp_dir("fr-recover-v");
        let hist = tmp_dir("fr-recover-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let start = now_ms();
        let policy = Policy { retention_ms: day, ..fast() };
        preserve(&store, "A.md", "one\n", start, &policy).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        let tag = crate::fsutil::machine_tag().expect("this PC has a tag");
        let old = folder.join(format!(".pending.snap.old-7.{}.{tag}.tmp", u32::MAX));
        fs::write(&old, "A").unwrap();
        age_file(&old, start - 30 * day);
        preserve(&store, "A.md", "two\n", start + 1, &policy).unwrap();
        assert!(!old.exists());
        let ids = snapshots_holding(&folder, "A");
        assert!(ids.len() == 1 && ids[0] >= start, "{ids:?} {:?}", files_under(&hist.path));
        // The number it would take is taken.
        let next = folder.join(format!(".pending.snap.old.{}.{tag}.tmp", u32::MAX - 2));
        fs::write(&next, "C").unwrap();
        let at = folder.clone();
        crate::fsutil::on_step("old-body-id", Some(Box::new(move |name| fs::write(at.join(name), "occupied").unwrap())));
        preserve(&store, "A.md", "three\n", start + 2, &policy).unwrap();
        crate::fsutil::on_step("old-body-id", None);
        let (taken, kept) = (snapshots_holding(&folder, "occupied"), snapshots_holding(&folder, "C"));
        assert!(taken.len() == 1 && kept.len() == 1 && kept[0] > taken[0], "{taken:?} {kept:?}");
        // Another temp that only ends in `.old` is never history, and not a name File recovery
        // stages either, so the sweep leaves it (review r12).
        let other = folder.join(format!(".clock.old.{}.{tag}.tmp", u32::MAX));
        fs::write(&other, "X").unwrap();
        preserve(&store, "A.md", "four\n", start + 3, &policy).unwrap();
        assert!(other.exists() && snapshots_holding(&folder, "X").is_empty());
    }

    /// S1208 SF review r11, r12, r14 (Windows): merging equal pending bodies keeps the later capture
    /// its header proves, never the older source's; and a source with no header is kept as a
    /// snapshot as of the merge. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_merge_keeps_the_destination_capture_it_cannot_improve_on_windows() {
        let vault = tmp_dir("fr-mergecap-v");
        let hist = tmp_dir("fr-mergecap-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        for (src, dst) in [("A.md", "B.md"), ("C.md", "D.md")] {
            record(&store, src, Some("s0"), "s1", now - 3 * day, &policy).unwrap();
            record(&store, src, Some("s1"), "same", now - 3 * day + 1, &policy).unwrap();
            record(&store, dst, Some("d0"), "d1", now - 1000, &policy).unwrap();
            record(&store, dst, Some("d1"), "same", now - 999, &policy).unwrap();
        }
        // A source whose header is gone (S1208 SF review r14): nothing proves its capture.
        fs::write(notes.join("C.md").join(SLOT), "same").unwrap();
        // Both proven: the destination's later capture stays, and so does its body.
        let before = fs::read(notes.join("B.md").join(SLOT)).unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        assert_eq!(fs::read(notes.join("B.md").join(SLOT)).unwrap(), before);
        maintain(&store, now, &policy).unwrap();
        assert_eq!(read_pending(&notes.join("B.md").join(SLOT)).unwrap(), "same");
        assert!(!notes.join("A.md").exists(), "{:?}", files_under(&hist.path));
        // An unproven source (review r12, r14, r16): kept whole as a damaged file as of then, never under the
        // destination's older capture.
        relocate(&store, "C.md", "D.md").unwrap();
        maintain(&store, now, &policy).unwrap();
        assert!(damaged_holding(&notes.join("D.md"), "same").iter().any(|id| *id >= now), "{:?}", files_under(&hist.path));
        assert!(!notes.join("C.md").exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r11 (Windows): pruning removes a snapshot only while it is as it was counted:
    /// one rewritten in place (same file, another size) after the count stays. Compiled, not run,
    /// on Linux.
    #[cfg(windows)]
    #[test]
    fn pruning_leaves_a_snapshot_rewritten_after_it_was_counted_on_windows() {
        let vault = tmp_dir("fr-prunestale-v");
        let hist = tmp_dir("fr-prunestale-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        preserve(&store, "A.md", "two\n", 2000, &fast()).unwrap();
        let first = hist.path.join("notes").join("A.md").join("1000.snap");
        let (at, tried) = (first.clone(), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&tried);
        crate::fsutil::on_step(
            "prune-chosen",
            Some(Box::new(move |_| {
                if at.exists() {
                    fs::write(&at, "1").unwrap();
                    seen.set(true);
                }
            })),
        );
        maintain(&store, 3000, &Policy { max_entries: 1, ..fast() }).unwrap();
        crate::fsutil::on_step("prune-chosen", None);
        assert!(tried.get());
        assert_eq!(fs::read_to_string(&first).unwrap(), "1");
    }

    /// Tests: put `text` at `path` as a new file (written beside it, then moved over it), so it has
    /// another file identity.
    #[cfg(windows)]
    fn replace_with_new_file(path: &Path, text: &str) {
        let beside = path.with_file_name("replacement.tmp");
        fs::write(&beside, text).unwrap();
        fs::rename(&beside, path).unwrap();
    }

    /// S1208 SF review r12, r14 (Windows): a pending body is judged by its own bytes. The text alone
    /// in a new file, and an earlier capture's text written over a later body, have no header, are
    /// unproven, and are kept as snapshots as of the maintenance. An earlier capture's whole file
    /// put back is that capture's bytes, header and all, and expires as that capture: nothing it
    /// holds is newer than its header says. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_body_is_judged_by_its_own_bytes_on_windows() {
        let vault = tmp_dir("fr-replay-v");
        let hist = tmp_dir("fr-replay-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        // The text alone, in a new file.
        record(&store, "A.md", Some("a1"), "a2", now - 3 * day, &policy).unwrap();
        record(&store, "A.md", Some("a2"), "same", now - 3 * day + 1, &policy).unwrap();
        replace_with_new_file(&notes.join("A.md").join(SLOT), "same");
        // An earlier capture's text over a later body; and its whole file put back.
        for note in ["B.md", "C.md"] {
            record(&store, note, Some("b1"), "b2", now - 3 * day, &policy).unwrap();
            record(&store, note, Some("b2"), "early", now - 3 * day + 1, &policy).unwrap();
        }
        let early = fs::read(notes.join("C.md").join(SLOT)).unwrap();
        for note in ["B.md", "C.md"] {
            record(&store, note, Some("early"), "later", now - 3 * day + 2, &policy).unwrap();
        }
        fs::write(notes.join("B.md").join(SLOT), "early").unwrap();
        fs::write(notes.join("C.md").join(SLOT), &early).unwrap();
        maintain(&store, now, &policy).unwrap();
        for (note, text) in [("A.md", "same"), ("B.md", "early")] {
            let ids = damaged_holding(&notes.join(note), text);
            assert!(ids.len() == 1 && ids[0] >= now, "{note}: {ids:?} {:?}", files_under(&hist.path));
        }
        assert!(!notes.join("C.md").join(SLOT).exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r12 (Windows): merging equal pending bodies where either is unproven leaves
    /// the one copy with no record, so it is kept as of when it is found, never under the other's
    /// expired capture; and a different source body merged over a destination whose record names
    /// the source's bytes never makes that record its own. Each body survives a maintenance with a
    /// one-day retention. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_merge_never_ages_an_unproven_body_on_windows() {
        let vault = tmp_dir("fr-mergeunp-v");
        let hist = tmp_dir("fr-mergeunp-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        let expired = |note: &str, text: &str| {
            record(&store, note, Some("x0"), "x1", now - 3 * day, &policy).unwrap();
            record(&store, note, Some("x1"), text, now - 3 * day + 1, &policy).unwrap();
        };
        let unproven = |note: &str, text: &str| {
            let folder = notes.join(note);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(SLOT), text).unwrap();
        };
        // A proven, expired source over an unproven destination, and the reverse.
        expired("S1.md", "one");
        unproven("D1.md", "one");
        unproven("S2.md", "two");
        expired("D2.md", "two");
        // An unproven source over a destination whose record names the source's bytes.
        unproven("S3.md", "three");
        expired("D3.md", "other");
        let pairs = [("S1.md", "D1.md", "one"), ("S2.md", "D2.md", "two"), ("S3.md", "D3.md", "three")];
        for (src, dst, _) in pairs {
            relocate(&store, src, dst).unwrap();
        }
        maintain(&store, now, &policy).unwrap();
        // Each unproven body is exactly one damaged file of the destination, as of the merge
        // (S1208 SF review r17); each proven one here is expired and gone; no source stays, and no
        // unproven text reaches the history rows.
        for (src, dst, text) in pairs {
            let folder = notes.join(dst);
            let ids = damaged_holding(&folder, text);
            assert!(ids.len() == 1 && ids[0] >= now, "{dst}: {ids:?} {:?}", files_under(&hist.path));
            assert!(snapshots_holding(&folder, text).is_empty(), "{dst}: {:?}", files_under(&hist.path));
            assert!(!texts(&store, dst, now, &policy).contains(&text.to_string()), "{dst}");
            assert!(!notes.join(src).exists(), "{src}: {:?}", files_under(&hist.path));
        }
    }

    /// S1208 SF review r12 (Windows): an unproven pending body whose bytes the newest snapshot holds
    /// under an expired number is kept under a number of its own as of now, so the next expiry
    /// leaves a copy; the same when promotion finds it. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn an_unproven_body_is_never_folded_into_an_expired_snapshot_on_windows() {
        let vault = tmp_dir("fr-foldexp-v");
        let hist = tmp_dir("fr-foldexp-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        for note in ["R.md", "P.md"] {
            let folder = notes.join(note);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(format!("{}.snap", now - 3 * day)), "Q").unwrap();
            fs::write(folder.join(SLOT), "Q").unwrap();
        }
        // Recording finds it.
        record(&store, "R.md", Some("Q"), "next", now, &policy).unwrap();
        // Promotion finds it.
        maintain(&store, now, &policy).unwrap();
        for note in ["R.md", "P.md"] {
            let ids = damaged_holding(&notes.join(note), "Q");
            assert!(ids.iter().any(|id| *id >= now), "{note}: {ids:?} {:?}", files_under(&hist.path));
        }
    }

    /// S1208 SF review r12, r13 (Windows): a snapshot rewritten in place with bytes of the same
    /// length and its last-written time put back after pruning counted it is left: its version mark
    /// moved. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_same_size_rewrite_with_its_old_time_is_never_removed_on_windows() {
        let vault = tmp_dir("fr-ctime-v");
        let hist = tmp_dir("fr-ctime-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        preserve(&store, "A.md", "two\n", 2000, &fast()).unwrap();
        let first = hist.path.join("notes").join("A.md").join("1000.snap");
        let at = first.clone();
        crate::fsutil::on_step("prune-chosen", Some(Box::new(move |_| rewrite_in_place(&at, "uno\n"))));
        maintain(&store, 3000, &Policy { max_entries: 1, ..fast() }).unwrap();
        crate::fsutil::on_step("prune-chosen", None);
        assert_eq!(fs::read_to_string(&first).unwrap(), "uno\n");
    }

    /// S1208 SF review r13 (Windows): an expired snapshot rewritten in place (same length, its
    /// last-written time put back) once expiry has listed it is left for the whole maintenance
    /// call: by that expiry, by the second expiry the pruning runs, and by the budget, which here
    /// would pick it first. The history holds no other expired file, so the one-shot step is the
    /// target's. An untouched expired snapshot in another history is still removed. Compiled, not
    /// run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_snapshot_left_as_changed_stays_for_the_whole_maintenance_on_windows() {
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, max_entries: 1, ..fast() };
        let vault = tmp_dir("fr-declined-v");
        let hist = tmp_dir("fr-declined-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("B.md");
        fs::create_dir_all(&folder).unwrap();
        let target = folder.join(format!("{}.snap", now - 3 * day));
        fs::write(&target, "old\n").unwrap();
        fs::write(folder.join(format!("{}.snap", now - 1000)), "new\n").unwrap();
        let fired = std::rc::Rc::new(std::cell::Cell::new(false));
        let (at, seen) = (target.clone(), std::rc::Rc::clone(&fired));
        crate::fsutil::on_step(
            "expiry-snap-listed",
            Some(Box::new(move |_| {
                rewrite_in_place(&at, "uno\n");
                seen.set(true);
            })),
        );
        maintain(&store, now, &policy).unwrap();
        crate::fsutil::on_step("expiry-snap-listed", None);
        assert!(fired.get());
        assert_eq!(fs::read_to_string(&target).unwrap(), "uno\n", "{:?}", files_under(&hist.path));
        // The control, in a history of its own.
        let vault = tmp_dir("fr-declined-cv");
        let hist = tmp_dir("fr-declined-ch");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("C.md");
        fs::create_dir_all(&folder).unwrap();
        let gone = folder.join(format!("{}.snap", now - 3 * day));
        fs::write(&gone, "old\n").unwrap();
        maintain(&store, now, &Policy { retention_ms: day, ..fast() }).unwrap();
        assert!(!gone.exists());
    }

    /// S1208 SF review r14 (Windows): an expired snapshot that expiry left, then moved to another
    /// expired number in the same folder, is not judged afresh under that name in the same call:
    /// left as changed and moved once expiry let go of it (`B.md`), or moved away before expiry could
    /// hold it (`C.md`). The budget (one entry) would otherwise pick it first. Compiled, not run, on
    /// Linux.
    #[cfg(windows)]
    #[test]
    fn a_declined_snapshot_moved_to_another_number_stays_for_the_call_on_windows() {
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, max_entries: 1, ..fast() };
        for (label, early) in [("fr-moved-b", false), ("fr-moved-c", true)] {
            let vault = tmp_dir(&format!("{label}-v"));
            let hist = tmp_dir(&format!("{label}-h"));
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("B.md");
            fs::create_dir_all(&folder).unwrap();
            let target = folder.join(format!("{}.snap", now - 3 * day));
            let moved = folder.join(format!("{}.snap", now - 4 * day));
            fs::write(&target, "old\n").unwrap();
            fs::write(folder.join(format!("{}.snap", now - 1000)), "new\n").unwrap();
            let (from, to) = (target.clone(), moved.clone());
            if early {
                crate::fsutil::on_step("expiry-snap-listed", Some(Box::new(move |_| fs::rename(&from, &to).unwrap())));
            } else {
                let at = target.clone();
                crate::fsutil::on_step("expiry-snap-listed", Some(Box::new(move |_| rewrite_in_place(&at, "uno\n"))));
                crate::fsutil::on_step("expiry-passed", Some(Box::new(move |_| fs::rename(&from, &to).unwrap())));
            }
            maintain(&store, now, &policy).unwrap();
            crate::fsutil::on_step("expiry-snap-listed", None);
            crate::fsutil::on_step("expiry-passed", None);
            assert!(moved.exists(), "{label}: {:?}", files_under(&hist.path));
        }
    }

    /// S1208 SF review r13, r14 (Windows): a pending body rewritten in place (the same file, so the
    /// same identity, and here with no pause, so within one tick of the drive's clock) to other
    /// text and back to its text is unproven: its header went with the first rewrite. Maintenance
    /// keeps it whole as a damaged file as of then (r16), never removed on its earlier capture's
    /// age, and a recording that supersedes it moves it there first. Nothing but the body's own bytes is
    /// compared, so no timing, and no step between a publish and a record, can make it pass.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_body_rewritten_in_place_back_to_its_text_is_unproven_on_windows() {
        let vault = tmp_dir("fr-aba-v");
        let hist = tmp_dir("fr-aba-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        let rewrite = |path: &Path, text: &str| {
            let file = fs::OpenOptions::new().write(true).truncate(true).open(path).unwrap();
            (&file).write_all(text.as_bytes()).unwrap();
        };
        for note in ["A.md", "B.md"] {
            record(&store, note, Some("x0"), "x1", now - 3 * day, &policy).unwrap();
            record(&store, note, Some("x1"), "same", now - 3 * day + 1, &policy).unwrap();
            let body = notes.join(note).join(SLOT);
            let key = key_of(&body);
            rewrite(&body, "other");
            rewrite(&body, "same");
            assert_eq!(key_of(&body), key, "the test must rewrite the same file");
        }
        // A recording that supersedes B's.
        record(&store, "B.md", Some("same"), "later", now, &policy).unwrap();
        maintain(&store, now, &policy).unwrap();
        for note in ["A.md", "B.md"] {
            let ids = damaged_holding(&notes.join(note), "same");
            assert!(ids.iter().any(|id| *id >= now), "{note}: {ids:?} {:?}", files_under(&hist.path));
        }
    }

    /// S1208 SF review r13, r14, r15 (Windows): a merge over a different, proven destination body
    /// that stops before that body is replaced (so it stays), after the destination was written
    /// (before the source goes), or while the source's records are being removed, and is run again with a maintenance pass in between, keeps one copy of the
    /// displaced body, never one per attempt, and ends with the source's body at the new name.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_different_body_merge_stopped_part_way_keeps_one_copy_on_windows() {
        let vault = tmp_dir("fr-mergecopy-v");
        let hist = tmp_dir("fr-mergecopy-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        for (fault, src, dst) in [("merge-replace", "E.md", "F.md"), ("history-dispose", "A.md", "B.md"), ("history-records", "C.md", "D.md")] {
            let now = now_ms();
            record(&store, src, Some("s0"), "s1", now - 1000, &policy).unwrap();
            record(&store, src, Some("s1"), "moved", now - 999, &policy).unwrap();
            // A proven pending body of its own at the destination, displaced by the merge.
            record(&store, dst, Some("d0"), "d1", now - 800, &policy).unwrap();
            record(&store, dst, Some("d1"), "displaced", now - 799, &policy).unwrap();
            crate::fsutil::fail_step(fault, Some(5));
            assert!(relocate(&store, src, dst).is_err(), "{fault}");
            crate::fsutil::fail_step(fault, None);
            maintain(&store, now_ms(), &policy).unwrap();
            relocate(&store, src, dst).unwrap();
            maintain(&store, now_ms(), &policy).unwrap();
            assert_eq!(snapshots_holding(&notes.join(dst), "displaced"), vec![now - 799], "{fault}: {:?}", files_under(&hist.path));
            assert!(!notes.join(src).exists(), "{fault}: {:?}", files_under(&hist.path));
            assert_eq!(read_pending(&notes.join(dst).join(SLOT)).unwrap(), "moved", "{fault}");
        }
    }

    /// S1208 SF review r13, r14, r15 (Windows): a promotion that stops after its copy is published
    /// (before the clock is written) and runs again later, with a different newer snapshot in
    /// between, reuses that copy: one snapshot, under the capture. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_promotion_stopped_part_way_keeps_one_copy_on_windows() {
        let vault = tmp_dir("fr-promocopy-v");
        let hist = tmp_dir("fr-promocopy-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let now = now_ms();
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        plant_pending(&folder, "found", Some(now - 1000), Some(now - 500));
        crate::fsutil::fail_step("promote-clock", Some(5));
        maintain(&store, now, &fast()).unwrap();
        crate::fsutil::fail_step("promote-clock", None);
        assert!(folder.join(SLOT).exists());
        // Another, newer snapshot in between (S1208 SF review r14, r15): the copy is still found.
        fs::write(folder.join(format!("{}.snap", now + 500)), "other").unwrap();
        maintain(&store, now + 1000, &fast()).unwrap();
        assert_eq!(snapshots_holding(&folder, "found"), vec![now - 1000], "{:?}", files_under(&hist.path));
        assert!(!folder.join(SLOT).exists());
    }

    /// S1208 SF review r13 (Windows): a snapshot under a name that is not its number's own is given
    /// that name when listing, or the next free number when that is taken, so it lists and reads.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_snapshot_under_another_name_for_its_number_lists_and_reads_on_windows() {
        let vault = tmp_dir("fr-canon-v");
        let hist = tmp_dir("fr-canon-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        fs::write(folder.join("02000.snap"), "two\n").unwrap();
        fs::write(folder.join("01000.snap"), "three\n").unwrap();
        let files = list(&store, 3000, &fast()).unwrap();
        let ids: Vec<u64> = files.iter().find(|file| file.path == "A.md").unwrap().snapshots.iter().map(|snap| snap.id).collect();
        assert_eq!(ids, vec![2000, 1001, 1000], "{:?}", files_under(&hist.path));
        assert_eq!(read(&store, "A.md", 2000).unwrap(), "two\n");
        assert_eq!(read(&store, "A.md", 1001).unwrap(), "three\n");
        assert_eq!(read(&store, "A.md", 1000).unwrap(), "one\n");
    }

    /// S1208 SF review r12 (Windows): a merge that stops after the new history is written, before the
    /// old one's files go, runs again to the same end: the body merged once, the destination's own
    /// later capture kept, nothing left at the old name, and the body kept by maintenance. Compiled,
    /// not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_merge_stopped_part_way_runs_again_on_windows() {
        let vault = tmp_dir("fr-mergeretry-v");
        let hist = tmp_dir("fr-mergeretry-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        // Equal bodies (the source's capture expired), and a source with no body at the destination.
        record(&store, "A.md", Some("s0"), "s1", now - 3 * day, &policy).unwrap();
        record(&store, "A.md", Some("s1"), "same", now - 3 * day + 1, &policy).unwrap();
        record(&store, "B.md", Some("d0"), "d1", now - 1000, &policy).unwrap();
        record(&store, "B.md", Some("d1"), "same", now - 999, &policy).unwrap();
        record(&store, "C.md", Some("c0"), "c1", now - 1000, &policy).unwrap();
        record(&store, "C.md", Some("c1"), "moved", now - 999, &policy).unwrap();
        fs::create_dir_all(notes.join("D.md")).unwrap();
        fs::write(notes.join("D.md").join("keep.snap"), "not file recovery's").unwrap();
        for (src, dst, text) in [("A.md", "B.md", "same"), ("C.md", "D.md", "moved")] {
            let before = fs::read(notes.join(dst).join(SLOT)).ok();
            crate::fsutil::fail_step("history-dispose", Some(5));
            assert!(relocate(&store, src, dst).is_err(), "{src}");
            crate::fsutil::fail_step("history-dispose", None);
            relocate(&store, src, dst).unwrap();
            assert!(!notes.join(src).exists(), "{src}: {:?}", files_under(&hist.path));
            assert_eq!(read_pending(&notes.join(dst).join(SLOT)).unwrap(), text);
            if let Some(before) = before {
                assert_eq!(fs::read(notes.join(dst).join(SLOT)).unwrap(), before);
            }
            maintain(&store, now, &policy).unwrap();
            assert_eq!(read_pending(&notes.join(dst).join(SLOT)).unwrap(), text, "{dst}");
        }
    }

    /// S1208 SF review r15 (Windows): a framed pending body a stopped replacement set aside gives its
    /// text, never its header, to a snapshot under its capture, which a read (what Restore puts in
    /// the note) returns as the text; the aside goes once that snapshot is in, and a second pass
    /// makes no second copy. One whose header is damaged is kept whole, byte for byte, as a damaged
    /// file as of the pass (S1208 SF review r16), which is never listed or read as a snapshot.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_framed_aside_gives_only_its_text_to_a_snapshot_on_windows() {
        let vault = tmp_dir("fr-frameaside-v");
        let hist = tmp_dir("fr-frameaside-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let now = now_ms();
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        let tag = crate::fsutil::machine_tag().expect("this PC has a tag");
        let aside = folder.join(format!(".pending.frame.old-0.{}.{tag}.tmp", u32::MAX));
        fs::write(&aside, body_bytes(Times { at: now - 1000, due: now }, b"aside text\n")).unwrap();
        let damaged = folder.join(format!(".pending.frame.old-1.{}.{tag}.tmp", u32::MAX));
        fs::write(&damaged, b"\0grove-pending 1 12 34 5 0000000000000000\nlost?").unwrap();
        maintain(&store, now, &fast()).unwrap();
        maintain(&store, now + 1, &fast()).unwrap();
        assert!(!aside.exists() && !damaged.exists(), "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "aside text\n"), vec![now - 1000], "{:?}", files_under(&hist.path));
        assert_eq!(read(&store, "A.md", now - 1000).unwrap(), "aside text\n");
        let whole = damaged_holding(&folder, "\0grove-pending 1 12 34 5 0000000000000000\nlost?");
        assert!(whole.len() == 1 && whole[0] >= now, "{whole:?} {:?}", files_under(&hist.path));
        assert!(read(&store, "A.md", whole[0]).is_err());
        assert!(snapshots_holding(&folder, "\0grove-pending 1 12 34 5 0000000000000000\nlost?").is_empty());
        assert!(!texts(&store, "A.md", now + 2, &fast()).iter().any(|text| text.contains("lost?")));
    }

    /// S1208 SF review r15 (Windows): an earlier build's raw `pending.snap` whose note text is itself
    /// a complete, valid frame of an expired capture is never read as one (framed bodies have a name
    /// of their own): it is kept whole, as found, as of the pass, and reads back exactly. Compiled,
    /// not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_raw_pending_body_that_looks_framed_is_kept_whole_on_windows() {
        let vault = tmp_dir("fr-lookalike-v");
        let hist = tmp_dir("fr-lookalike-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        let text = body_bytes(Times { at: now - 3 * day, due: now - 3 * day }, b"looks framed");
        fs::write(folder.join("pending.snap"), &text).unwrap();
        maintain(&store, now, &Policy { retention_ms: day, ..fast() }).unwrap();
        assert!(!folder.join("pending.snap").exists());
        let text = String::from_utf8(text).unwrap();
        let ids = snapshots_holding(&folder, &text);
        assert!(ids.len() == 1 && ids[0] >= now, "{ids:?} {:?}", files_under(&hist.path));
        assert_eq!(read(&store, "A.md", ids[0]).unwrap(), text);
    }

    /// S1208 SF review r15 (Windows): an expired snapshot whose removal fails (it is read-only) is
    /// left for the rest of the call before the error goes up: made writable and moved to another
    /// expired number after that first expiry, the second expiry and the budget leave it. Compiled,
    /// not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_snapshot_whose_removal_failed_stays_for_the_call_on_windows() {
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let vault = tmp_dir("fr-rofail-v");
        let hist = tmp_dir("fr-rofail-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("B.md");
        fs::create_dir_all(&folder).unwrap();
        let target = folder.join(format!("{}.snap", now - 3 * day));
        let moved = folder.join(format!("{}.snap", now - 4 * day));
        fs::write(&target, "old\n").unwrap();
        fs::write(folder.join(format!("{}.snap", now - 1000)), "new\n").unwrap();
        let mut perms = fs::metadata(&target).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms).unwrap();
        let (from, to) = (target.clone(), moved.clone());
        crate::fsutil::on_step(
            "expiry-passed",
            Some(Box::new(move |_| {
                let mut perms = fs::metadata(&from).unwrap().permissions();
                #[allow(clippy::permissions_set_readonly_false)]
                perms.set_readonly(false);
                fs::set_permissions(&from, perms).unwrap();
                fs::rename(&from, &to).unwrap();
            })),
        );
        maintain(&store, now, &Policy { retention_ms: day, max_entries: 1, ..fast() }).unwrap();
        crate::fsutil::on_step("expiry-passed", None);
        assert!(moved.exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r15 (Windows): a merge stopped after it copied the destination's displaced
    /// text, whose copy is then renumbered or removed before it runs again, ends with exactly one
    /// copy: a snapshot from the capture on that holds the text is found under any number, and a
    /// missing one is made again under the capture. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_merge_retry_finds_or_remakes_the_displaced_copy_on_windows() {
        let vault = tmp_dir("fr-copygone-v");
        let hist = tmp_dir("fr-copygone-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        for (src, dst, renumber) in [("A.md", "B.md", true), ("C.md", "D.md", false)] {
            let now = now_ms();
            record(&store, src, Some("s0"), "s1", now - 1000, &policy).unwrap();
            record(&store, src, Some("s1"), "moved", now - 999, &policy).unwrap();
            record(&store, dst, Some("d0"), "d1", now - 800, &policy).unwrap();
            record(&store, dst, Some("d1"), "displaced", now - 799, &policy).unwrap();
            crate::fsutil::fail_step("merge-replace", Some(5));
            assert!(relocate(&store, src, dst).is_err());
            crate::fsutil::fail_step("merge-replace", None);
            let copy = notes.join(dst).join(format!("{}.snap", now - 799));
            assert_eq!(fs::read_to_string(&copy).unwrap(), "displaced");
            if renumber {
                fs::rename(&copy, notes.join(dst).join(format!("{}.snap", now - 700))).unwrap();
            } else {
                fs::remove_file(&copy).unwrap();
            }
            relocate(&store, src, dst).unwrap();
            assert_eq!(snapshots_holding(&notes.join(dst), "displaced").len(), 1, "{dst}: {:?}", files_under(&hist.path));
            assert_eq!(read_pending(&notes.join(dst).join(SLOT)).unwrap(), "moved", "{dst}");
        }
    }

    /// S1208 SF review r15 (Linux): a Windows pending body (`pending.frame`) in a history copied over
    /// is taken in as a snapshot of its text, under its capture, never as text with its header:
    /// in the history merged away (which is then cleared) and in the one merged into. Native Linux
    /// histories never have one.
    #[cfg(not(windows))]
    #[test]
    fn a_windows_pending_body_is_taken_in_as_its_text_on_linux() {
        let vault = tmp_dir("fr-import-v");
        let hist = tmp_dir("fr-import-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let frame = |at: u64, text: &str| {
            let mut out = format!("\0grove-pending 1 {at} {at} {} {:016x}\n", text.len(), seal(text.as_bytes())).into_bytes();
            out.extend_from_slice(text.as_bytes());
            out
        };
        preserve(&store, "A.md", "a1\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "b1\n", 1000, &fast()).unwrap();
        let notes = hist.path.join("notes");
        fs::write(notes.join("A.md").join("pending.frame"), frame(2000, "from windows a\n")).unwrap();
        fs::write(notes.join("B.md").join("pending.frame"), frame(3000, "from windows b\n")).unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        assert!(!notes.join("A.md").exists(), "{:?}", files_under(&hist.path));
        maintain(&store, 4000, &fast()).unwrap();
        let folder = notes.join("B.md");
        assert!(!folder.join("pending.frame").exists(), "{:?}", files_under(&hist.path));
        assert_eq!(read(&store, "B.md", 2000).unwrap(), "from windows a\n");
        assert_eq!(read(&store, "B.md", 3000).unwrap(), "from windows b\n");
        // No snapshot carries a header; the frames themselves are kept whole as kept files (S1208
        // SF review r19).
        for entry in fs::read_dir(&folder).unwrap().flatten().filter(|entry| entry.file_name().to_string_lossy().ends_with(".snap")) {
            assert!(!fs::read(entry.path()).unwrap().starts_with(b"\0grove"), "{:?}", entry.path());
        }
        assert!(fs::read_dir(&folder).unwrap().flatten().any(|entry| entry.file_name().to_string_lossy().ends_with(KEPT)), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r16 (Windows): a merge whose numbered snapshot of the same number and text is
    /// already held, as the copy of the destination's displaced pending text, reuses it through
    /// that hold: one copy, not a second. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_merge_reuses_a_copy_it_already_holds_on_windows() {
        let vault = tmp_dir("fr-heldcopy-v");
        let hist = tmp_dir("fr-heldcopy-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        record(&store, "A.md", Some("s0"), "s1", now - 1000, &policy).unwrap();
        record(&store, "A.md", Some("s1"), "moved", now - 999, &policy).unwrap();
        record(&store, "B.md", Some("d0"), "d1", now - 800, &policy).unwrap();
        record(&store, "B.md", Some("d1"), "displaced", now - 799, &policy).unwrap();
        for note in ["A.md", "B.md"] {
            fs::write(notes.join(note).join(format!("{}.snap", now - 500)), "displaced").unwrap();
        }
        relocate(&store, "A.md", "B.md").unwrap();
        assert_eq!(snapshots_holding(&notes.join("B.md"), "displaced"), vec![now - 500], "{:?}", files_under(&hist.path));
        assert_eq!(read_pending(&notes.join("B.md").join(SLOT)).unwrap(), "moved");
        assert!(!notes.join("A.md").exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r16 (Windows): a folder renamed onto one with a history of the same note
    /// merges that nested history too, and an earlier build's raw `pending.snap` in it is kept as a
    /// snapshot of the new history, never left under the old name. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_nested_merge_keeps_an_earlier_raw_pending_body_on_windows() {
        let vault = tmp_dir("fr-nestraw-v");
        let hist = tmp_dir("fr-nestraw-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let now = now_ms();
        preserve(&store, "F/n.md", "f\n", now - 2000, &fast()).unwrap();
        preserve(&store, "G/n.md", "g\n", now - 1000, &fast()).unwrap();
        let notes = hist.path.join("notes");
        fs::write(notes.join("F").join("n.md").join("pending.snap"), "legacy").unwrap();
        relocate(&store, "F", "G").unwrap();
        let folder = notes.join("G").join("n.md");
        assert_eq!(snapshots_holding(&folder, "legacy").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "f\n").len(), 1, "{:?}", files_under(&hist.path));
        assert!(!notes.join("F").exists(), "{:?}", files_under(&hist.path));
    }

    /// Tests (S1208 SF review r16, r20): a Windows pending body's bytes for `text` captured at `at`.
    fn frame(at: u64, text: &[u8]) -> Vec<u8> {
        let mut out = format!("\0grove-pending 1 {at} {at} {} {:016x}\n", text.len(), seal(text)).into_bytes();
        out.extend_from_slice(text);
        out
    }

    /// S1208 SF review r16 (Linux): a Windows capture is never matched to an older snapshot of its
    /// text that the same pass expires: it is published under its own capture, and outlives it.
    #[cfg(not(windows))]
    #[test]
    fn a_windows_capture_is_never_matched_to_an_expiring_snapshot_on_linux() {
        let vault = tmp_dir("fr-stale-v");
        let hist = tmp_dir("fr-stale-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("1000.snap"), "X\n").unwrap();
        fs::write(folder.join("pending.frame"), frame(2000, b"X\n")).unwrap();
        let policy = Policy { retention_ms: 1_000_000, ..fast() };
        maintain(&store, 1_001_500, &policy).unwrap();
        assert!(!folder.join("1000.snap").exists(), "{:?}", files_under(&hist.path));
        assert!(!folder.join("pending.frame").exists(), "{:?}", files_under(&hist.path));
        assert_eq!(read(&store, "A.md", 2000).unwrap(), "X\n");
    }

    /// S1208 SF review r16 (Linux): pending bodies a Windows build set aside, in a copied history,
    /// survive a save's sweep and are taken in by a merge into an existing history: a framed one as
    /// its text under its capture, a raw one as a snapshot; nothing of either is lost with the old
    /// folder, and no header reaches a snapshot.
    #[cfg(not(windows))]
    #[test]
    fn windows_asides_survive_a_save_and_a_merge_on_linux() {
        let vault = tmp_dir("fr-asides-v");
        let hist = tmp_dir("fr-asides-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "a1\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "b1\n", 1000, &fast()).unwrap();
        let notes = hist.path.join("notes");
        let framed = notes.join("A.md").join(".pending.frame.old-3.4242.w0123456789abcdef.tmp");
        let raw = notes.join("A.md").join(".pending.snap.old.4243.w0123456789abcdef.tmp");
        fs::write(&framed, frame(2000, b"aside\n")).unwrap();
        fs::write(&raw, "raw aside\n").unwrap();
        // A save sweeps its temporary files: these are kept, then taken in by its maintenance.
        preserve(&store, "A.md", "a2\n", 1500, &fast()).unwrap();
        assert!(!framed.exists() && !raw.exists(), "{:?}", files_under(&hist.path));
        assert_eq!(read(&store, "A.md", 2000).unwrap(), "aside\n");
        assert_eq!(snapshots_holding(&notes.join("A.md"), "raw aside\n").len(), 1, "{:?}", files_under(&hist.path));
        // Copied in again, then merged straight away into an existing history.
        fs::write(&framed, frame(3000, b"aside two\n")).unwrap();
        fs::write(&raw, "raw two\n").unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        assert!(!notes.join("A.md").exists(), "{:?}", files_under(&hist.path));
        let folder = notes.join("B.md");
        assert_eq!(read(&store, "B.md", 3000).unwrap(), "aside two\n");
        assert_eq!(snapshots_holding(&folder, "raw two\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "raw aside\n").len(), 1, "{:?}", files_under(&hist.path));
        // No snapshot carries a header; the frames themselves are kept whole as kept files (S1208
        // SF review r19).
        for entry in fs::read_dir(&folder).unwrap().flatten().filter(|entry| entry.file_name().to_string_lossy().ends_with(".snap")) {
            assert!(!fs::read(entry.path()).unwrap().starts_with(b"\0grove"), "{:?}", entry.path());
        }
        assert!(fs::read_dir(&folder).unwrap().flatten().any(|entry| entry.file_name().to_string_lossy().ends_with(KEPT)), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r16 (Linux): a Windows capture at the full note limit is taken in; a frame
    /// whose header does not check out (bytes that are not text included) and a file too large to
    /// read are kept whole, byte for byte, as damaged files, never as snapshot text; and none of
    /// them stops the pass.
    #[cfg(not(windows))]
    #[test]
    fn windows_bodies_at_the_limit_or_damaged_are_kept_as_they_are_on_linux() {
        let vault = tmp_dir("fr-limit-v");
        let hist = tmp_dir("fr-limit-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let notes = hist.path.join("notes");
        let full = vec![b'x'; DEFAULT_MAX_NOTE_BYTES as usize];
        let damaged = b"\0grove-pending 1 5 5 3 0000000000000000\n\xff\xfe\x00".to_vec();
        let huge = vec![b'y'; (DEFAULT_MAX_NOTE_BYTES + HEADER_MAX + 10) as usize];
        for (note, bytes) in [("A.md", frame(2000, &full)), ("B.md", damaged.clone()), ("C.md", huge.clone())] {
            fs::create_dir_all(notes.join(note)).unwrap();
            fs::write(notes.join(note).join("pending.frame"), bytes).unwrap();
        }
        maintain(&store, 3000, &fast()).unwrap();
        assert_eq!(read(&store, "A.md", 2000).unwrap().len(), full.len());
        for (note, bytes) in [("B.md", damaged), ("C.md", huge)] {
            let folder = notes.join(note);
            assert_eq!(damaged_holding(&folder, &bytes).len(), 1, "{note}: {:?}", files_under(&hist.path));
            assert!(!folder.join("pending.frame").exists());
            assert!(snap_files(&folder).is_empty(), "{note}: {:?}", files_under(&hist.path));
        }
    }

    /// Tests (Linux): the numbered snapshots in `folder`.
    #[cfg(not(windows))]
    fn snap_files(folder: &Path) -> Vec<String> {
        fs::read_dir(folder).unwrap().flatten().filter_map(|entry| entry.file_name().to_str().filter(|name| name.ends_with(".snap")).map(str::to_string)).collect()
    }

    /// S1208 SF review r17 (Linux): a raw aside copied from Windows whose text an older snapshot
    /// holds, which the same pass expires, is moved itself to a fresh snapshot as of when it is
    /// found, never matched to that older one: it outlives it.
    #[cfg(not(windows))]
    #[test]
    fn a_raw_aside_is_never_matched_to_an_expiring_snapshot_on_linux() {
        let vault = tmp_dir("fr-rawstale-v");
        let hist = tmp_dir("fr-rawstale-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("1000.snap"), "X\n").unwrap();
        let aside = folder.join(".pending.snap.old.4243.w0123456789abcdef.tmp");
        fs::write(&aside, "X\n").unwrap();
        let start = now_ms();
        maintain(&store, 1_001_500, &Policy { retention_ms: 1_000_000, ..fast() }).unwrap();
        assert!(!aside.exists() && !folder.join("1000.snap").exists(), "{:?}", files_under(&hist.path));
        let ids = snapshots_holding(&folder, "X\n");
        assert!(ids.len() == 1 && ids[0] >= start, "{ids:?} {:?}", files_under(&hist.path));
    }

    /// S1208 SF review r17 (Linux): a merge removes only the files it listed and moved, each only
    /// while it is still that file. A Windows body put at the name it just claimed, and a snapshot
    /// and an aside that arrive after its listing, stay in the old folder, which stays with them;
    /// the old folder's own later maintenance takes the Windows ones in there.
    #[cfg(not(windows))]
    #[test]
    fn a_merge_leaves_what_arrived_after_its_listing_on_linux() {
        let vault = tmp_dir("fr-late-v");
        let hist = tmp_dir("fr-late-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "a1\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "b1\n", 1000, &fast()).unwrap();
        let src = hist.path.join("notes").join("A.md");
        fs::write(src.join("pending.frame"), frame(2000, b"first\n")).unwrap();
        let aside = src.join(".pending.frame.old-9.4244.w0123456789abcdef.tmp");
        let (listed, claimed) = (std::rc::Rc::new(std::cell::Cell::new(false)), std::rc::Rc::new(std::cell::Cell::new(false)));
        let (once, at, late) = (std::rc::Rc::clone(&listed), src.clone(), aside.clone());
        crate::fsutil::on_step(
            "merge-listed",
            Some(Box::new(move |_| {
                if !once.replace(true) {
                    fs::write(at.join("7000.snap"), "late snap\n").unwrap();
                    fs::write(&late, frame(4000, b"late aside\n")).unwrap();
                }
            })),
        );
        let (once, at) = (std::rc::Rc::clone(&claimed), src.clone());
        crate::fsutil::on_step(
            "import-claimed",
            Some(Box::new(move |name| {
                if name == Path::new("pending.frame") && !once.replace(true) {
                    fs::write(at.join("pending.frame"), frame(3000, b"replacement\n")).unwrap();
                }
            })),
        );
        relocate(&store, "A.md", "B.md").unwrap();
        crate::fsutil::on_step("merge-listed", None);
        crate::fsutil::on_step("import-claimed", None);
        assert!(listed.get() && claimed.get());
        assert_eq!(read(&store, "B.md", 2000).unwrap(), "first\n");
        assert_eq!(fs::read(src.join("pending.frame")).unwrap(), frame(3000, b"replacement\n"), "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(src.join("7000.snap")).unwrap(), "late snap\n");
        assert!(aside.exists(), "{:?}", files_under(&hist.path));
        maintain(&store, 5000, &fast()).unwrap();
        assert_eq!(read(&store, "A.md", 3000).unwrap(), "replacement\n");
        assert_eq!(read(&store, "A.md", 4000).unwrap(), "late aside\n");
    }

    /// S1208 SF review r17 (Linux): a Windows body whose read fails is left claimed for a later
    /// pass, never taken for damage: it is then taken in whole, and no damaged file is made.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_read_of_a_windows_body_is_retried_not_damaged_on_linux() {
        let vault = tmp_dir("fr-readfail-v");
        let hist = tmp_dir("fr-readfail-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("pending.frame"), frame(2000, b"x\n")).unwrap();
        crate::fsutil::fail_step("frame-read", Some(5));
        maintain(&store, 3000, &fast()).unwrap();
        crate::fsutil::fail_step("frame-read", None);
        maintain(&store, 3001, &fast()).unwrap();
        assert_eq!(read(&store, "A.md", 2000).unwrap(), "x\n");
        let names: Vec<String> = fs::read_dir(&folder).unwrap().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        assert!(!names.iter().any(|name| name.ends_with(DAMAGED) || name.ends_with(".tmp") || name == "pending.frame"), "{names:?}");
    }

    /// S1208 SF review r17: files kept apart from the snapshots (here a damaged file larger than the
    /// whole budget) are never removed and never push snapshots out of the budget.
    #[test]
    fn files_kept_apart_never_push_snapshots_out_of_the_budget() {
        let vault = tmp_dir("fr-apart-v");
        let hist = tmp_dir("fr-apart-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "keep\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        let damaged = folder.join(format!("2000{DAMAGED}"));
        fs::write(&damaged, vec![b'z'; 64 * 1024]).unwrap();
        let kept = folder.join(format!("2500{KEPT}"));
        fs::write(&kept, vec![b'k'; 64 * 1024]).unwrap();
        maintain(&store, 3000, &Policy { max_total_bytes: 2 * DEFAULT_ENTRY_OVERHEAD, ..fast() }).unwrap();
        assert_eq!(read(&store, "A.md", 1000).unwrap(), "keep\n");
        assert_eq!(fs::read(&damaged).unwrap().len(), 64 * 1024);
        assert_eq!(fs::read(&kept).unwrap().len(), 64 * 1024);
    }

    /// S1208 SF review r17 (Windows): one test of a body's use ([`usable`]) everywhere. An active
    /// body too large to read is moved whole to a damaged file by promotion, by a recording (which
    /// then goes on) and by a merge (whose other body then merges in); a set-aside frame whose
    /// header checks out but whose text is not UTF-8 is a damaged file, never a snapshot.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_body_that_is_not_usable_is_damaged_wherever_it_is_found_on_windows() {
        let vault = tmp_dir("fr-usable-v");
        let hist = tmp_dir("fr-usable-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, ..fast() };
        let notes = hist.path.join("notes");
        let huge = vec![b'y'; (DEFAULT_MAX_NOTE_BYTES + HEADER_MAX + 10) as usize];
        // Promotion.
        fs::create_dir_all(notes.join("A.md")).unwrap();
        fs::write(notes.join("A.md").join(SLOT), &huge).unwrap();
        // Recording.
        record(&store, "B.md", Some("b0"), "b1", now - 2000, &policy).unwrap();
        fs::write(notes.join("B.md").join(SLOT), &huge).unwrap();
        record(&store, "B.md", Some("b1"), "b2", now - 1000, &policy).unwrap();
        assert_eq!(read_pending(&notes.join("B.md").join(SLOT)).unwrap(), "b2");
        assert_eq!(damaged_holding(&notes.join("B.md"), &huge).len(), 1, "{:?}", files_under(&hist.path));
        // A merge onto a destination whose body is too large.
        record(&store, "E.md", Some("e0"), "e1", now - 900, &policy).unwrap();
        record(&store, "E.md", Some("e1"), "moved", now - 899, &policy).unwrap();
        fs::create_dir_all(notes.join("D.md")).unwrap();
        fs::write(notes.join("D.md").join(SLOT), &huge).unwrap();
        relocate(&store, "E.md", "D.md").unwrap();
        assert_eq!(read_pending(&notes.join("D.md").join(SLOT)).unwrap(), "moved");
        assert_eq!(damaged_holding(&notes.join("D.md"), &huge).len(), 1, "{:?}", files_under(&hist.path));
        assert!(!notes.join("E.md").exists(), "{:?}", files_under(&hist.path));
        // A set-aside frame that checks out over bytes that are not text.
        fs::create_dir_all(notes.join("C.md")).unwrap();
        let tag = crate::fsutil::machine_tag().expect("this PC has a tag");
        let bad = body_bytes(Times { at: now - 1000, due: now - 1000 }, b"\xff\xfe");
        fs::write(notes.join("C.md").join(format!(".pending.frame.old-0.{}.{tag}.tmp", u32::MAX)), &bad).unwrap();
        maintain(&store, now, &policy).unwrap();
        assert_eq!(damaged_holding(&notes.join("A.md"), &huge).len(), 1, "{:?}", files_under(&hist.path));
        assert!(!notes.join("A.md").join(SLOT).exists());
        assert_eq!(damaged_holding(&notes.join("C.md"), &bad).len(), 1, "{:?}", files_under(&hist.path));
        assert!(fs::read_dir(notes.join("C.md")).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().ends_with(".snap")));
    }

    /// S1208 SF review r17 (Windows): a set-aside body whose read fails stays where it is for a later
    /// pass, never taken for damage; once it reads, its text is a snapshot under its capture.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_failed_read_of_an_aside_is_retried_not_damaged_on_windows() {
        let vault = tmp_dir("fr-asidefail-v");
        let hist = tmp_dir("fr-asidefail-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let now = now_ms();
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        let tag = crate::fsutil::machine_tag().expect("this PC has a tag");
        let aside = folder.join(format!(".pending.frame.old-0.{}.{tag}.tmp", u32::MAX));
        fs::write(&aside, body_bytes(Times { at: now - 1000, due: now }, b"kept\n")).unwrap();
        crate::fsutil::fail_step("frame-read", Some(5));
        maintain(&store, now, &fast()).unwrap();
        crate::fsutil::fail_step("frame-read", None);
        maintain(&store, now + 1, &fast()).unwrap();
        assert!(!aside.exists(), "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "kept\n"), vec![now - 1000]);
        assert!(fs::read_dir(&folder).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().ends_with(DAMAGED)));
    }

    /// S1208 SF review r18 (Linux): a merge moves a colliding snapshot, never copies it and then
    /// removes it. A rewrite in place through a handle opened before the move lands in the moved
    /// file, and a file put at the old name after the move stays there.
    #[cfg(not(windows))]
    #[test]
    fn a_merge_never_removes_a_snapshot_rewritten_or_put_back_while_it_moves_on_linux() {
        let vault = tmp_dir("fr-movesnap-v");
        let hist = tmp_dir("fr-movesnap-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "a1\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "b1\n", 1000, &fast()).unwrap();
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        let writer = std::rc::Rc::new(std::cell::RefCell::new(None::<File>));
        let (held, at) = (std::rc::Rc::clone(&writer), src.join("1000.snap"));
        crate::fsutil::on_step("merge-listed", Some(Box::new(move |_| *held.borrow_mut() = Some(fs::OpenOptions::new().write(true).open(&at).unwrap()))));
        let (held, at, fired) = (std::rc::Rc::clone(&writer), src.join("1000.snap"), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&fired);
        crate::fsutil::on_step(
            "merge-moved",
            Some(Box::new(move |_| {
                let mut file = held.borrow_mut().take().unwrap();
                file.set_len(0).unwrap();
                file.write_all(b"rewritten\n").unwrap();
                fs::write(&at, "put back\n").unwrap();
                seen.set(true);
            })),
        );
        relocate(&store, "A.md", "B.md").unwrap();
        crate::fsutil::on_step("merge-listed", None);
        crate::fsutil::on_step("merge-moved", None);
        assert!(fired.get());
        assert_eq!(snapshots_holding(&dst, "b1\n"), vec![1000], "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&dst, "rewritten\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(src.join("1000.snap")).unwrap(), "put back\n");
    }

    /// S1208 SF review r18, r19 (Linux): a Windows capture taken in is never removed. Its text goes
    /// to a snapshot, and the frame itself is kept whole as a kept file, so a snapshot rewritten
    /// by another program right after the import leaves the capture recoverable, and a later pass
    /// takes nothing in again.
    #[cfg(not(windows))]
    #[test]
    fn a_windows_capture_is_kept_whole_after_it_is_taken_in_on_linux() {
        let vault = tmp_dir("fr-retire-v");
        let hist = tmp_dir("fr-retire-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("2000.snap"), "x\n").unwrap();
        fs::write(folder.join("pending.frame"), frame(2000, b"x\n")).unwrap();
        let (at, fired) = (folder.join("2000.snap"), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&fired);
        crate::fsutil::on_step(
            "import-published",
            Some(Box::new(move |_| {
                fs::write(&at, "changed\n").unwrap();
                seen.set(true);
            })),
        );
        maintain(&store, 3000, &fast()).unwrap();
        crate::fsutil::on_step("import-published", None);
        maintain(&store, 3001, &fast()).unwrap();
        assert!(fired.get());
        assert_eq!(kept_holding(&folder, frame(2000, b"x\n")).len(), 1, "{:?}", files_under(&hist.path));
        assert!(snapshots_holding(&folder, "x\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("2000.snap")).unwrap(), "changed\n");
        assert!(fs::read_dir(&folder).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().starts_with('.')), "{:?}", files_under(&hist.path));
    }

    /// Tests (S1208 SF review r19): the numbers of the kept files ([`KEPT`]) in `folder` holding
    /// exactly `bytes`.
    #[cfg(target_os = "linux")]
    fn kept_holding(folder: &Path, bytes: impl AsRef<[u8]>) -> Vec<u64> {
        let mut ids: Vec<u64> = fs::read_dir(folder)
            .unwrap()
            .flatten()
            .filter_map(|entry| {
                let id = entry.file_name().to_str()?.strip_suffix(KEPT)?.parse::<u64>().ok()?;
                (fs::read(entry.path()).ok()? == bytes.as_ref()).then_some(id)
            })
            .collect();
        ids.sort();
        ids
    }

    /// S1208 SF review r18 (Linux): a capture is matched to a snapshot by its bytes: one whose bytes
    /// are not text, which would read alike with a replacement character, is not its copy.
    #[cfg(not(windows))]
    #[test]
    fn a_capture_is_never_matched_to_a_snapshot_that_only_reads_alike_on_linux() {
        let vault = tmp_dir("fr-bytes-v");
        let hist = tmp_dir("fr-bytes-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("2000.snap"), b"a\xff\n").unwrap();
        fs::write(folder.join("pending.frame"), frame(2000, "a\u{FFFD}\n".as_bytes())).unwrap();
        maintain(&store, 3000, &fast()).unwrap();
        assert_eq!(snapshots_holding(&folder, "a\u{FFFD}\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(fs::read(folder.join("2000.snap")).unwrap(), b"a\xff\n");
        assert!(!folder.join("pending.frame").exists());
    }

    /// S1208 SF review r18, r19 (Linux): a move that stopped after its link (both names on one file,
    /// as an earlier round's fallback without RENAME_NOREPLACE could leave) is finished on the next
    /// pass: the leftover name, being that very snapshot's file, is kept as a kept file, never
    /// removed, and the text is not published a second time.
    #[cfg(not(windows))]
    #[test]
    fn an_interrupted_move_is_finished_not_published_twice_on_linux() {
        let vault = tmp_dir("fr-link-v");
        let hist = tmp_dir("fr-link-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        let now = now_ms();
        let aside = folder.join(".pending.snap.old.4243.w0123456789abcdef.tmp");
        fs::write(&aside, "x\n").unwrap();
        fs::hard_link(&aside, folder.join(format!("{now}.snap"))).unwrap();
        maintain(&store, now, &fast()).unwrap();
        assert!(!aside.exists(), "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "x\n"), vec![now], "{:?}", files_under(&hist.path));
        // The leftover name is kept, not removed (S1208 SF review r19): a kept file, the same file.
        assert_eq!(kept_holding(&folder, "x\n").len(), 1, "{:?}", files_under(&hist.path));
        assert!(fs::read_dir(&folder).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().starts_with('.')), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r18 (Windows): expiry and the budget apply the same test as publication
    /// ([`usable`]): an expired active frame whose text is not UTF-8, and one just over the size
    /// limit, are moved whole to damaged files, never removed. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn an_expired_body_that_is_not_usable_is_damaged_not_removed_on_windows() {
        let vault = tmp_dir("fr-expbad-v");
        let hist = tmp_dir("fr-expbad-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: day, interval_ms: 100 * day, max_total_bytes: 2 * DEFAULT_ENTRY_OVERHEAD, ..fast() };
        let notes = hist.path.join("notes");
        let old = Times { at: now - 2 * day, due: now - 2 * day };
        let bad = body_bytes(old, b"\xff\xfe");
        let big = body_bytes(old, &vec![b'y'; (DEFAULT_MAX_NOTE_BYTES + 1) as usize]);
        for (note, bytes) in [("A.md", &bad), ("B.md", &big)] {
            fs::create_dir_all(notes.join(note)).unwrap();
            fs::write(notes.join(note).join(SLOT), bytes).unwrap();
        }
        maintain(&store, now, &policy).unwrap();
        for (note, bytes) in [("A.md", &bad), ("B.md", &big)] {
            assert_eq!(damaged_holding(&notes.join(note), bytes).len(), 1, "{note}: {:?}", files_under(&hist.path));
            assert!(!notes.join(note).join(SLOT).exists());
        }
    }

    /// S1208 SF review r18 (Windows): a pending body whose read fails is set aside unread, and the
    /// recording goes on; the next maintenance takes the set-aside body in under its capture.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_body_that_cannot_be_read_is_set_aside_and_the_recording_goes_on_on_windows() {
        let vault = tmp_dir("fr-recfail-v");
        let hist = tmp_dir("fr-recfail-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: 365 * day, interval_ms: 100 * day, ..fast() };
        let folder = hist.path.join("notes").join("B.md");
        record(&store, "B.md", Some("b0"), "b1", now - 2000, &policy).unwrap();
        record(&store, "B.md", Some("b1"), "b2", now - 1000, &policy).unwrap();
        crate::fsutil::fail_step("frame-read", Some(5));
        record(&store, "B.md", Some("b2"), "b3", now - 500, &policy).unwrap();
        crate::fsutil::fail_step("frame-read", None);
        assert_eq!(read_pending(&folder.join(SLOT)).unwrap(), "b3");
        maintain(&store, now, &policy).unwrap();
        assert_eq!(snapshots_holding(&folder, "b2"), vec![now - 1000], "{:?}", files_under(&hist.path));
        assert!(fs::read_dir(&folder).unwrap().flatten().all(|entry| !entry.file_name().to_string_lossy().ends_with(".tmp")), "{:?}", files_under(&hist.path));
    }

    /// Tests (Linux): `bytes` put at `path` as a sync program would, through a new file renamed in.
    #[cfg(not(windows))]
    fn put_new(path: &Path, bytes: &str) {
        let tmp = path.with_file_name("incoming-by-rename");
        fs::write(&tmp, bytes).unwrap();
        fs::rename(&tmp, path).unwrap();
    }

    /// S1208 SF review r19, r20, r36, r37 (Linux): a pending merge never gives its times to another
    /// body. A fresh body and times another program puts in the destination's slot during the merge
    /// are never left beside the incoming times, whenever they come (review r37): once both bodies
    /// have left their slots, once the slot was found empty, or once the incoming times are in. The
    /// incoming body never goes over them and is kept whole; the fresh body either keeps its own
    /// times (9000000), and is listed at them, or is kept whole when it may stand beside the
    /// incoming times. The destination's own body is a snapshot under its capture.
    #[cfg(not(windows))]
    #[test]
    fn a_pending_merge_never_gives_its_times_to_another_body_on_linux() {
        for step in ["merge-claimed", "slot-vacant", "slot-times-copied"] {
            let vault = tmp_dir("fr-ptimes-v");
            let hist = tmp_dir("fr-ptimes-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
            for (folder, body, at) in [(&src, "incoming\n", "1000"), (&dst, "old\n", "2000")] {
                fs::create_dir_all(folder).unwrap();
                fs::write(folder.join("pending.snap"), body).unwrap();
                fs::write(folder.join("pending.at"), at).unwrap();
                fs::write(folder.join("pending.due"), at).unwrap();
            }
            let at = dst.clone();
            crate::fsutil::on_step(
                step,
                Some(Box::new(move |_| {
                    put_new(&at.join("pending.snap"), "fresh\n");
                    put_new(&at.join("pending.at"), "9000000");
                    put_new(&at.join("pending.due"), "9000000");
                })),
            );
            let result = relocate(&store, "A.md", "B.md");
            crate::fsutil::on_step(step, None);
            let all = files_under(&hist.path);
            assert!(result.is_err(), "{step}: {all:?}");
            let in_slot = dst.join("pending.snap").exists();
            if in_slot {
                assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "fresh\n", "{step}");
                assert_eq!(fs::read_to_string(dst.join("pending.at")).unwrap(), "9000000", "{step}");
                assert_eq!(fs::read_to_string(dst.join("pending.due")).unwrap(), "9000000", "{step}");
            }
            assert_eq!(in_slot, step == "merge-claimed", "{step}: {all:?}");
            let kept = |text: &str| {
                let count = |folder: &Path| if folder.exists() { kept_holding(folder, text).len() } else { 0 };
                count(&src) + count(&dst)
            };
            assert_eq!(kept("incoming\n"), 1, "{step}: {all:?}");
            assert_eq!(snapshots_holding(&dst, "old\n"), vec![2000], "{step}: {all:?}");
            maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
            let listed = snapshots_holding(&dst, "fresh\n");
            assert_eq!((listed.clone(), kept("fresh\n")), if in_slot { (vec![9_000_000], 0) } else { (vec![], 1) }, "{step}: {:?}", files_under(&hist.path));
        }
    }

    /// Tests (S1208 SF review r38): a merge of A.md ("incoming", captured and due `incoming_at`) into
    /// B.md ("old", captured and due 2000), with `hooks` set for its steps; a hook may panic to
    /// stop the merge where it is, as a process stop would. Returns (src, dst, the merge's result,
    /// or `None` when it stopped).
    #[cfg(not(windows))]
    fn merge_with(hist: &Path, store: &Store, incoming_at: &str, hooks: Vec<(&'static str, Box<dyn FnMut(&Path)>)>) -> (PathBuf, PathBuf, Option<Result<(), String>>) {
        let (src, dst) = (hist.join("notes").join("A.md"), hist.join("notes").join("B.md"));
        for (folder, body, at) in [(&src, "incoming\n", incoming_at), (&dst, "old\n", "2000")] {
            fs::create_dir_all(folder).unwrap();
            fs::write(folder.join("pending.snap"), body).unwrap();
            fs::write(folder.join("pending.at"), at).unwrap();
            fs::write(folder.join("pending.due"), at).unwrap();
        }
        let names: Vec<&'static str> = hooks.iter().map(|(name, _)| *name).collect();
        for (name, hook) in hooks {
            crate::fsutil::on_step(name, Some(hook));
        }
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| relocate(store, "A.md", "B.md"))).ok();
        for name in names {
            crate::fsutil::on_step(name, None);
        }
        refuse_noreplace_here(false);
        (src, dst, result)
    }

    /// Tests (S1208 SF review r38, r39): `body` run with the check of `{folder}/1400.snap` just after
    /// the newest snapshot is moved up there made to fail once: `"chmod"`, it cannot be opened;
    /// `"lookup"`, even looking it up fails (review r39). `"none"`: no failure.
    #[cfg(not(windows))]
    fn with_moved_unreadable<T>(folder: &Path, how: &'static str, body: impl FnOnce() -> T) -> T {
        use std::os::unix::fs::PermissionsExt;
        let moved = folder.join("1400.snap");
        let (at, back) = (moved.clone(), moved.clone());
        let (fail, heal): (Box<dyn FnMut(&Path)>, Box<dyn FnMut(&Path)>) = match how {
            "chmod" => (
                Box::new(move |_| fs::set_permissions(&at, fs::Permissions::from_mode(0o000)).unwrap()),
                Box::new(move |_| fs::set_permissions(&back, fs::Permissions::from_mode(0o644)).unwrap()),
            ),
            "lookup" => (Box::new(|_| fail_lookups_here(&["1400.snap"])), Box::new(|_| fail_lookups_here(&[]))),
            _ => (Box::new(|_| {}), Box::new(|_| {})),
        };
        crate::fsutil::on_step("newest-moved", Some(fail));
        crate::fsutil::on_step("newest-checked", Some(heal));
        let out = body();
        crate::fsutil::on_step("newest-moved", None);
        crate::fsutil::on_step("newest-checked", None);
        fail_lookups_here(&[]);
        if moved.exists() {
            fs::set_permissions(&moved, fs::Permissions::from_mode(0o644)).unwrap();
        }
        out
    }

    /// Tests: how many kept files under `folders` hold `text`.
    #[cfg(not(windows))]
    fn kept_in(folders: &[&Path], text: &str) -> usize {
        folders.iter().map(|folder| if folder.exists() { kept_holding(folder, text).len() } else { 0 }).sum()
    }

    /// S1208 SF review r38 (Linux): a merge that stops while installing the incoming body never
    /// leaves a fresh body another program put in the slot to be dated by the merge's times. The
    /// writer finishes (body and 9000000 times) once the slot was found empty; the merge then
    /// retires those times as the slot's, and stops after its due time (1000), or after both its
    /// times. The slot's marker makes the next pass, or the next save, keep the fresh body whole,
    /// whatever its times say; the stopped merge's claim is kept whole too.
    #[cfg(not(windows))]
    #[test]
    fn a_merge_stopped_while_installing_never_dates_another_body_on_linux() {
        for (stop, by_save) in [("slot-time-placed", false), ("slot-times-copied", false), ("slot-time-placed", true)] {
            let vault = tmp_dir("fr-mstop-v");
            let hist = tmp_dir("fr-mstop-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let at = hist.path.join("notes").join("B.md");
            let writer: Box<dyn FnMut(&Path)> = Box::new(move |_| {
                put_new(&at.join("pending.snap"), "fresh\n");
                put_new(&at.join("pending.at"), "9000000");
                put_new(&at.join("pending.due"), "9000000");
            });
            let (src, dst, result) = merge_with(&hist.path, &store, "1000", vec![("slot-vacant", writer), (stop, Box::new(|_| panic!("stopped")))]);
            assert!(result.is_none(), "{stop}: the merge stopped");
            let all = files_under(&hist.path);
            assert!(dst.join(MERGING).exists(), "{stop}: {all:?}");
            assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "fresh\n", "{all:?}");
            assert_eq!(fs::read_to_string(dst.join("pending.due")).unwrap(), "1000", "{all:?}");
            assert_eq!(dst.join("pending.at").exists(), stop == "slot-times-copied", "{all:?}");
            if by_save {
                record(&store, "B.md", None, "save\n", 9_500_000, &fast()).unwrap();
            }
            maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
            let all = files_under(&hist.path);
            assert_eq!(kept_in(&[&src, &dst], "fresh\n"), 1, "{stop} {by_save}: {all:?}");
            assert_eq!(kept_in(&[&src, &dst], "incoming\n"), 1, "{stop} {by_save}: {all:?}");
            assert!(!dst.join(MERGING).exists(), "{all:?}");
            assert!(snapshots_holding(&dst, "fresh\n").is_empty(), "{all:?}");
        }
    }

    /// S1208 SF review r39 (Linux): a merge's marker, or the body beside it, that cannot be looked
    /// up never lets a pass date, expire or evict that body, nor a save replace it. The state left
    /// by a merge stopped after both its times (a fresh body beside 1000) survives maintenance at
    /// 10000000 with a retention of 5000000 while the lookup fails, in the slot or kept whole, and
    /// the first pass after the fault clears keeps it whole and removes the marker.
    #[cfg(not(windows))]
    #[test]
    fn a_marker_that_cannot_be_looked_up_never_dates_its_slot_on_linux() {
        for (fault, by_save) in [(MERGING, false), ("pending.snap", false), (MERGING, true)] {
            let vault = tmp_dir("fr-mfault-v");
            let hist = tmp_dir("fr-mfault-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("B.md");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("pending.snap"), "fresh\n").unwrap();
            fs::write(folder.join("pending.at"), "1000").unwrap();
            fs::write(folder.join("pending.due"), "1000").unwrap();
            fs::write(folder.join(MERGING), "").unwrap();
            fail_lookups_here(&[fault]);
            if by_save {
                let saved = record(&store, "B.md", None, "save\n", 9_500_000, &Policy { interval_ms: 60_000, ..fast() });
                fail_lookups_here(&[fault]);
                saved.unwrap();
            }
            let result = maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, max_entries: 1, ..fast() });
            fail_lookups_here(&[]);
            result.unwrap();
            let all = files_under(&hist.path);
            let case = format!("{fault} {by_save}");
            let in_slot = fs::read_to_string(folder.join("pending.snap")).ok().as_deref() == Some("fresh\n");
            assert_eq!(usize::from(in_slot) + kept_holding(&folder, "fresh\n").len(), 1, "{case}: {all:?}");
            assert!(snapshots_holding(&folder, "fresh\n").is_empty(), "{case}: {all:?}");
            maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
            let all = files_under(&hist.path);
            assert_eq!(kept_holding(&folder, "fresh\n").len(), 1, "{case}: {all:?}");
            assert!(!folder.join(MERGING).exists() && !folder.join("pending.snap").exists(), "{case}: {all:?}");
        }
    }

    /// S1208 SF review r39, r40 (Linux): the state a pass leaves when it stops just after moving the
    /// newest snapshot up (1100 "other", 1400 "old", "old" still pending from 1400, clock 1300). The
    /// next pass at 1550 with room for two entries finds 1400 and clears the slot. When 1400 cannot
    /// be looked up then (throughout, or just once), or its first read fails (review r40: the very
    /// scan that tells whether the newest snapshot holds the text), it keeps the body whole rather
    /// than listing a second copy or setting the clock: 1100 stays, the clock stays at 1300, and
    /// the save at 1850 (550 on) is a snapshot at once. Review r41: when the pending body itself
    /// cannot be looked up or read, its body is left out of that pass's budget, and the next pass
    /// settles it the same way; review r42: likewise when the note's folder cannot be looked up.
    #[cfg(not(windows))]
    #[test]
    fn a_moved_snapshot_that_cannot_be_looked_up_is_never_copied_on_linux() {
        for fault in ["none", "lookup", "lookup-once", "read-once", "slot-lookup-once", "slot-read-once", "folder-lookup-once"] {
            let vault = tmp_dir("fr-movedfault-v");
            let hist = tmp_dir("fr-movedfault-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            old_pending(&folder, "1100.snap");
            fs::write(folder.join("clock"), "1300").unwrap();
            fs::write(folder.join("1400.snap"), "old\n").unwrap();
            match fault {
                "lookup" => fail_lookups_here(&["1400.snap"]),
                "lookup-once" => fail_once_here(&[("1400.snap", false)]),
                "read-once" => fail_once_here(&[("1400.snap", true)]),
                "slot-lookup-once" => fail_once_here(&[("pending.snap", false)]),
                "slot-read-once" => fail_once_here(&[("pending.snap", true)]),
                "folder-lookup-once" => fail_once_here(&[("A.md", false)]),
                _ => {}
            }
            let policy = Policy { interval_ms: 500, ..fast() };
            let tight = Policy { max_entries: 2, ..policy.clone() };
            let result = maintain(&store, 1550, &tight);
            fail_lookups_here(&[]);
            fail_once_here(&[]);
            result.unwrap();
            // Review r41, r42: a pass whose promotion of the note did not finish, or that could not
            // tell the note's folder is one, leaves its pending body out of the budget; the next
            // pass, with the fault gone, settles it.
            if fault.starts_with("slot") || fault.starts_with("folder") {
                let all = files_under(&hist.path);
                assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "old\n", "{fault}: {all:?}");
                assert_eq!(snapshots_holding(&folder, "other\n"), vec![1100], "{fault}: {all:?}");
                maintain(&store, 1550, &tight).unwrap();
            }
            let all = files_under(&hist.path);
            assert!(!folder.join("pending.snap").exists(), "{fault}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "old\n"), vec![1400], "{fault}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "other\n"), vec![1100], "{fault}: {all:?}");
            let kept = usize::from(matches!(fault, "lookup" | "lookup-once" | "read-once"));
            assert_eq!(kept_holding(&folder, "old\n").len(), kept, "{fault}: {all:?}");
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1300", "{fault}");
            record(&store, "A.md", None, "B\n", 1850, &policy).unwrap();
            record(&store, "A.md", None, "C\n", 1860, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "B\n"), vec![1850], "{fault}: {:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "C\n", "{fault}");
        }
    }

    /// S1208 SF review r43 (Linux): the state a pass leaves when it could not promote "old"
    /// (pending from 1400) beside a snapshot of the same text (1400, from its capture on, or 1300,
    /// the newest), with 1100 "other" and the clock at 1300. A call between that pass and the next
    /// enabled one never evicts 1100 for the duplicate: maintenance with recording off (which
    /// promotes nothing), or a restore's preserve of A.md (whose text 1400 already holds) or of
    /// B.md, each with room for the distinct entries only. The next enabled pass then lists "old"
    /// once. A distinct pending body ("dis", the same size as "old") is still charged: with
    /// recording off, 1100 goes for it.
    #[cfg(not(windows))]
    #[test]
    fn a_pending_body_a_snapshot_holds_is_never_charged_twice_on_linux() {
        for (case, snap, body) in [
            ("off", "1400.snap", "old\n"),
            ("preserve-a", "1400.snap", "old\n"),
            ("preserve-b", "1400.snap", "old\n"),
            ("off", "1300.snap", "old\n"),
            ("off", "1400.snap", "dis\n"),
        ] {
            let vault = tmp_dir("fr-dupe-v");
            let hist = tmp_dir("fr-dupe-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            old_pending(&folder, "1100.snap");
            fs::write(folder.join("pending.snap"), body).unwrap();
            fs::write(folder.join("clock"), "1300").unwrap();
            fs::write(folder.join(snap), "old\n").unwrap();
            let cap = if case == "preserve-b" { 3 } else { 2 };
            let policy = Policy { interval_ms: 500, max_entries: cap, ..fast() };
            match case {
                "off" => maintain(&store, 1551, &Policy { enabled: false, ..policy.clone() }).unwrap(),
                "preserve-a" => preserve(&store, "A.md", "old\n", 1551, &policy).unwrap(),
                _ => preserve(&store, "B.md", "b\n", 1551, &policy).unwrap(),
            }
            let label = format!("{case} {snap} {body:?}");
            let all = files_under(&hist.path);
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), body, "{label}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "old\n").len(), 1, "{label}: {all:?}");
            if body != "old\n" {
                assert!(snapshots_holding(&folder, "other\n").is_empty(), "{label}: {all:?}");
                continue;
            }
            assert_eq!(snapshots_holding(&folder, "other\n"), vec![1100], "{label}: {all:?}");
            maintain(&store, 1560, &policy).unwrap();
            let all = files_under(&hist.path);
            assert!(!folder.join("pending.snap").exists(), "{label}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "old\n"), vec![1400], "{label}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "other\n"), vec![1100], "{label}: {all:?}");
        }
    }

    /// S1208 SF review r44, r45 (Linux): an older pending body with only a due time (1900, interval
    /// 500, so promotion infers its capture as 1400) holding "old", beside 1100 "other", 1400 "old"
    /// and 1500 "new" (the newest), with room for three entries. 1400 stands for it, though it is
    /// not the newest and comes before the due time: maintenance with recording off at 1950, or a
    /// preserve of A.md with "new", never evicts 1100 for it; nor does such maintenance when the
    /// accounting's read of the due time fails (review r45: the body is then left apart). The next
    /// enabled pass at 1960 leaves the three snapshots and no pending body. In the controls, the
    /// only "old" (1300) comes before the inferred capture and is not the newest, so the body,
    /// "old" or a distinct "dis", is charged; with no capture record it sorts first (review r45,
    /// as on the round base), so it, not 1100, goes.
    #[cfg(not(windows))]
    #[test]
    fn a_due_only_pending_body_a_snapshot_holds_is_never_charged_twice_on_linux() {
        for (case, snap, body) in [
            ("off", "1400.snap", "old\n"),
            ("preserve", "1400.snap", "old\n"),
            ("read-fault", "1400.snap", "old\n"),
            ("off", "1300.snap", "old\n"),
            ("off", "1300.snap", "dis\n"),
        ] {
            let vault = tmp_dir("fr-dueonly-v");
            let hist = tmp_dir("fr-dueonly-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("1100.snap"), "other\n").unwrap();
            fs::write(folder.join(snap), "old\n").unwrap();
            fs::write(folder.join("1500.snap"), "new\n").unwrap();
            fs::write(folder.join("clock"), "1500").unwrap();
            fs::write(folder.join("pending.snap"), body).unwrap();
            fs::write(folder.join("pending.due"), "1900").unwrap();
            let policy = Policy { interval_ms: 500, max_entries: 3, ..fast() };
            let off = Policy { enabled: false, ..policy.clone() };
            match case {
                "off" => maintain(&store, 1950, &off).unwrap(),
                "preserve" => preserve(&store, "A.md", "new\n", 1950, &policy).unwrap(),
                _ => {
                    crate::fsutil::on_step("pending-accounted", Some(Box::new(|_| fail_once_here(&[("pending.due", true)]))));
                    let result = maintain(&store, 1950, &off);
                    crate::fsutil::on_step("pending-accounted", None);
                    let unused = ONCE_FAULTS.with(|once| once.borrow().len());
                    fail_once_here(&[]);
                    result.unwrap();
                    assert_eq!(unused, 0, "the accounting's read of the due time never failed");
                }
            }
            let label = format!("{case} {snap} {body:?}");
            let all = files_under(&hist.path);
            if snap == "1300.snap" {
                assert!(!folder.join("pending.snap").exists(), "{label}: {all:?}");
                assert_eq!(snap_ids_in(&folder), vec![1100, 1300, 1500], "{label}: {all:?}");
                continue;
            }
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "old\n", "{label}: {all:?}");
            assert_eq!(snap_ids_in(&folder), vec![1100, 1400, 1500], "{label}: {all:?}");
            maintain(&store, 1960, &policy).unwrap();
            let all = files_under(&hist.path);
            assert!(!folder.join("pending.snap").exists(), "{label}: {all:?}");
            assert_eq!(snap_ids_in(&folder), vec![1100, 1400, 1500], "{label}: {all:?}");
        }
    }

    /// S1208 SF review r42 (Linux): a body nothing dates ("undated", no times) that can never be
    /// kept, as on a filesystem without no-replace moves, holds back every save, each a snapshot of
    /// its own, and fails every promotion; the note's snapshots still count against the budget. With
    /// room for two entries, each pass leaves the two newest saves, and the body stays whole.
    #[cfg(not(windows))]
    #[test]
    fn a_body_that_cannot_be_kept_never_frees_its_snapshots_from_the_budget_on_linux() {
        let vault = tmp_dir("fr-keepfault-v");
        let hist = tmp_dir("fr-keepfault-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("pending.snap"), "undated\n").unwrap();
        let policy = Policy { interval_ms: 500, ..fast() };
        refuse_noreplace_here(true);
        let mut saved = Vec::new();
        for (n, at) in [1000u64, 2000, 3000, 4000].into_iter().enumerate() {
            record(&store, "A.md", None, &format!("s{n}\n"), at, &policy).unwrap();
            maintain(&store, at + 10, &Policy { max_entries: 2, ..policy.clone() }).unwrap();
            saved.push(at);
            let all = files_under(&hist.path);
            let want = saved[saved.len().saturating_sub(2)..].to_vec();
            assert_eq!(snap_ids_in(&folder), want, "{at}: {all:?}");
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "undated\n", "{at}: {all:?}");
        }
        refuse_noreplace_here(false);
    }

    /// S1208 SF review r41 (Linux): a save whose recovery of a marked slot fails holds the slot back
    /// even when the marker is gone by the time it looks again (another program removed it): the
    /// fresh body beside 1000 stays in the slot with its times, and the save (at 9500000, with no
    /// clock or a recent one) is a snapshot of its own.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_recovery_holds_the_slot_back_for_the_save_on_linux() {
        for clock in [None, Some("9499000")] {
            let vault = tmp_dir("fr-mlatch-v");
            let hist = tmp_dir("fr-mlatch-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("B.md");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("pending.snap"), "fresh\n").unwrap();
            fs::write(folder.join("pending.at"), "1000").unwrap();
            fs::write(folder.join("pending.due"), "1000").unwrap();
            fs::write(folder.join(MERGING), "").unwrap();
            if let Some(clock) = clock {
                fs::write(folder.join("clock"), clock).unwrap();
            }
            fail_once_here(&[("pending.snap", false)]);
            let marker = folder.join(MERGING);
            crate::fsutil::on_step("save-recovered", Some(Box::new(move |_| fs::remove_file(&marker).unwrap())));
            let saved = record(&store, "B.md", None, "save\n", 9_500_000, &Policy { interval_ms: 60_000, ..fast() });
            crate::fsutil::on_step("save-recovered", None);
            fail_once_here(&[]);
            saved.unwrap();
            let all = files_under(&hist.path);
            assert!(!folder.join(MERGING).exists(), "{clock:?}: {all:?}");
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "fresh\n", "{clock:?}: {all:?}");
            assert_eq!(fs::read_to_string(folder.join("pending.at")).unwrap(), "1000", "{clock:?}");
            assert_eq!(fs::read_to_string(folder.join("pending.due")).unwrap(), "1000", "{clock:?}");
            assert_eq!(snapshots_holding(&folder, "save\n"), vec![9_500_000], "{clock:?}: {all:?}");
        }
    }

    /// S1208 SF review r41 (Linux): a save inside the interval over a dated pending body ("old",
    /// captured 1400, due 1500) whose slot cannot be looked up is a snapshot of its own (1450): the
    /// new times never go in first beside the old text, which keeps its own times.
    #[cfg(not(windows))]
    #[test]
    fn a_save_never_takes_an_unknown_slot_for_an_empty_one_on_linux() {
        let vault = tmp_dir("fr-unknownslot-v");
        let hist = tmp_dir("fr-unknownslot-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        old_pending(&folder, "1100.snap");
        fail_once_here(&[("pending.snap", false)]);
        let saved = record(&store, "A.md", None, "new\n", 1450, &Policy { interval_ms: 500, ..fast() });
        fail_once_here(&[]);
        saved.unwrap();
        let all = files_under(&hist.path);
        old_pair_kept(&folder);
        assert_eq!(snapshots_holding(&folder, "new\n"), vec![1450], "{all:?}");
    }

    /// S1208 SF review r40 (Linux): a save never clears or replaces a slot whose merge marker is
    /// still there, or whose body cannot be looked up. The state a merge stopped after both its
    /// times leaves (a fresh body beside 1000, and the marker) meets a save of "save" at 9500000:
    /// with the body's lookup failing through recovery and the save, with no clock or a recent one,
    /// or with only the marker's lookup failing and a recent clock. The save is a snapshot of its
    /// own, and the slot keeps the fresh body, with no new pending text beneath the marker. Once
    /// the fault clears, maintenance keeps the fresh body whole and the save stays listed.
    #[cfg(not(windows))]
    #[test]
    fn a_save_never_clears_or_replaces_an_unsettled_slot_on_linux() {
        for (fault, clock) in [("pending.snap", None), ("pending.snap", Some("9499000")), (MERGING, Some("9499000"))] {
            let vault = tmp_dir("fr-msave-v");
            let hist = tmp_dir("fr-msave-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("B.md");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("pending.snap"), "fresh\n").unwrap();
            fs::write(folder.join("pending.at"), "1000").unwrap();
            fs::write(folder.join("pending.due"), "1000").unwrap();
            fs::write(folder.join(MERGING), "").unwrap();
            if let Some(clock) = clock {
                fs::write(folder.join("clock"), clock).unwrap();
            }
            fail_lookups_here(&[fault]);
            let saved = record(&store, "B.md", None, "save\n", 9_500_000, &Policy { interval_ms: 60_000, ..fast() });
            fail_lookups_here(&[]);
            saved.unwrap();
            let case = format!("{fault} {clock:?}");
            let all = files_under(&hist.path);
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "fresh\n", "{case}: {all:?}");
            assert!(folder.join(MERGING).exists(), "{case}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "save\n"), vec![9_500_000], "{case}: {all:?}");
            maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
            let all = files_under(&hist.path);
            assert_eq!(kept_holding(&folder, "fresh\n").len(), 1, "{case}: {all:?}");
            assert!(!folder.join(MERGING).exists() && !folder.join("pending.snap").exists(), "{case}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "save\n"), vec![9_500_000], "{case}: {all:?}");
        }
    }

    /// S1208 SF review r38 (Linux): when the incoming body cannot go in (the filesystem refuses
    /// no-replace renames from there on) after a writer put a fresh body in the slot, and keeping
    /// that body whole fails too, the slot stays marked: a later pass keeps it whole, never dates it
    /// by the merge's times, once the fault clears.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_keep_after_a_merge_leaves_the_slot_marked_on_linux() {
        let vault = tmp_dir("fr-mkeep-v");
        let hist = tmp_dir("fr-mkeep-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let at = hist.path.join("notes").join("B.md");
        let writer: Box<dyn FnMut(&Path)> = Box::new(move |_| {
            put_new(&at.join("pending.snap"), "fresh\n");
            refuse_noreplace_here(true);
        });
        let (src, dst, result) = merge_with(&hist.path, &store, "1000", vec![("slot-times-copied", writer)]);
        let all = files_under(&hist.path);
        assert!(result.is_some_and(|result| result.is_err()), "{all:?}");
        assert!(dst.join(MERGING).exists(), "{all:?}");
        assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "fresh\n", "{all:?}");
        maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
        let all = files_under(&hist.path);
        assert_eq!(kept_in(&[&src, &dst], "fresh\n"), 1, "{all:?}");
        assert_eq!(kept_in(&[&src, &dst], "incoming\n"), 1, "{all:?}");
        assert!(!dst.join(MERGING).exists() && !dst.join("pending.snap").exists(), "{all:?}");
    }

    /// S1208 SF review r38, r39 (Linux): a time record another program puts in the slot while the
    /// incoming body (captured and due 9000000) is installed, with no body of its own, never dates
    /// that body. Put there once the incoming due time is in, the capture cannot go in; put over
    /// the incoming capture before the body moves, by a rename or rewritten in place (review r39:
    /// same file, other bytes), or the due time rewritten in place, the body moves but is not tied
    /// to it. Either way the incoming text is kept whole, and maintenance at 10000000 with a
    /// retention of 5000000 leaves it.
    #[cfg(not(windows))]
    #[test]
    fn a_time_record_arriving_during_a_merge_never_dates_the_incoming_body_on_linux() {
        for (step, record, in_place) in [
            ("slot-time-placed", "pending.at", false),
            ("slot-times-copied", "pending.at", false),
            ("slot-times-copied", "pending.at", true),
            ("slot-times-copied", "pending.due", true),
        ] {
            let vault = tmp_dir("fr-mrec-v");
            let hist = tmp_dir("fr-mrec-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let at = hist.path.join("notes").join("B.md").join(record);
            let restore: Box<dyn FnMut(&Path)> = Box::new(move |_| {
                if in_place {
                    let file = fs::OpenOptions::new().write(true).truncate(true).open(&at).unwrap();
                    (&file).write_all(b"1000").unwrap();
                } else {
                    put_new(&at, "1000");
                }
            });
            let (src, dst, result) = merge_with(&hist.path, &store, "9000000", vec![(step, restore)]);
            let all = files_under(&hist.path);
            let step = format!("{step} {record} {in_place}");
            assert!(result.is_some_and(|result| result.is_err()), "{step}: {all:?}");
            assert!(!dst.join("pending.snap").exists() && !dst.join(MERGING).exists(), "{step}: {all:?}");
            assert_eq!(kept_in(&[&src, &dst], "incoming\n"), 1, "{step}: {all:?}");
            maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
            assert_eq!(kept_in(&[&src, &dst], "incoming\n"), 1, "{step}: {:?}", files_under(&hist.path));
        }
    }

    /// S1208 SF review r37 (Linux): the destination's own pending body, displaced by an incoming one,
    /// whose text the newest snapshot (1200) already holds is listed from its capture (1400) by
    /// moving that snapshot up, never by a second copy: with room for three entries (the incoming
    /// body pending, 1100 and 1400), the other text (1100) stays, as on main, where that body was
    /// not written again. Review r38, r39: when 1400 cannot be read, or even looked up, just after
    /// the move, the displaced body is kept whole, never listed a second time at 1401.
    #[cfg(not(windows))]
    #[test]
    fn a_displaced_body_held_by_the_newest_snapshot_takes_one_place_on_linux() {
        for unreadable in ["none", "chmod", "lookup"] {
            let vault = tmp_dir("fr-displaced-v");
            let hist = tmp_dir("fr-displaced-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let (src, dst) = (hist.path.join("notes").join("S.md"), hist.path.join("notes").join("A.md"));
            old_pending(&dst, "1100.snap");
            fs::write(dst.join("1200.snap"), "old\n").unwrap();
            fs::create_dir_all(&src).unwrap();
            fs::write(src.join("clock"), "1000").unwrap();
            fs::write(src.join("pending.snap"), "P\n").unwrap();
            fs::write(src.join("pending.at"), "1450").unwrap();
            fs::write(src.join("pending.due"), "1950").unwrap();
            with_moved_unreadable(&dst, unreadable, || relocate(&store, "S.md", "A.md")).unwrap();
            let all = files_under(&hist.path);
            assert_eq!(snapshots_holding(&dst, "old\n"), vec![1400], "{unreadable}: {all:?}");
            assert_eq!(snapshots_holding(&dst, "other\n"), vec![1100], "{unreadable}: {all:?}");
            assert_eq!(kept_holding(&dst, "old\n").len(), 1, "{unreadable}: {all:?}");
            assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "P\n");
            assert_eq!(fs::read_to_string(dst.join("pending.at")).unwrap(), "1450");
            maintain(&store, 1460, &Policy { max_entries: 3, ..fast() }).unwrap();
            let all = files_under(&hist.path);
            assert_eq!(snapshots_holding(&dst, "other\n"), vec![1100], "{unreadable}: {all:?}");
            assert_eq!(snapshots_holding(&dst, "old\n"), vec![1400], "{unreadable}: {all:?}");
            assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "P\n");
        }
    }

    /// S1208 SF review r20, r35 (Linux): an incoming pending body is never judged by times it did
    /// not come with. The destination has times left without a body (a clear that stopped after
    /// removing it); when the body moves into the slot (review r35), its own times have already
    /// replaced the orphaned ones, and it is then published under its own capture, which the
    /// expired orphaned time never removes.
    #[cfg(not(windows))]
    #[test]
    fn an_incoming_pending_body_is_never_judged_by_orphaned_times_on_linux() {
        let vault = tmp_dir("fr-orphan-v");
        let hist = tmp_dir("fr-orphan-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "incoming\n").unwrap();
        fs::write(src.join("pending.at"), "9000000").unwrap();
        fs::write(src.join("pending.due"), "9500000").unwrap();
        fs::write(dst.join("pending.at"), "1000").unwrap();
        fs::write(dst.join("pending.due"), "1000").unwrap();
        fs::write(dst.join("500.snap"), "other\n").unwrap();
        let at = dst.clone();
        crate::fsutil::on_step(
            "slot-times-copied",
            Some(Box::new(move |_| {
                assert!(!at.join("pending.snap").exists(), "the body came before its times");
                assert_eq!(fs::read_to_string(at.join("pending.at")).unwrap(), "9000000");
                assert_eq!(fs::read_to_string(at.join("pending.due")).unwrap(), "9500000");
            })),
        );
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("slot-times-copied", None);
        result.unwrap();
        assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "incoming\n");
        assert_eq!(fs::read_to_string(dst.join("pending.at")).unwrap(), "9000000");
        assert_eq!(fs::read_to_string(dst.join("pending.due")).unwrap(), "9500000");
        maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&dst, "incoming\n"), vec![9_000_000], "{:?}", files_under(&hist.path));
        assert_eq!(read(&store, "B.md", 9_000_000).unwrap(), "incoming\n");
    }

    /// S1208 SF review r21, r22 (Linux): a capture record that is there but cannot be read never
    /// lets another record date the body. With a stale due time beside it (a recording stopped
    /// before its records were written), the fresh body is neither expired nor taken by the budget:
    /// promotion keeps it whole under a kept name.
    #[cfg(not(windows))]
    #[test]
    fn a_capture_time_that_cannot_be_read_never_expires_a_fresh_body_on_linux() {
        use std::os::unix::fs::PermissionsExt;
        let vault = tmp_dir("fr-noat-v");
        let hist = tmp_dir("fr-noat-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("pending.snap"), "fresh\n").unwrap();
        fs::write(folder.join("pending.at"), "9900000").unwrap();
        fs::write(folder.join("pending.due"), "1000").unwrap();
        fs::write(folder.join("9000000.snap"), "older\n").unwrap();
        fs::set_permissions(folder.join("pending.at"), fs::Permissions::from_mode(0o000)).unwrap();
        let result = maintain(&store, 10_000_000, &Policy { retention_ms: 5_000_000, max_total_bytes: 1, ..fast() });
        for entry in fs::read_dir(&folder).unwrap().flatten() {
            let _ = fs::set_permissions(entry.path(), fs::Permissions::from_mode(0o644));
        }
        result.unwrap();
        assert_eq!(kept_holding(&folder, "fresh\n").len(), 1, "{:?}", files_under(&hist.path));
        assert!(snapshots_holding(&folder, "fresh\n").is_empty(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r21, r22 (Linux): a source body replaced, with its times, after a merge read
    /// its capture and before the body moved is not published under the earlier body's capture:
    /// it is kept whole under a kept name (review r22), which expiry never takes.
    #[cfg(not(windows))]
    #[test]
    fn a_source_body_replaced_during_a_merge_is_never_given_the_old_capture_on_linux() {
        let vault = tmp_dir("fr-srcrep-v");
        let hist = tmp_dir("fr-srcrep-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "old\n").unwrap();
        fs::write(src.join("pending.at"), "1000").unwrap();
        fs::write(src.join("pending.due"), "1000").unwrap();
        fs::write(dst.join("500.snap"), "other\n").unwrap();
        let at = src.clone();
        crate::fsutil::on_step(
            "pending-dated",
            Some(Box::new(move |_| {
                put_new(&at.join("pending.snap"), "new\n");
                put_new(&at.join("pending.at"), "2000");
                put_new(&at.join("pending.due"), "2000");
            })),
        );
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("pending-dated", None);
        result.unwrap();
        assert!(snapshots_holding(&dst, "new\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&dst, "new\n").len(), 1, "{:?}", files_under(&hist.path));
        maintain(&store, now_ms() + 10_000, &Policy { retention_ms: 1000, ..fast() }).unwrap();
        assert_eq!(kept_holding(&dst, "new\n").len(), 1, "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r22 (Linux): the same source body and times rewritten in place (same files,
    /// new bytes) at that step, as a sync or restore may, are not tied either: the new text is kept
    /// whole, never published under the old capture, and expiry never takes it.
    #[cfg(not(windows))]
    #[test]
    fn a_source_body_refreshed_in_place_during_a_merge_is_kept_whole_on_linux() {
        let vault = tmp_dir("fr-srcinpl-v");
        let hist = tmp_dir("fr-srcinpl-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "old\n").unwrap();
        fs::write(src.join("pending.at"), "1000").unwrap();
        fs::write(src.join("pending.due"), "1000").unwrap();
        fs::write(dst.join("500.snap"), "other\n").unwrap();
        let at = src.clone();
        crate::fsutil::on_step(
            "pending-dated",
            Some(Box::new(move |_| {
                use std::os::unix::fs::MetadataExt;
                let inode = fs::metadata(at.join("pending.snap")).unwrap().ino();
                fs::write(at.join("pending.snap"), "new\n").unwrap();
                fs::write(at.join("pending.at"), "2000").unwrap();
                fs::write(at.join("pending.due"), "2000").unwrap();
                assert_eq!(fs::metadata(at.join("pending.snap")).unwrap().ino(), inode);
            })),
        );
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("pending-dated", None);
        result.unwrap();
        assert!(snapshots_holding(&dst, "new\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&dst, "new\n").len(), 1, "{:?}", files_under(&hist.path));
        maintain(&store, now_ms() + 10_000, &Policy { retention_ms: 1000, ..fast() }).unwrap();
        assert_eq!(kept_holding(&dst, "new\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&dst, "other\n"), Vec::<u64>::new(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r21, r36 (Linux): an incoming pending body whose text only an older snapshot
    /// holds is still listed under its own capture, so expiry of that older copy leaves the text
    /// listed. It is published at its due time (review r36), as on main.
    #[cfg(not(windows))]
    #[test]
    fn a_fresh_capture_matching_only_an_older_snapshot_stays_listed_on_linux() {
        let vault = tmp_dir("fr-oldsame-v");
        let hist = tmp_dir("fr-oldsame-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "same\n").unwrap();
        fs::write(src.join("pending.at"), "9000000").unwrap();
        fs::write(src.join("pending.due"), "9500000").unwrap();
        fs::write(dst.join("1000.snap"), "same\n").unwrap();
        fs::write(dst.join("pending.snap"), "same\n").unwrap();
        fs::write(dst.join("pending.at"), "2000").unwrap();
        fs::write(dst.join("pending.due"), "2000").unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        maintain(&store, 9_600_000, &Policy { retention_ms: 5_000_000, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&dst, "same\n"), vec![9_000_000], "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r21, r36 (Linux): two identical pending bodies take one place in the budget:
    /// the incoming one keeps the slot with its times (as on main), published at its due time, and
    /// the destination's is kept whole apart, so distinct history is not pushed out by a second copy.
    #[cfg(not(windows))]
    #[test]
    fn identical_pending_bodies_take_one_place_in_the_budget_on_linux() {
        let vault = tmp_dir("fr-twin-v");
        let hist = tmp_dir("fr-twin-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(dst.join("100.snap"), "a\n").unwrap();
        fs::write(dst.join("400.snap"), "b\n").unwrap();
        fs::write(dst.join("pending.snap"), "x\n").unwrap();
        fs::write(dst.join("pending.at"), "300").unwrap();
        fs::write(dst.join("pending.due"), "300").unwrap();
        fs::write(src.join("pending.snap"), "x\n").unwrap();
        fs::write(src.join("pending.at"), "500").unwrap();
        fs::write(src.join("pending.due"), "99000").unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        maintain(&store, 100_000, &Policy { max_entries: 3, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&dst, "a\n"), vec![100], "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&dst, "b\n"), vec![400], "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&dst, "x\n"), vec![500], "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&dst, "x\n").len(), 1, "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r21 (Linux): a pending body nothing dates, with recording off (so nothing
    /// publishes it), is kept apart from the budget: a tight cap never removes it.
    #[cfg(not(windows))]
    #[test]
    fn an_undated_pending_body_is_never_evicted_on_linux() {
        let vault = tmp_dir("fr-undated-v");
        let hist = tmp_dir("fr-undated-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("pending.snap"), "undated\n").unwrap();
        maintain(&store, 3000, &Policy { enabled: false, max_total_bytes: 1, ..fast() }).unwrap();
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "undated\n");
    }

    /// S1208 SF review r20, r22 (Linux): a pending body with no times beside it (none came with it)
    /// is never first in line for the budget, and never pushes dated history out: maintenance keeps
    /// it whole under a kept name, apart from the budget, and both dated snapshots stay.
    #[cfg(not(windows))]
    #[test]
    fn a_pending_body_without_times_is_kept_whole_not_pruned_on_linux() {
        let vault = tmp_dir("fr-unpaired-v");
        let hist = tmp_dir("fr-unpaired-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        preserve(&store, "A.md", "two\n", 2000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        fs::write(folder.join("pending.snap"), "unpaired\n").unwrap();
        maintain(&store, 3000, &Policy { max_entries: 2, ..fast() }).unwrap();
        assert_eq!(kept_holding(&folder, "unpaired\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "two\n"), vec![2000], "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "one\n"), vec![1000], "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r22 (Linux): a capture record that holds no number, left beside a due time
    /// already reached, never lets the next save destroy the body. Maintenance keeps it whole, and a
    /// save after that, and a save with no maintenance before it, both leave it.
    #[cfg(not(windows))]
    #[test]
    fn a_malformed_capture_record_never_lets_the_next_save_take_the_body_on_linux() {
        let vault = tmp_dir("fr-badat-v");
        let hist = tmp_dir("fr-badat-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let put = |rel: &str| {
            let folder = hist.path.join("notes").join(rel);
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("pending.snap"), "unique\n").unwrap();
            fs::write(folder.join("pending.at"), "not a time").unwrap();
            fs::write(folder.join("pending.due"), "1000").unwrap();
        };
        put("A.md");
        maintain(&store, 5000, &fast()).unwrap();
        put("B.md");
        record(&store, "A.md", None, "next\n", 6000, &fast()).unwrap();
        record(&store, "B.md", None, "next\n", 6000, &fast()).unwrap();
        maintain(&store, 7000, &fast()).unwrap();
        for rel in ["A.md", "B.md"] {
            let folder = hist.path.join("notes").join(rel);
            assert_eq!(kept_holding(&folder, "unique\n").len(), 1, "{rel} {:?}", files_under(&hist.path));
            assert_eq!(snapshots_holding(&folder, "next\n"), vec![6000], "{rel} {:?}", files_under(&hist.path));
        }
    }

    /// S1208 SF review r22 (Linux): with recording on, an undated body identical to the newest
    /// snapshot is not cleared as a copy of it: it is kept whole, so the text outlives that
    /// snapshot's expiry.
    #[cfg(not(windows))]
    #[test]
    fn an_undated_body_matching_the_newest_snapshot_outlives_it_on_linux() {
        let vault = tmp_dir("fr-undsame-v");
        let hist = tmp_dir("fr-undsame-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "same\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        fs::write(folder.join("pending.snap"), "same\n").unwrap();
        maintain(&store, 2000, &Policy { retention_ms: 5000, ..fast() }).unwrap();
        maintain(&store, 10_000, &Policy { retention_ms: 5000, ..fast() }).unwrap();
        assert!(snapshots_holding(&folder, "same\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&folder, "same\n").len(), 1, "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r22 (Linux): an undated incoming pending body never evicts dated history: the
    /// merge keeps it whole under a kept name, and a one-entry budget leaves the dated snapshot.
    #[cfg(not(windows))]
    #[test]
    fn an_undated_incoming_body_never_evicts_dated_history_on_linux() {
        let vault = tmp_dir("fr-undin-v");
        let hist = tmp_dir("fr-undin-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "undated\n").unwrap();
        fs::write(dst.join("5000.snap"), "dated\n").unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        maintain(&store, 6000, &Policy { max_entries: 1, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&dst, "dated\n"), vec![5000], "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&dst, "undated\n").len(), 1, "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r22, r23 (Linux): a claim that a stopped merge left is never put back beside
    /// records it may not belong to. Here its records are stale (a restore refreshed the body and
    /// left them) and past retention: maintenance keeps the body whole, and expiry never takes it.
    /// Beside a newer body in the slot it is kept whole too, and the newer body is published. A
    /// merge carries one left in the old folder as a kept file.
    #[cfg(not(windows))]
    #[test]
    fn a_claim_left_by_a_stopped_merge_is_kept_whole_on_linux() {
        let vault = tmp_dir("fr-claim-v");
        let hist = tmp_dir("fr-claim-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let notes = hist.path.join("notes");
        let (lone, beside, src, dst) = (notes.join("A.md"), notes.join("B.md"), notes.join("C.md"), notes.join("D.md"));
        for folder in [&lone, &beside, &src, &dst] {
            fs::create_dir_all(folder).unwrap();
        }
        fs::write(lone.join(CLAIM), "fresh\n").unwrap();
        fs::write(lone.join("pending.at"), "1000").unwrap();
        fs::write(lone.join("pending.due"), "1000").unwrap();
        fs::write(beside.join(CLAIM), "earlier\n").unwrap();
        fs::write(beside.join("pending.snap"), "later\n").unwrap();
        fs::write(beside.join("pending.at"), "95000").unwrap();
        fs::write(beside.join("pending.due"), "95000").unwrap();
        fs::write(src.join(CLAIM), "moving\n").unwrap();
        fs::write(src.join("pending.at"), "1000").unwrap();
        fs::write(src.join("pending.due"), "1000").unwrap();
        relocate(&store, "C.md", "D.md").unwrap();
        assert!(snapshots_holding(&dst, "moving\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&dst, "moving\n").len(), 1, "{:?}", files_under(&hist.path));
        maintain(&store, 100_000, &Policy { retention_ms: 10_000, ..fast() }).unwrap();
        assert!(snapshots_holding(&lone, "fresh\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&lone, "fresh\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&beside, "later\n"), vec![95000], "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&beside, "earlier\n").len(), 1, "{:?}", files_under(&hist.path));
        assert!(files_under(&hist.path).iter().all(|name| !name.ends_with(CLAIM)), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r23, r36 (Linux): a source body refreshed in place while its stale records
    /// stay is rejected, and the rejection lasts: the body is kept whole at once, so nothing a later
    /// pass could date by those records is left, and expiry never takes it. With no tied incoming
    /// body, the destination's slot is left as it is (review r36), as main leaves it.
    #[cfg(not(windows))]
    #[test]
    fn a_rejected_claim_stays_rejected_when_a_merge_move_fails_on_linux() {
        let vault = tmp_dir("fr-rejfail-v");
        let hist = tmp_dir("fr-rejfail-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "old\n").unwrap();
        fs::write(src.join("pending.at"), "1000").unwrap();
        fs::write(src.join("pending.due"), "1000").unwrap();
        fs::write(dst.join("pending.snap"), "theirs\n").unwrap();
        fs::write(dst.join("pending.at"), "2000").unwrap();
        fs::write(dst.join("pending.due"), "2000").unwrap();
        let at = src.clone();
        // The first claim is the source's, refreshed in place.
        crate::fsutil::on_step(
            "pending-dated",
            Some(Box::new(move |_| fs::write(at.join("pending.snap"), "fresh\n").unwrap())),
        );
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("pending-dated", None);
        let kept = |text: &str| {
            let count = |folder: &Path| if folder.exists() { kept_holding(folder, text).len() } else { 0 };
            count(&src) + count(&dst)
        };
        assert_eq!(kept("fresh\n"), 1, "{result:?} {:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(dst.join("pending.snap")).unwrap(), "theirs\n");
        assert_eq!(fs::read_to_string(dst.join("pending.at")).unwrap(), "2000");
        assert_eq!(fs::read_to_string(dst.join("pending.due")).unwrap(), "2000");
        maintain(&store, 100_000, &Policy { retention_ms: 10_000, ..fast() }).unwrap();
        assert_eq!(kept("fresh\n"), 1, "{:?}", files_under(&hist.path));
        assert!(snapshots_holding(&dst, "fresh\n").is_empty() && (!src.exists() || snapshots_holding(&src, "fresh\n").is_empty()));
        assert!(files_under(&hist.path).iter().all(|name| !name.ends_with(CLAIM)), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r24 (Linux): a tied source claim whose move into the destination fails (the
    /// destination refuses it; the source folder still allows a local rename) is kept whole, never
    /// put back beside records that were rewritten in place after the check. Here they now say it
    /// is long past retention; maintenance past that leaves the text.
    #[cfg(not(windows))]
    #[test]
    fn a_claim_whose_move_fails_is_never_put_back_beside_its_records_on_linux() {
        use std::os::unix::fs::PermissionsExt;
        let vault = tmp_dir("fr-failback-v");
        let hist = tmp_dir("fr-failback-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "unique\n").unwrap();
        fs::write(src.join("pending.at"), "50000").unwrap();
        fs::write(src.join("pending.due"), "50000").unwrap();
        let (at, to) = (src.clone(), dst.clone());
        crate::fsutil::on_step(
            "merge-claimed",
            Some(Box::new(move |_| {
                fs::write(at.join("pending.at"), "1").unwrap();
                fs::write(at.join("pending.due"), "1").unwrap();
                fs::set_permissions(&to, fs::Permissions::from_mode(0o555)).unwrap();
            })),
        );
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("merge-claimed", None);
        fs::set_permissions(&dst, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(result.is_err(), "{:?}", files_under(&hist.path));
        assert!(!src.join("pending.snap").exists(), "{:?}", files_under(&hist.path));
        let after_merge = files_under(&hist.path);
        maintain(&store, 100_000, &Policy { retention_ms: 60_000, ..fast() }).unwrap();
        let kept = |folder: &Path| if folder.exists() { kept_holding(folder, "unique\n").len() } else { 0 };
        assert_eq!(kept(&src) + kept(&dst), 1, "{after_merge:?} {:?}", files_under(&hist.path));
        assert!(files_under(&hist.path).iter().all(|name| !name.ends_with(CLAIM)), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r36 (Linux): the successful variant of the r24 case. The source's records,
    /// tied to its body when it was claimed, are rewritten in place (to 1) before the body takes the
    /// destination's slot; the slot gets the times that were tied (50000), never the rewritten ones,
    /// so maintenance at 100000 with a retention of 60000 lists the text at its own capture. A due
    /// record that is there but cannot be read is never taken for a missing one: the body is not
    /// tied, so it is kept whole and nothing is put in the slot.
    #[cfg(not(windows))]
    #[test]
    fn a_merged_body_is_dated_by_the_times_tied_to_it_on_linux() {
        use std::os::unix::fs::PermissionsExt;
        let vault = tmp_dir("fr-tiedtimes-v");
        let hist = tmp_dir("fr-tiedtimes-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "unique\n").unwrap();
        fs::write(src.join("pending.at"), "50000").unwrap();
        fs::write(src.join("pending.due"), "50000").unwrap();
        let at = src.clone();
        crate::fsutil::on_step(
            "merge-claimed",
            Some(Box::new(move |_| {
                fs::write(at.join("pending.at"), "1").unwrap();
                fs::write(at.join("pending.due"), "1").unwrap();
            })),
        );
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("merge-claimed", None);
        result.unwrap();
        assert_eq!(fs::read_to_string(dst.join("pending.at")).unwrap(), "50000", "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(dst.join("pending.due")).unwrap(), "50000");
        maintain(&store, 100_000, &Policy { retention_ms: 60_000, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&dst, "unique\n"), vec![50_000], "{:?}", files_under(&hist.path));

        let (src, dst) = (hist.path.join("notes").join("C.md"), hist.path.join("notes").join("D.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "locked\n").unwrap();
        fs::write(src.join("pending.at"), "50000").unwrap();
        fs::write(src.join("pending.due"), "50000").unwrap();
        fs::set_permissions(src.join("pending.due"), fs::Permissions::from_mode(0o000)).unwrap();
        let result = relocate(&store, "C.md", "D.md");
        for folder in [&src, &dst] {
            for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
                let _ = fs::set_permissions(entry.path(), fs::Permissions::from_mode(0o644));
            }
        }
        let _ = result;
        let kept = |folder: &Path| if folder.exists() { kept_holding(folder, "locked\n").len() } else { 0 };
        assert_eq!(kept(&src) + kept(&dst), 1, "{:?}", files_under(&hist.path));
        assert!(!dst.join("pending.snap").exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r25 (Linux): a merge whose destination moves fail leaves the destination's
    /// old pending times behind; maintenance keeps its claim whole, and a snapshot there survives.
    /// Review r32, r33: a save into an empty slot puts its own times in place before its body, so
    /// old times never date its text: one stopped after its times (here its body cannot be put in
    /// place) leaves no new text in the slot.
    #[cfg(not(windows))]
    #[test]
    fn old_pending_times_never_date_a_later_save_cut_off_before_its_body_on_linux() {
        use std::os::unix::fs::PermissionsExt;
        let vault = tmp_dir("fr-oldtimes-v");
        let hist = tmp_dir("fr-oldtimes-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("pending.snap"), "mine\n").unwrap();
        fs::write(src.join("pending.at"), "1500").unwrap();
        fs::write(src.join("pending.due"), "1500").unwrap();
        fs::write(dst.join("900.snap"), "snap\n").unwrap();
        fs::write(dst.join("pending.snap"), "theirs\n").unwrap();
        fs::write(dst.join("pending.at"), "1000").unwrap();
        fs::write(dst.join("pending.due"), "1000").unwrap();
        let lock = |folder: &Path, mode: u32| fs::set_permissions(folder, fs::Permissions::from_mode(mode)).unwrap();
        let to = dst.clone();
        crate::fsutil::on_step("merge-claimed", Some(Box::new(move |_| lock(&to, 0o555))));
        let merged = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("merge-claimed", None);
        lock(&dst, 0o755);
        assert!(merged.is_err(), "{:?}", files_under(&hist.path));
        maintain(&store, 2000, &fast()).unwrap();
        assert_eq!(kept_holding(&dst, "theirs\n").len(), 1, "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&dst, "snap\n"), vec![900], "{:?}", files_under(&hist.path));
        fs::write(dst.join("clock"), "2500").unwrap();
        let to = dst.clone();
        crate::fsutil::on_step("at-placed", Some(Box::new(move |_| lock(&to, 0o555))));
        let saved = record(&store, "B.md", None, "new\n", 3000, &Policy { interval_ms: 1_000_000, ..fast() });
        crate::fsutil::on_step("at-placed", None);
        lock(&dst, 0o755);
        assert!(saved.is_err(), "{:?}", files_under(&hist.path));
        assert!(!dst.join("pending.snap").exists(), "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(dst.join("pending.at")).unwrap(), "3000");
    }

    /// S1208 SF review r32, r33 (Linux): a note folder with clock 1000, `snap` holding other text,
    /// and "old" pending (captured 1400, due 1500).
    #[cfg(not(windows))]
    fn old_pending(folder: &Path, snap: &str) {
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join("clock"), "1000").unwrap();
        fs::write(folder.join(snap), "other\n").unwrap();
        fs::write(folder.join("pending.snap"), "old\n").unwrap();
        fs::write(folder.join("pending.at"), "1400").unwrap();
        fs::write(folder.join("pending.due"), "1500").unwrap();
    }

    /// Review r33: a save of "new" at 1450, inside `interval`, that fails at `step`: from there on
    /// the folder cannot be written (a full disk, say). Returns the save's result.
    #[cfg(not(windows))]
    fn save_failing_at(store: &Store, folder: &Path, step: &'static str, interval: u64) -> Result<(), String> {
        use std::os::unix::fs::PermissionsExt;
        let at = folder.to_path_buf();
        crate::fsutil::on_step(step, Some(Box::new(move |_| fs::set_permissions(&at, fs::Permissions::from_mode(0o555)).unwrap())));
        let saved = record(store, "A.md", None, "new\n", 1450, &Policy { interval_ms: interval, ..fast() });
        crate::fsutil::on_step(step, None);
        fs::set_permissions(folder, fs::Permissions::from_mode(0o755)).unwrap();
        saved
    }

    /// Review r33: "old" still pending with its own two times.
    #[cfg(not(windows))]
    fn old_pair_kept(folder: &Path) {
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "old\n", "{:?}", files_under(folder));
        assert_eq!(fs::read_to_string(folder.join("pending.at")).unwrap(), "1400");
        assert_eq!(fs::read_to_string(folder.join("pending.due")).unwrap(), "1500");
    }

    /// S1208 SF review r26, r32, r33 (Linux): a save inside the interval that fails while writing
    /// its body or either time leaves the old body with its own capture (1400) and due time
    /// (1500), as main does. The pass at 1550 publishes it at 1400 and sets the clock to 1550.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_save_keeps_the_old_body_and_its_times_on_linux() {
        for step in ["body-staged", "due-staged", "at-staged"] {
            let vault = tmp_dir("fr-halfsave-v");
            let hist = tmp_dir("fr-halfsave-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            old_pending(&folder, "1100.snap");
            assert!(save_failing_at(&store, &folder, step, 500).is_err(), "{step}");
            old_pair_kept(&folder);
            maintain(&store, 1550, &Policy { interval_ms: 500, retention_ms: 500, ..fast() }).unwrap();
            assert_eq!(snapshots_holding(&folder, "old\n"), vec![1400], "{step} {:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1550");
        }
    }

    /// S1208 SF review r33 (Linux): a save over a pending body stopped between its renames (after
    /// the body, or after the body and its due time) leaves what main leaves at that point: the
    /// new text with the slot's times (here the same due time, 1500).
    #[cfg(not(windows))]
    #[test]
    fn a_save_stopped_between_renames_leaves_what_main_leaves_on_linux() {
        for step in ["body-placed", "due-placed"] {
            let vault = tmp_dir("fr-midrename-v");
            let hist = tmp_dir("fr-midrename-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            old_pending(&folder, "1100.snap");
            assert!(save_failing_at(&store, &folder, step, 500).is_err(), "{step}");
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "new\n", "{step}");
            assert_eq!(fs::read_to_string(folder.join("pending.at")).unwrap(), "1400", "{step}");
            assert_eq!(fs::read_to_string(folder.join("pending.due")).unwrap(), "1500", "{step}");
        }
    }

    /// S1208 SF review r30, r32 (Linux): the failed save with the only snapshot (900) about to
    /// expire. The pass at 1485 (cutoff 935) removes 900 and leaves the old body pending, before
    /// its due time, so the clock (1000) stays, as on main. So B (1490) goes pending, C (1505) is
    /// due and becomes a snapshot, and D (1510) goes pending.
    #[cfg(not(windows))]
    #[test]
    fn a_cut_off_save_keeps_the_clock_through_cleanup_on_linux() {
        let vault = tmp_dir("fr-keepclock-v");
        let hist = tmp_dir("fr-keepclock-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        old_pending(&folder, "900.snap");
        assert!(save_failing_at(&store, &folder, "body-staged", 500).is_err());
        let policy = Policy { interval_ms: 500, retention_ms: 550, ..fast() };
        maintain(&store, 1485, &policy).unwrap();
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "old\n", "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1000");
        record(&store, "A.md", None, "B\n", 1490, &policy).unwrap();
        record(&store, "A.md", None, "C\n", 1505, &policy).unwrap();
        record(&store, "A.md", None, "D\n", 1510, &policy).unwrap();
        assert_eq!(snapshots_holding(&folder, "C\n"), vec![1505], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "D\n");
    }

    /// S1208 SF review r33 (Linux): the failed save with a retention (100000) that has run out for
    /// the old capture when Grove next runs (101425, cutoff 101425 less 100000 = 1425). The old
    /// body expires with its own capture (1400), and the clock goes with the last snapshot, as on
    /// main, so B is a snapshot at once and C goes pending.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_save_lets_the_old_body_expire_as_on_main_on_linux() {
        let vault = tmp_dir("fr-failexpire-v");
        let hist = tmp_dir("fr-failexpire-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        old_pending(&folder, "1100.snap");
        assert!(save_failing_at(&store, &folder, "body-staged", 500).is_err());
        let policy = Policy { interval_ms: 500, retention_ms: 100_000, ..fast() };
        maintain(&store, 101_425, &policy).unwrap();
        assert!(!folder.join("pending.snap").exists(), "{:?}", files_under(&hist.path));
        assert!(!folder.join("clock").exists(), "{:?}", files_under(&hist.path));
        record(&store, "A.md", None, "B\n", 101_435, &policy).unwrap();
        record(&store, "A.md", None, "C\n", 101_445, &policy).unwrap();
        assert_eq!(snapshots_holding(&folder, "B\n"), vec![101_435], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "C\n");
    }

    /// S1208 SF review r31 (Linux): a kept file from elsewhere (42.kept) never keeps a clock that
    /// main removes. With no pending body, the pass at 1485 expires the only snapshot (900) and
    /// removes the clock, so B (1490) is a snapshot at once and C (1495) goes pending, as on main.
    #[cfg(not(windows))]
    #[test]
    fn an_unrelated_kept_file_never_keeps_the_clock_on_linux() {
        let vault = tmp_dir("fr-keptclock-v");
        let hist = tmp_dir("fr-keptclock-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("clock"), "1000").unwrap();
        fs::write(folder.join("900.snap"), "other\n").unwrap();
        fs::write(folder.join("42.kept"), "elsewhere\n").unwrap();
        let policy = Policy { interval_ms: 500, retention_ms: 550, ..fast() };
        maintain(&store, 1485, &policy).unwrap();
        assert!(!folder.join("clock").exists(), "{:?}", files_under(&hist.path));
        record(&store, "A.md", None, "B\n", 1490, &policy).unwrap();
        record(&store, "A.md", None, "C\n", 1495, &policy).unwrap();
        assert_eq!(snapshots_holding(&folder, "B\n"), vec![1490], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "C\n");
        assert_eq!(fs::read_to_string(folder.join("42.kept")).unwrap(), "elsewhere\n");
    }

    /// S1208 SF review r31 to r33 (Linux): the failed save, at the interval of its first save (500)
    /// or after the interval was changed to 1000 before it, then a pass past the old due time
    /// (1550). The body is published by its own due time (1500) and the clock set to 1550, as on
    /// main, so B goes pending, C is due and becomes a snapshot, and D goes pending.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_save_keeps_its_due_time_on_linux() {
        for (interval, b, c, d) in [(500, 2040, 2055, 2060), (1000, 2500, 2560, 2570)] {
            let vault = tmp_dir("fr-dueclock-v");
            let hist = tmp_dir("fr-dueclock-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            old_pending(&folder, "1100.snap");
            assert!(save_failing_at(&store, &folder, "body-staged", interval).is_err());
            old_pair_kept(&folder);
            let policy = Policy { interval_ms: interval, ..fast() };
            maintain(&store, 1550, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "old\n"), vec![1400], "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1550");
            record(&store, "A.md", None, "B\n", b, &policy).unwrap();
            record(&store, "A.md", None, "C\n", c, &policy).unwrap();
            record(&store, "A.md", None, "D\n", d, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "C\n"), vec![c], "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "D\n");
        }
    }

    /// S1208 SF review r33 (Linux): a merge from a note with a later clock (1300), another snapshot
    /// and no pending body advances the clock and leaves the due time (1500), as on main. The save
    /// at 1450 then fails, and the old due time still holds: the pass at 1550 publishes the body,
    /// so B (2040) goes pending, C (2055) becomes a snapshot and D (2060) goes pending.
    #[cfg(not(windows))]
    #[test]
    fn a_failed_save_after_a_merge_keeps_its_due_time_on_linux() {
        let vault = tmp_dir("fr-mergedue-v");
        let hist = tmp_dir("fr-mergedue-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        old_pending(&folder, "1100.snap");
        let src = hist.path.join("notes").join("S.md");
        fs::create_dir_all(&src).unwrap();
        fs::write(src.join("clock"), "1300").unwrap();
        fs::write(src.join("1200.snap"), "theirs\n").unwrap();
        relocate(&store, "S.md", "A.md").unwrap();
        assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1300", "{:?}", files_under(&hist.path));
        old_pair_kept(&folder);
        assert!(save_failing_at(&store, &folder, "body-staged", 500).is_err());
        old_pair_kept(&folder);
        let policy = Policy { interval_ms: 500, ..fast() };
        maintain(&store, 1550, &policy).unwrap();
        assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1550", "{:?}", files_under(&hist.path));
        record(&store, "A.md", None, "B\n", 2040, &policy).unwrap();
        record(&store, "A.md", None, "C\n", 2055, &policy).unwrap();
        record(&store, "A.md", None, "D\n", 2060, &policy).unwrap();
        assert_eq!(snapshots_holding(&folder, "C\n"), vec![2055], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "D\n");
    }

    /// S1208 SF review r34, r37 (Linux): a merge from a note with a later clock (1300) brings in a
    /// snapshot (1200) of the pending text. The pass at 1550 lists the text from the capture (1400)
    /// for retention, but leaves the clock at 1300, as main does when the newest snapshot holds the
    /// text, so B (1850, 550 on) is a snapshot at once and C (1860) goes pending. Review r37: that
    /// newest snapshot is moved up to 1400 rather than copied, so with room for two entries the
    /// other text (1100) stays, as on main. Review r38, r39: when 1400 cannot be read, or even
    /// looked up, just after the move, the pending body is kept whole, outside the budget, never
    /// listed a second time.
    #[cfg(not(windows))]
    #[test]
    fn a_promoted_copy_of_the_newest_text_leaves_the_clock_on_linux() {
        for unreadable in ["none", "chmod", "lookup"] {
            let vault = tmp_dir("fr-sameclock-v");
            let hist = tmp_dir("fr-sameclock-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            old_pending(&folder, "1100.snap");
            let src = hist.path.join("notes").join("S.md");
            fs::create_dir_all(&src).unwrap();
            fs::write(src.join("clock"), "1300").unwrap();
            fs::write(src.join("1200.snap"), "old\n").unwrap();
            relocate(&store, "S.md", "A.md").unwrap();
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1300", "{:?}", files_under(&hist.path));
            old_pair_kept(&folder);
            let policy = Policy { interval_ms: 500, ..fast() };
            with_moved_unreadable(&folder, unreadable, || maintain(&store, 1550, &Policy { max_entries: 2, ..policy.clone() })).unwrap();
            let all = files_under(&hist.path);
            assert!(!folder.join("pending.snap").exists(), "{unreadable}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "old\n"), vec![1400], "{unreadable}: {all:?}");
            assert_eq!(snapshots_holding(&folder, "other\n"), vec![1100], "{unreadable}: {all:?}");
            assert_eq!(kept_holding(&folder, "old\n").len(), usize::from(unreadable != "none"), "{unreadable}: {all:?}");
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1300");
            record(&store, "A.md", None, "B\n", 1850, &policy).unwrap();
            record(&store, "A.md", None, "C\n", 1860, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "B\n"), vec![1850], "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "C\n");
        }
    }

    /// S1208 SF review r35, r36 (Linux): a note renamed (at 1450) onto a name brings its pending body
    /// (captured 1400, due 1500) into that name's slot with its own times, as main does: into an
    /// empty slot (review r35), or into one whose own body (Q, captured 1200, due 1490) is first
    /// published at its capture (review r36). The pass at 1550 publishes P at 1400 and sets the
    /// clock to 1550, so B (1900) goes pending, C (2100, 550 on) becomes a snapshot and D (2110)
    /// goes pending.
    #[cfg(not(windows))]
    #[test]
    fn an_incoming_pending_body_keeps_main_timing_after_a_merge_on_linux() {
        for occupied in [false, true] {
            let vault = tmp_dir("fr-takeslot-v");
            let hist = tmp_dir("fr-takeslot-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let (src, folder) = (hist.path.join("notes").join("S.md"), hist.path.join("notes").join("A.md"));
            fs::create_dir_all(&src).unwrap();
            fs::write(src.join("clock"), "1000").unwrap();
            fs::write(src.join("1000.snap"), "first\n").unwrap();
            fs::write(src.join("pending.snap"), "P\n").unwrap();
            fs::write(src.join("pending.at"), "1400").unwrap();
            fs::write(src.join("pending.due"), "1500").unwrap();
            fs::create_dir_all(&folder).unwrap();
            if occupied {
                fs::write(folder.join("clock"), "990").unwrap();
                fs::write(folder.join("990.snap"), "theirs\n").unwrap();
                fs::write(folder.join("pending.snap"), "Q\n").unwrap();
                fs::write(folder.join("pending.at"), "1200").unwrap();
                fs::write(folder.join("pending.due"), "1490").unwrap();
            } else {
                fs::write(folder.join("clock"), "900").unwrap();
                fs::write(folder.join("900.snap"), "theirs\n").unwrap();
                fs::write(folder.join("pending.at"), "100").unwrap();
            }
            relocate(&store, "S.md", "A.md").unwrap();
            let all = files_under(&hist.path);
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "P\n", "{all:?}");
            assert_eq!(fs::read_to_string(folder.join("pending.at")).unwrap(), "1400");
            assert_eq!(fs::read_to_string(folder.join("pending.due")).unwrap(), "1500");
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1000");
            assert_eq!(snapshots_holding(&folder, "Q\n"), if occupied { vec![1200] } else { vec![] }, "{all:?}");
            let policy = Policy { interval_ms: 500, ..fast() };
            maintain(&store, 1550, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "P\n"), vec![1400], "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1550");
            record(&store, "A.md", None, "B\n", 1900, &policy).unwrap();
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "B\n");
            assert!(snapshots_holding(&folder, "B\n").is_empty(), "{:?}", files_under(&hist.path));
            record(&store, "A.md", None, "C\n", 2100, &policy).unwrap();
            record(&store, "A.md", None, "D\n", 2110, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "C\n"), vec![2100], "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "D\n");
            assert_eq!(snapshots_holding(&folder, "Q\n"), if occupied { vec![1200] } else { vec![] });
        }
    }

    /// S1208 SF review r32 (Linux): a pending body with a capture (1400) and a due record that holds
    /// no number, or none (an earlier build of this round left one), is left pending by a pass past
    /// its capture (1550), as main leaves it, and the clock (1000) stays. The next save (B, 1600) is
    /// due, keeps the body whole first and becomes a snapshot, and C (1610) goes pending.
    #[cfg(not(windows))]
    #[test]
    fn a_body_with_no_due_time_is_left_pending_as_on_main_on_linux() {
        for due in [Some("soon"), None] {
            let vault = tmp_dir("fr-baddue-v");
            let hist = tmp_dir("fr-baddue-h");
            let store = Store::at(hist.path.clone(), vault.path.clone());
            let folder = hist.path.join("notes").join("A.md");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join("clock"), "1000").unwrap();
            fs::write(folder.join("1100.snap"), "other\n").unwrap();
            fs::write(folder.join("pending.snap"), "old\n").unwrap();
            fs::write(folder.join("pending.at"), "1400").unwrap();
            if let Some(due) = due {
                fs::write(folder.join("pending.due"), due).unwrap();
            }
            let policy = Policy { interval_ms: 500, ..fast() };
            maintain(&store, 1550, &policy).unwrap();
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "old\n", "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("clock")).unwrap().trim(), "1000");
            record(&store, "A.md", None, "B\n", 1600, &policy).unwrap();
            record(&store, "A.md", None, "C\n", 1610, &policy).unwrap();
            assert_eq!(snapshots_holding(&folder, "B\n"), vec![1600], "{:?}", files_under(&hist.path));
            assert_eq!(kept_holding(&folder, "old\n").len(), 1, "{:?}", files_under(&hist.path));
            assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "C\n");
        }
    }

    /// S1208 SF review r30, r32 (Linux): the same body with a capture alone, and a filesystem
    /// refusing no-replace renames, so it cannot be kept whole. Neither a pass (1485) nor a due
    /// save (1600) nor a save inside the interval (1620) clears or replaces it: each save is a
    /// snapshot of its own, and the body stays in the slot.
    #[cfg(not(windows))]
    #[test]
    fn a_capture_only_body_that_cannot_be_kept_is_held_from_saves_on_linux() {
        let vault = tmp_dir("fr-holdcap-v");
        let hist = tmp_dir("fr-holdcap-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("clock"), "1000").unwrap();
        fs::write(folder.join("1100.snap"), "other\n").unwrap();
        fs::write(folder.join("pending.snap"), "old\n").unwrap();
        fs::write(folder.join("pending.at"), "1400").unwrap();
        let policy = Policy { interval_ms: 500, ..fast() };
        refuse_noreplace_here(true);
        let pass = maintain(&store, 1485, &policy);
        let due = record(&store, "A.md", None, "newer\n", 1600, &policy);
        let inside = record(&store, "A.md", None, "newest\n", 1620, &policy);
        refuse_noreplace_here(false);
        pass.unwrap();
        due.unwrap();
        inside.unwrap();
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "old\n", "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "newer\n"), vec![1600], "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "newest\n"), vec![1620], "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r24 (Linux): a claim a stopped merge left, which cannot be kept whole (a
    /// filesystem refusing no-replace renames), never blocks promotion of a dated body in the slot
    /// beside it: that body is published when due, and the claim stays as it is.
    #[cfg(not(windows))]
    #[test]
    fn a_claim_that_cannot_be_kept_never_blocks_promotion_on_linux() {
        let vault = tmp_dir("fr-stuckclaim-v");
        let hist = tmp_dir("fr-stuckclaim-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join(CLAIM), "stuck\n").unwrap();
        fs::write(folder.join("pending.snap"), "due\n").unwrap();
        fs::write(folder.join("pending.at"), "5000").unwrap();
        fs::write(folder.join("pending.due"), "5000").unwrap();
        refuse_noreplace_here(true);
        let result = maintain(&store, 6000, &fast());
        refuse_noreplace_here(false);
        result.unwrap();
        assert_eq!(snapshots_holding(&folder, "due\n"), vec![5000], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join(CLAIM)).unwrap(), "stuck\n");
    }

    /// S1208 SF review r23 (Linux): a pending body nothing dates, which cannot be kept whole (a
    /// filesystem refusing no-replace renames), never stops recording: it stays in the slot, and
    /// each save is a snapshot of its own, due or not.
    #[cfg(not(windows))]
    #[test]
    fn a_keep_that_cannot_be_made_never_stops_recording_on_linux() {
        let vault = tmp_dir("fr-nokeep-v");
        let hist = tmp_dir("fr-nokeep-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("pending.snap"), "undated\n").unwrap();
        refuse_noreplace_here(true);
        let first = record(&store, "A.md", None, "first\n", 1000, &fast());
        let second = record(&store, "A.md", None, "second\n", 2000, &Policy { interval_ms: 1_000_000, ..fast() });
        refuse_noreplace_here(false);
        first.unwrap();
        second.unwrap();
        assert_eq!(snapshots_holding(&folder, "first\n"), vec![1000], "{:?}", files_under(&hist.path));
        assert_eq!(snapshots_holding(&folder, "second\n"), vec![2000], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(folder.join("pending.snap")).unwrap(), "undated\n");
    }

    /// S1208 SF review r23 (Linux): a pending body whose text only an older snapshot holds is still
    /// published under its own capture, so the text stays listed once that older copy expires.
    #[cfg(not(windows))]
    #[test]
    fn a_pending_body_matching_only_an_older_snapshot_is_still_published_on_linux() {
        let vault = tmp_dir("fr-promsame-v");
        let hist = tmp_dir("fr-promsame-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "same\n", 1000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        fs::write(folder.join("pending.snap"), "same\n").unwrap();
        fs::write(folder.join("pending.at"), "5000").unwrap();
        fs::write(folder.join("pending.due"), "5000").unwrap();
        maintain(&store, 6000, &Policy { retention_ms: 6000, ..fast() }).unwrap();
        maintain(&store, 8000, &Policy { retention_ms: 6000, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&folder, "same\n"), vec![5000], "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r20 (Linux): on a filesystem without a rename that never replaces, a merge
    /// moves nothing it would have to retire by a check and a plain rename: each file stays under
    /// its name in the earlier history, whole, and no kept file is made for it.
    #[cfg(not(windows))]
    #[test]
    fn without_noreplace_a_merge_leaves_its_files_where_they_are_on_linux() {
        let vault = tmp_dir("fr-nonr-v");
        let hist = tmp_dir("fr-nonr-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "from a\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "from b\n", 1000, &fast()).unwrap();
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        fs::write(src.join("pending.frame"), frame(1500, b"framed\n")).unwrap();
        refuse_noreplace_here(true);
        let result = relocate(&store, "A.md", "B.md");
        refuse_noreplace_here(false);
        assert!(result.is_err(), "{:?}", files_under(&hist.path));
        assert_eq!(fs::read_to_string(src.join("1000.snap")).unwrap(), "from a\n");
        assert_eq!(fs::read(src.join("pending.frame")).unwrap(), frame(1500, b"framed\n"));
        assert_eq!(fs::read_to_string(dst.join("1000.snap")).unwrap(), "from b\n");
        assert!(files_under(&hist.path).iter().all(|name| !name.ends_with(KEPT)), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r20 (Linux): a kept file that appears in the earlier history during a merge,
    /// after its listing, is carried in too, not left behind under the old name.
    #[cfg(not(windows))]
    #[test]
    fn a_kept_file_made_during_a_merge_is_carried_in_on_linux() {
        let vault = tmp_dir("fr-late-v");
        let hist = tmp_dir("fr-late-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "a\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "b\n", 2000, &fast()).unwrap();
        let (src, dst) = (hist.path.join("notes").join("A.md"), hist.path.join("notes").join("B.md"));
        let late = src.join(format!("5000{KEPT}"));
        crate::fsutil::on_step("merge-listed", Some(Box::new(move |_| fs::write(&late, "late\n").unwrap())));
        let result = relocate(&store, "A.md", "B.md");
        crate::fsutil::on_step("merge-listed", None);
        result.unwrap();
        assert_eq!(kept_holding(&dst, "late\n"), vec![5000], "{:?}", files_under(&hist.path));
        assert!(!src.exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r20 (Windows): a recent pending body whose header reads but whose text does
    /// not prove it is kept apart in the budget, so it never makes pruning take good snapshots in
    /// its place. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn an_unproven_frame_never_pushes_good_snapshots_out_on_windows() {
        let vault = tmp_dir("fr-unproven-v");
        let hist = tmp_dir("fr-unproven-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "one\n", 1000, &fast()).unwrap();
        preserve(&store, "A.md", "two\n", 2000, &fast()).unwrap();
        let folder = hist.path.join("notes").join("A.md");
        let mut body = frame(3000, b"recent\n");
        let last = body.len() - 1;
        body[last] ^= 1;
        fs::write(folder.join(SLOT), &body).unwrap();
        maintain(&store, 4000, &Policy { enabled: false, max_entries: 1, ..fast() }).unwrap();
        assert_eq!(snapshots_holding(&folder, "two\n"), vec![2000], "{:?}", files_under(&hist.path));
        assert!(snapshots_holding(&folder, "one\n").is_empty(), "{:?}", files_under(&hist.path));
        assert_eq!(fs::read(folder.join(SLOT)).unwrap(), body);
    }

    /// S1208 SF review r19 (Linux): a Windows pending body that also has another name (a hard-linked
    /// backup) is taken in like any other; the other name stays as it was.
    #[cfg(not(windows))]
    #[test]
    fn a_frame_with_another_link_is_still_taken_in_on_linux() {
        let vault = tmp_dir("fr-linked-v");
        let hist = tmp_dir("fr-linked-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let folder = hist.path.join("notes").join("A.md");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("pending.frame"), frame(2000, b"x\n")).unwrap();
        let backup = vault.path.join("backup.frame");
        fs::hard_link(folder.join("pending.frame"), &backup).unwrap();
        maintain(&store, 3000, &fast()).unwrap();
        assert_eq!(snapshots_holding(&folder, "x\n"), vec![2000], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read(&backup).unwrap(), frame(2000, b"x\n"));
    }

    /// S1208 SF review r19 (Linux): as on main, a merge lists a snapshot that both histories hold
    /// with the same bytes under the same number once; the second copy is kept whole as a kept
    /// file, outside the list and the budget, never removed.
    #[cfg(not(windows))]
    #[test]
    fn an_identical_snapshot_is_listed_once_after_a_merge_on_linux() {
        let vault = tmp_dir("fr-same-v");
        let hist = tmp_dir("fr-same-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "same\n", 1000, &fast()).unwrap();
        preserve(&store, "B.md", "same\n", 1000, &fast()).unwrap();
        relocate(&store, "A.md", "B.md").unwrap();
        let dst = hist.path.join("notes").join("B.md");
        assert_eq!(snapshots_holding(&dst, "same\n"), vec![1000], "{:?}", files_under(&hist.path));
        assert_eq!(kept_holding(&dst, "same\n"), vec![1000], "{:?}", files_under(&hist.path));
        assert!(!hist.path.join("notes").join("A.md").exists(), "{:?}", files_under(&hist.path));
    }

    /// S1208 SF review r19 (Linux): a file kept apart that Grove may not read is still counted,
    /// without opening it, and stops no maintenance.
    #[cfg(not(windows))]
    #[test]
    fn an_unreadable_file_kept_apart_stops_no_maintenance_on_linux() {
        use std::os::unix::fs::PermissionsExt;
        let vault = tmp_dir("fr-noread-v");
        let hist = tmp_dir("fr-noread-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        preserve(&store, "A.md", "keep\n", 1000, &fast()).unwrap();
        let damaged = hist.path.join("notes").join("A.md").join(format!("2000{DAMAGED}"));
        fs::write(&damaged, "z").unwrap();
        fs::set_permissions(&damaged, fs::Permissions::from_mode(0o000)).unwrap();
        let result = maintain(&store, 3000, &fast());
        fs::set_permissions(&damaged, fs::Permissions::from_mode(0o644)).unwrap();
        result.unwrap();
        assert_eq!(read(&store, "A.md", 1000).unwrap(), "keep\n");
        assert!(damaged.exists());
    }

    /// S1208 SF review r19 (Windows): a pending body another program holds so that Grove cannot
    /// hold it stops no recording: it stays as it is, and the version is kept as a snapshot now.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_pending_body_that_cannot_be_held_does_not_stop_a_recording_on_windows() {
        use std::os::windows::fs::OpenOptionsExt;
        let vault = tmp_dir("fr-busy-v");
        let hist = tmp_dir("fr-busy-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let day = 24 * 60 * 60 * 1000;
        let now = now_ms();
        let policy = Policy { retention_ms: 365 * day, interval_ms: 100 * day, ..fast() };
        let folder = hist.path.join("notes").join("B.md");
        record(&store, "B.md", Some("b0"), "b1", now - 2000, &policy).unwrap();
        record(&store, "B.md", Some("b1"), "b2", now - 1000, &policy).unwrap();
        let before = fs::read(folder.join(SLOT)).unwrap();
        let busy = fs::OpenOptions::new().read(true).share_mode(0).open(folder.join(SLOT)).unwrap();
        record(&store, "B.md", Some("b2"), "b3", now - 500, &policy).unwrap();
        drop(busy);
        assert_eq!(snapshots_holding(&folder, "b3"), vec![now - 500], "{:?}", files_under(&hist.path));
        assert_eq!(fs::read(folder.join(SLOT)).unwrap(), before);
    }
}
