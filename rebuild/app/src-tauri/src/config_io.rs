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

use crate::fsutil::{CONFIG_DIR, CONFIG_MAX_BYTES, NO_OBSIDIAN, OBSIDIAN_DIR, OBSIDIAN_FILES, TEMP_MARK};
use crate::history::{is_missing, is_not_dir, Dir, Kind};
use std::ffi::OsStr;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::time::SystemTime;

/// The write's base no longer matches the file (someone else changed it), or the file
/// couldn't be read to check.
pub const CHANGED_ON_DISK: &str = "config-changed-on-disk";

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
    let mode = file.metadata().map(|md| md.permissions().mode() & 0o7777).unwrap_or(0o644);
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
///    Sync created meanwhile wins, and the write is refused); an existing one is swapped with
///    the temp in one step, and what the swap took out is compared with `base` again. If it
///    isn't `base` (a write landed between 2 and 3), it is swapped back, so the other
///    writer's file stays, and the write is refused.
///
/// A refusal is [`CHANGED_ON_DISK`]: the front end reads, merges and tries again.
pub fn write(root: &Path, name: &str, content: &str, base: Option<Option<&str>>) -> Result<(), String> {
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
    let mode = current.as_ref().map_or(0o644, |(_, mode)| *mode);
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let temp_name = format!(".{file}.{}.{nanos}{TEMP_MARK}", std::process::id());
    let temp = OsStr::new(&temp_name);
    let target = OsStr::new(file);
    let refuse = |dir: &Dir| {
        let _ = dir.unlink(temp, false);
        Err(CHANGED_ON_DISK.to_string())
    };
    // 1. Stage: everything slow happens before the file is looked at again.
    let staged = (|| {
        let mut out = dir.create_new(temp)?;
        out.write_all(content.as_bytes())?;
        out.set_permissions(std::fs::Permissions::from_mode(mode))?;
        out.sync_all()
    })();
    if let Err(err) = staged {
        let _ = dir.unlink(temp, false);
        return Err(err.to_string());
    }
    let Some(base) = base else {
        // A .grove file: Grove's own, replaced outright.
        let done = dir.rename_child(temp, &dir, target).and_then(|()| dir.sync());
        if let Err(err) = done {
            let _ = dir.unlink(temp, false);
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
        return match dir.rename_noreplace(temp, target) {
            Ok(()) => dir.sync().map_err(|e| e.to_string()),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => refuse(&dir),
            Err(err) => {
                let _ = dir.unlink(temp, false);
                Err(err.to_string())
            }
        };
    };
    match dir.exchange(temp, target) {
        Ok(true) => {}
        // No RENAME_EXCHANGE on this filesystem: replace, after the compare just made.
        Ok(false) => {
            return match dir.rename_child(temp, &dir, target).and_then(|()| dir.sync()) {
                Ok(()) => Ok(()),
                Err(err) => {
                    let _ = dir.unlink(temp, false);
                    Err(err.to_string())
                }
            };
        }
        // The file went away since the compare (ENOENT): the write is refused.
        Err(err) if is_missing(&err) => return refuse(&dir),
        Err(err) => {
            let _ = dir.unlink(temp, false);
            return Err(err.to_string());
        }
    }
    // The temp's name now holds what was the file. It must be exactly `base`.
    let displaced = read_in(&dir, &temp_name, name).ok().flatten();
    if displaced.as_ref().map(|(bytes, _)| bytes.as_slice()) == Some(base.as_bytes()) {
        let _ = dir.unlink(temp, false);
        return dir.sync().map_err(|e| e.to_string());
    }
    // Another writer's file was taken out: put it back. If yet another write replaced Grove's
    // text in between, that newest file goes back in place instead.
    let restored = if dir.exchange(temp, target).unwrap_or(false) {
        let back = read_in(&dir, &temp_name, name).ok().flatten();
        if back.as_ref().map(|(bytes, _)| bytes.as_slice()) != Some(content.as_bytes()) {
            let _ = dir.exchange(temp, target);
        }
        true
    } else {
        // Over Grove's text, which loses nothing of anyone else's.
        dir.rename_child(temp, &dir, target).is_ok()
    };
    let _ = dir.sync();
    if !restored {
        // Never delete the other writer's text: it stays under the temp's name.
        return Err(format!("{name} changed while Grove wrote it; the other copy is kept as {temp_name}"));
    }
    refuse(&dir)
}

/// Grove's own dead temps for one allowlisted `.obsidian` file, `.{file}.{pid}.{nanos}.grove-tmp`
/// from a process that is gone, removed through the folder handle. Nothing else in `.obsidian` is
/// looked at: other names, links, folders and live temps stay.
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::tmp_dir;
    use std::fs;
    use std::os::unix::fs::symlink;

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
}
