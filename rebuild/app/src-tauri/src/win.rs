//! Windows forms of the few file system calls Grove makes that std has no stable form of: a
//! rename that never replaces, a file's identity, the local time, whether a process is running,
//! and an open that does not follow a link. Plain `kernel32` declarations (std links it on every
//! Windows target); no crate. Compiled on Windows only (`lib.rs`).

use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;

/// What Grove reports for a swap of two names: Windows has no `RENAME_EXCHANGE`, so callers
/// take the same path as on a Linux file system without it (NFS, SMB).
pub const ERROR_NOT_SUPPORTED: i32 = 50;
/// A name that is not a folder where a folder is needed (the `ENOTDIR` of [`open_no_follow`]).
pub const ERROR_DIRECTORY: i32 = 267;
/// A link or junction where none may be followed (the `ELOOP` of [`open_no_follow`]).
pub const ERROR_CANT_RESOLVE_FILENAME: i32 = 1921;

const ERROR_ACCESS_DENIED: i32 = 5;
const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
const STILL_ACTIVE: u32 = 259;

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

#[link(name = "kernel32")]
extern "system" {
    fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32;
    fn GetLocalTime(time: *mut SystemTime);
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
    fn GetExitCodeProcess(process: *mut c_void, code: *mut u32) -> i32;
    fn CloseHandle(handle: *mut c_void) -> i32;
    fn GetFileInformationByHandle(file: *mut c_void, info: *mut ByHandleFileInformation) -> i32;
}

/// Move `from` to `to` only while nothing is at `to` (`MoveFileExW` without
/// `MOVEFILE_REPLACE_EXISTING`), in one step: an existing `to` is `AlreadyExists` and both stay.
pub fn move_noreplace(from: &Path, to: &Path) -> io::Result<()> {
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

/// Volume serial number and file index of an open file: the `(dev, ino)` of Windows.
pub fn file_id(file: &File) -> io::Result<(u64, u64)> {
    let mut info: ByHandleFileInformation = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok((u64::from(info.volume_serial), (u64::from(info.index_high) << 32) | u64::from(info.index_low)))
}

/// Whether two paths name one file or folder (the same volume and file index).
pub fn same_file(a: &Path, b: &Path) -> bool {
    let id = |path: &Path| OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).and_then(|f| file_id(&f));
    matches!((id(a), id(b)), (Ok(x), Ok(y)) if x == y)
}

/// Open `path` for reading without following a symbolic link or junction at its last name
/// (`O_NOFOLLOW`): one is [`ERROR_CANT_RESOLVE_FILENAME`]. `folder` opens a folder, and
/// anything else there is [`ERROR_DIRECTORY`]. A reparse point that names no other place (a
/// OneDrive or other cloud placeholder, a deduplicated file) is opened as usual, so its bytes
/// are fetched.
pub fn open_no_follow(path: &Path, folder: bool) -> io::Result<File> {
    let base = if folder { FILE_FLAG_BACKUP_SEMANTICS } else { 0 };
    let file = OpenOptions::new().read(true).custom_flags(base | FILE_FLAG_OPEN_REPARSE_POINT).open(path)?;
    let meta = file.metadata()?;
    if meta.file_type().is_symlink() {
        return Err(io::Error::from_raw_os_error(ERROR_CANT_RESOLVE_FILENAME));
    }
    if folder && !meta.is_dir() {
        return Err(io::Error::from_raw_os_error(ERROR_DIRECTORY));
    }
    if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return OpenOptions::new().read(true).custom_flags(base).open(path);
    }
    Ok(file)
}

/// A folder by path, following links (the trusted anchor, as `open(O_DIRECTORY)` on Linux).
pub fn open_folder(path: &Path) -> io::Result<File> {
    OpenOptions::new().read(true).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path)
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
