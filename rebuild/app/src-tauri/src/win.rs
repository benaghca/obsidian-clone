//! Windows forms of the few file system calls Grove makes that std has no stable form of: a
//! rename that never replaces, a file's identity, the local time, whether a process is running,
//! an open that does not follow a link, and the `openat` family (a name opened, created, removed
//! or renamed relative to an open folder's handle). Plain `kernel32` and `ntdll` declarations
//! (std links both on every Windows target); no crate. Compiled on Windows only (`lib.rs`).

use std::ffi::{c_void, OsStr, OsString};
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek};
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::rc::Rc;

/// What Grove reports for a swap of two names: Windows has no `RENAME_EXCHANGE`, so callers
/// take the same path as on a Linux file system without it (NFS, SMB).
pub const ERROR_NOT_SUPPORTED: i32 = 50;
/// A name that is not a folder where a folder is needed (the `ENOTDIR` of [`open_no_follow`]).
pub const ERROR_DIRECTORY: i32 = 267;
/// A link or junction where none may be followed (the `ELOOP` of [`open_no_follow`]).
pub const ERROR_CANT_RESOLVE_FILENAME: i32 = 1921;

const ERROR_ACCESS_DENIED: i32 = 5;
const ERROR_NO_MORE_FILES: i32 = 18;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_ATTRIBUTE_DIRECTORY: u32 = 0x10;
const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
/// A reparse tag whose point names another place (a symbolic link, a junction).
const IO_REPARSE_TAG_NAME_SURROGATE: u32 = 0x2000_0000;
/// The Cloud Files reparse tag (OneDrive and other providers), `IO_REPARSE_TAG_CLOUD` to
/// `IO_REPARSE_TAG_CLOUD_F`: the same tag with any of the bits under [`IO_REPARSE_TAG_CLOUD_MASK`].
const IO_REPARSE_TAG_CLOUD: u32 = 0x9000_001A;
const IO_REPARSE_TAG_CLOUD_MASK: u32 = 0x0000_F000;
/// Attributes of a file whose contents are not all on this PC (a cloud placeholder not yet, or not
/// wholly, downloaded).
const FILE_ATTRIBUTE_OFFLINE: u32 = 0x1000;
const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x4_0000;
const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x40_0000;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const STILL_ACTIVE: u32 = 259;

// NtCreateFile access, sharing, disposition and option values (winnt.h, winternl.h).
const FILE_LIST_DIRECTORY: u32 = 0x1;
const FILE_TRAVERSE: u32 = 0x20;
const FILE_READ_ATTRIBUTES: u32 = 0x80;
const DELETE: u32 = 0x1_0000;
const SYNCHRONIZE: u32 = 0x10_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const GENERIC_READ: u32 = 0x8000_0000;
const FILE_SHARE_READ: u32 = 0x1;
const FILE_SHARE_WRITE: u32 = 0x2;
const FILE_SHARE_DELETE: u32 = 0x4;
const FILE_SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
/// Sharing for the folders a vault change is made in ([`hold_folders`]): others may read and write
/// in them, but no one may move or delete one while it is held (S1208 SF review r4). A held folder
/// opens for reading, as sharing binds only an open that reads, writes or deletes.
const FILE_SHARE_FOLDER: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE;
const FILE_OPEN: u32 = 1;
const FILE_CREATE: u32 = 2;
const FILE_DIRECTORY_FILE: u32 = 0x1;
const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x20;
const FILE_NON_DIRECTORY_FILE: u32 = 0x40;
const FILE_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
/// Names compare as Win32 compares them (`CreateFileW` asks for this too).
const OBJ_CASE_INSENSITIVE: u32 = 0x40;
// FILE_INFORMATION_CLASS values for NtSetInformationFile.
const FILE_RENAME_INFORMATION: u32 = 10;
const FILE_DISPOSITION_INFORMATION: u32 = 13;
const FILE_DISPOSITION_INFORMATION_EX: u32 = 64;
const FILE_DISPOSITION_DELETE: u32 = 0x1;
const FILE_DISPOSITION_POSIX_SEMANTICS: u32 = 0x2;
// FILE_INFO_BY_HANDLE_CLASS values for GetFileInformationByHandleEx.
const FILE_BASIC_INFO: u32 = 0;
const FILE_ATTRIBUTE_TAG_INFO: u32 = 9;
const FILE_FULL_DIRECTORY_INFO: u32 = 14;
const FILE_FULL_DIRECTORY_RESTART_INFO: u32 = 15;
// What a Windows without POSIX deletes answers `FileDispositionInformationEx` with.
const STATUS_NOT_IMPLEMENTED: i32 = 0xC000_0002_u32 as i32;
const STATUS_INVALID_INFO_CLASS: i32 = 0xC000_0003_u32 as i32;
const STATUS_INVALID_PARAMETER: i32 = 0xC000_000D_u32 as i32;
const STATUS_NOT_SUPPORTED: i32 = 0xC000_00BB_u32 as i32;

type Handle = *mut c_void;

#[repr(C)]
struct SystemTime {
    year: u16,
    month: u16,
    day_of_week: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    milliseconds: u16,
}

#[repr(C)]
struct FileTime {
    low: u32,
    high: u32,
}

#[repr(C)]
struct ByHandleFileInformation {
    attributes: u32,
    creation: FileTime,
    access: FileTime,
    write: FileTime,
    volume_serial: u32,
    size_high: u32,
    size_low: u32,
    links: u32,
    index_high: u32,
    index_low: u32,
}

#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *const u16,
}

#[repr(C)]
struct ObjectAttributes {
    length: u32,
    root_directory: Handle,
    object_name: *const UnicodeString,
    attributes: u32,
    security_descriptor: *const c_void,
    security_quality_of_service: *const c_void,
}

#[repr(C)]
struct IoStatusBlock {
    status: usize,
    information: usize,
}

/// `FILE_RENAME_INFORMATION`. The new name runs on past `name` in the same buffer.
#[repr(C)]
struct RenameInformation {
    replace_if_exists: u8,
    root_directory: Handle,
    name_length: u32,
    name: [u16; 1],
}

/// `FILE_BASIC_INFO`.
#[repr(C)]
struct BasicInfo {
    creation: i64,
    access: i64,
    write: i64,
    change: i64,
    attributes: u32,
}

#[repr(C)]
struct AttributeTagInfo {
    attributes: u32,
    reparse_tag: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    fn GetLocalTime(time: *mut SystemTime);
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
    fn GetExitCodeProcess(process: *mut c_void, code: *mut u32) -> i32;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn GetFileInformationByHandle(file: *mut c_void, info: *mut ByHandleFileInformation) -> i32;
    fn GetFileInformationByHandleEx(file: *mut c_void, class: u32, info: *mut c_void, size: u32) -> i32;
}

#[link(name = "ntdll")]
extern "system" {
    fn NtCreateFile(
        handle: *mut Handle,
        access: u32,
        attributes: *const ObjectAttributes,
        io: *mut IoStatusBlock,
        allocation: *const i64,
        file_attributes: u32,
        share: u32,
        disposition: u32,
        options: u32,
        ea: *const c_void,
        ea_length: u32,
    ) -> i32;
    fn NtSetInformationFile(handle: Handle, io: *mut IoStatusBlock, info: *const c_void, length: u32, class: u32) -> i32;
    fn RtlNtStatusToDosError(status: i32) -> u32;
}

/// Move `from` to `to` only while nothing is at `to` (`MoveFileExW` without
/// `MOVEFILE_REPLACE_EXISTING`), in one step: an existing `to` is `AlreadyExists` and both stay.
/// Within held folders ([`FolderHold`]) the move is made relative to their handles
/// ([`rename`]); a path no vault change holds is moved by path, as before.
pub fn move_noreplace(from: &Path, to: &Path) -> io::Result<()> {
    rename(from, to, false)
}

fn move_by_path(from: &Path, to: &Path) -> io::Result<()> {
    let (from, to) = (wide(from)?, wide(to)?);
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), 0) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

/// The local date and time: (year, month, day, hour, minute).
pub fn local_time() -> (u16, u16, u16, u16, u16) {
    let mut t = SystemTime { year: 1970, month: 1, day_of_week: 0, day: 1, hour: 0, minute: 0, second: 0, milliseconds: 0 };
    unsafe { GetLocalTime(&mut t) };
    (t.year, t.month, t.day, t.hour, t.minute)
}

/// Whether process `pid` may still be running. Unsure answers (no rights to ask, or the
/// question failed) count as running, so nothing of a live process is ever taken for a leftover.
pub fn process_alive(pid: u32) -> bool {
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if handle.is_null() {
        return io::Error::last_os_error().raw_os_error() == Some(ERROR_ACCESS_DENIED);
    }
    let mut code = 0u32;
    let asked = unsafe { GetExitCodeProcess(handle, &mut code) } != 0;
    unsafe { CloseHandle(handle) };
    !asked || code == STILL_ACTIVE
}

/// Volume serial number and file index of an open file: the `(dev, ino)` of Windows. The 64-bit
/// NTFS index is unique on its volume; a ReFS id is 128 bits, and this low half may not be.
pub fn file_id(file: &File) -> io::Result<(u64, u64)> {
    let mut info: ByHandleFileInformation = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((u64::from(info.volume_serial), (u64::from(info.index_high) << 32) | u64::from(info.index_low)))
}

/// [`file_id`] for a [`crate::vault::DiskVersion`], which the page keeps as JavaScript numbers
/// and sends back: the index folded into 53 bits ([`crate::fsutil::fold_53`]), as NTFS puts a
/// sequence number in its top 16 bits and a larger number would come back changed.
pub fn page_file_id(file: &File) -> io::Result<(u64, u64)> {
    let (volume, index) = file_id(file)?;
    Ok((volume, crate::fsutil::fold_53(index)))
}

/// Whether two paths name one file or folder (the same volume and file index).
pub fn same_file(a: &Path, b: &Path) -> bool {
    let id = |path: &Path| OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).and_then(|f| file_id(&f));
    matches!((id(a), id(b)), (Ok(x), Ok(y)) if x == y)
}

/// An open file's volume, file index and change time (`ChangeTime`, the `ctime` of Windows: any
/// write or attribute change moves it, also one that puts the modified time back).
pub type Identity = (u64, u64, i64);

pub fn identity(file: &File) -> io::Result<Identity> {
    let (volume, index) = file_id(file)?;
    let mut info = BasicInfo { creation: 0, access: 0, write: 0, change: 0, attributes: 0 };
    let size = std::mem::size_of::<BasicInfo>() as u32;
    let out = (&mut info as *mut BasicInfo).cast::<c_void>();
    if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FILE_BASIC_INFO, out, size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((volume, index, info.change))
}

/// The file at `path` is still `id` ([`identity`]): the same file, unchanged since. Opened
/// relative to its held folder, never through a link (S1208 SF review r6). Unreadable is not the
/// same.
pub fn path_has(path: &Path, id: Identity) -> bool {
    open_no_follow(path, false).and_then(|file| identity(&file)).is_ok_and(|now| now == id)
}

/// Open `path` for reading without following a symbolic link or junction at its last name
/// (`O_NOFOLLOW`): one (a name-surrogate reparse point) is [`ERROR_CANT_RESOLVE_FILENAME`].
/// `folder` opens a folder, and anything else there is [`ERROR_DIRECTORY`]. The folder it is in is
/// opened once, following links as on Linux, and the name is opened relative to that handle
/// ([`open_child`], S1208 SF review r3), so the folders above are resolved once only. No reparse
/// point is ever followed ([`open_child`], review r4).
pub fn open_no_follow(path: &Path, folder: bool) -> io::Result<File> {
    let (dir, name) = parent_and_name(path)?;
    if folder {
        open_folder_at(&dir, name)
    } else {
        open_file_at(&dir, name)
    }
}

/// The folder `path` is in and its last name, for reading: the held handle when a [`FolderHold`]
/// holds that folder (S1208 SF review r5), otherwise the folder opened by its path
/// ([`open_folder`]).
fn parent_and_name(path: &Path) -> io::Result<(Rc<File>, &OsStr)> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no name to open"));
    };
    if let Some(dir) = held_folder(parent) {
        return Ok((dir, name));
    }
    let parent = if parent.as_os_str().is_empty() { Path::new(".") } else { parent };
    Ok((Rc::new(open_folder(parent)?), name))
}

/// The folder `path` is in and its last name, for a change: the held handle when a [`FolderHold`]
/// holds that folder; refused when the folder is inside a held vault but not held itself (a change
/// there never goes by path; S1208 SF review r6); otherwise the folder opened by its path.
fn change_parent_and_name(path: &Path) -> io::Result<(Rc<File>, &OsStr)> {
    if let Some(pair) = change_at(path)? {
        return Ok(pair);
    }
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "no name to open"));
    };
    let parent = if parent.as_os_str().is_empty() { Path::new(".") } else { parent };
    Ok((Rc::new(open_folder(parent)?), name))
}

fn refused() -> io::Error {
    io::Error::from_raw_os_error(ERROR_CANT_RESOLVE_FILENAME)
}

/// Whether a reparse point opened without following it (its attributes and tag) can be used as it
/// is: a cloud file or folder (OneDrive and other Cloud Files providers) whose contents are all on
/// this PC, so reading through the no-follow handle gives them with nothing followed. A symbolic
/// link or junction never is, nor a placeholder that is not wholly downloaded, nor any other kind
/// of reparse point (S1208 SF review r4: a following open could not be kept from being redirected,
/// so there is none).
fn usable_reparse_point((attributes, tag): (u32, u32)) -> bool {
    let local = attributes & (FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS) == 0;
    tag & !IO_REPARSE_TAG_CLOUD_MASK == IO_REPARSE_TAG_CLOUD && local
}

fn not_usable() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "a cloud file that is not wholly on this PC, or another kind of reparse point, which Grove does not follow",
    )
}

/// A folder by path, following links (the trusted anchor, as `open(O_DIRECTORY)` on Linux).
pub fn open_folder(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path)
}

/// A file held so that no other program can write to it, move it or delete it while Grove judges
/// and releases it (S1208 SF review r2): opened without following a link, with `DELETE` access,
/// sharing reading only. A program that already has the file open for writing or deleting makes
/// [`hold`] fail with a sharing violation; one that has not cannot get such a handle while it is
/// held. Read through it, and removed through it, so the bytes judged are the bytes released.
pub struct Held {
    file: File,
}

/// Hold the file at `path` ([`Held`]), opened relative to the folder it is in. A link, junction or
/// a reparse point Grove cannot use as it is ([`usable_reparse_point`]) is refused; nothing is
/// followed (S1208 SF review r4).
pub fn hold(path: &Path) -> io::Result<Held> {
    let (dir, name) = parent_and_name(path)?;
    let file = open_at_shared(&dir, name, GENERIC_READ | DELETE, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SHARE_READ)?;
    let seen = attribute_tag(&file)?;
    let (attributes, tag) = seen;
    if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a regular file"));
    }
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return Ok(Held { file });
    }
    if tag & IO_REPARSE_TAG_NAME_SURROGATE != 0 {
        return Err(refused());
    }
    if !usable_reparse_point(seen) {
        return Err(not_usable());
    }
    Ok(Held { file })
}

impl Held {
    /// The open file its bytes come from.
    pub fn file(&self) -> &File {
        &self.file
    }

    /// All its bytes, from the start.
    pub fn read_all(&self) -> io::Result<Vec<u8>> {
        let mut file = &self.file;
        file.rewind()?;
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    /// Delete the held file itself, then let go.
    pub fn remove(self) -> io::Result<()> {
        dispose(&self.file)
    }

    /// Give the held file the name `to`, only while nothing has it, through its own handle: the
    /// file judged is the file moved, whatever has its old name meanwhile (S1208 SF review r6).
    /// It stays held.
    pub fn rename(&self, to: &Path) -> io::Result<()> {
        rename_open(&self.file, to, false)
    }
}

/// The vault root `root` (opened by its path, following links: the trusted anchor, as history's
/// folder handles start from) and the folders `names` below it, each opened relative to the one
/// above without following a link or junction: one on the way is [`ERROR_CANT_RESOLVE_FILENAME`],
/// a file [`ERROR_DIRECTORY`], a reparse point Grove cannot use as it is refused
/// ([`usable_reparse_point`]). Each is held with [`FILE_SHARE_FOLDER`], so while the returned
/// [`FolderHold`] lives no one can move or delete any of them (S1208 SF review r4), and every file
/// call Grove makes in them goes through their handles, never their paths (review r5). `create`
/// makes a missing folder relative to the one above (`mkdirat`, never through a reparse point)
/// before opening it. A folder another program has open with delete access cannot be held, and
/// the change fails.
pub fn hold_folders(root: &Path, names: &[&OsStr], create: bool) -> io::Result<FolderHold> {
    let mut held = vec![OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_FOLDER)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
        .open(root)?];
    let mut paths = vec![root.to_path_buf()];
    for name in names {
        let next = {
            let dir = held.last().expect("the root is held");
            match open_held_folder(dir, name) {
                Err(err) if create && err.kind() == io::ErrorKind::NotFound => {
                    match create_folder_at(dir, name) {
                        Err(err) if err.kind() != io::ErrorKind::AlreadyExists => return Err(err),
                        _ => {}
                    }
                    open_held_folder(dir, name)?
                }
                other => other?,
            }
        };
        held.push(next);
        let below = paths.last().expect("the root's path").join(name);
        paths.push(below);
    }
    let held: Vec<Rc<File>> = held.into_iter().map(Rc::new).collect();
    HELD.with(|registry| {
        let mut registry = registry.borrow_mut();
        for (at, (path, dir)) in paths.iter().zip(&held).enumerate() {
            registry.push(Entry { key: key(path), dir: Rc::clone(dir), root: at == 0 });
        }
    });
    let path = paths.pop().expect("the root's path");
    Ok(FolderHold { held, path })
}

/// The folder `name` in `dir`, held ([`FILE_SHARE_FOLDER`]), opened relative to `dir` without
/// following a link or junction; a reparse point Grove cannot use as it is, refused.
fn open_held_folder(dir: &File, name: &OsStr) -> io::Result<File> {
    let next = open_at_shared(dir, name, FILE_LIST_DIRECTORY | FILE_TRAVERSE, FILE_OPEN, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT, FILE_SHARE_FOLDER)?;
    let seen = attribute_tag(&next)?;
    if seen.0 & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        if seen.1 & IO_REPARSE_TAG_NAME_SURROGATE != 0 {
            return Err(refused());
        }
        if !usable_reparse_point(seen) {
            return Err(not_usable());
        }
    }
    Ok(next)
}

/// One held folder in the registry: the path it was reached by, as [`key`] spells it; its handle;
/// whether it is a vault root ([`hold_folders`]'s first folder).
struct Entry {
    key: String,
    dir: Rc<File>,
    root: bool,
}

thread_local! {
    /// The folders [`FolderHold`]s on this thread hold.
    static HELD: RefCell<Vec<Entry>> = const { RefCell::new(Vec::new()) };
}

/// A folder's path as the registry compares it (S1208 SF review r6): `/` as `\`, the verbatim
/// prefix dropped (`\\?\C:\…` as `C:\…`, `\\?\UNC\server\…` as `\\server\…`), no trailing
/// separator, and upper case, as Windows compares names. Another spelling of the same folder
/// (a short 8.3 name, another drive letter or share for it) is not recognised: a change there in
/// a held vault is refused ([`change_at`]), a read goes by path.
fn key(path: &Path) -> String {
    let text = path.as_os_str().to_string_lossy().replace('/', "\\");
    let text = if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text
    };
    text.trim_end_matches('\\').to_uppercase()
}

/// Folders held by [`hold_folders`] or [`FolderHold::descend`] (S1208 SF review r4, r5, r6). While
/// this lives, no other program can move or delete them, and the file calls below on a path whose
/// folder it holds are made relative to that folder's handle: changes ([`create_held`],
/// [`rename`], [`rename_open`], [`remove_file`], [`create_dir`], [`remove_tree`]) and reads
/// ([`hold`], [`open_no_follow`], [`metadata_no_follow`]). A folder replaced after it was held
/// cannot redirect them. One turned into a junction where it stands (possible only while empty)
/// keeps its handle, so a change made through the handle still lands in it; a later read by path
/// through it does not. A change in a folder of a held vault that is not itself held is refused; a
/// read there goes by path (other work during a change, such as reindexing a moved folder). Folders
/// are matched by path spelling (`key`: case, separators and the `\\?\` prefix ignored), not
/// by identity: another name for a held folder (an 8.3 name, another mapping) is not recognized.
/// Paths outside every held vault go by path, as before.
pub struct FolderHold {
    held: Vec<Rc<File>>,
    path: PathBuf,
}

impl FolderHold {
    /// The deepest folder held, by the path it was reached by.
    pub fn path(&self) -> &Path {
        &self.path
    }

    fn last(&self) -> &File {
        self.held.last().expect("a hold holds a folder")
    }

    /// The names in the deepest folder held and what each is ([`classify_at`]), listed and told
    /// apart through its handle. A name that cannot be classified (gone, or refused) is left out.
    pub fn children(&self) -> io::Result<Vec<(OsString, ChildKind)>> {
        let dir = self.last();
        let mut out = Vec::new();
        for name in list_at(dir)? {
            if let Ok(kind) = classify_at(dir, &name) {
                out.push((name, kind));
            }
        }
        Ok(out)
    }

    /// The folder `name` in the deepest folder held, opened relative to its handle (never by
    /// path, never through a link or junction) and held the same way (S1208 SF review r6: a walk
    /// goes on from the handle it listed).
    pub fn descend(&self, name: &OsStr) -> io::Result<FolderHold> {
        let next = Rc::new(open_held_folder(self.last(), name)?);
        let path = self.path.join(name);
        HELD.with(|registry| registry.borrow_mut().push(Entry { key: key(&path), dir: Rc::clone(&next), root: false }));
        Ok(FolderHold { held: vec![next], path })
    }
}

impl Drop for FolderHold {
    fn drop(&mut self) {
        HELD.with(|registry| {
            registry.borrow_mut().retain(|entry| !self.held.iter().any(|mine| Rc::ptr_eq(mine, &entry.dir)));
        });
    }
}

/// The held handle of the folder `dir`, when a [`FolderHold`] on this thread holds it.
fn held_folder(dir: &Path) -> Option<Rc<File>> {
    let wanted = key(dir);
    HELD.with(|registry| registry.borrow().iter().rev().find(|entry| entry.key == wanted).map(|entry| Rc::clone(&entry.dir)))
}

/// Whether a [`FolderHold`] on this thread holds the folder `dir`.
pub fn is_held(dir: &Path) -> bool {
    held_folder(dir).is_some()
}

/// For a change at `path`: its held folder and its last name; an error when that folder is in a
/// held vault but not held itself; `None` outside every held vault (S1208 SF review r6).
fn change_at(path: &Path) -> io::Result<Option<(Rc<File>, &OsStr)>> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Ok(None);
    };
    let wanted = key(parent);
    HELD.with(|registry| {
        let registry = registry.borrow();
        if let Some(entry) = registry.iter().rev().find(|entry| entry.key == wanted) {
            return Ok(Some((Rc::clone(&entry.dir), name)));
        }
        let inside = registry.iter().any(|entry| entry.root && (wanted == entry.key || wanted.starts_with(&format!("{}\\", entry.key))));
        if inside {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!("{} is in the vault but not held for this change", parent.display()),
            ));
        }
        Ok(None)
    })
}

/// A new file at `path`, only while nothing has the name, for writing and reading, with `DELETE`
/// access and sharing reading only (S1208 SF review r6): while it is open no other program can
/// write to it, rename it or delete it, so it can be published ([`rename_open`]) or removed
/// ([`dispose`]) through this handle as exactly what Grove wrote. In a held folder relative to its
/// handle, never through a link already at the name.
pub fn create_held(path: &Path) -> io::Result<File> {
    let (dir, name) = change_parent_and_name(path)?;
    open_at_shared(&dir, name, GENERIC_READ | GENERIC_WRITE | DELETE, FILE_CREATE, FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT, FILE_SHARE_READ)
}

/// The entry at `path` itself (never what a link leads to), read relative to its held folder:
/// its metadata, or `NotFound`.
pub fn metadata_no_follow(path: &Path) -> io::Result<std::fs::Metadata> {
    let (dir, name) = parent_and_name(path)?;
    open_at(&dir, name, 0, FILE_OPEN, FILE_OPEN_REPARSE_POINT)?.metadata()
}

/// Rename `from` to `to`; `replace` replaces a file at `to`, otherwise one there is
/// `AlreadyExists` and both stay. Between held folders it is made relative to their handles
/// ([`rename_at`]), and moves the entry itself, never what a link leads to. A move between a held
/// folder and one that is not is refused.
pub fn rename(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
    match (change_at(from)?, change_at(to)?) {
        (Some((from_dir, from_name)), Some((to_dir, to_name))) => rename_at(&from_dir, from_name, &to_dir, to_name, replace),
        (None, None) if replace => std::fs::rename(from, to),
        (None, None) => move_by_path(from, to),
        _ => Err(io::Error::new(io::ErrorKind::PermissionDenied, "a move between a held folder and one that is not")),
    }
}

/// Give the file `file` is open on (with `DELETE` access) the name `to`, through that handle:
/// exactly that file moves, whatever has its old name (S1208 SF review r6). `replace` replaces a
/// file at `to`; without it one there is `AlreadyExists`. `to`'s folder is its held handle, as for
/// any change.
pub fn rename_open(file: &File, to: &Path, replace: bool) -> io::Result<()> {
    let (dir, name) = change_parent_and_name(to)?;
    rename_handle(file, &dir, name, replace)
}

/// Remove the file at `path` (a link itself, never what it leads to): in a held folder relative
/// to its handle.
pub fn remove_file(path: &Path) -> io::Result<()> {
    match change_at(path)? {
        Some((dir, name)) => remove_at(&dir, name, false),
        None => std::fs::remove_file(path),
    }
}

/// A new folder at `path`, only while nothing has the name: in a held folder relative to its
/// handle. An existing folder is `AlreadyExists` (S1208 SF review r5).
pub fn create_dir(path: &Path) -> io::Result<()> {
    match change_at(path)? {
        Some((dir, name)) => create_folder_at(&dir, name),
        None => std::fs::create_dir(path),
    }
}

/// Remove the file or folder at `path` with everything in it (S1208 SF review r6). Each folder is
/// opened once, relative to the one above, with `DELETE` access and without sharing deletion, so
/// no other program can move or delete it while Grove empties it; it is listed through that
/// handle, and removed through that same handle once empty, never opened by its name again. Each
/// file is removed through the handle it was opened with. A link or junction is removed itself,
/// never followed. In a held folder relative to its handle.
pub fn remove_tree(path: &Path) -> io::Result<()> {
    let (dir, name) = change_parent_and_name(path)?;
    let entry = open_pinned(&dir, name)?;
    #[cfg(test)]
    crate::fsutil::fire_step("pinned", path);
    remove_pinned(&entry)
}

/// `name` in `dir` for [`remove_tree`]: a folder (or a link to one, itself) held against moves and
/// deletion, or any other entry opened for deletion; never followed.
fn open_pinned(dir: &File, name: &OsStr) -> io::Result<File> {
    match open_at_shared(dir, name, DELETE | FILE_LIST_DIRECTORY | FILE_TRAVERSE, FILE_OPEN, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT, FILE_SHARE_FOLDER) {
        Err(err) if err.raw_os_error() == Some(ERROR_DIRECTORY) => open_at(dir, name, DELETE, FILE_OPEN, FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT),
        other => other,
    }
}

fn remove_pinned(entry: &File) -> io::Result<()> {
    let (attributes, tag) = attribute_tag(entry)?;
    let link = attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & IO_REPARSE_TAG_NAME_SURROGATE != 0;
    if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 && !link {
        for name in list_at(entry)? {
            remove_pinned(&open_pinned(entry, &name)?)?;
        }
    }
    dispose(entry)
}

/// What one name in a folder is, as `history::Kind` tells them apart.
pub enum ChildKind {
    Folder,
    File,
    /// A symbolic link or junction (a name-surrogate reparse point), never followed.
    Link,
}

/// `name` as one name in a folder, for an `NtCreateFile` relative to the folder's handle. Empty,
/// `.`, `..`, a separator, a drive or stream colon, or a NUL is refused: a single name only.
fn nt_name(name: &OsStr) -> io::Result<Vec<u16>> {
    let wide: Vec<u16> = name.encode_wide().collect();
    let dot = u16::from(b'.');
    let bad = wide.is_empty()
        || wide == [dot]
        || wide == [dot, dot]
        || wide.len() > 32_000
        || wide.iter().any(|&c| c == 0 || c == u16::from(b'\\') || c == u16::from(b'/') || c == u16::from(b':'));
    if bad {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a name in this folder"));
    }
    Ok(wide)
}

fn nt_result(status: i32) -> io::Result<()> {
    if status >= 0 {
        Ok(())
    } else {
        Err(io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(status) } as i32))
    }
}

/// `openat`: `name` opened relative to the open folder `dir`. The folder is reached through its
/// handle, never by its path again, so a folder above it renamed or swapped for a junction
/// meanwhile changes nothing (S1208 SF review r1). Synchronous I/O, every sharing mode (as std
/// opens), and Win32's case-insensitive names.
fn open_at(dir: &File, name: &OsStr, access: u32, disposition: u32, options: u32) -> io::Result<File> {
    open_at_shared(dir, name, access, disposition, options, FILE_SHARE_ALL)
}

/// [`open_at`] with the given sharing.
fn open_at_shared(dir: &File, name: &OsStr, access: u32, disposition: u32, options: u32, share: u32) -> io::Result<File> {
    let wide = nt_name(name)?;
    let bytes = (wide.len() * 2) as u16;
    let text = UnicodeString { length: bytes, maximum_length: bytes, buffer: wide.as_ptr() };
    let attributes = ObjectAttributes {
        length: std::mem::size_of::<ObjectAttributes>() as u32,
        root_directory: dir.as_raw_handle(),
        object_name: &text,
        attributes: OBJ_CASE_INSENSITIVE,
        security_descriptor: std::ptr::null(),
        security_quality_of_service: std::ptr::null(),
    };
    let mut io = IoStatusBlock { status: 0, information: 0 };
    let mut handle: Handle = std::ptr::null_mut();
    let status = unsafe {
        NtCreateFile(
            &mut handle,
            access | SYNCHRONIZE | FILE_READ_ATTRIBUTES,
            &attributes,
            &mut io,
            std::ptr::null(),
            FILE_ATTRIBUTE_NORMAL,
            share,
            disposition,
            options | FILE_SYNCHRONOUS_IO_NONALERT,
            std::ptr::null(),
            0,
        )
    };
    nt_result(status)?;
    Ok(unsafe { File::from_raw_handle(handle) })
}

/// Attributes and reparse tag of an open file.
fn attribute_tag(file: &File) -> io::Result<(u32, u32)> {
    let mut info = AttributeTagInfo { attributes: 0, reparse_tag: 0 };
    let size = std::mem::size_of::<AttributeTagInfo>() as u32;
    let out = (&mut info as *mut AttributeTagInfo).cast::<c_void>();
    if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FILE_ATTRIBUTE_TAG_INFO, out, size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((info.attributes, info.reparse_tag))
}

/// `name` in `dir`, opened without following a link or junction there (the `O_NOFOLLOW` of
/// `openat`): one is [`ERROR_CANT_RESOLVE_FILENAME`]. No reparse point is followed: a cloud file
/// that is all on this PC is read through this no-follow handle, and any other reparse point is
/// refused ([`usable_reparse_point`]; S1208 SF review r4: the earlier pinned second open, which
/// followed, could not be kept from being redirected by a program allowed to change the reparse
/// point).
fn open_child(dir: &File, name: &OsStr, access: u32, options: u32) -> io::Result<File> {
    let file = open_at(dir, name, access, FILE_OPEN, options | FILE_OPEN_REPARSE_POINT)?;
    let seen = attribute_tag(&file)?;
    let (attributes, tag) = seen;
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT == 0 {
        return Ok(file);
    }
    if tag & IO_REPARSE_TAG_NAME_SURROGATE != 0 {
        return Err(refused());
    }
    if !usable_reparse_point(seen) {
        return Err(not_usable());
    }
    Ok(file)
}

/// A folder in `dir`, never through a link or junction; a file there is [`ERROR_DIRECTORY`].
pub fn open_folder_at(dir: &File, name: &OsStr) -> io::Result<File> {
    open_child(dir, name, FILE_LIST_DIRECTORY | FILE_TRAVERSE, FILE_DIRECTORY_FILE)
}

/// A file in `dir` for reading, never through a link.
pub fn open_file_at(dir: &File, name: &OsStr) -> io::Result<File> {
    open_child(dir, name, GENERIC_READ, 0)
}

/// A new file in `dir` for writing, only while nothing has the name (`O_CREAT|O_EXCL`): a link
/// already there is `AlreadyExists`, never followed.
pub fn create_file_at(dir: &File, name: &OsStr) -> io::Result<File> {
    open_at(dir, name, GENERIC_WRITE, FILE_CREATE, FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT)
}

/// A new folder in `dir` (`mkdirat`); an existing name is `AlreadyExists`.
pub fn create_folder_at(dir: &File, name: &OsStr) -> io::Result<()> {
    open_at(dir, name, FILE_LIST_DIRECTORY, FILE_CREATE, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT).map(drop)
}

/// What `name` in `dir` is: the entry itself, never what a link leads to.
pub fn classify_at(dir: &File, name: &OsStr) -> io::Result<ChildKind> {
    let file = open_at(dir, name, 0, FILE_OPEN, FILE_OPEN_REPARSE_POINT)?;
    let (attributes, tag) = attribute_tag(&file)?;
    Ok(if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & IO_REPARSE_TAG_NAME_SURROGATE != 0 {
        ChildKind::Link
    } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        ChildKind::Folder
    } else {
        ChildKind::File
    })
}

/// Remove `name` from `dir` (`unlinkat`): a link itself, never what it leads to. `folder`
/// removes an empty folder only, as `AT_REMOVEDIR`. POSIX semantics where Windows has them (10
/// 1709 on): the name goes at once, even while another program holds the file open.
pub fn remove_at(dir: &File, name: &OsStr, folder: bool) -> io::Result<()> {
    let kind = if folder { FILE_DIRECTORY_FILE } else { FILE_NON_DIRECTORY_FILE };
    dispose(&open_at(dir, name, DELETE, FILE_OPEN, kind | FILE_OPEN_REPARSE_POINT)?)
}

/// Delete the file `file` is open on (opened with `DELETE` access): exactly that file, whatever
/// name it has now.
pub fn dispose(file: &File) -> io::Result<()> {
    let mut io = IoStatusBlock { status: 0, information: 0 };
    let flags: u32 = FILE_DISPOSITION_DELETE | FILE_DISPOSITION_POSIX_SEMANTICS;
    let status = unsafe {
        NtSetInformationFile(file.as_raw_handle(), &mut io, (&flags as *const u32).cast(), 4, FILE_DISPOSITION_INFORMATION_EX)
    };
    if !matches!(status, STATUS_NOT_IMPLEMENTED | STATUS_INVALID_INFO_CLASS | STATUS_INVALID_PARAMETER | STATUS_NOT_SUPPORTED) {
        return nt_result(status);
    }
    let delete: u8 = 1;
    nt_result(unsafe {
        NtSetInformationFile(file.as_raw_handle(), &mut io, (&delete as *const u8).cast(), 1, FILE_DISPOSITION_INFORMATION)
    })
}

/// Rename `from` in `dir` to `to` in `to_dir` (`renameat`): the entry itself, never what a link
/// leads to. `replace` replaces a file already at `to`, as `renameat` does; without it an
/// existing `to` is `AlreadyExists` and both stay (`RENAME_NOREPLACE`). Both folders are named
/// by their handles.
pub fn rename_at(dir: &File, from: &OsStr, to_dir: &File, to: &OsStr, replace: bool) -> io::Result<()> {
    nt_name(to)?;
    let source = open_at(dir, from, DELETE, FILE_OPEN, FILE_OPEN_REPARSE_POINT)?;
    rename_handle(&source, to_dir, to, replace)
}

/// Rename the file `source` is open on (with `DELETE` access) to `to` in `to_dir`, through that
/// handle (`FileRenameInformation`).
fn rename_handle(source: &File, to_dir: &File, to: &OsStr, replace: bool) -> io::Result<()> {
    let target = nt_name(to)?;
    let offset = std::mem::offset_of!(RenameInformation, name);
    let bytes = target.len() * 2;
    let size = (offset + bytes).max(std::mem::size_of::<RenameInformation>());
    let mut buffer = vec![0u64; size.div_ceil(8)];
    unsafe {
        let base = buffer.as_mut_ptr().cast::<u8>();
        let info = base.cast::<RenameInformation>();
        (*info).replace_if_exists = u8::from(replace);
        (*info).root_directory = to_dir.as_raw_handle();
        (*info).name_length = bytes as u32;
        std::ptr::copy_nonoverlapping(target.as_ptr(), base.add(offset).cast::<u16>(), target.len());
    }
    let mut io = IoStatusBlock { status: 0, information: 0 };
    nt_result(unsafe {
        NtSetInformationFile(source.as_raw_handle(), &mut io, buffer.as_ptr().cast(), size as u32, FILE_RENAME_INFORMATION)
    })
}

/// The names in the open folder `dir`, read through its handle (never its path), without `.`
/// and `..`. Starts from the first entry every time, on a cloned handle too.
pub fn list_at(dir: &File) -> io::Result<Vec<OsString>> {
    let mut buffer = vec![0u64; 8192];
    let size = (buffer.len() * 8) as u32;
    let dot = u16::from(b'.');
    let mut names = Vec::new();
    let mut class = FILE_FULL_DIRECTORY_RESTART_INFO;
    loop {
        // Zeroed each time, so a record that points past what this call wrote reads as malformed
        // (an empty name), never as a record of the batch before (S1208 SF review r3).
        buffer.fill(0);
        if unsafe { GetFileInformationByHandleEx(dir.as_raw_handle(), class, buffer.as_mut_ptr().cast(), size) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NO_MORE_FILES) {
                return Ok(names);
            }
            return Err(err);
        }
        class = FILE_FULL_DIRECTORY_INFO;
        let bytes: &[u8] = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), buffer.len() * 8) };
        for name in crate::fsutil::full_dir_names(bytes)? {
            if name != [dot] && name != [dot, dot] {
                names.push(OsString::from_wide(&name));
            }
        }
    }
}

#[cfg(test)]
#[link(name = "kernel32")]
extern "system" {
    fn DeviceIoControl(
        device: Handle,
        code: u32,
        input: *const c_void,
        input_size: u32,
        output: *mut c_void,
        output_size: u32,
        returned: *mut u32,
        overlapped: *mut c_void,
    ) -> i32;
}

/// Tests only: turn the empty folder `folder` itself into a junction to `target` (a mount point
/// set on it in place, `FSCTL_SET_REPARSE_POINT`), as another program could while Grove holds it.
#[cfg(test)]
pub fn make_junction_in_place(folder: &Path, target: &Path) -> io::Result<()> {
    const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
    const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
    let handle = OpenOptions::new()
        .read(true)
        .write(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | 0x0020_0000)
        .open(folder)?;
    let target = std::path::absolute(target)?;
    let substitute: Vec<u16> = format!(r"\??\{}", target.display().to_string().trim_start_matches(r"\\?\")).encode_utf16().collect();
    let print: Vec<u16> = target.display().to_string().encode_utf16().collect();
    // REPARSE_DATA_BUFFER, MountPointReparseBuffer: names NUL-terminated, lengths in bytes.
    let mut path_buffer = Vec::new();
    path_buffer.extend(&substitute);
    path_buffer.push(0);
    path_buffer.extend(&print);
    path_buffer.push(0);
    let names = 8 + path_buffer.len() * 2;
    let mut data: Vec<u8> = Vec::new();
    data.extend(IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    data.extend((names as u16).to_le_bytes());
    data.extend(0u16.to_le_bytes());
    data.extend(0u16.to_le_bytes());
    data.extend(((substitute.len() * 2) as u16).to_le_bytes());
    data.extend((((substitute.len() + 1) * 2) as u16).to_le_bytes());
    data.extend(((print.len() * 2) as u16).to_le_bytes());
    data.extend(path_buffer.iter().flat_map(|unit| unit.to_le_bytes()));
    let mut returned = 0u32;
    let ok = unsafe {
        DeviceIoControl(
            handle.as_raw_handle(),
            FSCTL_SET_REPARSE_POINT,
            data.as_ptr().cast(),
            data.len() as u32,
            std::ptr::null_mut(),
            0,
            &mut returned,
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// `path` for a wide-string call: made absolute (which also turns `/` into `\`), and given the
/// `\\?\` prefix when it is too long for the plain form, as std does for its own calls.
fn wide(path: &Path) -> io::Result<Vec<u16>> {
    let full = std::path::absolute(path)?;
    let mut out: Vec<u16> = full.as_os_str().encode_wide().collect();
    let starts = |s: &[u16], text: &str| s.len() >= text.len() && s.iter().zip(text.encode_utf16()).all(|(a, b)| *a == b);
    if out.len() >= 248 && !starts(&out, r"\\?\") {
        if starts(&out, r"\\") {
            out.splice(0..2, r"\\?\UNC\".encode_utf16());
        } else {
            out.splice(0..0, r"\\?\".encode_utf16());
        }
    }
    if out.contains(&0) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "nul in path"));
    }
    out.push(0);
    Ok(out)
}
