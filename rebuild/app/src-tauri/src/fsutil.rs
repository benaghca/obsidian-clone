//! Path checks and atomic file writes. User paths stay inside the vault.

use std::ffi::CString;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// `renameat2` flags. A missing-note restore must not replace a file that
/// appeared after the existence check. An expected restore exchanges so the
/// inode it displaces stays linked until that text is preserved.
const RENAME_NOREPLACE: u32 = 1;
const RENAME_EXCHANGE: u32 = 2;
const AT_FDCWD: i32 = -100;

extern "C" {
    fn renameat2(olddirfd: i32, oldpath: *const i8, newdirfd: i32, newpath: *const i8, flags: u32) -> i32;
}

/// Marker on temp files created by [`atomic_write`]. The watcher ignores these.
pub const TEMP_MARK: &str = ".grove-tmp";

/// The vault's own settings folder (Grove's `.obsidian/`). Hidden like the others: never
/// listed, searched, indexed or reported by the watcher; only the config commands touch it.
pub const CONFIG_DIR: &str = ".grove";

/// Cinder's settings folder. Hidden like the others. Only `read_foreign_config` reads
/// the one allowlisted file inside it.
pub const CINDER_DIR: &str = ".cinder";

const SKIP_DIRS: &[&str] = &[OBSIDIAN_DIR, ".git", ".trash", CONFIG_DIR, CINDER_DIR];

pub fn mtime_ms(md: &fs::Metadata) -> u64 {
    epoch_ms(md.modified())
}

/// When the file was created (its modified time where the file system doesn't keep that).
pub fn ctime_ms(md: &fs::Metadata) -> u64 {
    epoch_ms(md.created().or_else(|_| md.modified()))
}

fn epoch_ms(time: io::Result<SystemTime>) -> u64 {
    time.ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
        .unwrap_or(0)
}

pub fn is_ignored_rel(rel: &str) -> bool {
    rel.split('/').any(ignored_component)
}

fn ignored_component(name: &str) -> bool {
    SKIP_DIRS.contains(&name) || name.contains(TEMP_MARK)
}

/// Vault-relative path using `/`, rejecting escapes and hidden vault folders.
pub fn normalize_rel(rel: &str) -> Result<String, String> {
    if rel.is_empty()
        || rel.starts_with('/')
        || rel.contains('\\')
        || rel.contains('\0')
        || rel.contains(':')
        || rel
            .split('/')
            .any(|c| c.is_empty() || c == "." || c == ".." || ignored_component(c))
    {
        return Err(format!("invalid path: {rel}"));
    }
    Ok(rel.to_string())
}

/// `(relative, absolute)` for a user path, after symlink checks.
pub fn resolve_in_vault(root: &Path, rel: &str) -> Result<(String, PathBuf), String> {
    let rel = normalize_rel(rel)?;
    let full = root.join(&rel);
    ensure_inside(root, &full)?;
    Ok((rel, full))
}

/// Vault-relative form of an absolute path, or `None` when it is outside or ignored.
pub fn rel_of(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    if rel.as_os_str().is_empty() {
        return None;
    }
    let s = rel
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect::<Vec<_>>()
        .join("/");
    (!s.is_empty() && !is_ignored_rel(&s)).then_some(s)
}

fn ensure_inside(root: &Path, full: &Path) -> Result<(), String> {
    let mut probe = full.to_path_buf();
    loop {
        if probe.exists() {
            let real = probe.canonicalize().map_err(|e| e.to_string())?;
            if !real.starts_with(root) {
                return Err(format!("invalid path: {}", full.display()));
            }
            return Ok(());
        }
        if !probe.pop() {
            return Err(format!("invalid path: {}", full.display()));
        }
    }
}

/// Largest settings file the config commands read or write.
pub const CONFIG_MAX_BYTES: usize = 1 << 20;

/// Obsidian's settings folder. Hidden like the others; the config commands reach only the
/// files in [`OBSIDIAN_FILES`], as `obsidian/<name>`.
pub const OBSIDIAN_DIR: &str = ".obsidian";

/// The `.obsidian/` files Grove reads, and writes back when a setting in one changes in
/// Grove. Obsidian's other files (workspace, plugins, themes, snippets) are never touched.
pub const OBSIDIAN_FILES: &[&str] = &[
    "app.json",
    "appearance.json",
    "backlink.json",
    "bookmarks.json",
    "canvas.json",
    "core-plugins.json",
    "daily-notes.json",
    "graph.json",
    "hotkeys.json",
    "note-composer.json",
    "templates.json",
    "types.json",
];

/// The error for an `obsidian/` name in a vault without a `.obsidian` folder. The front end
/// reads it as "not an Obsidian vault"; the folder is never created.
pub const NO_OBSIDIAN: &str = "no-obsidian-folder";

/// Absolute path of a settings file in the vault's config folder. `name` must be a plain
/// lower-case file name ending in `.json` (`app.json`, `core-plugins.json`): no folders, no
/// dots before the extension, so nothing outside `.grove/` can be named. The folder itself
/// must not lead outside the vault (a symlinked `.grove` is refused).
///
/// `obsidian/<name>` names one of [`OBSIDIAN_FILES`] in `.obsidian/` instead. That folder must
/// already exist as a real folder in the vault ([`NO_OBSIDIAN`] otherwise).
pub fn config_file(root: &Path, name: &str) -> Result<PathBuf, String> {
    if let Some(file) = name.strip_prefix("obsidian/") {
        if !OBSIDIAN_FILES.contains(&file) {
            return Err(format!("invalid config name: {name}"));
        }
        let dir = root.join(OBSIDIAN_DIR);
        match fs::symlink_metadata(&dir) {
            Ok(md) if md.is_dir() => {}
            Ok(_) => return Err(format!("invalid config name: {name}")),
            Err(_) => return Err(NO_OBSIDIAN.into()),
        }
        let full = dir.join(file);
        ensure_inside(root, &full)?;
        return Ok(full);
    }
    let stem = name
        .strip_suffix(".json")
        .ok_or_else(|| format!("invalid config name: {name}"))?;
    let valid = !stem.is_empty()
        && stem.len() <= 64
        && stem
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !valid {
        return Err(format!("invalid config name: {name}"));
    }
    let full = root.join(CONFIG_DIR).join(name);
    ensure_inside(root, &full)?;
    Ok(full)
}

/// Absolute path of the one allowlisted foreign settings file, `cinder`/`settings.json`
/// (`.cinder/settings.json`). Every other pair is refused (Obsidian's files are read live
/// through [`config_file`]). The folder must not lead outside the vault (a symlinked
/// `.cinder` is refused), same as [`config_file`].
pub fn foreign_config_file(root: &Path, source: &str, name: &str) -> Result<PathBuf, String> {
    let dir = match (source, name) {
        ("cinder", "settings.json") => CINDER_DIR,
        _ => return Err(format!("invalid foreign config: {source}/{name}")),
    };
    let full = root.join(dir).join(name);
    ensure_inside(root, &full)?;
    Ok(full)
}

/// Metadata of the temp file Grove finished, taken before that file is renamed
/// onto `path`. A later stat of `path` can describe someone else's replace.
pub struct WriteReceipt {
    metadata: fs::Metadata,
}

impl WriteReceipt {
    pub fn metadata(&self) -> &fs::Metadata {
        &self.metadata
    }
}

/// Write `bytes` via a temp file in the same directory, then rename over `path`, keeping the
/// old file's permissions. The file is synced before the rename. The receipt is that temp
/// file, not a stat of `path` after the rename.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> io::Result<WriteReceipt> {
    replace(path, bytes, false)
}

/// [`atomic_write`], then the folder is synced as well, so the rename itself survives a power
/// loss (KANBAN_PLAN §4.3). That doubles a write's cost on a real disk (about 4 → 9 ms on
/// btrfs), so only `set_property`, which runs off the GTK thread, uses it; note and settings
/// saves run on the main thread and keep the plain write.
pub fn atomic_write_durable(path: &Path, bytes: &[u8]) -> io::Result<WriteReceipt> {
    replace(path, bytes, true)
}

fn replace(path: &Path, bytes: &[u8], sync_dir: bool) -> io::Result<WriteReceipt> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    // Opened before the rename: a folder that can't be opened must fail before the note changes.
    #[cfg(unix)]
    let directory = if sync_dir {
        Some(fs::File::open(
            path.parent()
                .filter(|p| !p.as_os_str().is_empty())
                .unwrap_or(Path::new(".")),
        )?)
    } else {
        None
    };
    #[cfg(not(unix))]
    let _ = sync_dir;
    let tmp = temp_path_for(path);
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    #[cfg(test)]
    let mut leave_temp = false;
    let write_res = (|| -> io::Result<WriteReceipt> {
        let permissions = match fs::metadata(path) {
            Ok(old) => Some(old.permissions()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        file.write_all(bytes)?;
        if let Some(permissions) = permissions {
            file.set_permissions(permissions)?;
        }
        sync_file(&file)?;
        // The inode, mtime, and size rename will publish. Taken before the
        // rename so a replace of `path` cannot be adopted as this write.
        let written = file.metadata()?;
        // A killed process stops here or after the rename. The hook exists only in test
        // builds: release `replace` does not read it and does not branch on it.
        #[cfg(test)]
        if take_crash(CrashPoint::BeforeRename) {
            leave_temp = true;
            return Err(io::Error::new(
                io::ErrorKind::Other,
                "injected crash before rename",
            ));
        }
        fs::rename(&tmp, path)?;
        #[cfg(test)]
        if take_crash(CrashPoint::BeforeDirSync) {
            leave_temp = true;
            return Err(io::Error::new(
                io::ErrorKind::Other,
                "injected crash before directory sync",
            ));
        }
        #[cfg(unix)]
        if let Some(directory) = &directory {
            sync_file(directory)?;
        }
        // Test builds only. Fires after publication, before the caller records
        // the receipt, so a replace here is not this write.
        #[cfg(test)]
        fire_after_publish(path);
        Ok(WriteReceipt { metadata: written })
    })();
    drop(file);
    if write_res.is_err() {
        // An injected crash leaves the temp for the open-time sweep, as a dead process would.
        #[cfg(test)]
        if leave_temp {
            return write_res;
        }
        let _ = fs::remove_file(&tmp);
    }
    write_res
}

fn rename_with(from: &Path, to: &Path, flags: u32) -> io::Result<()> {
    let from_c = CString::new(from.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "nul in path"))?;
    let to_c = CString::new(to.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "nul in path"))?;
    if unsafe { renameat2(AT_FDCWD, from_c.as_ptr(), AT_FDCWD, to_c.as_ptr(), flags) } < 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

fn noreplace_rename(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(test)]
    if let Some(errno) = REFUSE_NOREPLACE.with(|slot| slot.get()) {
        return Err(io::Error::from_raw_os_error(errno));
    }
    rename_with(from, to, RENAME_NOREPLACE)
}

/// Write `bytes` to a temp file next to `path` and sync it. The caller publishes it.
fn stage_temp(path: &Path, bytes: &[u8]) -> io::Result<(PathBuf, fs::File, fs::Metadata)> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let tmp = temp_path_for(path);
    let mut file = OpenOptions::new().write(true).create_new(true).open(&tmp)?;
    let staged = (|| -> io::Result<fs::Metadata> {
        let permissions = match fs::metadata(path) {
            Ok(old) => Some(old.permissions()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        file.write_all(bytes)?;
        if let Some(permissions) = permissions {
            file.set_permissions(permissions)?;
        }
        sync_file(&file)?;
        file.metadata()
    })();
    match staged {
        Ok(metadata) => Ok((tmp, file, metadata)),
        Err(err) => {
            drop(file);
            let _ = fs::remove_file(&tmp);
            Err(err)
        }
    }
}

/// Errnos from `renameat2` on a filesystem that does not support its flags: EINVAL (NFS,
/// FUSE without rename2, 9p), ENOSYS, EOPNOTSUPP.
fn flag_refused(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(22 | 38 | 95))
}

/// [`publish_noreplace`] where `RENAME_NOREPLACE` is refused. A hard link does not replace
/// either, and NFS supports it. Without hard links, the last resort is main's create: the
/// path is checked again, then the synced temp is renamed onto it. An existing file is
/// always an `AlreadyExists` error and stays as it is.
fn publish_without_noreplace(tmp: &Path, path: &Path) -> io::Result<()> {
    match hard_link(tmp, path) {
        Ok(()) => return Ok(()),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => return Err(err),
        Err(_) => {}
    }
    match fs::symlink_metadata(path) {
        Ok(_) => return Err(io::Error::from_raw_os_error(17)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }
    fs::rename(tmp, path)
}

fn hard_link(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(test)]
    if let Some(errno) = REFUSE_HARD_LINK.with(|slot| slot.get()) {
        return Err(io::Error::from_raw_os_error(errno));
    }
    fs::hard_link(from, to)
}

/// Publish `bytes` only when `path` is absent. An existing file, including one
/// created after this temp was written, is left in place. On a filesystem without
/// `RENAME_NOREPLACE` it falls back to a hard link, then to main's rename.
pub fn publish_noreplace(path: &Path, bytes: &[u8]) -> io::Result<WriteReceipt> {
    let (tmp, file, metadata) = stage_temp(path, bytes)?;
    drop(file);
    #[cfg(test)]
    if take_crash(CrashPoint::BeforeRename) {
        return Err(io::Error::new(io::ErrorKind::Other, "injected crash before rename"));
    }
    #[cfg(test)]
    fire_before_rename(path);
    let published = match noreplace_rename(&tmp, path) {
        Err(err) if flag_refused(&err) => {
            let fallback = publish_without_noreplace(&tmp, path);
            // After a hard link the temp is a second name; after a rename it is already gone.
            let _ = fs::remove_file(&tmp);
            fallback
        }
        other => other,
    };
    match published {
        Ok(()) => {
            #[cfg(test)]
            fire_after_publish(path);
            Ok(WriteReceipt { metadata })
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            Err(err)
        }
    }
}

/// Exchange `bytes` onto `path`. The inode that was at `path` stays at the
/// returned temp path until the caller preserves it or puts it back.
pub fn publish_exchange(path: &Path, bytes: &[u8]) -> io::Result<(WriteReceipt, PathBuf)> {
    let (tmp, file, metadata) = stage_temp(path, bytes)?;
    drop(file);
    #[cfg(test)]
    if take_crash(CrashPoint::BeforeRename) {
        return Err(io::Error::new(io::ErrorKind::Other, "injected crash before rename"));
    }
    #[cfg(test)]
    fire_before_rename(path);
    match rename_with(&tmp, path, RENAME_EXCHANGE) {
        Ok(()) => {
            #[cfg(test)]
            fire_after_publish(path);
            Ok((WriteReceipt { metadata }, tmp))
        }
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            Err(err)
        }
    }
}

/// Swap the two paths. Used to put a displaced inode back when it could not be preserved.
pub fn exchange_paths(left: &Path, right: &Path) -> io::Result<()> {
    rename_with(left, right, RENAME_EXCHANGE)
}

/// Where a test build aborts [`atomic_write`] / [`atomic_write_durable`]. Release builds have
/// neither the flag nor the checks.
#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CrashPoint {
    /// Temp file is complete and synced. The note is still the old bytes.
    BeforeRename,
    /// The note is already the new bytes. The folder has not been synced.
    BeforeDirSync,
}

#[cfg(test)]
thread_local! {
    static CRASH_AT: std::cell::Cell<Option<CrashPoint>> = const { std::cell::Cell::new(None) };
    static EXIT_ON_CRASH: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

/// Arm the next write on this thread. `None` disarms it. The point fires once.
#[cfg(test)]
pub fn crash_at(point: Option<CrashPoint>) {
    CRASH_AT.with(|slot| slot.set(point));
    EXIT_ON_CRASH.with(|slot| slot.set(false));
}

/// Child-process tests stop without unwinding, cleanup, or returning to the writer.
#[cfg(test)]
pub fn crash_process_at(point: CrashPoint) {
    crash_at(Some(point));
    EXIT_ON_CRASH.with(|slot| slot.set(true));
}

/// Runs once, after a successful publish, before [`atomic_write`] returns.
/// Release builds have no hook. The hook must not call [`atomic_write`].
#[cfg(test)]
pub fn after_publish(hook: Option<Box<dyn FnMut(&Path)>>) {
    AFTER_PUBLISH.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
thread_local! {
    static AFTER_PUBLISH: std::cell::RefCell<Option<Box<dyn FnMut(&Path)>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn fire_after_publish(path: &Path) {
    AFTER_PUBLISH.with(|slot| {
        if let Some(mut hook) = slot.borrow_mut().take() {
            hook(path);
        }
    });
}

/// Runs once, after the temp file is synced and before it is published.
/// A test uses this to put another file at `path` in that window.
/// Release builds have no hook.
#[cfg(test)]
pub fn before_rename(hook: Option<Box<dyn FnMut(&Path)>>) {
    BEFORE_RENAME.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
thread_local! {
    static BEFORE_RENAME: std::cell::RefCell<Option<Box<dyn FnMut(&Path)>>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn fire_before_rename(path: &Path) {
    BEFORE_RENAME.with(|slot| {
        if let Some(mut hook) = slot.borrow_mut().take() {
            hook(path);
        }
    });
}

#[cfg(test)]
thread_local! {
    static REFUSE_NOREPLACE: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
    static REFUSE_HARD_LINK: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
}

/// Tests only: [`publish_noreplace`] gets this errno from `renameat2` instead of calling it,
/// as on a filesystem that refuses `RENAME_NOREPLACE` (NFS, FUSE, 9p). `None` clears it.
#[cfg(test)]
pub fn refuse_noreplace(errno: Option<i32>) {
    REFUSE_NOREPLACE.with(|slot| slot.set(errno));
}

/// Tests only: the hard-link fallback of [`publish_noreplace`] fails with this errno.
#[cfg(test)]
pub fn refuse_hard_link(errno: Option<i32>) {
    REFUSE_HARD_LINK.with(|slot| slot.set(errno));
}

#[cfg(test)]
fn take_crash(point: CrashPoint) -> bool {
    CRASH_AT.with(|slot| {
        if slot.get() == Some(point) {
            slot.set(None);
            if EXIT_ON_CRASH.with(|slot| slot.replace(false)) {
                std::process::exit(86);
            }
            true
        } else {
            false
        }
    })
}

#[cfg(test)]
thread_local! { static SYNC_TIME: std::cell::Cell<std::time::Duration> = const { std::cell::Cell::new(std::time::Duration::ZERO) }; }
#[cfg(test)]
pub fn sync_time() -> std::time::Duration {
    SYNC_TIME.with(|v| v.get())
}
fn sync_file(file: &fs::File) -> io::Result<()> {
    #[cfg(test)]
    let start = std::time::Instant::now();
    let result = file.sync_all();
    #[cfg(test)]
    SYNC_TIME.with(|v| v.set(v.get() + start.elapsed()));
    result
}
/// Unix exposes directory fsync; std has no equivalent on other targets.
fn sync_parent(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        let parent = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        sync_file(&fs::File::open(parent)?)?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// Remove abandoned write temps without following links or deleting active writes.
/// Each live process owns temps bearing its PID; startup never steals those files.
pub fn sweep_temps(root: &Path) -> io::Result<usize> {
    let mut removed = 0;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if kind.is_dir() {
            // Hidden folders Grove does not write into. `.grove` is the exception:
            // settings saves leave temps there, and those are swept.
            let skipped = SKIP_DIRS.contains(&name.as_ref()) && name.as_ref() != CONFIG_DIR;
            if !skipped {
                removed += sweep_temps(&entry.path())?;
            }
        } else if let Some(pid) = kind.is_file().then(|| temp_owner(&name)).flatten() {
            let live = pid == std::process::id()
                || cfg!(target_os = "linux") && Path::new("/proc").join(pid.to_string()).exists();
            if !live {
                fs::remove_file(entry.path())?;
                removed += 1;
            }
        }
    }
    if removed > 0 {
        sync_parent(&root.join("cleanup"))?;
    }
    Ok(removed)
}

/// The process that made a temp, when `name` is exactly [`temp_path_for`]'s
/// `.{name}.{pid}.{nanos}.grove-tmp`. Any other file is not Grove's and is never swept.
fn temp_owner(name: &str) -> Option<u32> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (rest, nanos) = name.strip_suffix(TEMP_MARK)?.rsplit_once('.')?;
    let (rest, pid) = rest.rsplit_once('.')?;
    (rest.len() > 1 && rest.starts_with('.') && digits(nanos) && digits(pid))
        .then(|| pid.parse().ok())
        .flatten()
}

fn temp_path_for(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    parent.join(format!(".{name}.{}.{nanos}{TEMP_MARK}", std::process::id()))
}

/// Create one new empty vault folder. The parent must already be a directory.
/// An empty path, a missing parent, and a path that already exists are refused,
/// so nothing is overwritten and no missing parents are created.
pub fn create_vault_dir(path: &str) -> Result<PathBuf, String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("empty path".into());
    }
    let raw = expand_user(trimmed);
    if raw.as_os_str().is_empty() {
        return Err("empty path".into());
    }
    match raw.parent() {
        Some(parent) if !parent.as_os_str().is_empty() && parent.is_dir() => {}
        _ => return Err(format!("parent is not a folder: {}", raw.display())),
    }
    if raw.exists() {
        return Err(format!("already exists: {}", raw.display()));
    }
    fs::create_dir(&raw).map_err(|err| err.to_string())?;
    Ok(raw)
}

/// `~` and `~/...` expand from `HOME`. Anything else is used as given.
pub fn expand_user(path: &str) -> PathBuf {
    if path == "~" || path.starts_with("~/") {
        if let Some(home) = std::env::var_os("HOME") {
            let mut p = PathBuf::from(home);
            if path.len() > 2 {
                p.push(&path[2..]);
            }
            return p;
        }
    }
    PathBuf::from(path)
}

#[cfg(test)]
pub struct Tmp {
    pub path: PathBuf,
}

#[cfg(test)]
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[cfg(test)]
pub fn tmp_dir(label: &str) -> Tmp {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let n = N.fetch_add(1, Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!("grove-{label}-{}-{n}", std::process::id()));
    let _ = fs::remove_dir_all(&path);
    fs::create_dir_all(&path).unwrap();
    Tmp { path }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn create_vault_dir_makes_a_new_folder_and_refuses_to_clobber() {
        let parent = tmp_dir("vault-parent");
        let path = parent.path.join("Fresh Vault");
        let made = create_vault_dir(&path.to_string_lossy()).unwrap();
        assert!(made.is_dir());
        assert_eq!(made, path);
        let err = create_vault_dir(&path.to_string_lossy()).unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        let names: Vec<_> = fs::read_dir(&parent.path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, vec![std::ffi::OsString::from("Fresh Vault")]);
    }

    #[test]
    fn create_vault_dir_refuses_a_missing_parent_and_an_empty_path() {
        let parent = tmp_dir("vault-missing");
        let missing = parent.path.join("nope").join("Fresh");
        let err = create_vault_dir(&missing.to_string_lossy()).unwrap_err();
        assert!(err.contains("parent is not a folder"), "{err}");
        assert!(!parent.path.join("nope").exists());
        let empty = create_vault_dir("  ").unwrap_err();
        assert!(empty.contains("empty"), "{empty}");
    }

    #[test]
    fn atomic_write_replaces_and_leaves_no_temp() {
        let dir = tmp_dir("atomic");
        let path = dir.path.join("nested").join("note.md");
        atomic_write(&path, "one".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "one");
        atomic_write(&path, "héllo 🌟".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "héllo 🌟");

        let names: Vec<_> = walk_names(&dir.path);
        assert!(
            names.iter().all(|n| !n.contains(TEMP_MARK)),
            "temp files left behind: {names:?}"
        );
        assert_eq!(names, vec!["nested".to_string(), "note.md".to_string()]);
    }

    #[test]
    fn failed_atomic_replace_cleans_its_temp_and_preserves_the_destination() {
        let dir = tmp_dir("atomic-failure");
        let destination = dir.path.join("folder.md");
        fs::create_dir(&destination).unwrap();
        fs::write(destination.join("kept"), "unchanged").unwrap();
        assert!(atomic_write(&destination, b"new").is_err());
        assert_eq!(
            fs::read_to_string(destination.join("kept")).unwrap(),
            "unchanged"
        );
        assert!(walk_names(&dir.path)
            .iter()
            .all(|name| !name.contains(TEMP_MARK)));
    }

    #[cfg(unix)]
    #[test]
    fn plain_and_durable_writes_keep_the_old_files_mode() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp_dir("atomic-mode");
        let path = dir.path.join("note.md");
        fs::write(&path, "old").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o640)).unwrap();
        atomic_write(&path, b"one").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        atomic_write_durable(&path, b"two").unwrap();
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o640
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        assert!(walk_names(&dir.path)
            .iter()
            .all(|name| !name.contains(TEMP_MARK)));
    }

    #[test]
    fn normalize_rejects_escapes_and_hidden_roots() {
        assert_eq!(normalize_rel("a/b.md").unwrap(), "a/b.md");
        assert_eq!(normalize_rel(".hidden.md").unwrap(), ".hidden.md");
        for bad in [
            "",
            "/etc/passwd",
            "../x.md",
            "a/../../x",
            "a/../x.md",
            ".trash/x.md",
            "a/.git/config",
            ".obsidian/app.json",
            ".grove/app.json",
            ".cinder/settings.json",
            ".cinder/README.md",
            "notes/.cinder/x.md",
            r"a\b",
            "C:/x",
            "a//b",
            "foo/.grove-tmp",
        ] {
            assert!(normalize_rel(bad).is_err(), "{bad} should be rejected");
        }
    }

    #[test]
    fn config_file_names_stay_in_the_config_folder() {
        let dir = tmp_dir("config-name");
        let root = dir.path.canonicalize().unwrap();
        assert_eq!(
            config_file(&root, "app.json").unwrap(),
            root.join(".grove").join("app.json")
        );
        assert!(config_file(&root, "core-plugins.json").is_ok());
        for bad in [
            "",
            ".json",
            "app",
            "app.txt",
            "App.json",
            "a.b.json",
            "../app.json",
            "x/app.json",
            "/etc/passwd.json",
            "app.json/",
            r"a\b.json",
            "app .json",
        ] {
            assert!(config_file(&root, bad).is_err(), "{bad} should be rejected");
        }
    }

    #[cfg(unix)]
    #[test]
    fn config_folder_symlinked_outside_is_refused() {
        let dir = tmp_dir("config-link");
        let outside = tmp_dir("config-outside");
        let root = dir.path.canonicalize().unwrap();
        std::os::unix::fs::symlink(&outside.path, root.join(CONFIG_DIR)).unwrap();
        assert!(config_file(&root, "app.json").is_err());
    }

    #[test]
    fn foreign_config_file_is_a_fixed_allowlist() {
        let dir = tmp_dir("foreign-name");
        let root = dir.path.canonicalize().unwrap();
        assert_eq!(
            foreign_config_file(&root, "cinder", "settings.json").unwrap(),
            root.join(".cinder").join("settings.json")
        );
        for (source, name) in [
            ("obsidian", "daily-notes.json"),
            ("obsidian", "templates.json"),
            ("obsidian", "app.json"),
            ("cinder", "settings.md"),
            ("cinder", "README.md"),
            ("cinder", "app.json"),
            ("cinder", "daily-notes.json"),
            ("obsidian", "settings.json"),
            ("obsidian", "community-plugins.json"),
            ("obsidian", "appearance.json"),
            ("obsidian", "App.json"),
            ("obsidian", "daily-notes.JSON"),
            ("Cinder", "settings.json"),
            ("", "settings.json"),
            ("cinder", ""),
            ("cinder", "../settings.json"),
            ("cinder", "settings.json/../../x"),
            ("../cinder", "settings.json"),
            ("notion", "settings.json"),
            ("grove", "app.json"),
        ] {
            assert!(
                foreign_config_file(&root, source, name).is_err(),
                "{source}/{name} should be refused"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn foreign_config_symlinked_outside_is_refused() {
        let dir = tmp_dir("foreign-link");
        let outside = tmp_dir("foreign-outside");
        let root = dir.path.canonicalize().unwrap();
        fs::write(outside.path.join("settings.json"), "{\"from\":\"outside\"}").unwrap();
        fs::write(outside.path.join("secret.json"), "{\"from\":\"outside\"}").unwrap();
        std::os::unix::fs::symlink(&outside.path, root.join(CINDER_DIR)).unwrap();
        assert!(foreign_config_file(&root, "cinder", "settings.json").is_err());
        fs::create_dir(root.join(".obsidian")).unwrap();
        std::os::unix::fs::symlink(
            outside.path.join("secret.json"),
            root.join(".obsidian").join("app.json"),
        )
        .unwrap();
        assert!(config_file(&root, "obsidian/app.json").is_err());
    }

    #[test]
    fn obsidian_names_reach_only_the_allowlist_and_never_make_the_folder() {
        let dir = tmp_dir("obsidian-name");
        let root = dir.path.canonicalize().unwrap();
        assert_eq!(config_file(&root, "obsidian/app.json").unwrap_err(), NO_OBSIDIAN);
        assert!(!root.join(".obsidian").exists());
        fs::create_dir(root.join(".obsidian")).unwrap();
        for name in OBSIDIAN_FILES {
            assert_eq!(
                config_file(&root, &format!("obsidian/{name}")).unwrap(),
                root.join(".obsidian").join(name)
            );
        }
        for bad in [
            "obsidian/workspace.json",
            "obsidian/community-plugins.json",
            "obsidian/plugins/x/data.json",
            "obsidian/../app.json",
            "obsidian/App.json",
            "obsidian/",
            "obsidian",
            "Obsidian/app.json",
            "obsidian/themes/x.json",
        ] {
            assert!(config_file(&root, bad).is_err(), "{bad} should be refused");
        }
        // A file where the folder should be is not an Obsidian vault either, and is left alone.
        let other = tmp_dir("obsidian-file");
        let other_root = other.path.canonicalize().unwrap();
        fs::write(other_root.join(".obsidian"), "x").unwrap();
        assert!(config_file(&other_root, "obsidian/app.json").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn obsidian_folder_symlinked_away_is_refused() {
        let dir = tmp_dir("obsidian-link");
        let outside = tmp_dir("obsidian-outside");
        let root = dir.path.canonicalize().unwrap();
        std::os::unix::fs::symlink(&outside.path, root.join(OBSIDIAN_DIR)).unwrap();
        assert!(config_file(&root, "obsidian/app.json").is_err());
    }

    #[test]
    fn sweep_skips_cinder_and_still_cleans_grove() {
        let dir = tmp_dir("sweep-cinder");
        let dead = format!(".note.md.{}.1{TEMP_MARK}", u32::MAX);
        fs::create_dir_all(dir.path.join(".cinder")).unwrap();
        fs::create_dir_all(dir.path.join(".obsidian")).unwrap();
        fs::create_dir_all(dir.path.join(CONFIG_DIR)).unwrap();
        fs::write(dir.path.join(".cinder").join(&dead), "keep").unwrap();
        fs::write(dir.path.join(".obsidian").join(&dead), "keep").unwrap();
        fs::write(dir.path.join(CONFIG_DIR).join(&dead), "drop").unwrap();
        assert_eq!(sweep_temps(&dir.path).unwrap(), 1);
        assert!(dir.path.join(".cinder").join(&dead).is_file());
        assert!(dir.path.join(".obsidian").join(&dead).is_file());
        assert!(!dir.path.join(CONFIG_DIR).join(&dead).exists());
    }

    fn walk_names(root: &Path) -> Vec<String> {
        let mut out = Vec::new();
        visit(root, &mut out);
        out.sort();
        out
    }

    fn visit(dir: &Path, out: &mut Vec<String>) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            out.push(entry.file_name().to_string_lossy().into_owned());
            if entry.file_type().unwrap().is_dir() {
                visit(&entry.path(), out);
            }
        }
    }
}
