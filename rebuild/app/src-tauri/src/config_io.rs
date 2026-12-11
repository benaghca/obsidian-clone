//! Settings files: `.grove/<name>`, and `obsidian/<name>` for one of the allowlisted
//! files in `.obsidian/`. Every read and write goes through a descriptor of the vault
//! folder and of the settings folder, opened without following a symlink, so a folder or
//! file swapped for a link (to anywhere, in the vault or out of it) is refused instead of
//! followed or replaced. The recovery policy reads through here too.
//!
//! An `.obsidian` file is shared with Obsidian and Obsidian Sync, so a write to one must
//! name the text it was merged onto (`base`). The file is read again just before the
//! replacement and the write is refused with [`CHANGED_ON_DISK`] when it differs, or when it
//! can't be read; the front end then reads it again and merges its changes again.
//!
//! Two kinds of file of Grove's sit beside an `.obsidian` file, and they never share a name:
//! a staging file (`….grove-tmp`), which only ever holds Grove's own new text and is removed
//! when its process is gone, and a kept copy (`….grove-kept`), which may hold another writer's
//! version and is never removed by a sweep.
//!
//! Every Grove window talks to this one process, so it keeps a version number for each
//! `.obsidian` file (in memory, [`versioned`]). Each Grove write of the file, and each
//! confirmation that a file already holds a window's edits ([`confirm`]), takes it one up, and
//! a write or confirmation that names an older one is refused. So an edit one window has
//! merged onto an older read can't be written after, or counted as done by, a newer one.

use crate::fsutil::{CONFIG_DIR, CONFIG_MAX_BYTES, NO_OBSIDIAN, OBSIDIAN_DIR, OBSIDIAN_FILES};
#[cfg(any(not(windows), test))]
use crate::fsutil::TEMP_MARK;
use crate::history::{is_missing, is_not_dir, Dir, Kind};
use std::ffi::OsStr;
#[cfg(not(windows))]
use std::io;
use std::io::{Read, Write};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
#[cfg(not(windows))]
use std::time::SystemTime;

/// The write's base no longer matches the file (someone else changed it), or the file
/// couldn't be read to check.
pub const CHANGED_ON_DISK: &str = "config-changed-on-disk";

/// The filesystem can't swap two names in one step (no RENAME_EXCHANGE), so an existing
/// `.obsidian` file can't be replaced without a moment in which another writer's version
/// would be lost. The write is refused; nothing is changed.
pub const NO_SAFE_REPLACE: &str = "config-no-safe-replace";

/// Another writer's version was taken out of place while Grove wrote, and couldn't be put
/// back: it is kept beside the file (the message names it), never deleted.
#[cfg(any(not(windows), test))]
pub const KEPT_COPY: &str = "config-kept-copy";

/// A kept copy's suffix. Never [`TEMP_MARK`]: a sweep must never take one for a staging file.
const KEPT_MARK: &str = ".grove-kept";

/// Each `.obsidian` file's version: (vault folder, file name) → count. Held for the whole of a
/// write or a confirmation of that kind, so nothing else of Grove's changes the file meanwhile.
static VERSIONS: std::sync::Mutex<std::collections::BTreeMap<(std::path::PathBuf, String), u64>> =
    std::sync::Mutex::new(std::collections::BTreeMap::new());

fn versions() -> std::sync::MutexGuard<'static, std::collections::BTreeMap<(std::path::PathBuf, String), u64>> {
    VERSIONS.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// What a versioned read gives: the text, its version, and kept copies a stopped write left.
#[derive(Debug, serde::Serialize, PartialEq)]
pub struct Versioned {
    pub text: Option<String>,
    pub version: u64,
    /// `.obsidian/<name>` of every kept copy (of any allowlisted file) left by a Grove that has stopped.
    pub kept: Vec<String>,
}

/// An `obsidian/` file's text and version (read while no Grove write of it is running), and the
/// kept copies in `.obsidian` whose writer is gone. Not for `.grove` names.
pub fn versioned(root: &Path, name: &str) -> Result<Versioned, String> {
    let (folder_name, file) = locate(name)?;
    if folder_name != OBSIDIAN_DIR {
        return Err(format!("not an Obsidian settings file: {name}"));
    }
    let table = versions();
    let dir = folder(root, folder_name, false)?.ok_or_else(|| NO_OBSIDIAN.to_string())?;
    let text = match read_in(&dir, file, name)? {
        None => None,
        Some((bytes, _)) => Some(String::from_utf8(bytes).map_err(|_| format!("not a settings file: {name} isn't UTF-8"))?),
    };
    let version = table.get(&(root.to_path_buf(), file.to_string())).copied().unwrap_or(0);
    Ok(Versioned { text, version, kept: stopped_kept_copies(&dir) })
}

/// Kept copies of the allowlisted files whose process is gone: what a Grove that stopped
/// mid-write left. Listed, never removed or restored.
fn stopped_kept_copies(dir: &Dir) -> Vec<String> {
    let Ok(names) = dir.entries() else { return Vec::new() };
    let mut out: Vec<String> = names
        .iter()
        .filter_map(|name| name.to_str())
        .filter(|text| {
            let Some(rest) = OBSIDIAN_FILES
                .iter()
                .find_map(|file| text.strip_prefix('.').and_then(|r| r.strip_prefix(*file)).and_then(|r| r.strip_suffix(KEPT_MARK)))
            else {
                return false;
            };
            let mut parts = rest.strip_prefix('.').unwrap_or("").split('.');
            let (Some(pid), Some(n), None) = (parts.next(), parts.next(), parts.next()) else { return false };
            let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
            if !digits(pid) || !digits(n) {
                return false;
            }
            #[cfg(unix)]
            let live = pid == std::process::id().to_string() || Path::new("/proc").join(pid).exists();
            #[cfg(windows)]
            let live = pid.parse().map_or(true, |pid| pid == std::process::id() || crate::fsutil::process_alive(pid));
            !live && matches!(dir.classify(OsStr::new(text)), Ok(Kind::File))
        })
        .map(|text| format!(".obsidian/{text}"))
        .collect();
    out.sort();
    out
}

/// Confirm that an `obsidian/` file still holds `base` at `version`, and take the version up,
/// without touching the file: a window's edits are already in it, and any write merged onto
/// that same read by another window is refused from now on. [`CHANGED_ON_DISK`] otherwise.
pub fn confirm(root: &Path, name: &str, base: Option<&str>, version: u64) -> Result<(), String> {
    let (folder_name, file) = locate(name)?;
    if folder_name != OBSIDIAN_DIR {
        return Err(format!("not an Obsidian settings file: {name}"));
    }
    let mut table = versions();
    let key = (root.to_path_buf(), file.to_string());
    if table.get(&key).copied().unwrap_or(0) != version {
        return Err(CHANGED_ON_DISK.into());
    }
    let dir = folder(root, folder_name, false)?.ok_or_else(|| NO_OBSIDIAN.to_string())?;
    let now = read_in(&dir, file, name).map_err(|_| CHANGED_ON_DISK.to_string())?;
    if now.as_ref().map(|(bytes, _)| bytes.as_slice()) != base.map(str::as_bytes) {
        return Err(CHANGED_ON_DISK.into());
    }
    *table.entry(key).or_insert(0) += 1;
    Ok(())
}

#[cfg(test)]
#[derive(Default)]
pub(crate) struct Faults {
    /// The filesystem has no RENAME_EXCHANGE.
    pub no_exchange: bool,
    /// The swap that puts another writer's file back fails.
    pub fail_swap_back: bool,
    /// Runs right after the first swap; a panic here is Grove stopping at that point.
    pub after_exchange: Option<Box<dyn FnMut(&Path)>>,
}

#[cfg(test)]
thread_local! {
    pub(crate) static FAULTS: std::cell::RefCell<Faults> = std::cell::RefCell::new(Faults::default());
}

/// `dir.exchange`, with this thread's test faults.
#[cfg(not(windows))]
fn swap(dir: &Dir, a: &OsStr, b: &OsStr, back: bool) -> io::Result<bool> {
    #[cfg(test)]
    {
        let (no, fail) = FAULTS.with(|f| {
            let f = f.borrow();
            (f.no_exchange, back && f.fail_swap_back)
        });
        if no {
            return Ok(false);
        }
        if fail {
            return Err(io::Error::from_raw_os_error(5));
        }
    }
    let _ = back;
    dir.exchange(a, b)
}

/// The folder and file a settings name means, without touching the disk. A plain lower-case
/// `name.json` is `.grove/name.json`; `obsidian/<name>` must be one of [`OBSIDIAN_FILES`].
pub fn locate(name: &str) -> Result<(&'static str, &str), String> {
    if let Some(file) = name.strip_prefix("obsidian/") {
        return match OBSIDIAN_FILES.iter().find(|f| **f == file) {
            Some(file) => Ok((OBSIDIAN_DIR, file)),
            None => Err(format!("invalid config name: {name}")),
        };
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
    Ok((CONFIG_DIR, name))
}

/// The settings folder, or `None` when `.grove` is missing and `create` is false. A missing
/// `.obsidian` is [`NO_OBSIDIAN`] and is never created; any other error (a link, a file in
/// its place, an I/O failure) is an error, so a passing failure never reads as "not an
/// Obsidian vault".
fn folder(root: &Path, name: &'static str, create: bool) -> Result<Option<Dir>, String> {
    let vault = Dir::open_path(root).map_err(|e| e.to_string())?;
    let os = OsStr::new(name);
    match vault.open_dir_child(os) {
        Ok(dir) => Ok(Some(dir)),
        Err(err) if is_missing(&err) && name == OBSIDIAN_DIR => Err(NO_OBSIDIAN.into()),
        Err(err) if is_missing(&err) && !create => Ok(None),
        Err(err) if is_missing(&err) => {
            vault.mkdir(os).map_err(|e| e.to_string())?;
            vault.open_dir_child(os).map(Some).map_err(|e| e.to_string())
        }
        Err(err) if is_not_dir(&err) => Err(format!("refused: {name} is not a folder")),
        Err(err) => Err(err.to_string()),
    }
}

/// A file's bytes and permission bits in `dir`, `None` when missing. A link, a folder or a
/// device is refused.
fn read_in(dir: &Dir, file: &str, label: &str) -> Result<Option<(Vec<u8>, u32)>, String> {
    let os = OsStr::new(file);
    match dir.classify(os) {
        Ok(Kind::File) => {}
        Ok(Kind::Symlink) => return Err(format!("refused: {label} is a link")),
        Ok(_) => return Err(format!("not a settings file: {label}")),
        Err(err) if is_missing(&err) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    }
    let file = match dir.open_file(os) {
        Ok(file) => file,
        Err(err) if is_missing(&err) => return Ok(None),
        Err(err) => return Err(err.to_string()),
    };
    // Windows has no mode bits: a new file takes its folder's access rules, so nothing is copied.
    #[cfg(unix)]
    let mode = file.metadata().map(|md| md.permissions().mode() & 0o7777).unwrap_or(0o644);
    #[cfg(windows)]
    let mode = 0o644;
    let mut bytes = Vec::new();
    file.take(CONFIG_MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > CONFIG_MAX_BYTES {
        return Err(format!("not a settings file: {label}"));
    }
    Ok(Some((bytes, mode)))
}

/// A settings file's text; `None` if it is missing (or `.grove` is). Text that isn't
/// UTF-8 is an error, never "missing".
pub fn read(root: &Path, name: &str) -> Result<Option<String>, String> {
    let (folder_name, file) = locate(name)?;
    let Some(dir) = folder(root, folder_name, false)? else {
        return Ok(None);
    };
    match read_in(&dir, file, name)? {
        None => Ok(None),
        Some((bytes, _)) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| format!("not a settings file: {name} isn't UTF-8")),
    }
}

/// Replace a settings file with `content` (JSON), atomically, keeping its permissions.
/// `.grove` is created when missing; `.obsidian` must exist.
///
/// An `obsidian/` name needs `base`: the text the content was merged onto (`None` inside it:
/// the file was missing), and the file is replaced only while it holds exactly that:
/// 1. the new text is written to a temp file in the same folder and synced (the slow part);
/// 2. the file is read and compared with `base`;
/// 3. a missing file is published with a rename that never replaces (a file Obsidian or
///    Sync created meanwhile wins, and the write is refused);
/// 4. for an existing one the staged text is first renamed to a kept-copy name, then swapped
///    with the file in one step (RENAME_EXCHANGE), and what the swap took out, now under the
///    kept-copy name, is compared with `base` again. If it is `base` it is removed. If it
///    isn't (a write landed between 2 and 4), it is swapped back, so the other writer's file
///    stays, and the write is refused. Whatever can't be put back stays under the kept-copy
///    name, which no sweep removes; nothing is ever renamed over the file in this step.
///
/// If Grove stops after the swap, the other writer's version (if any) is under a kept-copy
/// name, never under a staging name a later write would sweep. A filesystem without
/// RENAME_EXCHANGE gets [`NO_SAFE_REPLACE`] for an existing file: no unconditional rename.
///
/// A refusal is [`CHANGED_ON_DISK`]: the front end reads, merges and tries again.
pub fn write(root: &Path, name: &str, content: &str, base: Option<Option<&str>>) -> Result<(), String> {
    write_at(root, name, content, base, None)
}

/// [`write`], and for an `obsidian/` file, refused unless its version is still `version` (when
/// given). Every write of an `.obsidian` file takes its version up, whatever the outcome.
pub fn write_at(root: &Path, name: &str, content: &str, base: Option<Option<&str>>, version: Option<u64>) -> Result<(), String> {
    let Ok((OBSIDIAN_DIR, file)) = locate(name) else {
        return write_unversioned(root, name, content, base);
    };
    let mut table = versions();
    let key = (root.to_path_buf(), file.to_string());
    let now = table.get(&key).copied().unwrap_or(0);
    if version.is_some_and(|v| v != now) {
        return Err(CHANGED_ON_DISK.into());
    }
    let result = write_unversioned(root, name, content, base);
    table.insert(key, now + 1);
    result
}

fn write_unversioned(root: &Path, name: &str, content: &str, base: Option<Option<&str>>) -> Result<(), String> {
    if content.len() > CONFIG_MAX_BYTES {
        return Err(format!("settings file too large: {name}"));
    }
    serde_json::from_str::<serde_json::Value>(content).map_err(|e| format!("not JSON: {e}"))?;
    let (folder_name, file) = locate(name)?;
    if folder_name == OBSIDIAN_DIR && base.is_none() {
        return Err(format!("refused: a write to {name} must name the text it replaces"));
    }
    let dir = folder(root, folder_name, true)?.ok_or_else(|| format!("no folder for {name}"))?;
    if folder_name == OBSIDIAN_DIR {
        sweep_own_temps(&dir, file);
    }
    // A file Grove can't read is never replaced: it may hold anything.
    let current = match (read_in(&dir, file, name), base) {
        (Ok(current), _) => current,
        (Err(_), Some(_)) => return Err(CHANGED_ON_DISK.into()),
        (Err(err), None) => return Err(err),
    };
    let holds_base = |current: &Option<(Vec<u8>, u32)>, base: Option<&str>| {
        current.as_ref().map(|(bytes, _)| bytes.as_slice()) == base.map(str::as_bytes)
    };
    if let Some(base) = base {
        if !holds_base(&current, base) {
            return Err(CHANGED_ON_DISK.into());
        }
    }
    // Windows: a write that names the text it replaces in a file that exists needs the exchange
    // of step 4, which Windows does not have, so it is refused before anything is staged (S1208
    // SF review r7), as step 4 would refuse it after.
    #[cfg(windows)]
    if matches!(base, Some(Some(_))) {
        return Err(NO_SAFE_REPLACE.into());
    }
    let mode = current.as_ref().map_or(0o644, |(_, mode)| *mode);
    #[cfg(not(windows))]
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    #[cfg(not(windows))]
    let temp_name = format!(".{file}.{}.{nanos}{TEMP_MARK}", std::process::id());
    // Windows: named with this PC's tag, as the vault's own temps are ([`crate::fsutil::temp_name`]).
    #[cfg(windows)]
    let temp_name = crate::fsutil::temp_name(file);
    let temp = OsStr::new(&temp_name);
    let target = OsStr::new(file);
    // 1. Stage: everything slow happens before the file is looked at again.
    #[cfg(not(windows))]
    let refuse = |dir: &Dir| {
        let _ = dir.unlink(temp, false);
        Err(CHANGED_ON_DISK.to_string())
    };
    #[cfg(not(windows))]
    {
        let staged = (|| {
            let mut out = dir.create_new(temp)?;
            out.write_all(content.as_bytes())?;
            #[cfg(unix)]
            out.set_permissions(std::fs::Permissions::from_mode(mode))?;
            out.sync_all()
        })();
        if let Err(err) = staged {
            let _ = dir.unlink(temp, false);
            return Err(err.to_string());
        }
    }
    // Windows (S1208 SF review r7): the temp is created only while its name is free, held from
    // then on (no other program can write to it, rename it or delete it), and published or removed
    // through that handle, never by its name: a collision removes nothing, and nothing but
    // Grove's own temp is ever removed.
    #[cfg(windows)]
    let held = {
        let _ = mode;
        let out = dir.create_held(temp).map_err(|e| e.to_string())?;
        let written = (|| {
            (&out).write_all(content.as_bytes())?;
            out.sync_all()
        })();
        if let Err(err) = written {
            let _ = crate::win::dispose(&out);
            return Err(err.to_string());
        }
        out
    };
    #[cfg(windows)]
    let refuse = |_: &Dir| {
        let _ = crate::win::dispose(&held);
        Err(CHANGED_ON_DISK.to_string())
    };
    let Some(base) = base else {
        // A .grove file: Grove's own, replaced outright.
        #[cfg(not(windows))]
        let done = dir.rename_child(temp, &dir, target).and_then(|()| dir.sync());
        #[cfg(windows)]
        let done = dir.publish(&held, target, true);
        if let Err(err) = done {
            #[cfg(not(windows))]
            let _ = dir.unlink(temp, false);
            #[cfg(windows)]
            let _ = crate::win::dispose(&held);
            return Err(err.to_string());
        }
        return Ok(());
    };
    // 2. Compare again, now that the temp is ready.
    match read_in(&dir, file, name) {
        Ok(now) if holds_base(&now, base) => {}
        _ => return refuse(&dir),
    }
    #[cfg(test)]
    crate::fsutil::fire_before_rename(&root.join(folder_name).join(file));
    // 3. Publish.
    let Some(base) = base else {
        #[cfg(not(windows))]
        let done = dir.rename_noreplace(temp, target);
        #[cfg(windows)]
        let done = dir.publish(&held, target, false);
        return match done {
            Ok(()) => dir.sync().map_err(|e| e.to_string()),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => refuse(&dir),
            Err(err) => {
                #[cfg(not(windows))]
                let _ = dir.unlink(temp, false);
                #[cfg(windows)]
                let _ = crate::win::dispose(&held);
                Err(err.to_string())
            }
        };
    };
    // Windows never reaches step 4: a write with a base text was refused before staging.
    #[cfg(windows)]
    {
        let _ = crate::win::dispose(&held);
        let _ = base;
        Err(NO_SAFE_REPLACE.into())
    }
    #[cfg(not(windows))]
    replace_exchanging(&dir, root, folder_name, file, name, temp, target, content, base, nanos)
}

/// Steps 4 and on of [`write_unversioned`] (Linux; moved here unchanged, S1208 SF review r7):
/// the staged temp `temp` goes in for `target` by an exchange, only while `target` still holds
/// `base`.
#[cfg(not(windows))]
#[allow(clippy::too_many_arguments)]
fn replace_exchanging(dir: &Dir, root: &Path, folder_name: &str, file: &str, name: &str, temp: &OsStr, target: &OsStr, content: &str, base: &str, nanos: u128) -> Result<(), String> {
    let _ = (root, folder_name);
    // 4. The staged text leaves the staging name first: from here on, the name that may
    // hold another writer's version is one no sweep touches.
    let kept_name = format!(".{file}.{}.{nanos}{KEPT_MARK}", std::process::id());
    let kept = OsStr::new(&kept_name);
    if let Err(err) = dir.rename_noreplace(temp, kept) {
        let _ = dir.unlink(temp, false);
        return Err(err.to_string());
    }
    let drop_kept = |dir: &Dir| {
        let _ = dir.unlink(kept, false);
    };
    match swap(dir, kept, target, false) {
        Ok(true) => {}
        // No RENAME_EXCHANGE here: a plain rename could replace a version written since the
        // compare, so nothing is replaced.
        Ok(false) => {
            drop_kept(dir);
            return Err(NO_SAFE_REPLACE.into());
        }
        // The file went away since the compare (ENOENT): the write is refused.
        Err(err) if is_missing(&err) => {
            drop_kept(dir);
            return Err(CHANGED_ON_DISK.into());
        }
        Err(err) => {
            drop_kept(dir);
            return Err(err.to_string());
        }
    }
    #[cfg(test)]
    FAULTS.with(|f| {
        let hook = f.borrow_mut().after_exchange.take();
        if let Some(mut hook) = hook {
            hook(&root.join(folder_name).join(file));
        }
    });
    // The kept name now holds what was the file. Grove's write stands only if it was `base`.
    let holds = |name: &str, text: &str| read_in(dir, name, name).ok().flatten().is_some_and(|(bytes, _)| bytes == text.as_bytes());
    if holds(&kept_name, base) {
        drop_kept(dir);
        return dir.sync().map_err(|e| e.to_string());
    }
    // Another writer's version was taken out: put it back. The swap takes out whatever is in
    // place now; that is removed only if it is Grove's own text.
    let kept_error = || {
        let _ = dir.sync();
        Err(format!("{KEPT_COPY}: {name} changed while Grove wrote it; the other version is kept as .obsidian/{kept_name}"))
    };
    match swap(dir, kept, target, true) {
        Ok(true) => {}
        _ => return kept_error(),
    }
    if holds(&kept_name, content) {
        drop_kept(dir);
        let _ = dir.sync();
        return Err(CHANGED_ON_DISK.into());
    }
    // A third version replaced Grove's text in between: it is the newest, so it goes back in
    // place, and the one Grove took out first stays kept.
    let _ = swap(dir, kept, target, true);
    kept_error()
}

/// Grove's own dead temps for one allowlisted `.obsidian` file, `.{file}.{pid}.{nanos}.grove-tmp`
/// from a process that is gone, removed through the folder handle. Nothing else in `.obsidian` is
/// looked at: other names, links, folders and live temps stay.
#[cfg(not(windows))]
fn sweep_own_temps(dir: &Dir, file: &str) {
    let Ok(names) = dir.entries() else { return };
    for name in names {
        let Some(text) = name.to_str() else { continue };
        let Some(pid) = crate::fsutil::temp_owner(text) else { continue };
        let ours = text
            .strip_prefix('.')
            .and_then(|rest| rest.strip_prefix(file))
            .is_some_and(|rest| rest.starts_with('.') && rest.matches('.').count() == 3);
        let live = pid == std::process::id() || Path::new("/proc").join(pid.to_string()).exists();
        if ours && !live && matches!(dir.classify(&name), Ok(Kind::File)) {
            let _ = dir.unlink(&name, false);
        }
    }
}

/// Windows (S1208 SF review r7): Grove's own dead temps for one allowlisted `.obsidian` file,
/// named as [`crate::fsutil::temp_name`] names them on this PC (`.{file}.{pid}.{nanos}.{machine}
/// .grove-tmp` with this PC's tag) from a process that is gone, each removed through the handle it
/// is told apart with ([`Dir::remove_file`]). Another PC's temps, older names and everything else
/// stay.
#[cfg(windows)]
fn sweep_own_temps(dir: &Dir, file: &str) {
    // Listed with identities, and each removed only while it is the file listed (S1208 SF review
    // r8): a file put at a dead temp's name after the listing stays.
    let Ok(listing) = dir.listed() else { return };
    for listed in listing {
        let Some(text) = listed.name.to_str() else { continue };
        let Some((stem, machine, pid)) = crate::fsutil::temp_parts(text) else { continue };
        let ours = stem.strip_prefix('.') == Some(file) && crate::fsutil::machine_tag() == Some(machine);
        let live = pid == std::process::id() || crate::fsutil::process_alive(pid);
        if ours && !live {
            let _ = dir.remove_listed_file(&listed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::tmp_dir;
    use std::fs;
    #[cfg(unix)]
    use std::os::unix::fs::symlink;
    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;

    #[test]
    fn names_reach_grove_or_the_obsidian_allowlist_only() {
        assert_eq!(locate("app.json").unwrap(), (".grove", "app.json"));
        assert_eq!(locate("core-plugins.json").unwrap(), (".grove", "core-plugins.json"));
        for name in OBSIDIAN_FILES {
            assert_eq!(locate(&format!("obsidian/{name}")).unwrap(), (".obsidian", *name));
        }
        for bad in [
            "", ".json", "app", "app.txt", "App.json", "a.b.json", "../app.json", "x/app.json",
            "/etc/passwd.json", "app.json/", r"a\b.json", "app .json", "obsidian/workspace.json",
            "obsidian/community-plugins.json", "obsidian/plugins/x/data.json", "obsidian/../app.json",
            "obsidian/App.json", "obsidian/", "obsidian", "Obsidian/app.json", "obsidian/themes/x.json",
        ] {
            assert!(locate(bad).is_err(), "{bad} should be refused");
        }
    }

    #[test]
    fn a_missing_obsidian_folder_is_named_and_never_made() {
        let dir = tmp_dir("cfgio-none");
        assert_eq!(read(&dir.path, "obsidian/app.json").unwrap_err(), NO_OBSIDIAN);
        assert_eq!(write(&dir.path, "obsidian/app.json", "{}", Some(None)).unwrap_err(), NO_OBSIDIAN);
        assert!(!dir.path.join(".obsidian").exists());
        // .grove reads as empty until a write makes it.
        assert_eq!(read(&dir.path, "app.json").unwrap(), None);
        assert!(!dir.path.join(".grove").exists());
        write(&dir.path, "app.json", "{}", None).unwrap();
        assert_eq!(read(&dir.path, "app.json").unwrap().as_deref(), Some("{}"));
        // A file where the folder should be is an error, not "no Obsidian folder".
        let other = tmp_dir("cfgio-file");
        fs::write(other.path.join(".obsidian"), "x").unwrap();
        let err = read(&other.path, "obsidian/app.json").unwrap_err();
        assert_ne!(err, NO_OBSIDIAN);
        assert_eq!(fs::read_to_string(other.path.join(".obsidian")).unwrap(), "x");
    }

    #[cfg(unix)]
    #[test]
    fn an_obsidian_write_lands_only_on_the_text_it_was_merged_onto() {
        let dir = tmp_dir("cfgio-base");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"a\":1}").unwrap();
        fs::set_permissions(&app, fs::Permissions::from_mode(0o600)).unwrap();
        // No base: refused. A stale base: refused, the file untouched.
        assert!(write(&dir.path, "obsidian/app.json", "{\"a\":2}", None).is_err());
        assert_eq!(write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":0}"))).unwrap_err(), CHANGED_ON_DISK);
        assert_eq!(write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(None)).unwrap_err(), CHANGED_ON_DISK);
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"a\":1}");
        // The current text: replaced, permissions kept, no temp left.
        write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":1}"))).unwrap();
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"a\":2}");
        assert_eq!(fs::metadata(&app).unwrap().permissions().mode() & 0o777, 0o600);
        // A missing file is created only when the base says it was missing.
        assert_eq!(write(&dir.path, "obsidian/types.json", "{}", Some(Some("{}"))).unwrap_err(), CHANGED_ON_DISK);
        write(&dir.path, "obsidian/types.json", "{}", Some(None)).unwrap();
        let mut names: Vec<_> = fs::read_dir(&obsidian).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["app.json", "types.json"]);
    }

    #[test]
    fn a_file_that_became_unreadable_is_never_replaced() {
        let dir = tmp_dir("cfgio-utf8");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"a\":1}").unwrap();
        let opened = read(&dir.path, "obsidian/app.json").unwrap().unwrap();
        // Between the vault opening and the save, the file stops being UTF-8.
        fs::write(&app, b"{\"a\":\"\xff\"}").unwrap();
        assert!(read(&dir.path, "obsidian/app.json").is_err());
        assert_eq!(write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some(&opened))).unwrap_err(), CHANGED_ON_DISK);
        assert_eq!(fs::read(&app).unwrap(), b"{\"a\":\"\xff\"}");
    }

    fn names_in(dir: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_write_that_lands_after_the_compare_is_kept_and_grove_is_refused() {
        let dir = tmp_dir("cfgio-race");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"a\":1}").unwrap();
        // Sync replaces app.json (a rename, as Sync does) right after Grove's compare.
        let synced = app.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| {
            let tmp = synced.with_file_name("sync.tmp");
            fs::write(&tmp, "{\"a\":1,\"sync\":true}").unwrap();
            fs::rename(&tmp, &synced).unwrap();
        })));
        assert_eq!(write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":1}"))).unwrap_err(), CHANGED_ON_DISK);
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"a\":1,\"sync\":true}");
        // Obsidian writes app.json in place right after the compare.
        let inplace = app.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| fs::write(&inplace, "{\"obsidian\":1}").unwrap())));
        assert_eq!(
            write(&dir.path, "obsidian/app.json", "{\"a\":3}", Some(Some("{\"a\":1,\"sync\":true}"))).unwrap_err(),
            CHANGED_ON_DISK
        );
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"obsidian\":1}");
        // A file Obsidian creates while Grove prepares to create it is never replaced.
        let created = obsidian.join("types.json");
        let made = created.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| fs::write(&made, "{\"types\":{\"x\":\"text\"}}").unwrap())));
        assert_eq!(write(&dir.path, "obsidian/types.json", "{\"types\":{}}", Some(None)).unwrap_err(), CHANGED_ON_DISK);
        assert_eq!(fs::read_to_string(&created).unwrap(), "{\"types\":{\"x\":\"text\"}}");
        assert_eq!(names_in(&obsidian), ["app.json", "types.json"]);
        // With nothing in the way, both kinds of write land.
        write(&dir.path, "obsidian/app.json", "{\"a\":4}", Some(Some("{\"obsidian\":1}"))).unwrap();
        write(&dir.path, "obsidian/graph.json", "{}", Some(None)).unwrap();
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"a\":4}");
        assert_eq!(names_in(&obsidian), ["app.json", "graph.json", "types.json"]);
    }

    /// Every file in `.obsidian` whose text is `text`.
    fn holding(obsidian: &Path, text: &str) -> Vec<String> {
        names_in(obsidian)
            .into_iter()
            .filter(|name| fs::read_to_string(obsidian.join(name)).is_ok_and(|t| t == text))
            .collect()
    }

    /// Rename every file of this process's write to the name a dead process's write would
    /// have left: what a later Grove sees after this one stopped.
    fn as_if_dead(obsidian: &Path) {
        let ours = format!(".{}.", std::process::id());
        for name in names_in(obsidian) {
            if name.contains(&ours) {
                fs::rename(obsidian.join(&name), obsidian.join(name.replace(&ours, &format!(".{}.", u32::MAX)))).unwrap();
            }
        }
    }

    #[test]
    fn grove_stopping_right_after_the_swap_leaves_the_other_version_where_no_later_write_removes_it() {
        let dir = tmp_dir("cfgio-crash");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"a\":1}").unwrap();
        // Obsidian writes right after Grove's compare; Grove stops right after its swap.
        let theirs = app.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| fs::write(&theirs, "{\"obsidian\":1}").unwrap())));
        FAULTS.with(|f| f.borrow_mut().after_exchange = Some(Box::new(|_| panic!("Grove stops here"))));
        let stopped = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":1}")))));
        assert!(stopped.is_err());
        assert_eq!(holding(&obsidian, "{\"obsidian\":1}").len(), 1, "Obsidian's version is in the folder");
        // The next Grove (another process) writes app.json as it finds it.
        as_if_dead(&obsidian);
        // The next open is told where it is.
        let told = versioned(&dir.path, "obsidian/app.json").unwrap().kept;
        assert_eq!(told.len(), 1);
        assert_eq!(fs::read_to_string(dir.path.join(&told[0])).unwrap(), "{\"obsidian\":1}");
        write(&dir.path, "obsidian/app.json", "{\"a\":3}", Some(Some("{\"a\":2}"))).unwrap();
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"a\":3}");
        let kept = holding(&obsidian, "{\"obsidian\":1}");
        assert_eq!(kept.len(), 1, "Obsidian's version must survive the next write: {:?}", names_in(&obsidian));
        assert!(kept[0].ends_with(KEPT_MARK));
    }

    #[test]
    fn a_failed_swap_back_keeps_both_other_versions_and_never_renames_over_the_file() {
        let dir = tmp_dir("cfgio-rollback");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"a\":1}").unwrap();
        // Obsidian writes after Grove's compare, and again (replacing Grove's text) after the
        // swap; then the swap back fails.
        let first = app.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| fs::write(&first, "{\"obsidian\":1}").unwrap())));
        FAULTS.with(|f| {
            let mut f = f.borrow_mut();
            f.fail_swap_back = true;
            let second = app.clone();
            f.after_exchange = Some(Box::new(move |_| {
                let tmp = second.with_file_name("o.tmp");
                fs::write(&tmp, "{\"obsidian\":2}").unwrap();
                fs::rename(&tmp, &second).unwrap();
            }));
        });
        let err = write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":1}")));
        FAULTS.with(|f| *f.borrow_mut() = Faults::default());
        let err = err.unwrap_err();
        assert!(err.starts_with(KEPT_COPY), "{err}");
        // The newest stays in place; the first is kept, named in the error.
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"obsidian\":2}");
        let kept = holding(&obsidian, "{\"obsidian\":1}");
        assert_eq!(kept.len(), 1);
        assert!(err.contains(&kept[0]));
        // A later write, from another process, leaves the kept copy alone.
        as_if_dead(&obsidian);
        write(&dir.path, "obsidian/app.json", "{\"a\":3}", Some(Some("{\"obsidian\":2}"))).unwrap();
        assert_eq!(holding(&obsidian, "{\"obsidian\":1}").len(), 1);
    }

    #[test]
    fn without_rename_exchange_an_existing_file_is_never_replaced() {
        let dir = tmp_dir("cfgio-noexchange");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"a\":1}").unwrap();
        FAULTS.with(|f| f.borrow_mut().no_exchange = true);
        // Obsidian replaces the file right after Grove's compare.
        let theirs = app.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| fs::write(&theirs, "{\"obsidian\":1}").unwrap())));
        let raced = write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":1}")));
        // And with nothing in the way: still refused, nothing changed.
        let quiet = write(&dir.path, "obsidian/app.json", "{\"a\":3}", Some(Some("{\"obsidian\":1}")));
        // A missing file is still created (that never replaces anything).
        let created = write(&dir.path, "obsidian/graph.json", "{}", Some(None));
        FAULTS.with(|f| *f.borrow_mut() = Faults::default());
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"obsidian\":1}");
        assert_eq!(raced.unwrap_err(), NO_SAFE_REPLACE);
        assert_eq!(quiet.unwrap_err(), NO_SAFE_REPLACE);
        created.unwrap();
        assert_eq!(names_in(&obsidian), ["app.json", "graph.json"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_write_or_confirmation_at_an_older_version_is_refused_and_a_confirmation_writes_nothing() {
        let dir = tmp_dir("cfgio-version");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        let app = obsidian.join("app.json");
        fs::write(&app, "{\"spellcheck\":true}").unwrap();
        let read = versioned(&dir.path, "obsidian/app.json").unwrap();
        assert_eq!(read.text.as_deref(), Some("{\"spellcheck\":true}"));
        let t = read.text.as_deref();
        // Window A merged {spellcheck:false} onto this read; its write is on its way. Window B,
        // with a newer edit back to true, finds the file already right and confirms it.
        confirm(&dir.path, "obsidian/app.json", t, read.version).unwrap();
        let ino = fs::metadata(&app).unwrap().ino();
        // A's write, merged onto the same text at the older version, is refused.
        assert_eq!(write_at(&dir.path, "obsidian/app.json", "{\"spellcheck\":false}", Some(t), Some(read.version)).unwrap_err(), CHANGED_ON_DISK);
        assert_eq!(fs::read_to_string(&app).unwrap(), "{\"spellcheck\":true}");
        assert_eq!(fs::metadata(&app).unwrap().ino(), ino, "a confirmation never touches the file");
        // So is a second confirmation of that old read, and one of text the file doesn't hold.
        assert_eq!(confirm(&dir.path, "obsidian/app.json", t, read.version).unwrap_err(), CHANGED_ON_DISK);
        let now = versioned(&dir.path, "obsidian/app.json").unwrap();
        assert_eq!(now.version, read.version + 1);
        assert_eq!(confirm(&dir.path, "obsidian/app.json", Some("{}"), now.version).unwrap_err(), CHANGED_ON_DISK);
        // At the current version a write lands, and takes the version up.
        write_at(&dir.path, "obsidian/app.json", "{\"spellcheck\":false}", Some(t), Some(now.version)).unwrap();
        assert_eq!(versioned(&dir.path, "obsidian/app.json").unwrap().version, now.version + 1);
        // A read that came back before that write: its confirmation is refused.
        assert_eq!(confirm(&dir.path, "obsidian/app.json", t, now.version).unwrap_err(), CHANGED_ON_DISK);
        // .grove files have no version.
        assert!(versioned(&dir.path, "app.json").is_err());
    }

    #[test]
    fn kept_copies_a_stopped_grove_left_are_listed_on_the_next_read_and_left_alone() {
        let dir = tmp_dir("cfgio-kept");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir(&obsidian).unwrap();
        fs::write(obsidian.join("app.json"), "{}").unwrap();
        let stopped = format!(".types.json.{}.7{KEPT_MARK}", u32::MAX);
        let running = format!(".app.json.{}.8{KEPT_MARK}", std::process::id());
        let other = format!(".workspace.json.{}.9{KEPT_MARK}", u32::MAX);
        for name in [&stopped, &running, &other] {
            fs::write(obsidian.join(name), "{\"theirs\":1}").unwrap();
        }
        let read = versioned(&dir.path, "obsidian/app.json").unwrap();
        assert_eq!(read.kept, [format!(".obsidian/{stopped}")]);
        for name in [&stopped, &running, &other] {
            assert!(obsidian.join(name).is_file());
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_write_removes_only_its_own_dead_temps_through_the_folder_handle() {
        let dir = tmp_dir("cfgio-sweep");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir_all(obsidian.join("plugins/x")).unwrap();
        fs::write(obsidian.join("app.json"), "{}").unwrap();
        let dead = |file: &str| format!(".{file}.{}.1{TEMP_MARK}", u32::MAX);
        let live = format!(".app.json.{}.2{TEMP_MARK}", std::process::id());
        for name in [dead("app.json"), dead("workspace.json"), dead("types.json"), live.clone()] {
            fs::write(obsidian.join(&name), "x").unwrap();
        }
        fs::write(obsidian.join("plugins/x").join(dead("app.json")), "x").unwrap();
        let linked = format!(".app.json.{}.3{TEMP_MARK}", u32::MAX);
        symlink(obsidian.join("app.json"), obsidian.join(&linked)).unwrap();
        write(&dir.path, "obsidian/app.json", "{\"a\":1}", Some(Some("{}"))).unwrap();
        let mut keep = vec!["app.json".to_string(), dead("types.json"), dead("workspace.json"), linked, live, "plugins".into()];
        keep.sort();
        assert_eq!(names_in(&obsidian), keep);
        assert!(obsidian.join("plugins/x").join(dead("app.json")).is_file());
    }

    #[cfg(unix)]
    #[test]
    fn links_are_refused_in_either_folder_wherever_they_point() {
        let dir = tmp_dir("cfgio-link");
        let outside = tmp_dir("cfgio-out");
        fs::write(outside.path.join("app.json"), "{\"secret\":1}").unwrap();
        // A linked .obsidian or .grove folder, even to a folder inside the vault.
        fs::create_dir(dir.path.join("elsewhere")).unwrap();
        fs::write(dir.path.join("elsewhere/app.json"), "{}").unwrap();
        symlink(dir.path.join("elsewhere"), dir.path.join(".obsidian")).unwrap();
        symlink(&outside.path, dir.path.join(".grove")).unwrap();
        assert!(read(&dir.path, "obsidian/app.json").is_err());
        assert_ne!(read(&dir.path, "obsidian/app.json").unwrap_err(), NO_OBSIDIAN);
        assert!(read(&dir.path, "app.json").is_err());
        assert!(write(&dir.path, "app.json", "{}", None).is_err());
        assert_eq!(fs::read_to_string(outside.path.join("app.json")).unwrap(), "{\"secret\":1}");
        // A linked file inside a real folder: read and write both refused, the link kept.
        let real = tmp_dir("cfgio-file-link");
        fs::create_dir(real.path.join(".obsidian")).unwrap();
        fs::write(real.path.join("Note.json"), "{}").unwrap();
        symlink(real.path.join("Note.json"), real.path.join(".obsidian/app.json")).unwrap();
        assert!(read(&real.path, "obsidian/app.json").is_err());
        assert!(write(&real.path, "obsidian/app.json", "{\"a\":1}", Some(Some("{}"))).is_err());
        assert!(fs::symlink_metadata(real.path.join(".obsidian/app.json")).unwrap().file_type().is_symlink());
        assert_eq!(fs::read_to_string(real.path.join("Note.json")).unwrap(), "{}");
    }

    /// Windows: a junction (which needs no rights to make) in place of either folder is refused,
    /// and nothing is read, written or removed where it leads (S1208 SF review r1). Compiled, not
    /// run, on Linux.
    #[cfg(windows)]
    #[test]
    fn junctions_are_refused_in_either_folder_on_windows() {
        let dir = tmp_dir("cfgio-junction");
        let outside = tmp_dir("cfgio-junction-out");
        fs::write(outside.path.join("app.json"), "{\"secret\":1}").unwrap();
        crate::fsutil::junction(&outside.path, &dir.path.join(".obsidian"));
        crate::fsutil::junction(&outside.path, &dir.path.join(".grove"));
        assert!(read(&dir.path, "obsidian/app.json").is_err());
        assert!(write(&dir.path, "obsidian/app.json", "{\"a\":1}", Some(Some("{\"secret\":1}"))).is_err());
        assert!(read(&dir.path, "app.json").is_err());
        assert!(write(&dir.path, "app.json", "{}", None).is_err());
        assert_eq!(names_in(&outside.path), vec!["app.json".to_string()]);
        assert_eq!(fs::read_to_string(outside.path.join("app.json")).unwrap(), "{\"secret\":1}");
    }

    /// S1208 SF review r7 (Windows): a settings write stages its text in a temp that no other
    /// program can write to, rename or delete before it is published through its handle; a write
    /// that names the text an existing file holds is refused before anything is staged; and the
    /// sweep before a `.obsidian` write removes only this PC's dead temps. Compiled, not run, on
    /// Linux.
    #[cfg(windows)]
    #[test]
    fn a_settings_write_holds_its_temp_and_sweeps_only_its_own_on_windows() {
        let dir = tmp_dir("cfgio-held");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir_all(&obsidian).unwrap();
        let ours = crate::fsutil::dead_temp("app.json", 1);
        let theirs = format!(".app.json.{}.1.w0123456789abcdef{TEMP_MARK}", u32::MAX);
        let legacy = format!(".app.json.{}.1{TEMP_MARK}", u32::MAX);
        for name in [&ours, &theirs, &legacy] {
            fs::write(obsidian.join(name), "x").unwrap();
        }
        let tried = std::rc::Rc::new(std::cell::Cell::new(0));
        let seen = std::rc::Rc::clone(&tried);
        let folder = obsidian.clone();
        crate::fsutil::before_rename(Some(Box::new(move |_| {
            for name in names_in(&folder) {
                let staged = name.contains(&std::process::id().to_string()) && name.ends_with(TEMP_MARK);
                if staged {
                    let temp = folder.join(&name);
                    assert!(fs::OpenOptions::new().write(true).open(&temp).is_err(), "written");
                    assert!(fs::rename(&temp, folder.join("moved.json")).is_err(), "renamed");
                    assert!(fs::remove_file(&temp).is_err(), "removed");
                    seen.set(seen.get() + 1);
                }
            }
        })));
        write(&dir.path, "obsidian/app.json", "{\"a\":1}", Some(None)).unwrap();
        assert_eq!(tried.get(), 1);
        assert_eq!(fs::read_to_string(obsidian.join("app.json")).unwrap(), "{\"a\":1}");
        assert_eq!(write(&dir.path, "obsidian/app.json", "{\"a\":2}", Some(Some("{\"a\":1}"))).unwrap_err(), NO_SAFE_REPLACE);
        assert_eq!(fs::read_to_string(obsidian.join("app.json")).unwrap(), "{\"a\":1}");
        let mut left = vec!["app.json".to_string(), theirs, legacy];
        left.sort();
        assert_eq!(names_in(&obsidian), left);
    }
}
