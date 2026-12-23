//! Path checks and atomic file writes. User paths stay inside the vault.

#[cfg(unix)]
use std::ffi::CString;
use std::fs;
// Windows creates its files held, through held folders (`crate::win::create_held`).
#[cfg(not(windows))]
use std::fs::OpenOptions;
use std::io::{self, Write};
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// `renameat2` flags. A missing-note restore must not replace a file that
/// appeared after the existence check. An expected restore exchanges so the
/// inode it displaces stays linked until that text is preserved.
const RENAME_NOREPLACE: u32 = 1;
const RENAME_EXCHANGE: u32 = 2;
#[cfg(unix)]
const AT_FDCWD: i32 = -100;

#[cfg(unix)]
extern "C" {
    fn renameat2(olddirfd: i32, oldpath: *const i8, newdirfd: i32, newpath: *const i8, flags: u32) -> i32;
    fn localtime_r(time: *const i64, out: *mut Tm) -> *mut Tm;
}

/// C `struct tm` (glibc and musl on 64-bit Linux), for the local date in a copy's name.
#[cfg(unix)]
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

/// Grove's own settings folder in the vault (settings Obsidian doesn't have, and all of them in
/// a vault without `.obsidian/`). Hidden like the others: never listed, searched, indexed or
/// reported by the watcher; only the config commands (`config_io`) touch it.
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
    // Windows names ignore case: `.OBSIDIAN` is the `.obsidian` folder there.
    #[cfg(windows)]
    let name = name.to_ascii_lowercase();
    #[cfg(windows)]
    let name = name.as_str();
    SKIP_DIRS.contains(&name) || name.contains(TEMP_MARK) || name.ends_with(ASIDE_MARK)
}

/// A folder of [`SKIP_DIRS`], as [`ignored_component`] compares them: on Windows in any case, so
/// the startup sweeps skip `.OBSIDIAN` as the page does (S1208 SF review r1).
fn skip_dir(name: &str) -> bool {
    #[cfg(windows)]
    let name = name.to_ascii_lowercase();
    #[cfg(windows)]
    let name = name.as_str();
    SKIP_DIRS.contains(&name)
}

/// `.grove` ([`CONFIG_DIR`]); on Windows in any case.
fn is_config_dir(name: &str) -> bool {
    if cfg!(windows) {
        name.eq_ignore_ascii_case(CONFIG_DIR)
    } else {
        name == CONFIG_DIR
    }
}

/// A name Windows would not keep as written: a trailing dot or space (dropped, so `.obsidian.`
/// is `.obsidian`), a character Windows forbids (`* ? " < > |`, control characters; `:` and `\`
/// are refused on every target), or a device name (`CON`, `NUL`, `COM1`, `LPT1`..., with any
/// extension; `COM0`-`COM9`, `COM¹²³`). Checked only on Windows ([`normalize_rel`]); a plain function so Linux tests it.
pub(crate) fn windows_unsafe_component(name: &str) -> bool {
    if name.ends_with('.') || name.ends_with(' ') || name.chars().any(|c| matches!(c, '*' | '?' | '"' | '<' | '>' | '|' | '\0'..='\u{1f}')) {
        return true;
    }
    let stem = name.split('.').next().unwrap_or("").trim_end_matches(' ').to_ascii_uppercase();
    let numbered = |prefix: &str| {
        stem.strip_prefix(prefix)
            .is_some_and(|n| matches!(n, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "\u{b9}" | "\u{b2}" | "\u{b3}"))
    };
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || numbered("COM") || numbered("LPT")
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
        || cfg!(windows) && rel.split('/').any(windows_unsafe_component)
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

/// The folders a vault change is made in, held for as long as this lives (S1208 SF review r4).
///
/// Windows: the vault root (opened by its path: the trusted anchor) and every folder from it down
/// to the one the change is made in, each opened relative to the one above without following a
/// link or junction, and held so that no other program can move or delete any of them
/// ([`crate::win::hold_folders`]). A link or junction put on the way before they are held is
/// refused here. While it lives, the changes this module makes in a held folder go through that
/// folder's handle, and a change in an unheld folder of the vault is refused. Held folders are
/// found by the spelling of a path ([`crate::win::FolderHold`]): a spelling two different held
/// folders share (names that differ in case only) is refused for reads and changes; a change
/// spelled another way is refused when its folder, or one above, opened by path, is a held one
/// (a check that goes by path and can be raced; S1208 SF review r7). Reads outside a held folder
/// (the index) still go by path. What the hold cannot stop: an empty held folder can still be
/// turned into a junction where it stands, which redirects a later path read through it, though
/// not a change made through its handle (S1208 SF review r6). Elsewhere nothing is held, as
/// before; `create` makes the missing folders with `create_dir_all`, as the callers did.
pub struct Anchor {
    #[cfg(windows)]
    _held: crate::win::FolderHold,
}

/// Hold the folders from `root` down to `dir`, a folder in the vault ([`Anchor`]); `create` makes
/// any of them that is missing first. Windows: while it lives, the changes this module makes in
/// those folders go through their held handles ([`crate::win::FolderHold`]; S1208 SF review r5,
/// r6), not their paths.
pub fn anchor(root: &Path, dir: &Path, create: bool) -> Result<Anchor, String> {
    #[cfg(test)]
    fire_step("before-anchor", dir);
    #[cfg(windows)]
    {
        let invalid = || format!("invalid path: {}", dir.display());
        let rel = dir.strip_prefix(root).map_err(|_| invalid())?;
        let mut names = Vec::new();
        for part in rel.components() {
            match part {
                std::path::Component::Normal(name) => names.push(name),
                _ => return Err(invalid()),
            }
        }
        let held = crate::win::hold_folders(root, &names, create).map_err(|err| format!("{err}: {}", dir.display()))?;
        #[cfg(test)]
        fire_step("anchored", dir);
        Ok(Anchor { _held: held })
    }
    #[cfg(not(windows))]
    {
        let _ = root;
        if create {
            fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        }
        #[cfg(test)]
        fire_step("anchored", dir);
        Ok(Anchor {})
    }
}

/// The folder `full`, a path in the vault, is in: [`anchor`]'s `dir` for a change of `full`.
pub fn folder_of<'a>(root: &'a Path, full: &'a Path) -> &'a Path {
    full.parent().unwrap_or(root)
}

/// Vault-relative form of an absolute path, or `None` when it is outside or ignored. On Windows a
/// path that spells the root another way (`\\?\` or plain, `/` or `\`, another case) is inside
/// too ([`windows_rel`]), so a watcher event is never dropped for its spelling.
pub fn rel_of(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok().map(Path::to_path_buf);
    #[cfg(windows)]
    let rel = rel.or_else(|| windows_rel(root.to_str()?, path.to_str()?).map(PathBuf::from));
    let rel = rel?;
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
            #[cfg(not(windows))]
            let inside = canonical(&probe).map_err(|e| e.to_string())?.starts_with(root);
            // Windows: `canonical` keeps a long or lossy path in its `\\?\` form and gives a short
            // one plainly, so a root and its descendant can come back spelled two ways. Compared
            // both in the `\\?\` form, which is lossless (S1208 SF review r2), made from the
            // root's own UTF-16, so a root that is no valid Unicode compares too (review r3).
            #[cfg(windows)]
            let inside = {
                use std::os::windows::ffi::{OsStrExt, OsStringExt};
                let wide: Vec<u16> = root.as_os_str().encode_wide().collect();
                let root = PathBuf::from(std::ffi::OsString::from_wide(&verbatim_windows_wide(&wide)));
                probe.canonicalize().is_ok_and(|real| real.starts_with(&root))
            };
            if !inside {
                return Err(format!("invalid path: {}", full.display()));
            }
            return Ok(());
        }
        if !probe.pop() {
            return Err(format!("invalid path: {}", full.display()));
        }
    }
}

/// `path` with every link resolved, as [`Path::canonicalize`]. On Windows the `\\?\` form that
/// gives is turned back into the plain one (`C:\…`, `\\server\share\…`) only where the plain one
/// names the same place ([`plain_windows_path`]); otherwise it stays as it is, so the path Grove
/// reads and writes through is never another one (S1208 SF review r1).
pub fn canonical(path: &Path) -> io::Result<PathBuf> {
    Ok(plain_form(&path.canonicalize()?))
}

/// The form [`canonical`] gives a path already resolved, without looking at the disk again:
/// Windows: its plain form where that names the same place, else as it is. Elsewhere, as it is.
pub fn plain_form(real: &Path) -> PathBuf {
    #[cfg(windows)]
    if let Some(plain) = real.to_str().and_then(plain_windows_path) {
        return PathBuf::from(plain);
    }
    real.to_path_buf()
}

/// The plain form of a `\\?\` path: `\\?\C:\a` is `C:\a`, `\\?\UNC\srv\share\a` is
/// `\\srv\share\a`. `None` where the plain form would name another place or none, so the path
/// stays as it is: a volume GUID or device path, a name the plain form changes (a trailing dot or
/// space, a device name; [`windows_unsafe_component`]), or a path too long for the plain form.
/// Plain strings, so Linux tests it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn plain_windows_path(path: &str) -> Option<String> {
    let rest = path.strip_prefix(r"\\?\")?;
    let (plain, names) = if let Some(unc) = rest.strip_prefix(r"UNC\") {
        (format!(r"\\{unc}"), unc.split('\\').skip(2))
    } else {
        let bytes = rest.as_bytes();
        if !(bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\') {
            return None;
        }
        (rest.to_string(), rest.split('\\').skip(1))
    };
    let lossless = plain.encode_utf16().count() < 248 && !names.filter(|name| !name.is_empty()).any(windows_unsafe_component);
    lossless.then_some(plain)
}

/// The `\\?\` form of a plain Windows path, the inverse of [`plain_windows_path`]: `C:\a` is
/// `\\?\C:\a`, `\\srv\share\a` is `\\?\UNC\srv\share\a`. A path already in a `\\?\` form, or any other
/// form, is returned as it is. Tests only: the code uses [`verbatim_windows_wide`].
#[cfg(test)]
pub(crate) fn verbatim_windows_path(path: &str) -> String {
    let wide: Vec<u16> = path.encode_utf16().collect();
    String::from_utf16(&verbatim_windows_wide(&wide)).expect("made of the path's own units")
}

/// The `\\?\` form of a plain Windows path, on UTF-16 units as Windows spells a path, so a path
/// that is no valid Unicode (an unpaired surrogate) keeps every unit (S1208 SF review r3): `C:\a`
/// is `\\?\C:\a`, `\\srv\share\a` is `\\?\UNC\srv\share\a`, any other form is returned as it
/// is. The inverse of [`plain_windows_path`]. Plain units, so Linux tests it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn verbatim_windows_wide(path: &[u16]) -> Vec<u16> {
    let starts = |text: &str| path.len() >= text.len() && path.iter().zip(text.encode_utf16()).all(|(a, b)| *a == b);
    if starts(r"\\?\") {
        return path.to_vec();
    }
    if starts(r"\\") {
        return r"\\?\UNC\".encode_utf16().chain(path[2..].iter().copied()).collect();
    }
    let letter = path.first().is_some_and(|&c| c < 0x80 && (c as u8).is_ascii_alphabetic());
    if letter && path.get(1) == Some(&u16::from(b':')) && path.get(2) == Some(&u16::from(b'\\')) {
        return r"\\?\".encode_utf16().chain(path.iter().copied()).collect();
    }
    path.to_vec()
}

/// `path` relative to `root`, `/`-separated, when `path` is inside `root` by a spelling Windows
/// takes for the same folder: `\\?\` or plain, `\\?\UNC\` or `\\`, `/` or `\`, any case. `None`
/// when it is not inside, or is `root` itself. A name differing in a trailing dot or space is
/// another folder. 8.3 short names are not expanded. Plain strings, so Linux tests it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn windows_rel(root: &str, path: &str) -> Option<String> {
    fn parts(path: &str) -> (bool, Vec<String>) {
        let path = path.replace('/', "\\");
        let (unc, rest) = if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
            (true, rest)
        } else if let Some(rest) = path.strip_prefix(r"\\?\") {
            (false, rest)
        } else if let Some(rest) = path.strip_prefix(r"\\") {
            (true, rest)
        } else {
            (false, path.as_str())
        };
        (unc, rest.split('\\').filter(|name| !name.is_empty()).map(str::to_string).collect())
    }
    let (root_unc, root) = parts(root);
    let (path_unc, path) = parts(path);
    if root_unc != path_unc || root.is_empty() || path.len() <= root.len() {
        return None;
    }
    root.iter().zip(&path).all(|(a, b)| a.to_lowercase() == b.to_lowercase()).then(|| path[root.len()..].join("/"))
}

/// The names in one `FILE_FULL_DIR_INFO` buffer. Every record is checked against the buffer
/// before it is read (S1208 SF review r2): a whole header, an even name length, a name that ends
/// inside the buffer, and a next offset that moves forward past the header and stays inside. A
/// record that breaks any of these is an I/O error, never a read past the buffer. Windows lists
/// folders with it ([`crate::win`]); plain bytes, so Linux tests it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn full_dir_names(bytes: &[u8]) -> io::Result<Vec<Vec<u16>>> {
    // FILE_FULL_DIR_INFO: NextEntryOffset at 0, FileNameLength at 60, FileName at 68.
    const NAME_LENGTH: usize = 60;
    const NAME: usize = 68;
    let bad = || io::Error::new(io::ErrorKind::InvalidData, "malformed directory listing");
    let u32_at = |at: usize| -> io::Result<usize> {
        let field = bytes.get(at..at + 4).ok_or_else(bad)?;
        Ok(u32::from_le_bytes([field[0], field[1], field[2], field[3]]) as usize)
    };
    let mut names = Vec::new();
    let mut at = 0usize;
    loop {
        if bytes.len().saturating_sub(at) < NAME {
            return Err(bad());
        }
        let next = u32_at(at)?;
        let length = u32_at(at + NAME_LENGTH)?;
        let end = (at + NAME).checked_add(length).ok_or_else(bad)?;
        if length == 0 || length % 2 != 0 || end > bytes.len() {
            return Err(bad());
        }
        names.push(bytes[at + NAME..end].chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect());
        if next == 0 {
            return Ok(names);
        }
        // The next record starts on an 8-byte boundary, at or past this one's name, and inside
        // the buffer (S1208 SF review r3: one overlapping the name was taken).
        if next % 8 != 0 || next.checked_add(at).is_none_or(|start| start < end || start >= bytes.len()) {
            return Err(bad());
        }
        at += next;
    }
}

/// One record of a folder listing that carries identities ([`dir_records`]).
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct DirRecord {
    pub name: Vec<u16>,
    pub attributes: u32,
    /// The reparse tag; meaningful only when `attributes` marks a reparse point.
    pub tag: u32,
    pub id: u128,
    /// Its `ChangeTime` as listed (S1208 SF review r12), which File recovery compares with the
    /// one read through its hold before it removes the file.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub change: i64,
}

/// The records in one buffer of `FILE_ID_EXTD_DIR_INFO` (`wide`) or `FILE_ID_BOTH_DIR_INFO`
/// entries, as `GetFileInformationByHandleEx` fills it ([`crate::win::list_ids_at`]; S1208 SF
/// review r7). The same checks as [`full_dir_names`]. Plain byte parsing, so Linux tests it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn dir_records(bytes: &[u8], wide: bool) -> io::Result<Vec<DirRecord>> {
    // Both: NextEntryOffset at 0, ChangeTime at 32, FileAttributes at 56, FileNameLength at 60.
    // FILE_ID_EXTD_DIR_INFO: ReparsePointTag at 68, FileId (16 bytes) at 72, FileName at 88.
    // FILE_ID_BOTH_DIR_INFO: EaSize (a reparse point's tag) at 64, FileId (8 bytes) at 96,
    // FileName at 104.
    const ATTRIBUTES: usize = 56;
    const NAME_LENGTH: usize = 60;
    let (tag_at, id_at, id_len, name_at) = if wide { (68, 72, 16, 88) } else { (64, 96, 8, 104) };
    let bad = || io::Error::new(io::ErrorKind::InvalidData, "malformed directory listing");
    let u32_at = |at: usize| -> io::Result<u32> {
        let field = bytes.get(at..at + 4).ok_or_else(bad)?;
        Ok(u32::from_le_bytes([field[0], field[1], field[2], field[3]]))
    };
    let mut records = Vec::new();
    let mut at = 0usize;
    loop {
        if bytes.len().saturating_sub(at) < name_at {
            return Err(bad());
        }
        let next = u32_at(at)? as usize;
        let length = u32_at(at + NAME_LENGTH)? as usize;
        let end = (at + name_at).checked_add(length).ok_or_else(bad)?;
        if length == 0 || length % 2 != 0 || end > bytes.len() {
            return Err(bad());
        }
        let mut id = [0u8; 16];
        id[..id_len].copy_from_slice(&bytes[at + id_at..at + id_at + id_len]);
        let mut change = [0u8; 8];
        change.copy_from_slice(&bytes[at + 32..at + 40]);
        records.push(DirRecord {
            name: bytes[at + name_at..end].chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect(),
            attributes: u32_at(at + ATTRIBUTES)?,
            tag: u32_at(at + tag_at)?,
            id: u128::from_le_bytes(id),
            change: i64::from_le_bytes(change),
        });
        if next == 0 {
            return Ok(records);
        }
        if next % 8 != 0 || next.checked_add(at).is_none_or(|start| start < end || start >= bytes.len()) {
            return Err(bad());
        }
        at += next;
    }
}

/// A 64-bit file index in the 53 bits a JavaScript number holds exactly: the bits above 53 xored
/// into the low ones. Windows file identities go to the page this way ([`crate::win`]). Plain
/// arithmetic, so Linux tests it.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) fn fold_53(index: u64) -> u64 {
    const MASK: u64 = (1 << 53) - 1;
    (index & MASK) ^ (index >> 53)
}

/// Largest settings file the config commands read or write.
pub const CONFIG_MAX_BYTES: usize = 1 << 20;

/// Obsidian's settings folder. Hidden like the others; the config commands (`config_io`)
/// reach only the files in [`OBSIDIAN_FILES`], as `obsidian/<name>`.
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

/// Absolute path of the one allowlisted foreign settings file, `cinder`/`settings.json`
/// (`.cinder/settings.json`). Every other pair is refused (Obsidian's files are read live
/// through `config_io`). The folder must not lead outside the vault (a symlinked
/// `.cinder` is refused).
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
// Windows property edits publish through `replace_if_unchanged` instead (S1208 SF review r2).
#[cfg_attr(windows, allow(dead_code))]
pub fn atomic_write_durable(path: &Path, bytes: &[u8]) -> io::Result<WriteReceipt> {
    replace(path, bytes, true)
}

/// Windows: [`stage_held`], then the staged file itself is renamed over `path` through its handle
/// (S1208 SF review r6): what is published is exactly what was written, whatever has the temp's
/// name meanwhile, and a failure removes that file through the same handle.
#[cfg(windows)]
fn replace(path: &Path, bytes: &[u8], _sync_dir: bool) -> io::Result<WriteReceipt> {
    let file = stage_held(path, &temp_path_for(path), bytes)?;
    // Nothing can write to the staged file while it is open, and the rename moves this file.
    let written = match file.metadata() {
        Ok(written) => written,
        Err(err) => {
            let _ = crate::win::dispose(&file);
            return Err(err);
        }
    };
    // A killed process stops here, leaving the temp for the open-time sweep.
    #[cfg(test)]
    if take_crash(CrashPoint::BeforeRename) {
        return Err(io::Error::new(io::ErrorKind::Other, "injected crash before rename"));
    }
    if let Err(err) = crate::win::rename_open(&file, path, true) {
        let _ = crate::win::dispose(&file);
        return Err(err);
    }
    drop(file);
    #[cfg(test)]
    if take_crash(CrashPoint::BeforeDirSync) {
        return Err(io::Error::new(io::ErrorKind::Other, "injected crash before directory sync"));
    }
    #[cfg(test)]
    fire_after_publish(path);
    Ok(WriteReceipt { metadata: written })
}

#[cfg(not(windows))]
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
    let mut file = create_new(&tmp)?;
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
        rename_replacing(&tmp, path)?;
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
        let _ = remove_path(&tmp);
    }
    write_res
}

#[cfg(unix)]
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

/// Windows: `RENAME_NOREPLACE` is `MoveFileExW` without replace, in one step. There is no
/// `RENAME_EXCHANGE`: it is refused ([`flag_refused`]), and callers take the path they take on a
/// Linux file system without it.
#[cfg(windows)]
fn rename_with(from: &Path, to: &Path, flags: u32) -> io::Result<()> {
    match flags {
        RENAME_NOREPLACE => crate::win::move_noreplace(from, to),
        _ => Err(io::Error::from_raw_os_error(crate::win::ERROR_NOT_SUPPORTED)),
    }
}

fn noreplace_rename(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(test)]
    if let Some(errno) = REFUSE_NOREPLACE.with(|slot| slot.get()) {
        return Err(io::Error::from_raw_os_error(errno));
    }
    rename_with(from, to, RENAME_NOREPLACE)
}

/// Windows: `bytes` written to a new temp at `tmp` next to `path` and synced, the file held
/// ([`crate::win::create_held`]: no other program can write to it, rename it or delete it while
/// it is open; S1208 SF review r6). A change the held-folder registry refuses (a folder of a held
/// vault that is not held, an ambiguous or aliased one) is refused before anything is made (review
/// r7). The folder is made only when no change holds it (a held folder exists), and the old file's
/// attributes are read from the entry itself, relative to the held folder, never through a link. A
/// failure removes the temp through its handle.
#[cfg(windows)]
fn stage_held(path: &Path, tmp: &Path, bytes: &[u8]) -> io::Result<fs::File> {
    crate::win::check_change(tmp)?;
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !crate::win::is_held(parent) {
            fs::create_dir_all(parent)?;
        }
    }
    // Tests: the change has reached the create in its held folder (S1208 SF review r10).
    #[cfg(test)]
    fire_step("stage-create", tmp);
    let mut file = crate::win::create_held(tmp)?;
    let staged = (|| -> io::Result<()> {
        let permissions = match crate::win::metadata_no_follow(path) {
            Ok(old) => Some(old.permissions()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        file.write_all(bytes)?;
        if let Some(permissions) = permissions {
            file.set_permissions(permissions)?;
        }
        sync_file(&file)
    })();
    match staged {
        Ok(()) => Ok(file),
        Err(err) => {
            let _ = crate::win::dispose(&file);
            Err(err)
        }
    }
}

/// Windows: move the staged `file` to `to` through its handle, never replacing; test builds can
/// refuse it as [`noreplace_rename`] can.
#[cfg(windows)]
fn publish_open(file: &fs::File, to: &Path) -> io::Result<()> {
    #[cfg(test)]
    if let Some(errno) = REFUSE_NOREPLACE.with(|slot| slot.get()) {
        return Err(io::Error::from_raw_os_error(errno));
    }
    crate::win::rename_open(file, to, false)
}

/// Write `bytes` to a temp file next to `path` and sync it. The caller publishes it.
#[cfg(not(windows))]
fn stage_temp(path: &Path, bytes: &[u8]) -> io::Result<(PathBuf, fs::File, fs::Metadata)> {
    stage_at(path, temp_path_for(path), bytes)
}

/// [`stage_temp`] at a given new name (created exclusively).
#[cfg(not(windows))]
fn stage_at(path: &Path, tmp: PathBuf, bytes: &[u8]) -> io::Result<(PathBuf, fs::File, fs::Metadata)> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let mut file = create_new(&tmp)?;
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
            let _ = remove_path(&tmp);
            Err(err)
        }
    }
}

/// Errnos from `renameat2` on a filesystem that does not support its flags: EINVAL (NFS,
/// FUSE without rename2, 9p), ENOSYS, EOPNOTSUPP.
#[cfg(unix)]
fn flag_refused(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(22 | 38 | 95))
}

/// Windows: never. A move without replacing that the file system refuses fails as it is: there
/// is no fallback (S1208 SF review r5: a link followed by an unlink by path, or a check followed by
/// a replacing rename, are the Unix fallbacks this must not take).
#[cfg(windows)]
fn flag_refused(_err: &io::Error) -> bool {
    false
}

/// [`publish_noreplace`] where `RENAME_NOREPLACE` is refused. A hard link does not replace
/// either, publishes the complete synced file in one step, and keeps its inode; NFS supports it.
/// A file system with neither (some FUSE file systems) cannot put a finished file at a path
/// without risking another program's file there: the publish is refused and nothing is created
/// (S1208 RA review r4: an exclusive create made the path visible before its bytes were written,
/// and its copy could not tell an in-place rewrite from its own bytes).
fn publish_without_noreplace(tmp: &Path, path: &Path) -> io::Result<()> {
    match hard_link(tmp, path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Err(err),
        // EPERM (FAT and others refuse links), EINVAL, ENOSYS, EOPNOTSUPP.
        Err(err) if matches!(err.raw_os_error(), Some(1 | 22 | 38 | 95)) => Err(io::Error::new(
            io::ErrorKind::Unsupported,
            format!("this file system can neither rename without replacing nor hard-link ({err}), so Grove cannot add a file there without risking another program's file"),
        )),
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
/// `RENAME_NOREPLACE` it falls back to a hard link; without either it is refused
/// ([`publish_without_noreplace`]). The receipt is the published file's: both keep the inode.
#[cfg(windows)]
pub fn publish_noreplace(path: &Path, bytes: &[u8]) -> io::Result<WriteReceipt> {
    // Windows: the staged file is published through its own handle (S1208 SF review r6).
    let file = stage_held(path, &temp_path_for(path), bytes)?;
    let metadata = match file.metadata() {
        Ok(metadata) => metadata,
        Err(err) => {
            let _ = crate::win::dispose(&file);
            return Err(err);
        }
    };
    #[cfg(test)]
    if take_crash(CrashPoint::BeforeRename) {
        return Err(io::Error::new(io::ErrorKind::Other, "injected crash before rename"));
    }
    #[cfg(test)]
    fire_before_rename(path);
    match publish_open(&file, path) {
        Ok(()) => {
            drop(file);
            #[cfg(test)]
            fire_after_publish(path);
            Ok(WriteReceipt { metadata })
        }
        Err(err) => {
            let _ = crate::win::dispose(&file);
            Err(err)
        }
    }
}

#[cfg(not(windows))]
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
            let _ = remove_path(&tmp);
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
            let _ = remove_path(&tmp);
            Err(err)
        }
    }
}

/// Bytes staged next to a note by [`stage_noreplace`], ready for [`publish_staged`]. Windows: the
/// staged file's own handle ([`stage_held`]), through which it is published or removed, so what
/// is published is what was written and a cleanup removes nothing else (S1208 SF review r6).
pub struct Staged {
    #[cfg(not(windows))]
    tmp: PathBuf,
    #[cfg(not(windows))]
    metadata: fs::Metadata,
    #[cfg(windows)]
    file: fs::File,
}

/// Stage `bytes` for `path` and prove that this folder can publish without replacing: the
/// staged temp is itself moved, no-replace, to a second temp name. A file system that can do
/// neither `RENAME_NOREPLACE` nor hard links is refused here, before the caller moves anything.
#[cfg(not(windows))]
pub fn stage_noreplace(path: &Path, bytes: &[u8]) -> io::Result<Staged> {
    let (tmp, file, metadata) = stage_temp(path, bytes)?;
    drop(file);
    let proven = temp_path_for(path);
    match move_noreplace(&tmp, &proven) {
        Ok(()) => Ok(Staged { tmp: proven, metadata }),
        Err(err) => {
            let _ = remove_path(&tmp);
            Err(err)
        }
    }
}

/// Windows: [`stage_held`], and the proof is the staged file moved through its handle.
#[cfg(windows)]
pub fn stage_noreplace(path: &Path, bytes: &[u8]) -> io::Result<Staged> {
    let file = stage_held(path, &temp_path_for(path), bytes)?;
    match publish_open(&file, &temp_path_for(path)) {
        Ok(()) => Ok(Staged { file }),
        Err(err) => {
            let _ = crate::win::dispose(&file);
            Err(err)
        }
    }
}

/// Publish what [`stage_noreplace`] staged, only while `path` is free. The temp is removed
/// either way.
#[cfg(not(windows))]
pub fn publish_staged(staged: Staged, path: &Path) -> io::Result<WriteReceipt> {
    #[cfg(test)]
    if let Some(err) = injected("publish-staged") {
        let _ = remove_path(&staged.tmp);
        return Err(err);
    }
    match move_noreplace(&staged.tmp, path) {
        Ok(()) => {
            sync_parent(path)?;
            Ok(WriteReceipt { metadata: staged.metadata })
        }
        Err(err) => {
            let _ = remove_path(&staged.tmp);
            Err(err)
        }
    }
}

/// Windows: the staged file itself, moved through its handle; its metadata, taken through that
/// handle, is the published file's. On failure it is removed through the same handle.
#[cfg(windows)]
pub fn publish_staged(staged: Staged, path: &Path) -> io::Result<WriteReceipt> {
    publish_staged_held(staged, path).map(|(receipt, _)| receipt)
}

/// [`publish_staged`], with the published file's handle on Windows, still held (no other program
/// can write to it, move it or delete it while it is open; S1208 SF review r11), for a caller that
/// lets an earlier version go on the strength of this one being in. Elsewhere `None`: the file is
/// published as [`publish_staged`] publishes it.
pub fn publish_staged_kept(staged: Staged, path: &Path) -> io::Result<(WriteReceipt, Option<fs::File>)> {
    #[cfg(windows)]
    return publish_staged_held(staged, path).map(|(receipt, file)| (receipt, Some(file)));
    #[cfg(not(windows))]
    publish_staged(staged, path).map(|receipt| (receipt, None))
}

/// Windows [`publish_staged`], which also returns the published file's handle, still held (no other
/// program can write to it, move it or delete it while it is open; S1208 SF review r10).
#[cfg(windows)]
fn publish_staged_held(staged: Staged, path: &Path) -> io::Result<(WriteReceipt, fs::File)> {
    let file = staged.file;
    #[cfg(test)]
    if let Some(err) = injected("publish-staged") {
        let _ = crate::win::dispose(&file);
        return Err(err);
    }
    let published = file.metadata().and_then(|metadata| publish_open(&file, path).map(|()| metadata));
    match published {
        Ok(metadata) => Ok((WriteReceipt { metadata }, file)),
        Err(err) => {
            let _ = crate::win::dispose(&file);
            Err(err)
        }
    }
}

/// Drop what [`stage_noreplace`] staged, unpublished.
pub fn discard(staged: Staged) {
    #[cfg(windows)]
    let _ = crate::win::dispose(&staged.file);
    #[cfg(not(windows))]
    let _ = remove_path(&staged.tmp);
}

/// Exchange `bytes` onto `path`. The inode that was at `path` stays at the
/// returned temp path until the caller preserves it or puts it back.
pub fn publish_exchange(path: &Path, bytes: &[u8]) -> io::Result<(WriteReceipt, PathBuf)> {
    #[cfg(windows)]
    return exchange_refused_here(path, bytes);
    #[cfg(not(windows))]
    exchange_from(path, stage_temp(path, bytes)?)
}

/// [`publish_exchange`], staged at an aside name ([`ASIDE_MARK`]): after the exchange that name
/// holds the note's previous bytes, and a crash before the caller releases them leaves them for
/// [`recover_asides`] instead of the temp sweep (S1208 RA review r3).
pub fn publish_exchange_aside(path: &Path, bytes: &[u8]) -> io::Result<(WriteReceipt, PathBuf)> {
    #[cfg(windows)]
    return exchange_refused_here(path, bytes);
    #[cfg(not(windows))]
    exchange_from(path, stage_at(path, aside_path(path, bytes), bytes)?)
}

/// Windows has no `RENAME_EXCHANGE` ([`rename_with`]): refused before anything is staged.
#[cfg(windows)]
fn exchange_refused_here(_path: &Path, _bytes: &[u8]) -> io::Result<(WriteReceipt, PathBuf)> {
    Err(io::Error::from_raw_os_error(crate::win::ERROR_NOT_SUPPORTED))
}

#[cfg(not(windows))]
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
        let _ = remove_path(&tmp);
        return Err(io::Error::from_raw_os_error(errno));
    }
    match rename_with(&tmp, path, RENAME_EXCHANGE) {
        Ok(()) => {
            #[cfg(test)]
            fire_after_publish(path);
            Ok((WriteReceipt { metadata }, tmp))
        }
        Err(err) => {
            let _ = remove_path(&tmp);
            Err(err)
        }
    }
}

/// Move `from` to `to` only when nothing is at `to`; an existing file is an `AlreadyExists`
/// error and both stay as they are. Without `RENAME_NOREPLACE` it falls back as
/// [`publish_noreplace`] does: a hard link (the same inode under the new name, then the old
/// name is dropped), or a refusal that leaves `from` as it is. Bytes are never copied.
pub fn move_noreplace(from: &Path, to: &Path) -> io::Result<()> {
    match noreplace_rename(from, to) {
        Err(err) if flag_refused(&err) => {
            publish_without_noreplace(from, to)?;
            // After a hard link `from` is a second name; after the rename it is already gone.
            let _ = remove_path(from);
            Ok(())
        }
        other => other,
    }
}

/// A new hidden name next to `path` for setting a note's bytes aside:
/// `.{name}.{machine}.{seal}.{pid}.{nanos}` and [`ASIDE_MARK`]. `machine` is [`machine_tag`];
/// `seal` is [`seal`] of `bytes`, the bytes Grove first puts at that name (a placeholder or the
/// draft it is about to exchange in), so that recovery can tell them from a version that was set
/// aside there. Unlike a temp it is never swept: [`recover_asides`] handles leftovers.
pub fn aside_path(path: &Path, bytes: &[u8]) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    let machine = machine_tag().unwrap_or("unknown");
    parent.join(format!(".{name}.{machine}.{}.{}.{nanos}{ASIDE_MARK}", seal(bytes), std::process::id()))
}

/// 48 bits of FNV-1a over `bytes`, as 12 hex digits. Not a defence against a crafted file:
/// it tells Grove's own placeholder or draft from a different version set aside at its name.
pub fn seal(bytes: &[u8]) -> String {
    format!("{:012x}", fnv64(bytes) >> 16)
}

fn fnv64(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf2_9ce4_8422_2325, |hash, &b| (hash ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

/// This machine, as 8 hex digits of its systemd machine id (else its host name). None when
/// neither can be read: then no aside is ever taken for this machine's own.
///
/// Windows (S1208 SF review r7): `w` and 16 hex digits of the installation's `MachineGuid` with
/// the computer name, so two PCs that share a name are told apart, a renamed PC counts as another
/// (its earlier temps and asides are left alone), and no Linux client's parser takes it for a
/// process id or a Linux tag ([`temp_owner`], [`aside_parts`]). None when the GUID cannot be read:
/// then nothing is ever judged this PC's own.
pub fn machine_tag() -> Option<&'static str> {
    static TAG: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    TAG.get_or_init(|| {
        #[cfg(windows)]
        return crate::win::machine_guid().map(|guid| {
            let name = std::env::var("COMPUTERNAME").unwrap_or_default();
            format!("w{:016x}", fnv64(format!("{guid}\n{name}").as_bytes()))
        });
        #[cfg(not(windows))]
        ["/etc/machine-id", "/var/lib/dbus/machine-id", "/proc/sys/kernel/hostname"]
            .iter()
            .filter_map(|file| fs::read_to_string(file).ok())
            .map(|id| id.trim().to_string())
            .find(|id| !id.is_empty())
            .map(|id| format!("{:08x}", fnv64(id.as_bytes()) >> 32))
    })
    .as_deref()
}

/// Whether `machine` has the form [`machine_tag`] gives on this platform, or is `unknown`.
fn machine_shaped(machine: &str) -> bool {
    let hex = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    #[cfg(windows)]
    return machine == "unknown" || machine.strip_prefix('w').is_some_and(|rest| hex(rest, 16));
    #[cfg(not(windows))]
    return hex(machine, 8) || machine == "unknown";
}

/// Set the note at `path` aside and hold it ([`HeldAside`]) for a save, restore or edit to judge.
/// `Err((err, None))`: nothing was moved (`NotFound`: there is no note). `Err((err, Some(aside)))`:
/// the note was moved but could not be held, and the caller puts it back.
///
/// Windows (S1208 SF review r6): the note is held first ([`crate::win::hold`]: no other program
/// can write to it, move it or delete it), then moved through that hold, never replacing, to an
/// aside name nothing has; a name taken meanwhile is skipped for the next. No placeholder is made,
/// so no other program's file at the aside name is ever replaced or removed, and every later step
/// (the read, the move back, the conflicted copy, the removal) goes through the same hold. A note
/// that cannot be held is not moved at all. Elsewhere [`move_aside`] then [`hold_aside`], as
/// before.
pub fn take_aside(path: &Path) -> Result<HeldAside, (io::Error, Option<HeldAside>)> {
    #[cfg(windows)]
    {
        #[cfg(test)]
        if let Some(err) = injected("aside-hold") {
            return Err((unmoved(err), None));
        }
        let note = crate::win::hold(path).map_err(|err| (if err.kind() == io::ErrorKind::NotFound { err } else { unmoved(err) }, None))?;
        loop {
            let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            // Sealed in the name only, never written: an aside under it holds a version.
            let placeholder = format!("grove placeholder {} {nanos}\n", std::process::id());
            let aside = aside_path(path, placeholder.as_bytes());
            match note.rename(&aside) {
                Ok(()) => return Ok(HeldAside { path: aside, held: note }),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err((err, None)),
            }
        }
    }
    #[cfg(not(windows))]
    {
        let aside = move_aside(path).map_err(|err| (err, None))?;
        hold_aside(&aside).map_err(|err| (err, Some(HeldAside { path: aside })))
    }
}

/// Windows: why a note that could not be held was left where it was.
#[cfg(windows)]
fn unmoved(err: io::Error) -> io::Error {
    io::Error::new(err.kind(), format!("{}; nothing was written; the note was left as it was", hold_refused(&err)))
}

/// Move the note at `path` to a new aside name and return it. The name is created exclusively
/// first, holding a placeholder whose seal is in the name, so the rename only ever replaces that
/// placeholder of ours. The rename takes exactly the file that was at `path`.
#[cfg(not(windows))]
pub fn move_aside(path: &Path) -> io::Result<PathBuf> {
    let aside = loop {
        let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let placeholder = format!("grove placeholder {} {nanos}\n", std::process::id());
        let candidate = aside_path(path, placeholder.as_bytes());
        match create_new(&candidate) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(placeholder.as_bytes()) {
                    let _ = remove_path(&candidate);
                    return Err(err);
                }
                break candidate;
            }
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(err),
        }
    };
    match rename_replacing(path, &aside) {
        Ok(()) => {
            sync_parent(path)?;
            Ok(aside)
        }
        Err(err) => {
            let _ = remove_path(&aside);
            Err(err)
        }
    }
}

/// A note's aside, held while a save or restore judges it and lets it go (S1208 SF review r2).
///
/// Windows: opened so that no other program can write to it, move it or delete it for as long as
/// this lives ([`crate::win::hold`]); its bytes are read through that handle and it is removed
/// through it, so a writer that still had the note open cannot change it after it was judged.
/// A program that has it open for writing makes [`hold_aside`] fail, and the caller puts the note
/// back instead. Elsewhere it is the path, read and removed by name as before.
pub struct HeldAside {
    #[cfg_attr(windows, allow(dead_code))]
    path: PathBuf,
    #[cfg(windows)]
    held: crate::win::Held,
}

pub fn hold_aside(path: &Path) -> io::Result<HeldAside> {
    #[cfg(test)]
    if let Some(err) = injected("aside-hold") {
        return Err(err);
    }
    Ok(HeldAside {
        path: path.to_path_buf(),
        #[cfg(windows)]
        held: crate::win::hold(path)?,
    })
}

impl HeldAside {
    #[cfg_attr(windows, allow(dead_code))]
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// All its bytes.
    pub fn read(&self) -> io::Result<Vec<u8>> {
        #[cfg(test)]
        if let Some(err) = injected("aside-read") {
            return Err(err);
        }
        #[cfg(windows)]
        return self.held.read_all();
        #[cfg(not(windows))]
        fs::read(&self.path)
    }

    /// Windows: the held handle its bytes are read from.
    #[cfg(windows)]
    pub fn file(&self) -> &fs::File {
        self.held.file()
    }

    /// Remove it: on Windows through the held handle, so exactly the file that was judged.
    pub fn remove(self) -> io::Result<()> {
        #[cfg(windows)]
        return self.held.remove();
        #[cfg(not(windows))]
        remove_path(&self.path)
    }

    /// Move it to `to` only while nothing is there ([`move_noreplace`]). Windows moves it through
    /// the hold, so exactly the file judged moves, and keeps holding it when the move fails (S1208
    /// SF review r6). Elsewhere it is the path, as before.
    pub fn move_noreplace(self, to: &Path) -> Result<(), (io::Error, io::Result<HeldAside>)> {
        #[cfg(windows)]
        return match self.held.rename(to) {
            Ok(()) => Ok(()),
            Err(err) => Err((err, Ok(self))),
        };
        #[cfg(not(windows))]
        move_noreplace(&self.path, to).map_err(|err| (err, Ok(self)))
    }

    /// Keep it beside `original` as a conflicted copy ([`keep_as_copy`]). Windows moves it through
    /// the hold, so the copy is exactly the file judged (S1208 SF review r6); on failure it stays
    /// at its aside name. Elsewhere by its path, as before.
    pub fn keep(self, original: &Path) -> io::Result<PathBuf> {
        // Tests: "keep-copy" fails as copy_names does when every copy name is taken.
        #[cfg(test)]
        if let Some(err) = injected("keep-copy") {
            return Err(err);
        }
        // Windows: each copy is recorded for the vault to list and announce ([`take_kept`]; S1208
        // SF review r7).
        #[cfg(windows)]
        return copy_names(original, |copy| self.held.rename(copy)).inspect(|copy| {
            // Its identity too, so the copy is announced only while it is still there ([`kept_still_at`]).
            if let Ok(key) = crate::win::file_key(self.held.file()) {
                KEPT_IDS.with(|ids| ids.borrow_mut().push((copy.clone(), key)));
            }
            note_kept(Kept::Copy(copy.clone()));
        });
        #[cfg(not(windows))]
        keep_as_copy(&self.path, original)
    }

    /// Windows: whether the held file is the entry `listed` saw ([`crate::win::Held::is`]).
    #[cfg(windows)]
    fn is(&self, listed: &crate::win::Listed) -> bool {
        self.held.is(listed)
    }

    /// Windows: give it the name `to` through the hold and keep holding it.
    #[cfg(windows)]
    fn claim(self, to: &Path) -> Result<HeldAside, (io::Error, HeldAside)> {
        match self.held.rename(to) {
            Ok(()) => Ok(HeldAside { path: to.to_path_buf(), held: self.held }),
            Err(err) => Err((err, self)),
        }
    }
}

/// Why a file set aside could not be held: another program has it open for writing or deleting
/// only when Windows says so (a sharing violation); any other error as it is (S1208 SF review r3).
pub fn hold_refused(err: &io::Error) -> String {
    #[cfg(windows)]
    if err.raw_os_error() == Some(32) {
        return format!("the note is open in another program ({err})");
    }
    format!("the note could not be held ({err})")
}

/// Replace the file at `path` with `bytes`, but only while it still holds exactly `expected`, with
/// no moment in which another writer's version can be replaced (S1208 SF review r2; a Windows
/// property edit uses it, Linux keeps its rename over the note). The file is moved aside (which
/// takes exactly the file that was there), held so that no one can write to it, compared with
/// `expected`, and the new bytes are published only while the path is free.
///
/// `Ok(None)` when nothing was replaced and the caller may read again: the file differs from
/// `expected` (moved back, or kept as a conflicted copy if a file was created at the path
/// meanwhile), is gone, or a file was created at the path while it was empty (that file stays, and
/// the version set aside is kept beside it as a conflicted copy, as it was never compared with the
/// newcomer; S1208 SF review r4). A file that cannot be held (Windows: open for writing in another
/// program) is moved back and its error returned ([`hold_refused`]). An error says whether the
/// file went back, or names the aside that keeps it, after the error that stopped the change.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn replace_if_unchanged(path: &Path, expected: &[u8], bytes: &[u8]) -> io::Result<Option<WriteReceipt>> {
    let staged = stage_noreplace(path, bytes)?;
    #[cfg(test)]
    fire_step("before-aside", path);
    let held = match take_aside(path) {
        Ok(held) => held,
        Err((err, None)) => {
            discard(staged);
            return if err.kind() == io::ErrorKind::NotFound { Ok(None) } else { Err(err) };
        }
        Err((err, Some(unheld))) => {
            discard(staged);
            let err = io::Error::new(err.kind(), format!("{}; nothing was written", hold_refused(&err)));
            return Err(back_after(unheld, path, err));
        }
    };
    match held.read() {
        Ok(now) if now == expected => {}
        Ok(_) => {
            discard(staged);
            return aside_back(held, path).map(|()| None);
        }
        Err(err) => {
            discard(staged);
            return Err(back_after(held, path, err));
        }
    }
    #[cfg(test)]
    fire_step("before-publish", path);
    match publish_staged(staged, path) {
        Ok(receipt) => {
            retire(held);
            Ok(Some(receipt))
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            let aside = held.path().to_path_buf();
            held.keep(path)
                .map(|_| None)
                .map_err(|err| io::Error::new(err.kind(), format!("{err}; the note is kept at {}", aside.display())))
        }
        Err(err) => Err(back_after(held, path, err)),
    }
}

#[cfg(windows)]
thread_local! {
    /// Windows: the versions this thread's changes kept since the vault last asked ([`take_kept`]).
    static KEPT: std::cell::RefCell<Vec<Kept>> = const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(windows)]
thread_local! {
    /// Windows: the identity of each conflicted copy in [`KEPT`] when it was made (S1208 SF review r9).
    static KEPT_IDS: std::cell::RefCell<Vec<(PathBuf, crate::win::Key)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Windows: whether the conflicted copy Grove kept at `copy` ([`HeldAside::keep`]) is still there,
/// the same file (S1208 SF review r9: a copy moved or replaced since is not announced under a name
/// it no longer has). Opened relative to its folder, never through a link. Asks once per copy.
#[cfg(windows)]
pub fn kept_still_at(copy: &Path) -> bool {
    let key = KEPT_IDS.with(|ids| {
        let mut ids = ids.borrow_mut();
        let at = ids.iter().position(|(path, _)| path == copy)?;
        Some(ids.remove(at).1)
    });
    key.is_some_and(|key| crate::win::open_no_follow(copy, false).and_then(|file| crate::win::has_key(&file, key)).unwrap_or(false))
}

#[cfg(windows)]
fn note_kept(kept: Kept) {
    KEPT.with(|list| list.borrow_mut().push(kept));
}

/// The versions this thread's saves, restores, property edits and recoveries kept beside a note
/// (conflicted copies) or left at a hidden aside name after the change itself was made, since the
/// last call: Windows only (S1208 SF review r7), so the vault can list each copy at once and the
/// bridge can announce it; elsewhere always empty, as before.
pub fn take_kept() -> Vec<Kept> {
    #[cfg(windows)]
    return KEPT.with(|list| {
        let kept = std::mem::take(&mut *list.borrow_mut());
        // Identities of copies no longer listed are dropped with them.
        KEPT_IDS.with(|ids| ids.borrow_mut().retain(|(path, _)| kept.iter().any(|item| *item == Kept::Copy(path.clone()))));
        kept
    });
    #[cfg(not(windows))]
    Vec::new()
}

/// Where [`replace_keeping`] kept a version it did not read.
#[cfg_attr(not(windows), allow(dead_code))]
#[derive(Debug, Clone, PartialEq)]
pub enum Kept {
    /// Beside the note, as this conflicted copy.
    Copy(PathBuf),
    /// No copy could be made: the version stays at this hidden aside name, which the next vault
    /// open's recovery keeps as a copy ([`recover_asides`]).
    Aside(PathBuf),
    /// The version was exactly what was read, so nothing of it needed keeping, but its hidden aside
    /// could not be removed (a read-only file, say) and stays at this name for the next vault
    /// open's recovery (S1208 SF review r8).
    Left(PathBuf),
}

/// Remove an aside whose version needs no keeping (exactly what was read, or stored elsewhere).
/// Windows: a removal that fails is recorded as [`Kept::Left`] for the caller to report
/// ([`take_kept`]; S1208 SF review r8); elsewhere it is ignored, as before.
pub fn retire(held: HeldAside) {
    #[cfg(windows)]
    let aside = held.path().to_path_buf();
    if held.remove().is_err() {
        #[cfg(windows)]
        note_kept(Kept::Left(aside));
    }
}

/// What [`replace_keeping`] did.
#[cfg_attr(not(windows), allow(dead_code))]
pub enum Replaced {
    /// The new bytes are at the path. The version they displaced, when it was not exactly what the
    /// caller read, is kept ([`Kept`]).
    // Windows callers learn of kept versions from [`take_kept`]; the tests read these fields.
    Written(WriteReceipt, #[cfg_attr(windows, allow(dead_code))] Option<Kept>),
    /// A file was created at the path while it was empty: it stays, and nothing was written. The
    /// version set aside before that is kept ([`Kept`]).
    Taken(#[cfg_attr(windows, allow(dead_code))] Option<Kept>),
}

/// Put `bytes` at `path` in place of whatever is there, without ever losing a version the caller
/// did not read (S1208 SF review r5: a Windows save with no base, which Linux makes by renaming
/// over the note). The file at the path is set aside and held ([`take_aside`]), so no one can
/// write to it; the new bytes go in only while the path is free; the version set aside is removed,
/// through its hold, only when the new bytes went in and it is exactly `read`, the bytes the
/// caller read (`None`: there was no file). Any other version is kept ([`Kept`]). Once the new
/// bytes are in, the result says so, whatever happens to the copy (S1208 SF review r6). A file
/// that cannot be held is not written over and the save fails ([`hold_refused`]); an error before
/// the new bytes are in puts the note back, or names the aside that keeps it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn replace_keeping(path: &Path, read: Option<&[u8]>, bytes: &[u8]) -> io::Result<Replaced> {
    let staged = stage_noreplace(path, bytes)?;
    #[cfg(test)]
    fire_step("before-aside", path);
    let held = match take_aside(path) {
        Ok(held) => held,
        Err((err, None)) if err.kind() == io::ErrorKind::NotFound => {
            return match publish_staged(staged, path) {
                Ok(receipt) => Ok(Replaced::Written(receipt, None)),
                Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Ok(Replaced::Taken(None)),
                Err(err) => Err(err),
            };
        }
        Err((err, None)) => {
            discard(staged);
            return Err(err);
        }
        Err((err, Some(unheld))) => {
            discard(staged);
            let err = io::Error::new(err.kind(), format!("{}; nothing was written", hold_refused(&err)));
            return Err(back_after(unheld, path, err));
        }
    };
    let displaced = match held.read() {
        Ok(displaced) => displaced,
        Err(err) => {
            discard(staged);
            return Err(back_after(held, path, err));
        }
    };
    #[cfg(test)]
    fire_step("before-publish", path);
    let keep = |held: HeldAside| -> Kept {
        let aside = held.path().to_path_buf();
        match held.keep(path) {
            Ok(copy) => Kept::Copy(copy),
            Err(_) => {
                #[cfg(windows)]
                note_kept(Kept::Aside(aside.clone()));
                Kept::Aside(aside)
            }
        }
    };
    match publish_staged(staged, path) {
        Ok(receipt) if read == Some(displaced.as_slice()) => {
            // A removal that fails leaves the aside for the next open's recovery (and, on Windows,
            // is reported: S1208 SF review r8).
            retire(held);
            Ok(Replaced::Written(receipt, None))
        }
        Ok(receipt) => Ok(Replaced::Written(receipt, Some(keep(held)))),
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => Ok(Replaced::Taken(Some(keep(held)))),
        Err(err) => Err(back_after(held, path, err)),
    }
}

/// Windows (S1208 SF review r9, r10): put `bytes` at `path`, an attachment Grove was asked to replace,
/// without ever losing the file it replaces when the new one cannot go in. The new bytes are
/// staged first. The file at the path is then held and moved through that hold to a hidden aside
/// name ([`take_aside`]): the hold is the check that a file is there, so the file set aside is the
/// one replaced, and nothing else can write to it, move it or delete it until it is let go. The
/// new bytes go in only while the path is free; only then is the aside removed, through its hold.
/// When they cannot go in, the old file goes back (or, when another file took the path first, it
/// is kept beside it as a conflicted copy, and the error, `AlreadyExists`, names where). A crash
/// in between leaves the aside for the next vault open's recovery. `Ok((_, false))`: nothing was
/// there, and the new file was put in only while the path was free.
#[cfg(windows)]
pub fn replace_file(path: &Path, bytes: &[u8]) -> io::Result<(WriteReceipt, bool)> {
    let staged = stage_noreplace(path, bytes)?;
    let held = match take_aside(path) {
        Ok(held) => held,
        Err((err, None)) if err.kind() == io::ErrorKind::NotFound => {
            #[cfg(test)]
            fire_before_rename(path);
            return publish_staged(staged, path).map(|receipt| (receipt, false));
        }
        Err((err, None)) => {
            discard(staged);
            return Err(err);
        }
        Err((err, Some(unheld))) => {
            discard(staged);
            return Err(back_after(unheld, path, err));
        }
    };
    #[cfg(test)]
    fire_before_rename(path);
    match publish_staged_held(staged, path) {
        // The new file stays held until the old one is gone (S1208 SF review r10), so it cannot be
        // moved or removed in between and the old one removed on the strength of a file not there.
        Ok((receipt, published)) => {
            #[cfg(test)]
            fire_step("attachment-retire", path);
            retire(held);
            drop(published);
            Ok((receipt, true))
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            let aside = held.path().to_path_buf();
            let kept = held.keep(path).unwrap_or_else(|_| {
                note_kept(Kept::Aside(aside.clone()));
                aside
            });
            Err(io::Error::new(io::ErrorKind::AlreadyExists, format!("{err}; another file took its name first; the file it was to replace is kept at {}", kept.display())))
        }
        Err(err) => Err(back_after(held, path, err)),
    }
}

/// `err`, after which the file set aside by [`replace_if_unchanged`] is put back ([`aside_back`]):
/// the message says it went back, or how it failed to and where the file is kept, after `err`
/// itself (S1208 SF review r4: the first error is never dropped).
fn back_after(held: HeldAside, path: &Path, err: io::Error) -> io::Error {
    let kind = err.kind();
    match aside_back(held, path) {
        Ok(()) => io::Error::new(kind, format!("{err}; the note was put back as it was")),
        Err(back) => io::Error::new(kind, format!("{err}; the note could not be put back: {back}")),
    }
}

/// Put a file set aside by [`replace_if_unchanged`] back while its path is free; a file created
/// there meanwhile stays, and the one set aside is kept as a conflicted copy beside it. An error
/// names where the file is kept.
fn aside_back(held: HeldAside, path: &Path) -> io::Result<()> {
    let aside = held.path().to_path_buf();
    #[cfg(test)]
    let moved = match injected("aside-back") {
        Some(err) => Err((err, Ok(held))),
        None => held.move_noreplace(path),
    };
    #[cfg(not(test))]
    let moved = held.move_noreplace(path);
    let kept = |err: io::Error| io::Error::new(err.kind(), format!("{err}; the note is kept at {}", aside.display()));
    match moved {
        Ok(()) => Ok(()),
        Err((err, Ok(held))) if err.kind() == io::ErrorKind::AlreadyExists => held.keep(path).map(drop).map_err(kept),
        Err((err, _)) => Err(kept(err)),
    }
}

/// Keep the file at `from` as a conflicted copy of `original`: "<stem> (conflicted copy
/// YYYY-MM-DD HHmm)<ext>" next to it, numbered " 2", " 3"... if taken, as the editor names its
/// copies. The bytes are moved as they are, never decoded. Returns the copy's path.
#[cfg_attr(windows, allow(dead_code))]
pub fn keep_as_copy(from: &Path, original: &Path) -> io::Result<PathBuf> {
    copy_names(original, |copy| move_noreplace(from, copy))
}

/// The conflicted-copy names for `original`, tried in turn with `place` until one is free.
fn copy_names(original: &Path, mut place: impl FnMut(&Path) -> io::Result<()>) -> io::Result<PathBuf> {
    let stem = original.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let ext = original.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let date = local_stamp();
    for n in 1..=50 {
        let number = if n > 1 { format!(" {n}") } else { String::new() };
        let copy = original.with_file_name(format!("{stem} (conflicted copy {date}){number}{ext}"));
        match place(&copy) {
            Ok(()) => return Ok(copy),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17)) => continue,
            Err(err) => return Err(err),
        }
    }
    Err(if cfg!(unix) { io::Error::from_raw_os_error(17) } else { io::Error::new(io::ErrorKind::AlreadyExists, "no free conflicted-copy name") })
}

/// The local date and time as "YYYY-MM-DD HHmm".
#[cfg(unix)]
fn local_stamp() -> String {
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let mut tm = Tm { sec: 0, min: 0, hour: 0, mday: 1, mon: 0, year: 70, wday: 0, yday: 0, isdst: 0, gmtoff: 0, zone: std::ptr::null() };
    if unsafe { localtime_r(&now, &mut tm) }.is_null() {
        return "1970-01-01 0000".into();
    }
    format!("{:04}-{:02}-{:02} {:02}{:02}", tm.year + 1900, tm.mon + 1, tm.mday, tm.hour, tm.min)
}

#[cfg(windows)]
fn local_stamp() -> String {
    let (year, month, day, hour, minute) = crate::win::local_time();
    format!("{year:04}-{month:02}-{day:02} {hour:02}{minute:02}")
}

/// Whether another Grove process `pid` may still be running: `/proc/<pid>` on Linux, the
/// process table on Windows; never elsewhere.
pub(crate) fn process_alive(pid: u32) -> bool {
    #[cfg(target_os = "linux")]
    return Path::new("/proc").join(pid.to_string()).exists();
    #[cfg(windows)]
    return crate::win::process_alive(pid);
    #[cfg(not(any(target_os = "linux", windows)))]
    return {
        let _ = pid;
        false
    };
}

/// The note an aside file belongs to, and the process that made it, when `name` is exactly
/// [`aside_path`]'s `.{name}.{machine}.{seal}.{pid}.{nanos}.grove-aside`.
fn aside_owner(name: &str) -> Option<(String, u32)> {
    let (note, _, _, pid) = aside_parts(name)?;
    Some((note, pid))
}

/// The machine and seal in an aside name ([`aside_path`]).
fn aside_seal(name: &str) -> Option<(String, String)> {
    let (_, machine, seal, _) = aside_parts(name)?;
    Some((machine, seal))
}

fn aside_parts(name: &str) -> Option<(String, String, String, u32)> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let hex = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_hexdigit());
    let (rest, nanos) = name.strip_suffix(ASIDE_MARK)?.rsplit_once('.')?;
    let (rest, pid) = rest.rsplit_once('.')?;
    let (rest, seal) = rest.rsplit_once('.')?;
    let (rest, machine) = rest.rsplit_once('.')?;
    let note = rest.strip_prefix('.')?;
    let ok = !note.is_empty() && digits(nanos) && digits(pid) && hex(seal, 12) && machine_shaped(machine);
    ok.then(|| Some((note.to_string(), machine.to_string(), seal.to_string(), pid.parse().ok()?))).flatten()
}

/// What [`recover_asides`] did with one leftover aside file.
#[derive(Debug, PartialEq)]
pub enum Recovered {
    /// The note was missing: the aside went back to its path.
    Restored(PathBuf),
    /// The note was there with other bytes: the aside is kept as this conflicted copy.
    Copied(PathBuf),
    /// Grove's own placeholder or unpublished draft, or bytes the note holds too: removed.
    Removed(PathBuf),
    /// Not provably abandoned (another machine's, or this machine cannot be identified), or it
    /// could not be moved: left as it is.
    Left(PathBuf),
    /// An aside named by an earlier build of this branch (no machine tag or seal): its owner
    /// cannot be told, so it is left as it is and reported (S1208 RA review r5).
    Unrecognised(PathBuf),
}

/// After a crash: every aside file this machine made from a Grove process that is gone.
///
/// The aside is first moved, in one rename ([`claim_move`]), to a name of this process's own,
/// and only the file that move took is judged (S1208 RA review r5, r6). A writer this check takes for dead (a cloned
/// machine id, another pid namespace) that moves a note into its aside meanwhile puts it at the
/// old name, which is never removed here.
/// - The claimed file still holds what Grove put there (its seal matches: a placeholder no note
///   was moved into, or a draft that was never exchanged in): removed.
/// - Otherwise it holds a version that was set aside. A note missing from its path gets it back
///   (only while the path is still free); bytes the note does not hold are kept as a copy.
///
/// Nothing on a note's path is replaced. Asides from another machine sharing the vault are left
/// for that machine's Grove (S1208 RA review r4: a process id says nothing across machines).
pub fn recover_asides(root: &Path) -> io::Result<Vec<Recovered>> {
    #[cfg(windows)]
    {
        let mut done = Vec::new();
        recover_held(&crate::win::hold_folders(root, &[], false)?, &mut done)?;
        Ok(done)
    }
    #[cfg(not(windows))]
    {
        let mut done = Vec::new();
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let kind = entry.file_type()?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if kind.is_dir() {
                if !skip_dir(&name) {
                    done.extend(recover_asides(&entry.path())?);
                }
                continue;
            }
            if !kind.is_file() || !name.ends_with(ASIDE_MARK) {
                continue;
            }
            recover_one(root, entry.path(), &name, &mut done)?;
        }
        Ok(done)
    }
}

/// Windows: [`recover_asides`] walking the vault through held folders (S1208 SF review r5, r6).
/// `folder` is held while its entries are listed through its handle and judged, so each claim,
/// hold, comparison, move back, copy and removal is made relative to the folder that was listed;
/// a folder below is opened relative to that same handle, without following a link or junction,
/// held, and checked to be the folder listed before it is walked ([`crate::win::FolderHold::descend`];
/// S1208 SF review r8). A folder below that cannot be held (swapped for a junction or another
/// folder after it was listed, a cloud folder not wholly on this PC, in use) is left for a later
/// open.
#[cfg(windows)]
fn recover_held(folder: &crate::win::FolderHold, done: &mut Vec<Recovered>) -> io::Result<()> {
    let dir = folder.path().to_path_buf();
    let children = folder.children()?;
    #[cfg(test)]
    fire_step("listed", &dir);
    for listed in children {
        let text = listed.name.to_string_lossy();
        match listed.kind() {
            crate::win::ChildKind::Folder if !skip_dir(&text) => {
                if let Ok(below) = folder.descend(&listed) {
                    recover_held(&below, done)?;
                }
            }
            crate::win::ChildKind::File if text.ends_with(ASIDE_MARK) => recover_one(&dir, dir.join(&listed.name), &text, &listed, done)?,
            _ => {}
        }
    }
    Ok(())
}

/// One aside file, `aside`, named `name`, in the folder `root` ([`recover_asides`]). Windows:
/// `listed`, the entry the walk listed, which the file held must be (S1208 SF review r7).
fn recover_one(root: &Path, aside: PathBuf, name: &str, #[cfg(windows)] listed: &crate::win::Listed, done: &mut Vec<Recovered>) -> io::Result<()> {
    let (Some((note, pid)), Some((machine, sealed))) = (aside_owner(&name), aside_seal(&name)) else {
        done.push(Recovered::Unrecognised(aside));
        return Ok(());
    };
    if machine_tag() != Some(machine.as_str()) {
        done.push(Recovered::Left(aside));
        return Ok(());
    }
    let live = pid == std::process::id() || process_alive(pid);
    if live {
        return Ok(());
    }
    let original = root.join(&note);
    // Claim it: a name of this process's own, with the same seal. A crash from here on
    // leaves it for the next open, as any aside.
    let claimed = claim_path(&original, &machine, &sealed);
    // Held from here until it is removed or let go (S1208 SF review r3): on Windows no other
    // program can write to it, so the bytes judged are the bytes removed. Windows holds it
    // before the claim and claims it through the hold, so every later step is on the file the
    // claim took (review r6); one that cannot be held (a program that had the note open survived
    // the Grove that set it aside, and still has it open for writing) is left as it is, for a
    // later open. Elsewhere the claim is a rename, and the hold is the path and cannot fail.
    // Windows: only the file the walk listed is judged; one put at its name since is left
    // (S1208 SF review r7).
    #[cfg(windows)]
    let mut held = {
        let held = match hold_aside(&aside) {
            Ok(held) if held.is(listed) => held,
            _ => {
                done.push(Recovered::Left(aside));
                return Ok(());
            }
        };
        match held.claim(&claimed) {
            Ok(held) => held,
            Err(_) => {
                done.push(Recovered::Left(aside));
                return Ok(());
            }
        }
    };
    #[cfg(not(windows))]
    let mut held = {
        if claim_move(&aside, &claimed).is_err() {
            done.push(Recovered::Left(aside));
            return Ok(());
        }
        match hold_aside(&claimed) {
            Ok(held) => held,
            Err(_) => {
                done.push(Recovered::Left(claimed));
                return Ok(());
            }
        }
    };
    // A read that fails on Windows keeps the claimed aside and the scan goes on, as a failed
    // hold does (S1208 SF review r4); elsewhere it ends the scan, as before.
    let mut bytes = match held.read() {
        Ok(bytes) => bytes,
        Err(_) if cfg!(windows) => {
            done.push(Recovered::Left(claimed));
            return Ok(());
        }
        Err(err) => return Err(err),
    };
    #[cfg(test)]
    fire_step("aside-read", &aside);
    if seal(&bytes) == sealed {
        done.push(removed(held, claimed)?);
        return Ok(());
    }
    let taken = |err: &io::Error| err.kind() == io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17));
    // Windows: the entry itself, relative to the held folder (S1208 SF review r6).
    #[cfg(windows)]
    let missing = matches!(crate::win::metadata_no_follow(&original), Err(err) if err.kind() == io::ErrorKind::NotFound);
    #[cfg(not(windows))]
    let missing = matches!(fs::symlink_metadata(&original), Err(err) if err.kind() == io::ErrorKind::NotFound);
    if missing {
        match held.move_noreplace(&original) {
            Ok(()) => {
                done.push(Recovered::Restored(original));
                return Ok(());
            }
            Err((err, Ok(again))) if taken(&err) => {
                held = again;
                if cfg!(windows) {
                    match held.read() {
                        Ok(now) => bytes = now,
                        Err(_) => {
                            done.push(Recovered::Left(claimed));
                            return Ok(());
                        }
                    }
                }
            }
            Err(_) => {
                done.push(Recovered::Left(claimed));
                return Ok(());
            }
        }
    }
    // Windows: the note at the path is held too, without following a link, from before it is
    // read until the aside is removed, so it can be neither written, moved nor deleted in
    // between, and a link or a folder there is no note. A note that cannot be held keeps the
    // aside, as a conflicted copy (S1208 SF review r4). Elsewhere it is read by its path, as
    // before.
    #[cfg(windows)]
    let note = hold_aside(&original).ok();
    #[cfg(windows)]
    let same = note.as_ref().is_some_and(|note| note.read().is_ok_and(|now| now == bytes));
    #[cfg(not(windows))]
    let same = fs::read(&original).map(|now| now == bytes).unwrap_or(false);
    #[cfg(test)]
    fire_step("original-read", &original);
    if same {
        done.push(removed(held, claimed)?);
    } else {
        // Windows: through the hold (S1208 SF review r6); elsewhere by the claimed name, as before.
        done.push(held.keep(&original).map(Recovered::Copied).unwrap_or(Recovered::Left(claimed)));
    }
    #[cfg(windows)]
    drop(note);
    Ok(())
}

/// A held aside [`recover_asides`] found nothing to keep of, removed through its hold. On Windows
/// one that cannot be removed (a read-only file) is left, and the scan goes on; elsewhere the
/// error ends the scan, as before (S1208 SF review r3).
fn removed(held: HeldAside, claimed: PathBuf) -> io::Result<Recovered> {
    match held.remove() {
        Ok(()) => Ok(Recovered::Removed(claimed)),
        Err(_) if cfg!(windows) => Ok(Recovered::Left(claimed)),
        Err(err) => Err(err),
    }
}

/// Move `from` to `to`, a fresh name of this process's own, in one rename, which takes exactly
/// the file at `from`. `RENAME_NOREPLACE` where it works; where it is refused, a plain rename
/// once nothing is at `to` (no other process makes names with this pid); a lookup of `to`
/// that fails for any other reason than "not found" stops the claim (review r7). Never a hard link: a
/// link followed by an unlink of `from` by name would remove a file renamed onto `from` in
/// between (S1208 RA review r6).
#[cfg(not(windows))]
fn claim_move(from: &Path, to: &Path) -> io::Result<()> {
    match noreplace_rename(from, to) {
        Err(err) if flag_refused(&err) => {
            match claim_lookup(to) {
                Ok(_) => Err(io::Error::from(io::ErrorKind::AlreadyExists)),
                Err(err) if err.kind() == io::ErrorKind::NotFound => fs::rename(from, to),
                Err(err) => Err(err),
            }
        }
        other => other,
    }
}

/// What is at a claim name, without following a link. Tests can make it fail.
#[cfg(not(windows))]
fn claim_lookup(to: &Path) -> io::Result<fs::Metadata> {
    #[cfg(test)]
    if let Some(errno) = FAIL_CLAIM_LOOKUP.with(|slot| slot.get()) {
        return Err(io::Error::from_raw_os_error(errno));
    }
    fs::symlink_metadata(to)
}

/// An aside name for `original` owned by this process, keeping `machine` and `sealed` from the
/// name it replaces.
fn claim_path(original: &Path, machine: &str, sealed: &str) -> PathBuf {
    let name = original.file_name().unwrap_or_default().to_string_lossy();
    let nanos = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    original.with_file_name(format!(".{name}.{machine}.{sealed}.{}.{nanos}{ASIDE_MARK}", std::process::id()))
}

/// Whether an exchange failed because the file system has no `RENAME_EXCHANGE`
/// (EINVAL, ENOSYS, EOPNOTSUPP: NFS, SMB, most FUSE, 9p).
pub fn exchange_refused(err: &io::Error) -> bool {
    // Windows: [`rename_with`]'s own refusal of an exchange (`ERROR_NOT_SUPPORTED`).
    #[cfg(windows)]
    return err.raw_os_error() == Some(crate::win::ERROR_NOT_SUPPORTED);
    #[cfg(not(windows))]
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

/// Tests only: run `hook` once when the step `name` is reached ("aside-read": [`recover_asides`]
/// has read an aside it is judging). The old-code checks (`scripts/ra-day/old-rust.py`) put
/// more steps into the code they bring back.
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
    static FAILS: std::cell::RefCell<Vec<(&'static str, i32)>> = const { std::cell::RefCell::new(Vec::new()) };
}

/// Tests only: the next call of step `name` on this thread fails with `errno` (once). `None`
/// clears it. Steps: `publish-staged` ([`publish_staged`]), `aside-read` ([`HeldAside::read`]),
/// `aside-back` (a save's or restore's move of the note back from its aside), `keep-copy`
/// ([`HeldAside::keep`]).
#[cfg(test)]
pub fn fail_step(name: &'static str, errno: Option<i32>) {
    FAILS.with(|fails| {
        let mut fails = fails.borrow_mut();
        fails.retain(|(step, _)| *step != name);
        if let Some(errno) = errno {
            fails.push((name, errno));
        }
    });
}

/// Tests only: the failure armed for step `name`, taken.
#[cfg(test)]
pub fn injected(name: &'static str) -> Option<io::Error> {
    FAILS.with(|fails| {
        let mut fails = fails.borrow_mut();
        let at = fails.iter().position(|(step, _)| *step == name)?;
        Some(io::Error::from_raw_os_error(fails.remove(at).1))
    })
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
pub(crate) fn fire_before_rename(path: &Path) {
    BEFORE_RENAME.with(|slot| {
        if let Some(mut hook) = slot.borrow_mut().take() {
            hook(path);
        }
    });
}

#[cfg(test)]
thread_local! {
    static REFUSE_NOREPLACE: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
    static FAIL_CLAIM_LOOKUP: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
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

/// Tests only: the lookup of a claim name in the fallback of `claim_move` fails with this errno.
#[cfg(test)]
pub fn fail_claim_lookup(errno: Option<i32>) {
    FAIL_CLAIM_LOOKUP.with(|slot| slot.set(errno));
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
/// A new file at `path` for writing, created exclusively, as before. Windows creates its files
/// held instead ([`crate::win::create_held`]; S1208 SF review r6).
#[cfg(not(windows))]
fn create_new(path: &Path) -> io::Result<fs::File> {
    OpenOptions::new().write(true).create_new(true).open(path)
}

/// Remove the file at `path`. Windows: in a held folder relative to its handle.
fn remove_path(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    return crate::win::remove_file(path);
    #[cfg(not(windows))]
    fs::remove_file(path)
}

/// Rename `from` over `to`, replacing a file there, as before. Windows publishes through the staged
/// file's handle instead ([`crate::win::rename_open`]; S1208 SF review r6).
#[cfg(not(windows))]
fn rename_replacing(from: &Path, to: &Path) -> io::Result<()> {
    fs::rename(from, to)
}

/// Windows: whether a folder between `root` and `rel`'s own name is a symbolic link or junction
/// (or cannot be read), so that reading `rel` by path would go through it (S1208 SF review r6).
#[cfg(windows)]
pub fn through_link(root: &Path, rel: &str) -> bool {
    let mut at = root.to_path_buf();
    let parts: Vec<&str> = rel.split('/').filter(|part| !part.is_empty()).collect();
    for part in parts.iter().take(parts.len().saturating_sub(1)) {
        at.push(part);
        match fs::symlink_metadata(&at) {
            Ok(md) if !md.file_type().is_symlink() => {}
            _ => return true,
        }
    }
    false
}

/// Whether something is at `path`. Linux: [`Path::exists`], as before. Windows: the entry itself,
/// never followed, read relative to its held folder (S1208 SF review r6).
pub fn exists_here(path: &Path) -> bool {
    #[cfg(windows)]
    return crate::win::metadata_no_follow(path).is_ok();
    #[cfg(not(windows))]
    path.exists()
}

/// Whether `path` is a folder. Linux: [`Path::is_dir`], as before. Windows: the entry itself,
/// never followed (a link to a folder is not one), read relative to its held folder.
pub fn is_dir_here(path: &Path) -> bool {
    #[cfg(windows)]
    return crate::win::metadata_no_follow(path).is_ok_and(|md| md.is_dir());
    #[cfg(not(windows))]
    path.is_dir()
}

/// A new folder at `path`, only while nothing has the name (a folder already there is
/// `AlreadyExists`). Windows: in a held folder relative to its handle (S1208 SF review r5).
#[cfg_attr(not(windows), allow(dead_code))]
pub fn create_dir_new(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    return crate::win::create_dir(path);
    #[cfg(not(windows))]
    fs::create_dir(path)
}

/// Remove the file or folder at `path` with everything in it, never through a link (one is
/// removed itself). Windows: in a held folder relative to its handle, folder by folder.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn remove_tree(path: &Path) -> io::Result<()> {
    #[cfg(windows)]
    return crate::win::remove_tree(path);
    #[cfg(not(windows))]
    if fs::symlink_metadata(path)?.is_dir() {
        fs::remove_dir_all(path)
    } else {
        fs::remove_file(path)
    }
}

/// Unix exposes directory fsync; std has no equivalent on other targets.
#[cfg(not(windows))]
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
    #[cfg(windows)]
    return sweep_held(&crate::win::hold_folders(root, &[], false)?);
    #[cfg(not(windows))]
    sweep_by_path(root)
}

/// Windows: [`sweep_temps`] walking the vault through held folders, as [`recover_held`] does
/// (S1208 SF review r5, r6): a folder below that cannot be held, or is not the folder listed
/// (swapped for a junction or another folder after it was listed; review r8), is skipped. Only temps this machine made are judged ([`temp_parts`]): one from
/// another machine sharing the vault, or one named before temps carried this form of machine tag,
/// is left alone. A temp is removed relative to the held folder it was listed in, through the
/// handle it is opened with, and only while it is still the file listed (S1208 SF review r7): one
/// put at its name since is left.
#[cfg(windows)]
fn sweep_held(folder: &crate::win::FolderHold) -> io::Result<usize> {
    let children = folder.children()?;
    #[cfg(test)]
    fire_step("listed", folder.path());
    let mut removed = 0;
    for listed in children {
        let text = listed.name.to_string_lossy();
        match listed.kind() {
            // The same folders as on Linux: `.grove` is swept, other hidden folders are not.
            crate::win::ChildKind::Folder if !(skip_dir(&text) && !is_config_dir(&text)) => {
                if let Ok(below) = folder.descend(&listed) {
                    removed += sweep_held(&below)?;
                }
            }
            crate::win::ChildKind::File => {
                if let Some((_, machine, pid)) = temp_parts(&text) {
                    if machine_tag() == Some(machine) && !(pid == std::process::id() || process_alive(pid)) && folder.remove_listed_file(&listed)? {
                        removed += 1;
                    }
                }
            }
            _ => {}
        }
    }
    Ok(removed)
}

#[cfg(not(windows))]
fn sweep_by_path(root: &Path) -> io::Result<usize> {
    let mut removed = 0;
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if kind.is_dir() {
            // Hidden folders Grove does not write into. `.grove` is the exception:
            // settings saves leave temps there, and those are swept. `.obsidian` is never
            // swept by path: `config_io` removes its own dead temps there, through the folder
            // handle, for the allowlisted files only.
            let skipped = skip_dir(&name) && !is_config_dir(&name);
            if !skipped {
                removed += sweep_by_path(&entry.path())?;
            }
        } else if let Some(pid) = kind.is_file().then(|| temp_owner(&name)).flatten() {
            let live = pid == std::process::id() || process_alive(pid);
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
#[cfg(not(windows))]
pub(crate) fn temp_owner(name: &str) -> Option<u32> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (rest, nanos) = name.strip_suffix(TEMP_MARK)?.rsplit_once('.')?;
    let (rest, pid) = rest.rsplit_once('.')?;
    (rest.len() > 1 && rest.starts_with('.') && digits(nanos) && digits(pid))
        .then(|| pid.parse().ok())
        .flatten()
}

fn temp_path_for(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    parent.join(temp_name(&name))
}

/// A temp's name for the file `name`: `.{name}.{pid}.{nanos}.grove-tmp`. Windows adds this PC's
/// [`machine_tag`] last (S1208 SF review r6, r7), `.{name}.{pid}.{nanos}.{machine}.grove-tmp`, so a
/// client on a shared vault judges only its own temps, and a Linux client, whose parser
/// ([`temp_owner`]) wants digits in that place, never takes it for one of its own.
pub(crate) fn temp_name(name: &str) -> String {
    let nanos = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    #[cfg(windows)]
    return format!(".{name}.{}.{nanos}.{}{TEMP_MARK}", std::process::id(), machine_tag().unwrap_or("unknown"));
    #[cfg(not(windows))]
    format!(".{name}.{}.{nanos}{TEMP_MARK}", std::process::id())
}

/// Windows: the stem (`.{name}`), machine ([`machine_tag`]) and process of a temp, when `name` is
/// exactly [`temp_name`]'s `.{name}.{pid}.{nanos}.{machine}.grove-tmp` with a machine of this
/// form.
#[cfg(windows)]
pub(crate) fn temp_parts(name: &str) -> Option<(&str, &str, u32)> {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    let (rest, machine) = name.strip_suffix(TEMP_MARK)?.rsplit_once('.')?;
    let (rest, nanos) = rest.rsplit_once('.')?;
    let (stem, pid) = rest.rsplit_once('.')?;
    (stem.len() > 1 && stem.starts_with('.') && digits(nanos) && digits(pid) && machine_shaped(machine) && machine != "unknown")
        .then(|| pid.parse().ok().map(|pid| (stem, machine, pid)))
        .flatten()
}

/// Tests: the name of a temp from a dead process of this machine, as this target names temps.
#[cfg(test)]
pub fn dead_temp(stem: &str, nanos: u64) -> String {
    #[cfg(windows)]
    return format!(".{stem}.{}.{nanos}.{}{TEMP_MARK}", u32::MAX, machine_tag().unwrap_or("unknown"));
    #[cfg(not(windows))]
    format!(".{stem}.{}.{nanos}{TEMP_MARK}", u32::MAX)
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

/// Tests on Windows: a junction at `link` to `target` (made by `mklink /J`, which needs no rights).
#[cfg(all(test, windows))]
pub fn junction(target: &Path, link: &Path) {
    let out = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(link).arg(target).output().unwrap();
    assert!(out.status.success(), "{out:?}");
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

    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn the_last_no_replace_fallback_never_replaces_a_file_that_appears_meanwhile() {
        // S1208 RA review r3: with neither RENAME_NOREPLACE nor hard links (some FUSE), the last
        // resort checked that the path was free and then renamed onto it. A file a sync client
        // created between the two was replaced. Since r4 that publish is refused outright.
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
            assert!(matches!(err.kind(), io::ErrorKind::AlreadyExists | io::ErrorKind::Unsupported) || (cfg!(unix) && err.raw_os_error() == Some(17)), "{label}: {err}");
            // Whatever is at the path is the other writer's file, never Grove's bytes over it.
            if let Ok(now) = fs::read_to_string(&path) {
                assert_eq!(now, "from phone", "{label}");
            }
        }
        // Nothing in the way: still refused, and nothing is created.
        assert_eq!(publish_noreplace(&dir.path.join("Free.md"), b"mine").err().map(|e| e.kind()), Some(io::ErrorKind::Unsupported));
        assert!(!dir.path.join("Free.md").exists());
        // Hard links alone are enough.
        refuse_hard_link(None);
        publish_noreplace(&dir.path.join("Free.md"), b"mine").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Free.md")).unwrap(), "mine");
        refuse_noreplace(None);
        let left: Vec<_> = fs::read_dir(&dir.path).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).filter(|n| n.to_string_lossy().contains(TEMP_MARK)).collect();
        assert!(left.is_empty(), "{left:?}");
    }

    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn a_move_that_cannot_be_published_atomically_keeps_its_source() {
        // S1208 RA review r4: the last resort copied the bytes into an exclusive file, checked
        // only that the path still had that inode, and unlinked the source. A writer that
        // rewrote the copy in place before the check went unseen, and the only intact version
        // (a displaced note on its way to a conflicted copy) was deleted.
        let dir = tmp_dir("move-keeps-source");
        refuse_noreplace(Some(22));
        refuse_hard_link(Some(1));
        let from = dir.path.join(".A.md.aside");
        fs::write(&from, "the only intact version\n").unwrap();
        let to = dir.path.join("A (conflicted copy).md");
        on_step("written", Some(Box::new(|path| {
            OpenOptions::new().write(true).truncate(true).open(path).unwrap().write_all(b"x").unwrap();
        })));
        let out = move_noreplace(&from, &to);
        on_step("written", None);
        refuse_noreplace(None);
        refuse_hard_link(None);
        assert_eq!(fs::read_to_string(&from).ok().as_deref(), Some("the only intact version\n"), "{out:?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_no_replace_publish_receipt_describes_the_file_at_the_path() {
        // S1208 RA review r4: the exclusive-create fallback published a second inode but returned
        // the staged temp's metadata, so the watcher could not recognise Grove's own write.
        use std::os::unix::fs::MetadataExt;
        let dir = tmp_dir("receipt");
        for (label, noreplace, link) in [("rename", None, None), ("hard link", Some(22), None), ("neither", Some(22), Some(1))] {
            refuse_noreplace(noreplace);
            refuse_hard_link(link);
            let path = dir.path.join(format!("{label}.md"));
            match publish_noreplace(&path, b"mine") {
                Ok(receipt) => {
                    let now = fs::metadata(&path).unwrap();
                    assert_eq!((receipt.metadata().ino(), receipt.metadata().dev()), (now.ino(), now.dev()), "{label}");
                }
                Err(err) => assert_eq!(label, "neither", "{err}"),
            }
        }
        refuse_noreplace(None);
        refuse_hard_link(None);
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

    /// S1208 SF: names Windows would change or read as a device (refused there by
    /// `normalize_rel`), and names it keeps. Plain strings, so this runs on Linux.
    #[test]
    fn windows_unsafe_names_are_the_ones_windows_would_not_keep() {
        for bad in [
            ".obsidian.", ".obsidian ", "Note.md.", "Note.md ", "a*b.md", "what?.md", "say \"hi\".md", "<x>.md", "a|b.md",
            "tab\there.md", "CON", "con.md", "Nul.txt", "AUX", "PRN.md", "COM1", "com9.md", "COM0.md", "LPT3.txt",
            "COM\u{b9}.md", "CONIN$", "conout$.md", "NUL .md",
        ] {
            assert!(windows_unsafe_component(bad), "{bad:?} should be refused");
        }
        for good in [
            "Note.md", ".obsidian", ".hidden.md", "CONSOLE.md", "Contact.md", "COM10.md", "LPT.md", "NULL.md",
            "a.b.c.md", "über naïve.md", "日本語.md", "Note (conflicted copy 2026-12-10 0930).md", "~$draft.md",
        ] {
            assert!(!windows_unsafe_component(good), "{good:?} should be kept");
        }
        // Linux keeps every one of these names as it always has.
        if cfg!(unix) {
            assert_eq!(normalize_rel("Note.md.").unwrap(), "Note.md.");
            assert_eq!(normalize_rel("CON.md").unwrap(), "CON.md");
        }
    }

    /// S1208 SF integration review r1: a parent can take the plain form while its child, a few
    /// units longer, cannot (247 units is the longest plain path), so a child's own parent has to
    /// be given its form apart from the child (`made_in` in lib.rs).
    #[test]
    fn a_plain_windows_parent_can_have_a_child_too_long_for_the_plain_form() {
        for (child_len, child_is_plain) in [(247, true), (248, false)] {
            let parent = format!(r"C:\{}", "p".repeat(child_len - r"C:\".len() - r"\New".len()));
            let child = format!(r"{parent}\New");
            assert_eq!(child.len(), child_len);
            assert_eq!(plain_windows_path(&format!(r"\\?\{child}")), child_is_plain.then_some(child));
            assert_eq!(plain_windows_path(&format!(r"\\?\{parent}")), Some(parent));
        }
    }

    /// S1208 SF: `canonical` hands Windows' `\\?\` form back in the plain one.
    #[test]
    fn plain_windows_paths_drop_only_a_drive_or_share_verbatim_prefix() {
        assert_eq!(plain_windows_path(r"\\?\C:\Users\chris\Vault").as_deref(), Some(r"C:\Users\chris\Vault"));
        assert_eq!(plain_windows_path(r"\\?\d:\").as_deref(), Some(r"d:\"));
        assert_eq!(plain_windows_path(r"\\?\UNC\server\share\Vault").as_deref(), Some(r"\\server\share\Vault"));
        for kept in [r"C:\Users\chris", r"\\server\share", r"\\?\Volume{0b1c}\Vault", r"\\?\GLOBALROOT\Device\X", r"\\?\C:", "/home/chris"] {
            assert_eq!(plain_windows_path(kept), None, "{kept}");
        }
        // S1208 SF review r1: where the plain form names another place, the `\\?\` one stays.
        let long = format!(r"\\?\C:\{}", "a".repeat(250));
        for lossy in [
            r"\\?\C:\Vault.",
            r"\\?\C:\Vault \Notes",
            r"\\?\C:\Users\CON\Vault",
            r"\\?\C:\Users\nul.txt",
            r"\\?\UNC\server\share\Vault.",
            long.as_str(),
        ] {
            assert_eq!(plain_windows_path(lossy), None, "{lossy}");
        }
        assert_eq!(plain_windows_path(r"\\?\UNC\server\share.\Vault").as_deref(), Some(r"\\server\share.\Vault"));
    }

    /// S1208 SF review r2: the `\\?\` form containment is compared in, and back; the length limit is
    /// counted in UTF-16 units, as Windows counts it.
    #[test]
    fn verbatim_windows_paths_are_the_inverse_of_plain_ones() {
        for (plain, verbatim) in [
            (r"C:\Users\chris\Vault", r"\\?\C:\Users\chris\Vault"),
            (r"d:\", r"\\?\d:\"),
            (r"\\server\share\Vault", r"\\?\UNC\server\share\Vault"),
        ] {
            assert_eq!(verbatim_windows_path(plain), verbatim);
            assert_eq!(verbatim_windows_path(verbatim), verbatim);
            assert_eq!(plain_windows_path(verbatim).as_deref(), Some(plain));
        }
        for other in ["/home/chris", r"relative\x", r"\\?\Volume{0b1c}\Vault"] {
            assert_eq!(verbatim_windows_path(other), other);
        }
        // A long descendant is kept verbatim and a short root plain; in the verbatim form the root
        // is its prefix again.
        let root = r"\\?\C:\Vault";
        let long = format!(r"{root}\{}\A.md", "n".repeat(260));
        assert_eq!(plain_windows_path(&long), None);
        let plain_root = plain_windows_path(root).unwrap();
        assert!(long.starts_with(&verbatim_windows_path(&plain_root)));
        // 200 two-byte letters: 400 bytes, 200 units, under the limit.
        let accented = format!(r"\\?\C:\{}", "\u{e9}".repeat(200));
        assert_eq!(plain_windows_path(&accented).as_deref(), Some(&accented[4..]));
        // S1208 SF review r3: a root that is no valid Unicode (an unpaired surrogate) keeps every
        // unit, plain or verbatim, and is still the prefix of its descendants.
        let units = |text: &str| text.encode_utf16().collect::<Vec<u16>>();
        let mut lone = units(r"C:\Vault ");
        *lone.last_mut().unwrap() = 0xD800;
        let verbatim = verbatim_windows_wide(&lone);
        assert_eq!(verbatim[..4], units(r"\\?\")[..]);
        assert_eq!(verbatim[4..], lone[..]);
        assert_eq!(verbatim_windows_wide(&verbatim), verbatim);
        let mut child = verbatim.clone();
        child.extend(units(r"\A.md"));
        assert!(child.starts_with(&verbatim));
        let mut unc = units(r"\\srv\share\x ");
        *unc.last_mut().unwrap() = 0xDC00;
        assert_eq!(verbatim_windows_wide(&unc)[..8], units(r"\\?\UNC\")[..]);
        assert_eq!(verbatim_windows_wide(&unc)[8..], unc[2..]);
    }

    /// S1208 SF review r2: the Windows directory listing is read record by record within the
    /// buffer; a malformed record is an error, never a read past it.
    #[test]
    fn directory_records_are_read_only_within_the_buffer() {
        let record = |next: u32, name: &str| {
            let wide: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let mut bytes = vec![0u8; 68];
            bytes[0..4].copy_from_slice(&next.to_le_bytes());
            bytes[60..64].copy_from_slice(&(wide.len() as u32).to_le_bytes());
            bytes.extend(wide);
            while bytes.len() % 8 != 0 {
                bytes.push(0);
            }
            bytes
        };
        let names = |bytes: &[u8]| {
            full_dir_names(bytes).map(|names| names.iter().map(|n| String::from_utf16(n).unwrap()).collect::<Vec<_>>())
        };
        let first = record(0, "A.md");
        let mut two = record(first.len() as u32, "A.md");
        two.extend(record(0, "Notes"));
        assert_eq!(names(&two).unwrap(), vec!["A.md".to_string(), "Notes".to_string()]);
        // S1208 SF review r3: an empty name (what a zeroed buffer reads as), a next record that
        // starts inside this one's name, or one not on an 8-byte boundary: errors.
        assert!(names(&record(0, "")).is_err());
        // Review r4: a valid last record at offset 72, inside the first record's 32-byte name
        // (68..100), which a parser checking only the header length would take as "B".
        let mut overlap = record(72, &"x".repeat(16));
        overlap.resize(144, 0);
        overlap[72..76].copy_from_slice(&0u32.to_le_bytes());
        overlap[132..136].copy_from_slice(&2u32.to_le_bytes());
        overlap[140..142].copy_from_slice(&u16::from(b'B').to_le_bytes());
        assert!(names(&overlap).is_err());
        let mut aligned = record(first.len() as u32 + 4, "A.md");
        aligned.extend([0u8; 4]);
        aligned.extend(record(0, "B.md"));
        assert!(names(&aligned).is_err());
        // A short header, an odd name length, a name past the end, a next offset inside the
        // header, past the end, or overflowing: errors.
        assert!(names(&first[..40]).is_err());
        let mut odd = first.clone();
        odd[60..64].copy_from_slice(&7u32.to_le_bytes());
        assert!(names(&odd).is_err());
        let mut long = first.clone();
        long[60..64].copy_from_slice(&4096u32.to_le_bytes());
        assert!(names(&long).is_err());
        for next in [4u32, 8, 0x10_0000, u32::MAX - 7] {
            let mut bad = first.clone();
            bad[0..4].copy_from_slice(&next.to_le_bytes());
            assert!(names(&bad).is_err(), "{next}");
        }
        assert!(names(&[]).is_err());
    }

    #[test]
    fn listings_with_identities_parse_both_layouts() {
        // S1208 SF review r7: `dir_records` reads the attributes, tag, id and name of each record
        // in both layouts, and refuses a record that runs past the buffer.
        let record = |wide: bool, next: u32, name: &str, attributes: u32, tag: u32, id: u128| -> Vec<u8> {
            let (tag_at, id_at, id_len, name_at) = if wide { (68, 72, 16, 88) } else { (64, 96, 8, 104) };
            let wide_name: Vec<u8> = name.encode_utf16().flat_map(u16::to_le_bytes).collect();
            let mut out = vec![0u8; (name_at + wide_name.len()).next_multiple_of(8)];
            out[0..4].copy_from_slice(&next.to_le_bytes());
            out[56..60].copy_from_slice(&attributes.to_le_bytes());
            out[60..64].copy_from_slice(&(wide_name.len() as u32).to_le_bytes());
            out[tag_at..tag_at + 4].copy_from_slice(&tag.to_le_bytes());
            out[id_at..id_at + id_len].copy_from_slice(&id.to_le_bytes()[..id_len]);
            out[name_at..name_at + wide_name.len()].copy_from_slice(&wide_name);
            out
        };
        for wide in [true, false] {
            let id = if wide { 0x0102_0304_0506_0708_090a_0b0c_0d0e_0f10_u128 } else { 0x0506_0708_090a_0b0c_u128 };
            let bytes = record(wide, 0, "Sub", 0x410, 0xA000_0003, id);
            let head = record(wide, 0, "x", 0, 0, 0);
            let two = [record(wide, head.len() as u32, "x", 0, 0, 0), record(wide, 0, "a.md", 0x20, 0, 7)].concat();
            let one = dir_records(&bytes, wide).unwrap();
            assert_eq!((String::from_utf16(&one[0].name).unwrap().as_str(), one[0].attributes, one[0].tag, one[0].id), ("Sub", 0x410, 0xA000_0003, id));
            let read = dir_records(&two, wide).unwrap();
            assert_eq!(read.iter().map(|r| String::from_utf16(&r.name).unwrap()).collect::<Vec<_>>(), ["x", "a.md"]);
            assert_eq!((read[1].attributes, read[1].id), (0x20, 7));
            assert!(dir_records(&bytes[..bytes.len() - 8], wide).is_err());
        }
    }

    /// S1208 SF review r2: the property-edit publication Windows uses, run on Linux. It replaces
    /// only the bytes it was given, and keeps any other version: one written before the move
    /// aside stays, and a note it cannot put back is reported with the aside's name.
    #[test]
    fn a_replace_if_unchanged_keeps_every_other_version() {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                on_step("before-aside", None);
                fail_step("publish-staged", None);
                fail_step("aside-back", None);
                fail_step("aside-read", None);
                fail_step("aside-hold", None);
                on_step("before-publish", None);
            }
        }
        let _reset = Reset;
        let asides = |dir: &Path| {
            fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.contains(ASIDE_MARK) || n.contains(TEMP_MARK)).collect::<Vec<_>>()
        };
        let dir = tmp_dir("riu");
        let note = dir.path.join("A.md");
        fs::write(&note, "old").unwrap();
        assert!(replace_if_unchanged(&note, b"old", b"new").unwrap().is_some());
        assert_eq!(fs::read_to_string(&note).unwrap(), "new");
        assert!(asides(&dir.path).is_empty());
        // Changed before it was moved aside: moved back, nothing replaced.
        on_step("before-aside", Some(Box::new(|path| fs::write(path, "theirs").unwrap())));
        assert!(replace_if_unchanged(&note, b"new", b"mine").unwrap().is_none());
        assert_eq!(fs::read_to_string(&note).unwrap(), "theirs");
        assert!(asides(&dir.path).is_empty());
        // Gone: nothing written.
        fs::remove_file(&note).unwrap();
        assert!(replace_if_unchanged(&note, b"theirs", b"mine").unwrap().is_none());
        assert!(!note.exists());
        // Publication fails: put back, and the error is returned.
        fs::write(&note, "old").unwrap();
        fail_step("publish-staged", Some(5));
        assert!(replace_if_unchanged(&note, b"old", b"new").is_err());
        assert_eq!(fs::read_to_string(&note).unwrap(), "old");
        assert!(asides(&dir.path).is_empty());
        // ...and when it cannot be put back, the error names the aside that keeps it.
        fail_step("publish-staged", Some(5));
        fail_step("aside-back", Some(5));
        let err = replace_if_unchanged(&note, b"old", b"new").err().unwrap().to_string();
        let kept = asides(&dir.path);
        assert_eq!(kept.len(), 1, "{kept:?}");
        assert!(err.contains(&kept[0]), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join(&kept[0])).unwrap(), "old");
        fs::rename(dir.path.join(&kept[0]), &note).unwrap();
        // The aside cannot be read: put back, the error returned.
        fail_step("aside-read", Some(5));
        assert!(replace_if_unchanged(&note, b"old", b"new").is_err());
        assert_eq!(fs::read_to_string(&note).unwrap(), "old");
        assert!(asides(&dir.path).is_empty());
        // S1208 SF review r3: it cannot be held. Put back, and the error itself returned, named
        // a program that has the note open only when it is a sharing violation (Windows, 32).
        fail_step("aside-hold", Some(5));
        let err = replace_if_unchanged(&note, b"old", b"new").err().unwrap().to_string();
        assert!(err.contains("could not be held") && err.contains("nothing was written"), "{err}");
        assert!(!err.contains("open in another program"), "{err}");
        assert_eq!(fs::read_to_string(&note).unwrap(), "old");
        assert!(asides(&dir.path).is_empty());
        let sharing = io::Error::from_raw_os_error(32);
        assert_eq!(hold_refused(&sharing).contains("open in another program"), cfg!(windows));
        // S1208 SF review r4: a file with other bytes is created at the path while it is empty.
        // It stays, and the version set aside, never compared with it, is kept as a conflicted
        // copy beside it; the caller reads again.
        on_step("before-publish", Some(Box::new(|path| fs::write(path, "theirs").unwrap())));
        assert!(replace_if_unchanged(&note, b"old", b"new").unwrap().is_none());
        assert_eq!(fs::read_to_string(&note).unwrap(), "theirs");
        let copies: Vec<PathBuf> = fs::read_dir(&dir.path)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("conflicted copy"))
            .map(|e| e.path())
            .collect();
        assert_eq!(copies.len(), 1, "{copies:?}");
        assert_eq!(fs::read_to_string(&copies[0]).unwrap(), "old");
        assert!(asides(&dir.path).is_empty());
        // The hold and then the move back fail: both errors, and the aside that keeps the note.
        fs::remove_file(&copies[0]).unwrap();
        fs::write(&note, "old").unwrap();
        fail_step("aside-hold", Some(5));
        fail_step("aside-back", Some(5));
        let err = replace_if_unchanged(&note, b"old", b"new").err().unwrap().to_string();
        let kept = asides(&dir.path);
        // S1208 SF review r6: Windows holds the note before it moves it, so a note it cannot hold
        // is never moved, and there is nothing to put back.
        if cfg!(windows) {
            fail_step("aside-back", None);
            assert!(kept.is_empty(), "{kept:?}");
            assert!(err.contains("could not be held") && err.contains("left as it was"), "{err}");
            assert_eq!(fs::read_to_string(&note).unwrap(), "old");
        } else {
            assert_eq!(kept.len(), 1, "{kept:?}");
            assert!(err.contains("could not be held") && err.contains("could not be put back") && err.contains(&kept[0]), "{err}");
            assert_eq!(fs::read_to_string(dir.path.join(&kept[0])).unwrap(), "old");
        }
    }

    /// S1208 SF review r5: the save with no base Windows makes, run on Linux. The new bytes always
    /// go in (unless a file takes the empty path), and the version they displace is removed only
    /// when it is exactly what the caller read; any other is kept as a conflicted copy.
    #[test]
    fn a_replace_keeping_never_loses_a_version_it_did_not_read() {
        struct Reset;
        impl Drop for Reset {
            fn drop(&mut self) {
                on_step("before-aside", None);
                on_step("before-publish", None);
                fail_step("aside-hold", None);
            }
        }
        let _reset = Reset;
        let dir = tmp_dir("replace-keeping");
        let note = dir.path.join("A.md");
        let copies = |dir: &Path| {
            let mut found: Vec<(String, String)> = fs::read_dir(dir)
                .unwrap()
                .flatten()
                .filter(|e| e.file_name().to_string_lossy().contains("conflicted copy"))
                .map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read_to_string(e.path()).unwrap()))
                .collect();
            found.sort();
            found
        };
        let hidden = |dir: &Path| {
            fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.contains(ASIDE_MARK) || n.contains(TEMP_MARK)).collect::<Vec<_>>()
        };
        // What was read is what it displaces: replaced, nothing kept.
        fs::write(&note, "old").unwrap();
        assert!(matches!(replace_keeping(&note, Some(b"old"), b"new").unwrap(), Replaced::Written(_, None)));
        assert_eq!(fs::read_to_string(&note).unwrap(), "new");
        assert!(copies(&dir.path).is_empty() && hidden(&dir.path).is_empty());
        // Another program wrote after the read: replaced, and its version kept.
        on_step("before-aside", Some(Box::new(|path| fs::write(path, "theirs").unwrap())));
        let Replaced::Written(_, Some(Kept::Copy(kept))) = replace_keeping(&note, Some(b"new"), b"mine").unwrap() else { panic!("not kept") };
        assert_eq!(fs::read_to_string(&note).unwrap(), "mine");
        assert_eq!(fs::read_to_string(&kept).unwrap(), "theirs");
        fs::remove_file(&kept).unwrap();
        // No file was read, but one is there: replaced, and kept.
        let Replaced::Written(_, Some(Kept::Copy(kept))) = replace_keeping(&note, None, b"fresh").unwrap() else { panic!("not kept") };
        assert_eq!(fs::read_to_string(&kept).unwrap(), "mine");
        fs::remove_file(&kept).unwrap();
        // A file takes the empty path before the new bytes go in: it stays, and the version set
        // aside is kept too.
        on_step("before-publish", Some(Box::new(|path| fs::write(path, "newcomer").unwrap())));
        let Replaced::Taken(Some(Kept::Copy(kept))) = replace_keeping(&note, Some(b"fresh"), b"lost").unwrap() else { panic!("not taken") };
        assert_eq!(fs::read_to_string(&note).unwrap(), "newcomer");
        assert_eq!(fs::read_to_string(&kept).unwrap(), "fresh");
        fs::remove_file(&kept).unwrap();
        // It cannot be held: put back, nothing written, the error itself.
        fail_step("aside-hold", Some(5));
        let err = replace_keeping(&note, Some(b"newcomer"), b"x").err().unwrap().to_string();
        // Windows holds before it moves: the note was never moved (S1208 SF review r6).
        let undone = if cfg!(windows) { "left as it was" } else { "put back as it was" };
        assert!(err.contains("could not be held") && err.contains(undone), "{err}");
        assert_eq!(fs::read_to_string(&note).unwrap(), "newcomer");
        // No file at all: written.
        fs::remove_file(&note).unwrap();
        assert!(matches!(replace_keeping(&note, None, b"first").unwrap(), Replaced::Written(_, None)));
        assert_eq!(fs::read_to_string(&note).unwrap(), "first");
        assert!(copies(&dir.path).is_empty() && hidden(&dir.path).is_empty(), "{:?} {:?}", copies(&dir.path), hidden(&dir.path));
    }

    /// S1208 SF review r1: a watcher event under the vault is inside it however Windows spells
    /// the root, and only then.
    #[test]
    fn windows_event_paths_match_the_root_however_it_is_spelled() {
        for (root, path) in [
            (r"C:\Users\chris\Vault", r"C:\Users\chris\Vault\Notes\A.md"),
            (r"C:\Users\chris\Vault", r"c:\users\CHRIS\vault\Notes\A.md"),
            (r"C:\Users\chris\Vault", r"\\?\C:\Users\chris\Vault\Notes\A.md"),
            (r"\\?\C:\Users\chris\Vault", r"C:/Users/chris/Vault/Notes/A.md"),
            (r"\\server\share\Vault", r"\\?\UNC\server\share\Vault\Notes\A.md"),
            (r"\\?\UNC\Server\Share\Vault\", r"\\server\share\vault\Notes\A.md"),
        ] {
            assert_eq!(windows_rel(root, path).as_deref(), Some("Notes/A.md"), "{root} {path}");
        }
        for (root, path) in [
            (r"C:\Users\chris\Vault", r"C:\Users\chris\Vault"),
            (r"C:\Users\chris\Vault", r"C:\Users\chris\Vault2\A.md"),
            (r"C:\Users\chris\Vault", r"C:\Users\chris\Vault.\A.md"),
            (r"C:\Users\chris\Vault", r"D:\Users\chris\Vault\A.md"),
            (r"\\server\share\Vault", r"C:\server\share\Vault\A.md"),
            (r"C:\Users\chris\Vault", r"\\C:\Users\chris\Vault\A.md"),
            ("", r"C:\A.md"),
        ] {
            assert_eq!(windows_rel(root, path), None, "{root} {path}");
        }
        // Linux paths keep their plain prefix match, case and all.
        let root = Path::new("/tmp/Vault");
        assert_eq!(rel_of(root, Path::new("/tmp/Vault/Notes/A.md")).as_deref(), Some("Notes/A.md"));
        assert_eq!(rel_of(root, Path::new("/tmp/vault/Notes/A.md")).is_some(), cfg!(windows));
    }

    /// S1208 SF review r1: a Windows file index passes 2^53 once its NTFS sequence number does;
    /// the page keeps it as a JavaScript number, so it goes there folded.
    #[test]
    fn file_indexes_fold_into_what_a_javascript_number_holds() {
        const SAFE: u64 = (1 << 53) - 1;
        for small in [0, 1, 12_345, SAFE] {
            assert_eq!(fold_53(small), small);
        }
        let ntfs = |sequence: u64, record: u64| (sequence << 48) | record;
        for index in [ntfs(40, 7), ntfs(41, 7), ntfs(0xffff, 1 << 47), u64::MAX] {
            assert!(fold_53(index) <= SAFE, "{index:x}");
        }
        assert_ne!(fold_53(ntfs(40, 7)), fold_53(ntfs(41, 7)));
        assert_ne!(fold_53(ntfs(40, 7)), fold_53(ntfs(40, 8)));
    }

    /// S1208 SF: Linux names keep their case; only Windows folds it for the hidden folders.
    #[test]
    fn hidden_folder_names_fold_case_only_on_windows() {
        assert_eq!(is_ignored_rel(".OBSIDIAN/app.json"), cfg!(windows));
        assert_eq!(is_ignored_rel("Notes/.Git/config"), cfg!(windows));
        assert_eq!(is_ignored_rel("a/.NOTE.MD.1.2.GROVE-TMP"), cfg!(windows));
        assert!(is_ignored_rel(".obsidian/app.json"));
        // The startup sweeps compare the same way (S1208 SF review r1).
        assert_eq!(skip_dir(".OBSIDIAN"), cfg!(windows));
        assert_eq!(skip_dir(".Trash"), cfg!(windows));
        assert!(skip_dir(".obsidian") && skip_dir(".grove") && !skip_dir("Notes"));
        assert_eq!(is_config_dir(".GROVE"), cfg!(windows));
        assert!(is_config_dir(".grove") && !is_config_dir(".obsidian"));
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
    }

    #[test]
    fn sweep_skips_cinder_and_still_cleans_grove() {
        let dir = tmp_dir("sweep-cinder");
        // As this target names a dead process's temp (Windows: with this machine; S1208 SF r6).
        let dead = dead_temp("note.md", 1);
        fs::create_dir_all(dir.path.join(".cinder")).unwrap();
        fs::create_dir_all(dir.path.join(".obsidian/plugins/x")).unwrap();
        fs::create_dir_all(dir.path.join(CONFIG_DIR)).unwrap();
        let workspace = format!(".workspace.json.{}.1{TEMP_MARK}", u32::MAX);
        let app = format!(".app.json.{}.1{TEMP_MARK}", u32::MAX);
        fs::write(dir.path.join(".cinder").join(&dead), "keep").unwrap();
        fs::write(dir.path.join(".obsidian").join(&dead), "keep").unwrap();
        fs::write(dir.path.join(".obsidian").join(&workspace), "keep").unwrap();
        fs::write(dir.path.join(".obsidian").join(&app), "keep").unwrap();
        fs::write(dir.path.join(".obsidian/plugins/x").join(&dead), "keep").unwrap();
        fs::write(dir.path.join(CONFIG_DIR).join(&dead), "drop").unwrap();
        assert_eq!(sweep_temps(&dir.path).unwrap(), 1);
        assert!(dir.path.join(".cinder").join(&dead).is_file());
        // The path-based sweep never enters .obsidian (config_io cleans its own temps there).
        for name in [&dead, &workspace, &app] {
            assert!(dir.path.join(".obsidian").join(name).is_file(), "{name}");
        }
        assert!(dir.path.join(".obsidian/plugins/x").join(&dead).is_file());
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
