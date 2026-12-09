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
    fn localtime_r(time: *const i64, out: *mut Tm) -> *mut Tm;
}

/// C `struct tm` (glibc and musl on 64-bit Linux), for the local date in a copy's name.
#[repr(C)]
struct Tm {
    sec: i32,
    min: i32,
    hour: i32,
    mday: i32,
    mon: i32,
    year: i32,
    wday: i32,
    yday: i32,
    isdst: i32,
    gmtoff: std::ffi::c_long,
    zone: *const std::ffi::c_char,
}

/// Marker on temp files created by [`atomic_write`]. The watcher ignores these.
pub const TEMP_MARK: &str = ".grove-tmp";

/// Marker on a file an editor save set aside: the bytes it exchanged off a note, or the note it
/// moved aside to check. Ignored like a temp, but never swept: [`recover_asides`] puts it back or
/// keeps it as a conflicted copy when the vault is next opened (S1208 RA review r3).
pub const ASIDE_MARK: &str = ".grove-aside";

/// The vault's own settings folder (Grove's `.obsidian/`). Hidden like the others: never
/// listed, searched, indexed or reported by the watcher; only the config commands touch it.
pub const CONFIG_DIR: &str = ".grove";

/// Cinder's settings folder. Hidden like the others. Only `read_foreign_config` reads
/// the one allowlisted file inside it.
pub const CINDER_DIR: &str = ".cinder";

const SKIP_DIRS: &[&str] = &[".obsidian", ".git", ".trash", CONFIG_DIR, CINDER_DIR];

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
    SKIP_DIRS.contains(&name) || name.contains(TEMP_MARK) || name.ends_with(ASIDE_MARK)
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

/// Absolute path of a settings file in the vault's config folder. `name` must be a plain
/// lower-case file name ending in `.json` (`app.json`, `core-plugins.json`): no folders, no
/// dots before the extension, so nothing outside `.grove/` can be named. The folder itself
/// must not lead outside the vault (a symlinked `.grove` is refused).
pub fn config_file(root: &Path, name: &str) -> Result<PathBuf, String> {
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

/// Absolute path of one allowlisted foreign settings file. The only pairs are
/// `cinder`/`settings.json` (`.cinder/settings.json`) and `obsidian` with
/// `daily-notes.json`, `templates.json` or `app.json` (under `.obsidian/`).
/// Every other pair is refused. The folder must not lead outside the vault
/// (a symlinked `.cinder` or `.obsidian` is refused), same as [`config_file`].
pub fn foreign_config_file(root: &Path, source: &str, name: &str) -> Result<PathBuf, String> {
    let dir = match (source, name) {
        ("cinder", "settings.json") => CINDER_DIR,
        ("obsidian", "daily-notes.json" | "templates.json" | "app.json") => ".obsidian",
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
    stage_at(path, temp_path_for(path), bytes)
}

/// [`stage_temp`] at a given new name (created exclusively).
fn stage_at(path: &Path, tmp: PathBuf, bytes: &[u8]) -> io::Result<(PathBuf, fs::File, fs::Metadata)> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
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
/// either, and NFS supports it. Without hard links (FAT, some FUSE), the bytes are written into
/// a file created with `O_EXCL`, which no file system lets replace an existing one; nothing is
/// renamed onto the path (S1208 RA review r3: a check followed by a rename could replace a file
/// created in between). An existing file is always an `AlreadyExists` error and stays as it is.
fn publish_without_noreplace(tmp: &Path, path: &Path) -> io::Result<()> {
    match hard_link(tmp, path) {
        Ok(()) => return Ok(()),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => return Err(err),
        Err(_) => {}
    }
    let bytes = fs::read(tmp)?;
    #[cfg(test)]
    fire_step("last-resort", path);
    create_exclusive(path, &bytes)
}

/// Write `bytes` into a new file at `path`, created only if nothing is there, and synced. If
/// another writer renames its file onto the path before the sync is done, that is reported as
/// `AlreadyExists`: the path holds their file, not these bytes.
fn create_exclusive(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new().write(true).create_new(true).open(path)?;
    if let Ok(md) = fs::metadata(path) {
        let _ = file.set_permissions(md.permissions());
    }
    file.write_all(bytes)?;
    sync_file(&file)?;
    sync_parent(path)?;
    use std::os::unix::fs::MetadataExt;
    let mine = file.metadata()?;
    match fs::symlink_metadata(path) {
        Ok(now) if now.ino() == mine.ino() && now.dev() == mine.dev() => Ok(()),
        Ok(_) => Err(io::Error::from_raw_os_error(17)),
        Err(err) => Err(err),
    }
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
    exchange_from(path, stage_temp(path, bytes)?)
}

/// [`publish_exchange`], staged at an aside name ([`ASIDE_MARK`]): after the exchange that name
/// holds the note's previous bytes, and a crash before the caller releases them leaves them for
/// [`recover_asides`] instead of the temp sweep (S1208 RA review r3).
pub fn publish_exchange_aside(path: &Path, bytes: &[u8]) -> io::Result<(WriteReceipt, PathBuf)> {
    exchange_from(path, stage_at(path, aside_path(path), bytes)?)
}

fn exchange_from(path: &Path, staged: (PathBuf, fs::File, fs::Metadata)) -> io::Result<(WriteReceipt, PathBuf)> {
    let (tmp, file, metadata) = staged;
    drop(file);
    #[cfg(test)]
    if take_crash(CrashPoint::BeforeRename) {
        return Err(io::Error::new(io::ErrorKind::Other, "injected crash before rename"));
    }
    #[cfg(test)]
    fire_before_rename(path);
    #[cfg(test)]
    if let Some(errno) = REFUSE_EXCHANGE.with(|slot| slot.get()) {
        let _ = fs::remove_file(&tmp);
        return Err(io::Error::from_raw_os_error(errno));
    }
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

/// Move `from` to `to` only when nothing is at `to`; an existing file is an `AlreadyExists`
/// error and both stay as they are. Without `RENAME_NOREPLACE` it falls back as
/// [`publish_noreplace`] does (a hard link, then an exclusive create and copy).
pub fn move_noreplace(from: &Path, to: &Path) -> io::Result<()> {
    match noreplace_rename(from, to) {
        Err(err) if flag_refused(&err) => {
            publish_without_noreplace(from, to)?;
            // After a hard link `from` is a second name; after the rename it is already gone.
            let _ = fs::remove_file(from);
            Ok(())
        }
        other => other,
    }
}

/// A new hidden name next to `path` for setting a note's bytes aside: `.{name}.{pid}.{nanos}`
/// and [`ASIDE_MARK`]. Unlike a temp it is never swept: [`recover_asides`] handles leftovers.
pub fn aside_path(path: &Path) -> PathBuf {
    let temp = temp_path_for(path);
    let name = temp.file_name().unwrap_or_default().to_string_lossy();
    temp.with_file_name(format!("{}{ASIDE_MARK}", name.strip_suffix(TEMP_MARK).unwrap_or(&name)))
}

/// Move the note at `path` to a new aside name and return it. The name is created exclusively
/// first, so the rename only ever replaces that empty placeholder of ours. The rename takes
/// exactly the file that was at `path`.
pub fn move_aside(path: &Path) -> io::Result<PathBuf> {
    let aside = loop {
        let candidate = aside_path(path);
        match OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(_) => break candidate,
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    };
    match fs::rename(path, &aside) {
        Ok(()) => {
            sync_parent(path)?;
            Ok(aside)
        }
        Err(err) => {
            let _ = fs::remove_file(&aside);
            Err(err)
        }
    }
}

/// Keep the file at `from` as a conflicted copy of `original`: "<stem> (conflicted copy
/// YYYY-MM-DD HHmm)<ext>" next to it, numbered " 2", " 3"... if taken, as the editor names its
/// copies. The bytes are moved as they are, never decoded. Returns the copy's path.
pub fn keep_as_copy(from: &Path, original: &Path) -> io::Result<PathBuf> {
    let stem = original.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = original.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let date = local_stamp();
    for n in 1..=50 {
        let number = if n > 1 { format!(" {n}") } else { String::new() };
        let copy = original.with_file_name(format!("{stem} (conflicted copy {date}){number}{ext}"));
        match move_noreplace(from, &copy) {
            Ok(()) => return Ok(copy),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists || err.raw_os_error() == Some(17) => continue,
            Err(err) => return Err(err),
        }
    }
    Err(io::Error::from_raw_os_error(17))
}

/// The local date and time as "YYYY-MM-DD HHmm".
fn local_stamp() -> String {
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let mut tm = Tm { sec: 0, min: 0, hour: 0, mday: 1, mon: 0, year: 70, wday: 0, yday: 0, isdst: 0, gmtoff: 0, zone: std::ptr::null() };
    if unsafe { localtime_r(&now, &mut tm) }.is_null() {
        return "1970-01-01 0000".into();
    }
    format!("{:04}-{:02}-{:02} {:02}{:02}", tm.year + 1900, tm.mon + 1, tm.mday, tm.hour, tm.min)
}

/// The note an aside file belongs to, and the process that made it, when `name` is exactly
/// [`aside_path`]'s `.{name}.{pid}.{nanos}.grove-aside`.
fn aside_owner(name: &str) -> Option<(String, u32)> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (rest, nanos) = name.strip_suffix(ASIDE_MARK)?.rsplit_once('.')?;
    let (rest, pid) = rest.rsplit_once('.')?;
    let note = rest.strip_prefix('.')?;
    (!note.is_empty() && digits(nanos) && digits(pid)).then(|| Some((note.to_string(), pid.parse().ok()?))).flatten()
}

/// What [`recover_asides`] did with one leftover aside file.
#[derive(Debug, PartialEq)]
pub enum Recovered {
    /// The note was missing: the aside went back to its path.
    Restored(PathBuf),
    /// The note was there with other bytes: the aside is kept as this conflicted copy.
    Copied(PathBuf),
    /// The note holds the same bytes (or the aside was an empty placeholder): removed.
    Removed(PathBuf),
}

/// After a crash: every aside file left by a process that is gone. A note missing from its
/// path gets its bytes back (only while the path is still free); otherwise bytes the note does
/// not hold are kept as a conflicted copy. Nothing on a note's path is replaced.
pub fn recover_asides(root: &Path) -> io::Result<Vec<Recovered>> {
    let mut done = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if kind.is_dir() {
            if !SKIP_DIRS.contains(&name.as_ref()) {
                done.extend(recover_asides(&entry.path())?);
            }
            continue;
        }
        let Some((note, pid)) = kind.is_file().then(|| aside_owner(&name)).flatten() else { continue };
        let live = pid == std::process::id() || cfg!(target_os = "linux") && Path::new("/proc").join(pid.to_string()).exists();
        if live {
            continue;
        }
        let aside = entry.path();
        let original = root.join(&note);
        let bytes = fs::read(&aside)?;
        let present = match fs::symlink_metadata(&original) {
            Ok(_) => true,
            Err(err) if err.kind() == io::ErrorKind::NotFound => match move_noreplace(&aside, &original) {
                Ok(()) => {
                    done.push(Recovered::Restored(original));
                    continue;
                }
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists || err.raw_os_error() == Some(17) => true,
                Err(err) => return Err(err),
            },
            Err(err) => return Err(err),
        };
        debug_assert!(present);
        if bytes.is_empty() || fs::read(&original).map(|now| now == bytes).unwrap_or(false) {
            fs::remove_file(&aside)?;
            done.push(Recovered::Removed(aside));
        } else {
            done.push(Recovered::Copied(keep_as_copy(&aside, &original)?));
        }
    }
    Ok(done)
}

/// Whether an exchange failed because the file system has no `RENAME_EXCHANGE`
/// (EINVAL, ENOSYS, EOPNOTSUPP: NFS, SMB, most FUSE, 9p).
pub fn exchange_refused(err: &io::Error) -> bool {
    flag_refused(err)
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
    /// An editor save exchanged its bytes in; the note's previous bytes are at the aside name.
    AfterExchange,
    /// An editor save without `RENAME_EXCHANGE` moved the note aside; nothing is at its path.
    AfterAside,
}

/// Tests only: whether `point` is the injected crash (consumed). An editor save stops there.
#[cfg(test)]
pub fn crash_point(point: CrashPoint) -> bool {
    take_crash(point)
}

/// Tests only: run `hook` once when the step `name` is reached ("last-resort": before the
/// exclusive create that ends [`publish_noreplace`]'s fallbacks).
#[cfg(test)]
pub fn on_step(name: &'static str, hook: Option<Box<dyn FnMut(&Path)>>) {
    STEPS.with(|steps| {
        let mut steps = steps.borrow_mut();
        steps.retain(|(step, _)| *step != name);
        if let Some(hook) = hook {
            steps.push((name, hook));
        }
    });
}

#[cfg(test)]
thread_local! {
    static STEPS: std::cell::RefCell<Vec<(&'static str, Box<dyn FnMut(&Path)>)>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
pub fn fire_step(name: &'static str, path: &Path) {
    let hook = STEPS.with(|steps| {
        let mut steps = steps.borrow_mut();
        steps.iter().position(|(step, _)| *step == name).map(|at| steps.remove(at).1)
    });
    if let Some(mut hook) = hook {
        hook(path);
    }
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
/// [`refuse_exchange`] does the same for [`publish_exchange`].
#[cfg(test)]
pub fn refuse_exchange(errno: Option<i32>) {
    REFUSE_EXCHANGE.with(|slot| slot.set(errno));
}

#[cfg(test)]
thread_local! {
    static REFUSE_EXCHANGE: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
}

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
    fn the_last_no_replace_fallback_never_replaces_a_file_that_appears_meanwhile() {
        // S1208 RA review r3: with neither RENAME_NOREPLACE nor hard links (FAT, some FUSE), the
        // last resort checked that the path was free and then renamed onto it. A file a sync
        // client created between the two was replaced.
        let dir = tmp_dir("last-resort");
        refuse_noreplace(Some(22));
        refuse_hard_link(Some(1));
        for (label, target) in [("publish", "Created.md"), ("move", "Moved.md")] {
            let path = dir.path.join(target);
            on_step("last-resort", Some(Box::new(|path| fs::write(path, "from phone").unwrap())));
            let out = if label == "publish" {
                publish_noreplace(&path, b"mine").map(|_| ())
            } else {
                let from = dir.path.join("from.md");
                fs::write(&from, "mine").unwrap();
                let out = move_noreplace(&from, &path);
                // Not moved: the source keeps its bytes.
                assert_eq!(fs::read_to_string(&from).unwrap(), "mine");
                fs::remove_file(&from).unwrap();
                out
            };
            on_step("last-resort", None);
            let err = out.expect_err(label);
            assert!(err.kind() == io::ErrorKind::AlreadyExists || err.raw_os_error() == Some(17), "{label}: {err}");
            assert_eq!(fs::read_to_string(&path).unwrap(), "from phone", "{label}");
        }
        // And with nothing in the way, the fallback still creates the file.
        publish_noreplace(&dir.path.join("Free.md"), b"mine").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Free.md")).unwrap(), "mine");
        refuse_noreplace(None);
        refuse_hard_link(None);
        let left: Vec<_> = fs::read_dir(&dir.path).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).filter(|n| n.to_string_lossy().contains(TEMP_MARK)).collect();
        assert!(left.is_empty(), "{left:?}");
    }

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
        for name in ["daily-notes.json", "templates.json", "app.json"] {
            assert_eq!(
                foreign_config_file(&root, "obsidian", name).unwrap(),
                root.join(".obsidian").join(name),
                "{name}"
            );
        }
        for (source, name) in [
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
        assert!(foreign_config_file(&root, "obsidian", "app.json").is_err());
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
