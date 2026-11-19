//! File recovery snapshots, outside the vault.
//!
//! A successful save of a markdown note can hand the text it replaced to a
//! background worker. The worker writes at most one new snapshot per note per
//! interval, then prunes by age and by a total size cap. Snapshots are
//! immutable. Nothing here runs under the vault lock, and a failure is only
//! logged: the save has already finished.
//!
//! Layout, under the app config dir (never the vault):
//!
//! ```text
//! file-recovery/<vault-key>/notes/<vault-relative path>/<unix-ms>.snap
//! ```
//!
//! `<vault-key>` is the vault folder's name plus a hash of its path. Each
//! `.snap` file is the note's text (UTF-8, no BOM, LF). The id is when that
//! version was recorded.

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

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
/// All of one vault's snapshots, together.
pub const DEFAULT_MAX_TOTAL_BYTES: u64 = 64 * 1024 * 1024;
/// A larger note is not snapshotted.
pub const DEFAULT_MAX_NOTE_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Debug)]
pub struct Policy {
    pub enabled: bool,
    pub interval_ms: u64,
    pub retention_ms: u64,
    pub max_total_bytes: u64,
    pub max_note_bytes: u64,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: true,
            interval_ms: DEFAULT_INTERVAL_MS,
            retention_ms: DEFAULT_RETENTION_MS,
            max_total_bytes: DEFAULT_MAX_TOTAL_BYTES,
            max_note_bytes: DEFAULT_MAX_NOTE_BYTES,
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

pub enum Job {
    Saved {
        config_dir: PathBuf,
        vault_root: PathBuf,
        path: String,
        /// Text the save wrote.
        content: String,
        /// Text the save replaced. `None` when the file was created.
        previous: Option<String>,
    },
    Renamed {
        config_dir: PathBuf,
        vault_root: PathBuf,
        from: String,
        to: String,
    },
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

/// Settings from `.grove/`, or the defaults when a file is missing. A symlinked
/// `.grove` is not followed. Invalid numbers are ignored.
pub fn policy_from_vault(vault_root: &Path) -> Policy {
    let mut policy = Policy::default();
    if json_bool(vault_root, "core-plugins.json", "file-recovery") == Some(false) {
        policy.enabled = false;
    }
    if let Some(mins) = json_i64(vault_root, "file-recovery.json", "interval") {
        if (MIN_INTERVAL_MIN..=MAX_INTERVAL_MIN).contains(&mins) {
            policy.interval_ms = (mins as u64) * 60 * 1000;
        }
    }
    if let Some(days) = json_i64(vault_root, "file-recovery.json", "retention") {
        if (MIN_RETENTION_DAYS..=MAX_RETENTION_DAYS).contains(&days) {
            policy.retention_ms = (days as u64) * 24 * 60 * 60 * 1000;
        }
    }
    policy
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

/// Queue snapshot work and return. The caller must already have finished the save.
pub fn submit(job: Job) {
    let Some(tx) = sender() else { return };
    if tx.send(job).is_err() {
        eprintln!("file recovery: snapshot worker is gone");
    }
}

/// Record `previous` (or `new`, when the file was just created) if the last
/// snapshot of `rel` is at least one interval old and the text differs.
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

pub fn list(store: &Store, now: u64, policy: &Policy) -> Result<Vec<SnapshotFile>, String> {
    with_lock(|| {
        confine(store)?;
        if !history_dir_exists(store)? {
            return Ok(Vec::new());
        }
        prune_locked(store, now, policy)?;
        let mut rows = Vec::new();
        collect(&store.history_root.join("notes"), "", &mut rows);
        let mut map: BTreeMap<String, Vec<SnapshotInfo>> = BTreeMap::new();
        for (path, id, size) in rows {
            if eligible(&path) {
                map.entry(path).or_default().push(SnapshotInfo { id, size });
            }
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

pub fn read(store: &Store, rel: &str, id: u64) -> Result<String, String> {
    with_lock(|| {
        confine(store)?;
        if !eligible(rel) {
            return Err(format!("not a note: {rel}"));
        }
        let path = snap_path(store, rel, id)?;
        let meta =
            fs::symlink_metadata(&path).map_err(|_| format!("no such snapshot: {rel} {id}"))?;
        if !meta.is_file() || meta.file_type().is_symlink() {
            return Err("snapshot path is not a real file".into());
        }
        if meta.len() > DEFAULT_MAX_NOTE_BYTES as u64 {
            return Err("snapshot is too large".into());
        }
        fs::read_to_string(&path).map_err(|e| e.to_string())
    })
}

/// Move snapshots when a note or a folder is renamed. A missing history is fine.
/// Deleting a note does not call this: its snapshots stay so it can be restored.
pub fn relocate(store: &Store, from: &str, to: &str) -> Result<(), String> {
    with_lock(|| relocate_locked(store, from, to))
}

pub fn clear(store: &Store) -> Result<(), String> {
    with_lock(|| {
        confine(store)?;
        match fs::symlink_metadata(&store.history_root) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
                fs::remove_dir_all(&store.history_root).map_err(|e| e.to_string())
            }
            Ok(_) => Err("file recovery history is not a real directory".into()),
        }
    })
}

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
    confine(store)?;
    let basis = previous.unwrap_or(new);
    if basis.len() as u64 > policy.max_note_bytes {
        if history_dir_exists(store)? {
            prune_locked(store, now, policy)?;
        }
        return Ok(());
    }
    ensure_real_dir(&store.history_root)?;
    let dir = note_dir(store, rel)?;
    match fs::symlink_metadata(&dir) {
        Ok(meta) if meta.file_type().is_symlink() => {
            return Err("file recovery refused to follow a symlink".into())
        }
        Ok(meta) if !meta.is_dir() => return Err("snapshot path is not a directory".into()),
        Ok(_) => sweep_tmps(&dir),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.to_string()),
    }
    let existing = snap_ids(&dir);
    if let Some(&newest) = existing.last() {
        if now.saturating_sub(newest) < policy.interval_ms {
            prune_locked(store, now, policy)?;
            return Ok(());
        }
        if read_snap_text(&dir.join(format!("{newest}.snap")))?.as_deref() == Some(basis) {
            prune_locked(store, now, policy)?;
            return Ok(());
        }
    }
    ensure_real_dir(&dir)?;
    let mut id = now;
    while fs::symlink_metadata(dir.join(format!("{id}.snap")))
        .is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
    {
        id = id.saturating_add(1);
        if id == now {
            return Err("snapshot id overflow".into());
        }
    }
    write_new_snap(&dir, id, basis)?;
    prune_locked(store, now, policy)?;
    Ok(())
}

fn relocate_locked(store: &Store, from: &str, to: &str) -> Result<(), String> {
    if from.is_empty() || from == to {
        return Ok(());
    }
    confine(store)?;
    let src = tree_dir(store, from)?;
    let dst = tree_dir(store, to)?;
    let meta = match fs::symlink_metadata(&src) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(meta) => meta,
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("file recovery refused to follow a symlink".into());
    }
    if let Some(parent) = dst.parent() {
        ensure_real_dir(parent)?;
    }
    match fs::symlink_metadata(&dst) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            fs::rename(&src, &dst).map_err(|e| e.to_string())
        }
        Err(e) => Err(e.to_string()),
        Ok(meta) if meta.file_type().is_symlink() => {
            Err("file recovery refused to follow a symlink".into())
        }
        Ok(meta) if meta.is_dir() => {
            merge_dirs(&src, &dst)?;
            remove_tree(&store.history_root, &src)
        }
        Ok(_) => Err("snapshot destination is not a directory".into()),
    }
}

fn prune_locked(store: &Store, now: u64, policy: &Policy) -> Result<(), String> {
    let notes = store.history_root.join("notes");
    if fs::symlink_metadata(&notes).is_err() {
        return Ok(());
    }
    let mut rows = Vec::new();
    collect(&notes, "", &mut rows);
    let cutoff = now.saturating_sub(policy.retention_ms);
    let mut keep = Vec::new();
    let mut drop_paths = Vec::new();
    for (path, id, size) in rows {
        let full = snap_path(store, &path, id)?;
        if id < cutoff {
            drop_paths.push(full);
        } else {
            keep.push((id, size, full));
        }
    }
    keep.sort_by_key(|(id, _, _)| *id);
    let mut total: u64 = keep.iter().map(|(_, size, _)| *size).sum();
    let mut i = 0;
    while total > policy.max_total_bytes && i < keep.len() {
        total = total.saturating_sub(keep[i].1);
        drop_paths.push(keep[i].2.clone());
        i += 1;
    }
    for path in drop_paths {
        remove_real_file(&path)?;
    }
    if fs::symlink_metadata(&notes).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) {
        remove_empty_dirs(&notes);
    }
    Ok(())
}

fn history_dir_exists(store: &Store) -> Result<bool, String> {
    match fs::symlink_metadata(&store.history_root) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e.to_string()),
        Ok(meta) if meta.file_type().is_symlink() => {
            Err("file recovery history path is a symlink".into())
        }
        Ok(meta) if meta.is_dir() => Ok(true),
        Ok(_) => Err("file recovery history is not a directory".into()),
    }
}

fn confine(store: &Store) -> Result<(), String> {
    if store
        .history_root
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err("file recovery path escapes".into());
    }
    if store.history_root == store.vault_root || store.history_root.starts_with(&store.vault_root) {
        return Err("file recovery refused to write inside the vault".into());
    }
    if let Ok(meta) = fs::symlink_metadata(&store.history_root) {
        if meta.file_type().is_symlink() {
            return Err("file recovery history path is a symlink".into());
        }
    }
    Ok(())
}

fn note_dir(store: &Store, rel: &str) -> Result<PathBuf, String> {
    if !eligible(rel) {
        return Err(format!("not a note: {rel}"));
    }
    tree_dir(store, rel)
}

fn tree_dir(store: &Store, rel: &str) -> Result<PathBuf, String> {
    if !safe_rel(rel) {
        return Err(format!("invalid snapshot path: {rel}"));
    }
    let mut dir = store.history_root.join("notes");
    for part in rel.split('/') {
        dir.push(part);
    }
    let notes = store.history_root.join("notes");
    if !dir.starts_with(&notes) {
        return Err("snapshot path escapes history".into());
    }
    Ok(dir)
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

fn snap_path(store: &Store, rel: &str, id: u64) -> Result<PathBuf, String> {
    Ok(note_dir(store, rel)?.join(format!("{id}.snap")))
}

fn snap_ids(dir: &Path) -> Vec<u64> {
    let mut ids = Vec::new();
    let Ok(rd) = fs::read_dir(dir) else {
        return ids;
    };
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        let Some(id) = name.strip_suffix(".snap").and_then(|s| s.parse().ok()) else {
            continue;
        };
        let path = entry.path();
        if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink()) {
            ids.push(id);
        }
    }
    ids.sort_unstable();
    ids
}

fn collect(dir: &Path, rel: &str, out: &mut Vec<(String, u64, u64)>) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            let child = if rel.is_empty() {
                name.to_string()
            } else {
                format!("{rel}/{name}")
            };
            collect(&path, &child, out);
        } else if !rel.is_empty() {
            if let Some(id) = name.strip_suffix(".snap").and_then(|s| s.parse().ok()) {
                out.push((rel.to_string(), id, meta.len()));
            }
        }
    }
}

fn write_new_snap(dir: &Path, id: u64, text: &str) -> Result<(), String> {
    let dest = dir.join(format!("{id}.snap"));
    if let Ok(meta) = fs::symlink_metadata(&dest) {
        if meta.file_type().is_symlink() {
            return Err("snapshot path is a symlink".into());
        }
        if meta.is_file() {
            return Ok(());
        }
        return Err("snapshot path is not a file".into());
    }
    let tmp = dir.join(format!(".{id}.{}.tmp", std::process::id()));
    {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    if let Err(err) = fs::rename(&tmp, &dest) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(())
}

fn read_snap_text(path: &Path) -> Result<Option<String>, String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
        Ok(meta)
            if meta.is_file()
                && !meta.file_type().is_symlink()
                && meta.len() <= DEFAULT_MAX_NOTE_BYTES as u64 =>
        {
            fs::read_to_string(path)
                .map(Some)
                .map_err(|e| e.to_string())
        }
        Ok(_) => Err("snapshot path is not a real file".into()),
    }
}

fn ensure_real_dir(path: &Path) -> Result<(), String> {
    let mut built = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Prefix(prefix) => {
                built.push(prefix.as_os_str());
                continue;
            }
            Component::RootDir => {
                built.push("/");
                continue;
            }
            Component::CurDir => continue,
            Component::ParentDir => return Err("history path escapes".into()),
            Component::Normal(part) => built.push(part),
        }
        match fs::symlink_metadata(&built) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!("refusing to follow symlink {}", built.display()));
            }
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => return Err(format!("not a directory: {}", built.display())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => match fs::create_dir(&built) {
                Ok(()) => {}
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    let meta = fs::symlink_metadata(&built).map_err(|e| e.to_string())?;
                    if meta.file_type().is_symlink() || !meta.is_dir() {
                        return Err(format!("refusing to follow symlink {}", built.display()));
                    }
                }
                Err(err) => return Err(err.to_string()),
            },
            Err(e) => return Err(e.to_string()),
        }
    }
    if built.as_os_str().is_empty() {
        return Err("empty history path".into());
    }
    Ok(())
}

fn merge_dirs(src: &Path, dst: &Path) -> Result<(), String> {
    let rd = fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in rd.flatten() {
        let from = entry.path();
        let name = entry.file_name();
        let to = dst.join(&name);
        let meta = fs::symlink_metadata(&from).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            match fs::symlink_metadata(&to) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    fs::rename(&from, &to).map_err(|e| e.to_string())?;
                }
                Ok(dest) if dest.is_dir() && !dest.file_type().is_symlink() => {
                    merge_dirs(&from, &to)?
                }
                Ok(_) => return Err("file recovery refused to follow a symlink".into()),
                Err(e) => return Err(e.to_string()),
            }
        } else if meta.is_file() && name.to_str().is_some_and(|n| n.ends_with(".snap")) {
            match fs::symlink_metadata(&to) {
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                    fs::rename(&from, &to).map_err(|e| e.to_string())?
                }
                Ok(_) => {}
                Err(e) => return Err(e.to_string()),
            }
        }
    }
    Ok(())
}

fn remove_tree(root: &Path, dir: &Path) -> Result<(), String> {
    if !dir.starts_with(root) || dir == root {
        return Err("refusing to delete outside history".into());
    }
    let meta = match fs::symlink_metadata(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.to_string()),
        Ok(meta) => meta,
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err("refusing to delete a symlink".into());
    }
    fs::remove_dir_all(dir).map_err(|e| e.to_string())
}

fn remove_real_file(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
        Ok(meta) if meta.is_file() && !meta.file_type().is_symlink() => {
            fs::remove_file(path).map_err(|e| e.to_string())
        }
        Ok(_) => Ok(()),
    }
}

fn remove_empty_dirs(dir: &Path) {
    let Ok(meta) = fs::symlink_metadata(dir) else {
        return;
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return;
    }
    if let Ok(rd) = fs::read_dir(dir) {
        for entry in rd.flatten() {
            let path = entry.path();
            if fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
            {
                remove_empty_dirs(&path);
            }
        }
    }
    let empty = fs::read_dir(dir)
        .ok()
        .is_some_and(|mut rd| rd.next().is_none());
    if empty {
        let _ = fs::remove_dir(dir);
    }
}

fn sweep_tmps(dir: &Path) {
    let Ok(rd) = fs::read_dir(dir) else { return };
    for entry in rd.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name.starts_with('.') && name.ends_with(".tmp") {
            let path = entry.path();
            if fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
            {
                let _ = fs::remove_file(path);
            }
        }
    }
}

fn json_value(vault_root: &Path, name: &str) -> Option<serde_json::Value> {
    let dir = vault_root.join(".grove");
    let dir_meta = fs::symlink_metadata(&dir).ok()?;
    if dir_meta.file_type().is_symlink() || !dir_meta.is_dir() {
        return None;
    }
    let full = dir.join(name);
    let meta = fs::symlink_metadata(&full).ok()?;
    if meta.file_type().is_symlink() || !meta.is_file() || meta.len() > 1_048_576 {
        return None;
    }
    let text = fs::read_to_string(full).ok()?;
    serde_json::from_str(&text).ok()
}

fn json_bool(vault_root: &Path, name: &str, key: &str) -> Option<bool> {
    json_value(vault_root, name)?.get(key)?.as_bool()
}

fn json_i64(vault_root: &Path, name: &str, key: &str) -> Option<i64> {
    json_value(vault_root, name)?.get(key)?.as_i64()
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
    let name = if name.is_empty() {
        "vault".to_string()
    } else {
        name
    };
    format!("{name}-{hash:016x}")
}

fn with_lock<T>(f: impl FnOnce() -> T) -> T {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    f()
}

static LOCK: Mutex<()> = Mutex::new(());

fn sender() -> Option<&'static Sender<Job>> {
    static TX: OnceLock<Option<Sender<Job>>> = OnceLock::new();
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        match std::thread::Builder::new()
            .name("file-recovery".into())
            .spawn(move || worker(rx))
        {
            Ok(_) => Some(tx),
            Err(err) => {
                eprintln!("file recovery: {err}");
                None
            }
        }
    })
    .as_ref()
}

fn worker(rx: mpsc::Receiver<Job>) {
    while let Ok(job) = rx.recv() {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            if let Err(err) = run_job(&job) {
                eprintln!("file recovery: {err}");
            }
        }));
    }
}

fn run_job(job: &Job) -> Result<(), String> {
    match job {
        Job::Saved {
            config_dir,
            vault_root,
            path,
            content,
            previous,
        } => {
            let store = Store::new(config_dir, vault_root);
            let policy = policy_from_vault(vault_root);
            record(
                &store,
                path,
                previous.as_deref(),
                content,
                now_ms(),
                &policy,
            )
        }
        Job::Renamed {
            config_dir,
            vault_root,
            from,
            to,
        } => {
            let store = Store::new(config_dir, vault_root);
            relocate(&store, from, to)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::tmp_dir;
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
    fn interval_keeps_one_snapshot_until_it_elapses() {
        let vault = tmp_dir("fr-interval-v");
        let hist = tmp_dir("fr-interval-h");
        fs::write(vault.path.join("A.md"), "on disk").unwrap();
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy {
            interval_ms: DEFAULT_INTERVAL_MS,
            ..fast()
        };
        let t0 = 1_700_000_000_000;
        record(&store, "A.md", Some("old"), "one", t0, &policy).unwrap();
        record(&store, "A.md", Some("one"), "two", t0 + 60_000, &policy).unwrap();
        assert_eq!(
            texts(&store, "A.md", t0 + 60_000, &policy),
            vec!["old".to_string()]
        );
        record(
            &store,
            "A.md",
            Some("two"),
            "three",
            t0 + DEFAULT_INTERVAL_MS,
            &policy,
        )
        .unwrap();
        assert_eq!(
            texts(&store, "A.md", t0 + DEFAULT_INTERVAL_MS, &policy),
            vec!["two".to_string(), "old".to_string()]
        );
        record(
            &store,
            "A.md",
            Some("two"),
            "again",
            t0 + DEFAULT_INTERVAL_MS * 2,
            &policy,
        )
        .unwrap();
        assert_eq!(
            texts(&store, "A.md", t0 + DEFAULT_INTERVAL_MS * 2, &policy).len(),
            2,
            "the same text adds nothing"
        );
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
        record(&store, "A.md", Some("old"), "v1", now - 8 * day, &policy).unwrap();
        record(&store, "A.md", Some("mid"), "v2", now - day, &policy).unwrap();
        record(&store, "A.md", Some("new"), "v3", now, &policy).unwrap();
        assert_eq!(
            texts(&store, "A.md", now, &policy),
            vec!["new".to_string(), "mid".to_string()]
        );
    }

    #[test]
    fn size_cap_drops_the_oldest_snapshots() {
        let vault = tmp_dir("fr-size-v");
        let hist = tmp_dir("fr-size-h");
        let store = Store::at(hist.path.clone(), vault.path.clone());
        let policy = Policy {
            interval_ms: 0,
            max_total_bytes: 25,
            max_note_bytes: 100,
            ..fast()
        };
        let body = |c: char| c.to_string().repeat(10);
        for (i, c) in ['a', 'b', 'c', 'd'].into_iter().enumerate() {
            record(
                &store,
                "A.md",
                Some(&body(c)),
                "next",
                (i as u64) + 1,
                &policy,
            )
            .unwrap();
        }
        let files = list(&store, 10, &policy).unwrap();
        let snaps = &files[0].snapshots;
        let total: u64 = snaps.iter().map(|s| s.size).sum();
        assert!(total <= 25, "{total}");
        assert_eq!(
            texts(&store, "A.md", 10, &policy),
            vec![body('d'), body('c')]
        );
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
        assert_eq!(
            texts(&store, "Sub/B.md", 10, &policy),
            vec!["from-a".to_string()]
        );
        relocate(&store, "Sub", "Other").unwrap();
        assert_eq!(
            texts(&store, "Other/B.md", 10, &policy),
            vec!["from-a".to_string()]
        );
        assert_eq!(
            texts(&store, "Other/C.md", 10, &policy),
            vec!["from-c".to_string()]
        );
        assert!(texts(&store, "Sub/B.md", 10, &policy).is_empty());

        record(&store, "Left.md", Some("left"), "x", 3, &policy).unwrap();
        record(&store, "Right.md", Some("right"), "y", 4, &policy).unwrap();
        relocate(&store, "Left.md", "Right.md").unwrap();
        let right = texts(&store, "Right.md", 10, &policy);
        assert!(
            right.contains(&"left".to_string()) && right.contains(&"right".to_string()),
            "{right:?}"
        );
        assert_eq!(
            files_under(&vault.path),
            before,
            "rename must not write in the vault"
        );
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
        assert_eq!(
            files_under(&vault.path),
            before,
            "a snapshot must not add a file in the vault"
        );
        fs::remove_file(&note).unwrap();
        assert_eq!(
            texts(&store, "A.md", 10, &fast()),
            vec!["saved".to_string()]
        );
        assert!(files_under(&vault.path)
            .iter()
            .all(|p| !p.ends_with(".snap")));
        assert!(!hist.path.starts_with(&vault.path));
    }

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
        record(&store, "A.md", Some("ok"), "y", 7, &fast()).unwrap();
        let snap = store.history_root.join("notes").join("A.md").join("8.snap");
        symlink(vault.path.join("secret"), &snap).unwrap();
        assert!(record(&store, "A.md", Some("next"), "y", 8, &fast()).is_err());
        assert_eq!(
            fs::read_to_string(vault.path.join("secret")).unwrap(),
            "secret"
        );
        assert!(fs::symlink_metadata(&snap)
            .unwrap()
            .file_type()
            .is_symlink());

        record(&store, "../A.md", Some("nope"), "y", 9, &fast()).unwrap();
        record(&store, "pic.png", Some("nope"), "y", 9, &fast()).unwrap();
        record(&store, ".trash/A.md", Some("nope"), "y", 9, &fast()).unwrap();
        assert_eq!(files_under(&vault.path), before);
        assert_eq!(read(&store, "A.md", 7).unwrap(), "ok");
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
        let result = after_success(save, || {
            record(&store, "A.md", Some("old"), "saved", 1, &fast())
        });
        assert!(result.is_ok());
        assert_eq!(fs::read_to_string(&note).unwrap(), "saved");
        assert_eq!(files_under(&vault.path), vec!["A.md".to_string()]);
    }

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
        assert_eq!(
            fs::read_to_string(target.path.join("secret")).unwrap(),
            "secret"
        );
    }

    #[test]
    fn policy_reads_settings_and_does_not_follow_a_symlinked_grove() {
        let vault = tmp_dir("fr-policy");
        let grove = vault.path.join(".grove");
        fs::create_dir(&grove).unwrap();
        fs::write(
            grove.join("core-plugins.json"),
            r#"{"file-recovery": false, "other": true}"#,
        )
        .unwrap();
        fs::write(
            grove.join("file-recovery.json"),
            r#"{"interval": 12, "retention": 9}"#,
        )
        .unwrap();
        let policy = policy_from_vault(&vault.path);
        assert!(!policy.enabled);
        assert_eq!(policy.interval_ms, 12 * 60 * 1000);
        assert_eq!(policy.retention_ms, 9 * 24 * 60 * 60 * 1000);
        fs::write(
            grove.join("file-recovery.json"),
            r#"{"interval": 0, "retention": 9999}"#,
        )
        .unwrap();
        let policy = policy_from_vault(&vault.path);
        assert_eq!(policy.interval_ms, DEFAULT_INTERVAL_MS);
        assert_eq!(policy.retention_ms, DEFAULT_RETENTION_MS);

        let outside = tmp_dir("fr-policy-out");
        fs::create_dir(outside.path.join(".grove")).unwrap();
        fs::write(
            outside.path.join(".grove").join("core-plugins.json"),
            r#"{"file-recovery": false}"#,
        )
        .unwrap();
        fs::remove_dir_all(&grove).unwrap();
        symlink(outside.path.join(".grove"), &grove).unwrap();
        assert!(policy_from_vault(&vault.path).enabled);

        let store = Store::at(tmp_dir("fr-policy-h").path.clone(), vault.path.clone());
        record(
            &store,
            "A.md",
            Some("x"),
            "y",
            1,
            &policy_from_vault(&vault.path),
        )
        .unwrap();
        // The symlinked settings are not read, so the plugin stays on and this snapshot is kept.
        // Rebuild a disabled policy and confirm it writes nothing.
        let off = Policy {
            enabled: false,
            ..fast()
        };
        record(&store, "B.md", Some("nope"), "y", 2, &off).unwrap();
        assert!(texts(&store, "B.md", 10, &fast()).is_empty());
    }

    #[test]
    fn write_note_reports_the_text_it_replaced() {
        let dir = tmp_dir("fr-basis");
        let mut vault = crate::vault::Vault::open(dir.path.clone()).unwrap();
        vault.create_note("A.md", "before\r\nline\r\n").unwrap();
        vault.write_note("A.md", "after\n").unwrap();
        let (path, previous) = vault.take_recovery_previous().unwrap();
        assert_eq!(path, "A.md");
        assert_eq!(previous.as_deref(), Some("before\nline\n"));
        vault.create_note("Bom.md", "\u{feff}before\n").unwrap();
        vault.write_note("Bom.md", "after\n").unwrap();
        assert_eq!(
            vault.take_recovery_previous().unwrap().1.as_deref(),
            Some("before\n")
        );
        vault.write_note("New.md", "fresh\n").unwrap();
        assert_eq!(vault.take_recovery_previous().unwrap().1, None);
    }

    #[test]
    fn a_snapshot_is_written_off_the_caller_and_not_in_the_vault() {
        let vault = tmp_dir("fr-async-v");
        let cfg = tmp_dir("fr-async-c");
        fs::write(vault.path.join("A.md"), "now").unwrap();
        let before = files_under(&vault.path);
        submit(Job::Saved {
            config_dir: cfg.path.clone(),
            vault_root: vault.path.clone(),
            path: "A.md".into(),
            content: "now".into(),
            previous: Some("before".into()),
        });
        let store = Store::new(&cfg.path, &vault.path);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut found = false;
        while std::time::Instant::now() < deadline {
            if texts(
                &store,
                "A.md",
                now_ms().saturating_add(1_000),
                &Policy::default(),
            )
            .first()
            .is_some_and(|t| t == "before")
            {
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
        let policy = Policy {
            max_note_bytes: 4,
            ..fast()
        };
        record(&store, "A.md", Some("hello"), "x", 1, &policy).unwrap();
        assert!(texts(&store, "A.md", 10, &policy).is_empty());
    }
}
