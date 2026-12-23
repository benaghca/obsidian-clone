//! Windows forms of the few file system calls Grove makes that std has no stable form of: a
//! rename that never replaces, a file's identity, the local time, whether a process is running,
//! an open that does not follow a link, and the `openat` family (a name opened, created, removed
//! or renamed relative to an open folder's handle). Plain `kernel32`, `advapi32` and `ntdll`
//! declarations (std links them on every Windows target); no crate. Compiled on Windows only
//! (`lib.rs`).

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
/// A folder that still has entries cannot be removed (`ERROR_DIR_NOT_EMPTY`).
pub const ERROR_DIR_NOT_EMPTY: i32 = 145;
/// Another open of the entry does not share what this open asks for.
pub const ERROR_SHARING_VIOLATION: i32 = 32;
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
const FILE_ID_BOTH_DIRECTORY_INFO: u32 = 10;
const FILE_ID_BOTH_DIRECTORY_RESTART_INFO: u32 = 11;
const FILE_FULL_DIRECTORY_INFO: u32 = 14;
const FILE_FULL_DIRECTORY_RESTART_INFO: u32 = 15;
const FILE_ID_INFO: u32 = 18;
const FILE_ID_EXTD_DIRECTORY_INFO: u32 = 19;
const FILE_ID_EXTD_DIRECTORY_RESTART_INFO: u32 = 20;
// `RegGetValueW`: the local machine's hive, a string value.
const HKEY_LOCAL_MACHINE: isize = 0x8000_0002_u32 as i32 as isize;
const RRF_RT_REG_SZ: u32 = 0x2;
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
struct FileIdInfo {
    volume: u64,
    id: [u8; 16],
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
    fn GetVolumeInformationByHandleW(
        file: *mut c_void,
        volume_name: *mut u16,
        volume_name_size: u32,
        serial: *mut u32,
        max_component: *mut u32,
        flags: *mut u32,
        fs_name: *mut u16,
        fs_name_size: u32,
    ) -> i32;
    fn ReOpenFile(file: *mut c_void, access: u32, share: u32, flags: u32) -> *mut c_void;
    fn GetFinalPathNameByHandleW(file: *mut c_void, path: *mut u16, size: u32, flags: u32) -> u32;
}

#[link(name = "advapi32")]
extern "system" {
    fn RegGetValueW(key: *mut c_void, subkey: *const u16, value: *const u16, flags: u32, kind: *mut u32, data: *mut c_void, size: *mut u32) -> i32;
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

/// The path the system gives for the open file or folder `file` (`GetFinalPathNameByHandleW`),
/// for a log line (S1208 SF review r18); the `\\?\` prefix is dropped when the rest is a drive path.
pub fn final_path(file: &File) -> io::Result<PathBuf> {
    let mut buf = vec![0u16; 1024];
    loop {
        let n = unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), buf.as_mut_ptr(), buf.len() as u32, 0) } as usize;
        if n == 0 {
            return Err(io::Error::last_os_error());
        }
        if n < buf.len() {
            let text = String::from_utf16_lossy(&buf[..n]);
            let plain = text.strip_prefix(r"\\?\").filter(|rest| rest.as_bytes().get(1) == Some(&b':')).map(str::to_string);
            return Ok(PathBuf::from(plain.unwrap_or(text)));
        }
        buf.resize(n + 1, 0);
    }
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

/// A file's or folder's identity, as an open handle and a folder listing both give it (S1208 SF
/// review r7): its volume and file id, 128 bits where the file system gives them (`FileIdInfo`;
/// ReFS ids do not fit 64 bits), else the 64-bit index. `wide` says which; identities read the two
/// ways never match.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Key {
    wide: bool,
    volume: u64,
    id: u128,
}

/// Whether `id` can tell one entry from another (S1208 SF review r8): 0 and all ones are what file
/// systems and redirectors without real file ids report, for every entry alike.
fn usable_id(wide: bool, id: u128) -> bool {
    id != 0 && id != if wide { u128::MAX } else { u128::from(u64::MAX) }
}

fn key_of(file: &File, wide: bool) -> io::Result<Key> {
    let key = if wide {
        let mut info = FileIdInfo { volume: 0, id: [0; 16] };
        let size = std::mem::size_of::<FileIdInfo>() as u32;
        let out = (&mut info as *mut FileIdInfo).cast::<c_void>();
        if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FILE_ID_INFO, out, size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Key { wide, volume: info.volume, id: u128::from_le_bytes(info.id) }
    } else {
        let (volume, index) = file_id(file)?;
        Key { wide, volume, id: u128::from(index) }
    };
    if !usable_id(wide, key.id) {
        return Err(no_ids("gives no usable file id"));
    }
    Ok(key)
}

/// The error for a drive or share that does not give Grove file ids (S1208 SF review r8, r9): what
/// went wrong, that Grove stopped there, and what to do. Grove stops at the first file or folder
/// whose id it needs and cannot get; what it finished before that (a folder made for a move, an
/// entry already deleted in a folder deleted for good) is not undone, so the error does not claim
/// that nothing changed.
fn no_ids(what: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        format!(
            "this drive or network share {what}; on Windows Grove needs file ids to be sure the file \
             or folder it changes is the one it checked, so it stopped there instead of going by name \
             (anything it had finished before that is kept). Keep the vault on an NTFS or ReFS drive, \
             or a share that reports file ids"
        ),
    )
}

/// Whether an error says the file system has no such information class (no 128-bit ids, or no
/// listing with them): `ERROR_INVALID_FUNCTION`, `ERROR_NOT_SUPPORTED`, `ERROR_INVALID_PARAMETER`,
/// `ERROR_INVALID_LEVEL`.
fn class_unsupported(err: &io::Error) -> bool {
    matches!(err.raw_os_error(), Some(1 | 50 | 87 | 124))
}

/// Whether the 64-bit file index of the volume `file` is on can stand for an identity (S1208 SF
/// review r9): used only where the file system gives no 128-bit ids at all, and never on ReFS,
/// whose ids do not fit 64 bits (its 64-bit index need not be unique). A volume whose file system
/// cannot be named is not trusted either.
fn narrow_ids_safe(file: &File) -> bool {
    fs_name(file).is_some_and(|name| !name.eq_ignore_ascii_case("ReFS"))
}

/// The name of the file system of the volume `file` is on (`NTFS`, `ReFS`, `FAT32`, …), or `None`
/// when it cannot be read or is empty.
fn fs_name(file: &File) -> Option<String> {
    let mut name = [0u16; 64];
    let null = std::ptr::null_mut();
    let named = unsafe { GetVolumeInformationByHandleW(file.as_raw_handle(), null, 0, null.cast(), null.cast(), null.cast(), name.as_mut_ptr(), name.len() as u32) } != 0;
    let len = name.iter().position(|&unit| unit == 0).unwrap_or(name.len());
    (named && len > 0).then(|| String::from_utf16_lossy(&name[..len]))
}

/// The identity of the file or folder `file` is open on ([`Key`]); a drive or share that reports
/// none, or only a placeholder (0, all ones), is an error that says so ([`no_ids`]). The 128-bit id
/// where the file system gives one; the 64-bit index only where it gives none and that index is
/// unique there ([`narrow_ids_safe`]; S1208 SF review r9: not after any other failure, nor on
/// ReFS).
pub fn file_key(file: &File) -> io::Result<Key> {
    let key = match key_of(file, true) {
        Err(err) if class_unsupported(&err) && narrow_ids_safe(file) => key_of(file, false),
        Err(err) if class_unsupported(&err) => Err(no_ids("gives no 128-bit file ids, and its 64-bit ones are not known to be unique")),
        other => other,
    };
    key.map_err(|err| match err.kind() {
        io::ErrorKind::Unsupported => err,
        _ => no_ids(&format!("did not report a file id ({err})")),
    })
}

/// Whether the open entry `file` has the identity `key` recorded earlier, read in the same class
/// as `key` (128-bit or 64-bit; S1208 SF review r9: a listing and an open handle can give different
/// classes, and two identities are only ever compared within one). An unusable `key` is an error.
pub fn has_key(file: &File, key: Key) -> io::Result<bool> {
    if !usable_id(key.wide, key.id) {
        return Err(no_ids("lists entries without usable file ids"));
    }
    Ok(key_of(file, key.wide)? == key)
}

/// Whether the open entry `file` is the one `listed` saw: both identities usable and equal
/// (S1208 SF review r8: a placeholder id never matches, not even itself). An entry whose identity
/// cannot be read is an error ([`no_ids`]).
fn is_listed(file: &File, listed: &Listed) -> io::Result<bool> {
    if !usable_id(listed.key.wide, listed.key.id) {
        return Err(no_ids("lists entries without usable file ids"));
    }
    Ok(key_of(file, listed.key.wide)? == listed.key)
}

/// The identity of `name` in `dir` itself (never what a link leads to), read through an open for
/// attributes only, which no sharing mode refuses (history's case-only move check; S1208 SF
/// review r8).
pub fn key_at(dir: &File, name: &OsStr) -> io::Result<Key> {
    file_key(&open_at(dir, name, 0, FILE_OPEN, FILE_OPEN_REPARSE_POINT)?)
}

/// Whether the entry at `path`, opened relative to its held folder without following a link, is
/// the one `file` is open on (the same usable identity): a case-only rename's check, made once
/// both folders are held and the source is held ([`take_entry`]), never by path (S1208 SF review
/// r7, r8).
pub fn is_entry(file: &File, path: &Path) -> bool {
    let at = || -> io::Result<Key> {
        let (dir, name) = parent_and_name(path)?;
        key_at(&dir, name)
    };
    matches!((file_key(file), at()), (Ok(x), Ok(y)) if x == y)
}

/// This Windows installation's `MachineGuid` (written when Windows is installed), or `None` when
/// it cannot be read (S1208 SF review r7: what tells this PC's temps and asides from another's).
pub fn machine_guid() -> Option<String> {
    let text = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (subkey, value) = (text(r"SOFTWARE\Microsoft\Cryptography"), text("MachineGuid"));
    let mut buffer = [0u16; 128];
    let mut size = (buffer.len() * 2) as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE as *mut c_void,
            subkey.as_ptr(),
            value.as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            buffer.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if status != 0 {
        return None;
    }
    let length = (size as usize / 2).min(buffer.len());
    let guid = String::from_utf16_lossy(&buffer[..length]);
    let guid = guid.trim_end_matches('\0').trim();
    (!guid.is_empty()).then(|| guid.to_string())
}

/// An open file's volume, file index and change time (`ChangeTime`, the `ctime` of Windows: any
/// write or attribute change moves it, also one that puts the modified time back).
pub type Identity = (u64, u64, i64);

/// The `ChangeTime` of the open file `file` (S1208 SF review r12): any write or attribute change
/// moves it, also one that puts the last-written time back, so File recovery removes a file only
/// while it is the one it judged, unchanged since it was listed.
pub fn change_time(file: &File) -> io::Result<i64> {
    let mut info = BasicInfo { creation: 0, access: 0, write: 0, change: 0, attributes: 0 };
    let size = std::mem::size_of::<BasicInfo>() as u32;
    let out = (&mut info as *mut BasicInfo).cast::<c_void>();
    if unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FILE_BASIC_INFO, out, size) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(info.change)
}

/// The version mark of the open file `file` (S1208 SF review r13, r14): its `ChangeTime`, which
/// NTFS and ReFS set to the current time on a write or attribute change. It is a time, not a
/// generation counter: writes within one tick of the drive's clock can leave it as it was, so a
/// match shows only that nothing changed the file in a later tick. Used only where that is all a
/// check needs (File recovery's removal of a snapshot it listed). Only on NTFS and ReFS, and only
/// a real time (above zero): on any other file system (FAT, exFAT, a share that names another, or
/// none), or for a placeholder, this is an `Unsupported` error, and nothing there is removed
/// automatically.
pub fn version_mark(file: &File) -> io::Result<i64> {
    let trusted = fs_name(file).is_some_and(|name| name.eq_ignore_ascii_case("NTFS") || name.eq_ignore_ascii_case("ReFS"));
    if !trusted {
        return Err(io::Error::new(io::ErrorKind::Unsupported, "this drive gives no change times File recovery can check"));
    }
    match change_time(file)? {
        change if change > 0 => Ok(change),
        _ => Err(io::Error::new(io::ErrorKind::Unsupported, "this drive gave no change time")),
    }
}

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
    if let Some(dir) = held_folder(parent)? {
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

    /// Whether the held file is the entry `listed` saw (the same usable identity; S1208 SF review
    /// r7, r8).
    pub fn is(&self, listed: &Listed) -> bool {
        is_listed(&self.file, listed).unwrap_or(false)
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
                    // A missing folder whose spelling a held folder has (one that differs in case
                    // only, in a case-sensitive folder) would be a second folder for that spelling:
                    // refused before it is made, so a refused change leaves no new folder
                    // (S1208 SF review r8).
                    let below = paths.last().expect("the root's path").join(name);
                    if !matches!(find(&key(&below)), Found::Nothing) {
                        return Err(ambiguous(&below));
                    }
                    // Nor below a folder this hold opened whose spelling another held folder has
                    // (S1208 SF review r9): checked before the first folder is made, so the refusal
                    // that registering it would bring leaves nothing new behind.
                    for (at, opened) in paths.iter().zip(&held).skip(1) {
                        if collides(&key(at), file_key(opened)?) {
                            return Err(ambiguous(at));
                        }
                    }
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
    let ids = held.iter().map(file_key).collect::<io::Result<Vec<Key>>>()?;
    let held: Vec<Rc<File>> = held.into_iter().map(Rc::new).collect();
    HELD.with(|registry| {
        let mut registry = registry.borrow_mut();
        for (at, ((path, dir), id)) in paths.iter().zip(&held).zip(ids).enumerate() {
            registry.push(Entry { key: key(path), dir: Rc::clone(dir), id, root: at == 0 });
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
/// its identity ([`file_key`]); whether it is a vault root ([`hold_folders`]'s first folder).
struct Entry {
    key: String,
    dir: Rc<File>,
    id: Key,
    root: bool,
}

thread_local! {
    /// The folders [`FolderHold`]s on this thread hold.
    static HELD: RefCell<Vec<Entry>> = const { RefCell::new(Vec::new()) };
}

/// A folder's path as the registry compares it (S1208 SF review r6): a folded spelling, `/` as
/// `\`, the verbatim prefix dropped (`\\?\C:\…` as `C:\…`, `\\?\UNC\server\…` as `\\server\…`), no
/// trailing separator, and Rust's Unicode upper case of the path read lossily. That approximates,
/// but is not, how the file system compares names. The registry is a lookup by this spelling,
/// with collisions detected among the handles it holds: two held folders with one spelling but
/// different identities (names that differ in case only, in a case-sensitive folder) make the
/// spelling ambiguous, and every call on it is refused ([`find`]; S1208 SF review r7, r8).
/// Another spelling of a held folder (a short 8.3 name, another drive letter or share for it) is
/// not found here; a change there is refused by a best-effort check by path ([`change_at`]), and
/// a read goes by path.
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
/// are found by a folded spelling lookup (`key`: an approximation of how Windows compares names),
/// with collisions detected among the handles registered: a spelling two different held folders
/// share (names that differ in case only, in a case-sensitive folder) is refused for reads and
/// changes alike, never resolved to either (S1208 SF review r7), and no missing folder is made at
/// a spelling a held folder already has (review r8). Identities that cannot tell entries apart
/// (none, or a placeholder) are refused when a folder is held, so they never collide unseen. A
/// change at a path outside every held vault's spelling is checked, best effort, by identity: when
/// the folder it is in, or one above, opened by its path, is a held folder (an 8.3 name, another
/// drive letter or share for it, a link to it), the change is refused. That check goes by path
/// and can be raced; reads outside the vault's spelling are not checked. Paths outside every held
/// vault go by path, as before.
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

    /// The entries in the deepest folder held, each with what it is and its identity as the
    /// listing read them through its handle ([`list_ids_at`]; S1208 SF review r7).
    pub fn children(&self) -> io::Result<Vec<Listed>> {
        list_ids_at(self.last())
    }

    /// Remove the file `listed` in the deepest folder held, only while it is still the file
    /// listed: [`remove_file_at`] (S1208 SF review r7). `Ok(false)`: it was left.
    pub fn remove_listed_file(&self, listed: &Listed) -> io::Result<bool> {
        remove_file_at(self.last(), &listed.name, Some(listed))
    }

    /// The folder `listed` in the deepest folder held, opened relative to its handle (never by
    /// path, never through a link or junction) and held the same way (S1208 SF review r6: a walk
    /// goes on from the handle it listed), only while it is still the folder listed (review r8:
    /// one put at its name since is [`changed`]).
    pub fn descend(&self, listed: &Listed) -> io::Result<FolderHold> {
        let name = listed.name.as_os_str();
        let next = open_held_folder(self.last(), name)?;
        if !is_listed(&next, listed)? {
            return Err(changed(&self.path.join(name)));
        }
        let id = file_key(&next)?;
        let next = Rc::new(next);
        let path = self.path.join(name);
        HELD.with(|registry| registry.borrow_mut().push(Entry { key: key(&path), dir: Rc::clone(&next), id, root: false }));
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

/// What the registry holds under one [`key`].
enum Found {
    Nothing,
    One(Rc<File>),
    /// Held folders with this spelling that are not one folder (S1208 SF review r7).
    Ambiguous,
}

fn find(wanted: &str) -> Found {
    HELD.with(|registry| {
        let registry = registry.borrow();
        let mut hits = registry.iter().rev().filter(|entry| entry.key == wanted);
        let Some(first) = hits.next() else {
            return Found::Nothing;
        };
        if hits.all(|entry| entry.id == first.id) {
            Found::One(Rc::clone(&first.dir))
        } else {
            Found::Ambiguous
        }
    })
}

/// Whether the registry holds, under the spelling `wanted`, a folder whose identity is not `id`.
fn collides(wanted: &str, id: Key) -> bool {
    HELD.with(|registry| registry.borrow().iter().any(|entry| entry.key == wanted && entry.id != id))
}

fn ambiguous(dir: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::PermissionDenied,
        format!("{} names two different folders held for this change (names that differ in case only); nothing was done", dir.display()),
    )
}

/// The held handle of the folder `dir`, when a [`FolderHold`] on this thread holds it; refused
/// when its spelling names two different held folders ([`Found::Ambiguous`]).
fn held_folder(dir: &Path) -> io::Result<Option<Rc<File>>> {
    match find(&key(dir)) {
        Found::Nothing => Ok(None),
        Found::One(held) => Ok(Some(held)),
        Found::Ambiguous => Err(ambiguous(dir)),
    }
}

/// Whether a [`FolderHold`] on this thread holds the folder `dir` (and no other folder with its
/// spelling).
pub fn is_held(dir: &Path) -> bool {
    matches!(find(&key(dir)), Found::One(_))
}

/// Refused when a change at `path` would be: its folder is in a held vault but not held, its
/// spelling is ambiguous, or it is a held folder reached by another name ([`change_at`]).
pub fn check_change(path: &Path) -> io::Result<()> {
    change_at(path).map(drop)
}

/// Whether `dir` or a folder above it, each opened by its path (following links, as Windows
/// resolves a path), is one of `held` (S1208 SF review r7: a held folder reached by another name).
fn aliased(dir: &Path, held: &[Key]) -> bool {
    dir.ancestors()
        .filter(|at| !at.as_os_str().is_empty())
        .any(|at| open_folder(at).and_then(|folder| file_key(&folder)).is_ok_and(|id| held.contains(&id)))
}

/// For a change at `path`: its held folder and its last name; an error when that folder is in a
/// held vault but not held itself; `None` outside every held vault (S1208 SF review r6).
fn change_at(path: &Path) -> io::Result<Option<(Rc<File>, &OsStr)>> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Ok(None);
    };
    let wanted = key(parent);
    match find(&wanted) {
        Found::One(held) => return Ok(Some((held, name))),
        Found::Ambiguous => return Err(ambiguous(parent)),
        Found::Nothing => {}
    }
    let (inside, held) = HELD.with(|registry| {
        let registry = registry.borrow();
        let inside = registry.iter().any(|entry| entry.root && (wanted == entry.key || wanted.starts_with(&format!("{}\\", entry.key))));
        (inside, registry.iter().map(|entry| entry.id).collect::<Vec<Key>>())
    });
    if inside {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is in the vault but not held for this change", parent.display()),
        ));
    }
    if !held.is_empty() && aliased(parent, &held) {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            format!("{} is a vault folder reached by another name; nothing was changed", parent.display()),
        ));
    }
    Ok(None)
}

/// A new file at `path`, only while nothing has the name, for writing and reading, with `DELETE`
/// access and sharing reading only (S1208 SF review r6): while it is open no other program can
/// write to it, rename it or delete it, so it can be published ([`rename_open`]) or removed
/// ([`dispose`]) through this handle as exactly what Grove wrote. In a held folder relative to its
/// handle, never through a link already at the name.
pub fn create_held(path: &Path) -> io::Result<File> {
    let (dir, name) = change_parent_and_name(path)?;
    create_held_at(&dir, name)
}

/// [`create_held`] for the name `name` in the open folder `dir` (file recovery and settings
/// staging; S1208 SF review r7).
pub fn create_held_at(dir: &File, name: &OsStr) -> io::Result<File> {
    open_at_shared(dir, name, GENERIC_READ | GENERIC_WRITE | DELETE, FILE_CREATE, FILE_NON_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT, FILE_SHARE_READ)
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

/// Remove the file or folder at `path` with everything in it (S1208 SF review r6, r7). The entry
/// chosen is opened first and only once, relative to its held folder: a folder with `DELETE`
/// access and without sharing deletion, so no other program can move or delete it while Grove
/// empties it. Its entries are listed through that handle with their identities
/// ([`remove_children`]); each is opened relative to it, checked to be the entry listed, held the
/// same way, emptied the same way, and removed through its own handle, never opened by its name
/// again. An entry put at a listed name after the listing makes the removal fail, and that entry
/// is left. A link or junction is removed itself, never followed. `NotFound`: nothing is there.
pub fn remove_tree(path: &Path) -> io::Result<()> {
    let (dir, name) = change_parent_and_name(path)?;
    let entry = open_pinned(&dir, name)?;
    #[cfg(test)]
    crate::fsutil::fire_step("pinned", path);
    remove_pinned(&entry, path)
}

/// `name` in `dir` for [`remove_tree`], in one open whatever it is (S1208 SF review r8: no second
/// open by name after a folder-only open fails): never followed, with `DELETE` access and access
/// to read its attributes only (S1208 SF review r9: no more than a file's removal needs), sharing
/// reading and writing but not deletion, so no other program can move or delete it while Grove has
/// it. A file another program has open without sharing deletion cannot be opened so, and the
/// delete fails. A folder is listed through a second handle on the same folder ([`reopen_listing`]).
fn open_pinned(dir: &File, name: &OsStr) -> io::Result<File> {
    open_at_shared(dir, name, DELETE | FILE_READ_ATTRIBUTES, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SHARE_FOLDER)
}

/// A second handle on the folder `pinned` is open on (the same object, never reopened by name), for
/// listing it and opening its entries: `ReOpenFile`, sharing deletion only so as not to conflict
/// with `pinned`'s own `DELETE` access (`pinned`, which does not share deletion, still keeps every
/// other program from moving or deleting the folder).
fn reopen_listing(pinned: &File) -> io::Result<File> {
    const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
    let handle = unsafe { ReOpenFile(pinned.as_raw_handle(), FILE_LIST_DIRECTORY | FILE_TRAVERSE | FILE_READ_ATTRIBUTES, FILE_SHARE_ALL, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT) };
    if handle.is_null() || handle as isize == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(unsafe { File::from_raw_handle(handle) })
}

/// Empty the open entry `entry` (`path`, for test steps) when it is a folder and not a link, then
/// remove it through that handle.
fn remove_pinned(entry: &File, path: &Path) -> io::Result<()> {
    let (attributes, tag) = attribute_tag(entry)?;
    let link = attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & IO_REPARSE_TAG_NAME_SURROGATE != 0;
    if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 && !link {
        let listing = reopen_listing(entry)?;
        remove_children(&listing, path)?;
    }
    dispose(entry)
}

/// Remove every entry of the open folder `dir` (`path`, for test steps), [`remove_tree`]'s way:
/// listed with identities through `dir`'s handle, each opened relative to it ([`open_pinned`])
/// and checked to be the entry listed before anything is done to it (S1208 SF review r7). `dir`
/// is opened so that it cannot be moved meanwhile ([`open_pinned`], [`pin_folder_at`]).
pub fn remove_children(dir: &File, path: &Path) -> io::Result<()> {
    let children = list_ids_at(dir)?;
    #[cfg(test)]
    crate::fsutil::fire_step("pinned-listed", path);
    for child in children {
        let entry = open_pinned(dir, &child.name)?;
        if !is_listed(&entry, &child)? {
            return Err(changed(&path.join(&child.name)));
        }
        remove_pinned(&entry, &path.join(&child.name))?;
    }
    Ok(())
}

fn changed(path: &Path) -> io::Error {
    io::Error::other(format!("{} changed after Grove listed it; it was left as it is", path.display()))
}

/// The folder `name` in `dir`, opened to be emptied and removed ([`remove_children`],
/// [`dispose`]; S1208 SF review r7): never through a link or junction (refused,
/// [`ERROR_CANT_RESOLVE_FILENAME`]), a file there is [`ERROR_DIRECTORY`], with `DELETE` access and
/// without sharing deletion, so no other program can move or delete it while Grove has it.
/// `listed`: it must be the entry that listing saw, or nothing is opened.
pub fn pin_folder_at(dir: &File, name: &OsStr, listed: Option<&Listed>) -> io::Result<File> {
    let file = open_at_shared(dir, name, DELETE | FILE_LIST_DIRECTORY | FILE_TRAVERSE, FILE_OPEN, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT, FILE_SHARE_FOLDER)?;
    let (attributes, tag) = attribute_tag(&file)?;
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & IO_REPARSE_TAG_NAME_SURROGATE != 0 {
        return Err(refused());
    }
    if let Some(listed) = listed {
        if !is_listed(&file, listed)? {
            return Err(changed(Path::new(&listed.name)));
        }
    }
    Ok(file)
}

/// The file `name` in `dir`, held to be read and then moved or removed through this handle
/// (S1208 SF review r8: file recovery's maintenance and merges act on the file they judged):
/// never through a link, with read and `DELETE` access, sharing reading only, so while it is open
/// no other program can write to it, rename it or delete it. A folder or link there is
/// `InvalidInput`; with `listed`, an entry that is not the one listed is [`changed`]. A program
/// that already has it open for writing or deleting makes this a sharing violation.
pub fn hold_file_at(dir: &File, name: &OsStr, listed: Option<&Listed>) -> io::Result<File> {
    let file = open_at_shared(dir, name, GENERIC_READ | DELETE, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SHARE_READ)?;
    if !matches!(kind_of_open(&file)?, ChildKind::File) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "not a file"));
    }
    if let Some(listed) = listed {
        if !is_listed(&file, listed)? {
            return Err(changed(Path::new(&listed.name)));
        }
    }
    Ok(file)
}

/// The entry at `path` itself (a file, folder or link; never what a link leads to), opened once
/// relative to its held folder with `DELETE` access, sharing reading and writing but not deletion,
/// so that no other program can move or delete it until Grove moves it through this handle
/// ([`rename_open`]; S1208 SF review r8: a rename or a move to the trash moves the entry it checked).
/// `NotFound`: nothing is there.
pub fn take_entry(path: &Path) -> io::Result<File> {
    let (dir, name) = change_parent_and_name(path)?;
    open_at_shared(&dir, name, DELETE, FILE_OPEN, FILE_OPEN_REPARSE_POINT, FILE_SHARE_FOLDER)
}

/// What the open entry `file` is.
fn kind_of_open(file: &File) -> io::Result<ChildKind> {
    let (attributes, tag) = attribute_tag(file)?;
    Ok(kind_of(attributes, tag))
}

/// Remove the open folder `dir` (opened with `DELETE` access) when it is empty: `Ok(false)`, and
/// it stays, when it still has entries (S1208 SF review r8: a merged history folder that still
/// holds something Grove did not move is left).
pub fn dispose_if_empty(dir: &File) -> io::Result<bool> {
    match dispose(dir) {
        Ok(()) => Ok(true),
        Err(err) if err.raw_os_error() == Some(ERROR_DIR_NOT_EMPTY) => Ok(false),
        Err(err) => Err(err),
    }
}

/// The size of the file `listed` in `dir`, read through an open of that entry checked to be the one
/// listed (attributes only, which no sharing mode refuses; S1208 SF review r9: a budget never pairs
/// one file's identity with another's size). `None`: it is gone, not a file, or another entry now.
pub fn listed_len(dir: &File, listed: &Listed) -> io::Result<Option<u64>> {
    Ok(listed_meta(dir, listed)?.map(|md| md.len()))
}

/// [`listed_len`] with the rest of the file's metadata (S1208 SF review r11: pruning checks the
/// size and last-written time again before it removes the file).
pub fn listed_meta(dir: &File, listed: &Listed) -> io::Result<Option<std::fs::Metadata>> {
    let file = match open_at(dir, &listed.name, FILE_READ_ATTRIBUTES, FILE_OPEN, FILE_OPEN_REPARSE_POINT) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    if !matches!(kind_of_open(&file)?, ChildKind::File) || !is_listed(&file, listed)? {
        return Ok(None);
    }
    Ok(Some(file.metadata()?))
}

/// The first `max` bytes of the file `listed` in `dir`, read through an open that shares
/// everything (so it never gets in another program's way, and no program's sharing but a refusal
/// of reading stops it) and is checked to be the entry listed (S1208 SF review r14: a first look at
/// a pending body's header). `None`: not there, not a file, or not the entry listed.
pub fn peek_listed(dir: &File, listed: &Listed, max: usize) -> io::Result<Option<Vec<u8>>> {
    let file = match open_at(dir, &listed.name, GENERIC_READ, FILE_OPEN, FILE_OPEN_REPARSE_POINT) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(err),
    };
    if !matches!(kind_of_open(&file)?, ChildKind::File) || !is_listed(&file, listed)? {
        return Ok(None);
    }
    let mut head = Vec::new();
    io::Read::read_to_end(&mut io::Read::take(&file, max as u64), &mut head)?;
    Ok(Some(head))
}

/// The folder `name` in `dir`, held as [`hold_folders`] holds one ([`FILE_SHARE_FOLDER`]: no
/// other program can move or delete it while it is open), never through a link or junction (file
/// recovery's folders; S1208 SF review r8).
pub fn hold_folder_at(dir: &File, name: &OsStr) -> io::Result<File> {
    open_held_folder(dir, name)
}

/// [`hold_folder_at`], only while it is still the folder `listed`; one put at its name since is
/// [`changed`].
pub fn hold_listed_folder_at(dir: &File, listed: &Listed) -> io::Result<File> {
    let file = open_held_folder(dir, &listed.name)?;
    if !is_listed(&file, listed)? {
        return Err(changed(Path::new(&listed.name)));
    }
    Ok(file)
}

/// Remove the file `name` in `dir` when it is one (S1208 SF review r7): opened once, relative to
/// `dir`, without following a link, with `DELETE` access; what it is is read through that handle,
/// and a file is removed through it, so the file removed is the file judged. A folder, a link or
/// junction, nothing there, or (with `listed`) an entry that is not the one listed, is left:
/// `Ok(false)`.
pub fn remove_file_at(dir: &File, name: &OsStr, listed: Option<&Listed>) -> io::Result<bool> {
    remove_file_keyed(dir, name, listed.map(|listed| listed.key))
}

/// [`remove_file_at`] against an identity recorded earlier (`key`, from a listing): a file that is
/// not that one is left (S1208 SF review r8: pruning removes the snapshot it counted).
pub fn remove_file_keyed(dir: &File, name: &OsStr, key: Option<Key>) -> io::Result<bool> {
    let file = match open_at(dir, name, DELETE, FILE_OPEN, FILE_OPEN_REPARSE_POINT) {
        Ok(file) => file,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err),
    };
    let (attributes, tag) = attribute_tag(&file)?;
    let link = attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & IO_REPARSE_TAG_NAME_SURROGATE != 0;
    if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 || link {
        return Ok(false);
    }
    if let Some(key) = key {
        if !has_key(&file, key)? {
            return Ok(false);
        }
    }
    dispose(&file)?;
    Ok(true)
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

/// A new folder in `dir` (`mkdirat`); an existing name is `AlreadyExists`.
pub fn create_folder_at(dir: &File, name: &OsStr) -> io::Result<()> {
    open_at(dir, name, FILE_LIST_DIRECTORY, FILE_CREATE, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT).map(drop)
}

/// What `name` in `dir` is: the entry itself, never what a link leads to.
pub fn classify_at(dir: &File, name: &OsStr) -> io::Result<ChildKind> {
    let file = open_at(dir, name, 0, FILE_OPEN, FILE_OPEN_REPARSE_POINT)?;
    let (attributes, tag) = attribute_tag(&file)?;
    Ok(kind_of(attributes, tag))
}

fn kind_of(attributes: u32, tag: u32) -> ChildKind {
    if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 && tag & IO_REPARSE_TAG_NAME_SURROGATE != 0 {
        ChildKind::Link
    } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
        ChildKind::Folder
    } else {
        ChildKind::File
    }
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
/// handle (`FileRenameInformation`): exactly that file moves, whatever has its old name. `replace`
/// replaces a file at `to`; without it one there is `AlreadyExists` and both stay.
pub fn rename_handle(source: &File, to_dir: &File, to: &OsStr, replace: bool) -> io::Result<()> {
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

/// One entry of a folder as [`list_ids_at`] read it (S1208 SF review r7): its name, and what it
/// was and its identity at that moment.
pub struct Listed {
    pub name: OsString,
    attributes: u32,
    tag: u32,
    key: Key,
    change: i64,
}

impl Listed {
    /// What it was when listed ([`classify_at`]'s answer, from the listing itself).
    pub fn kind(&self) -> ChildKind {
        kind_of(self.attributes, self.tag)
    }

    /// Its identity as listed ([`remove_file_keyed`] checks a later open against it).
    pub fn key(&self) -> Key {
        self.key
    }

    /// Its `ChangeTime` as listed (S1208 SF review r12; [`change_time`] reads it through a handle).
    pub fn change(&self) -> i64 {
        self.change
    }
}

/// The entries in the open folder `dir`, read through its handle (never its path), without `.`
/// and `..`, each with its attributes, reparse tag and identity as the listing gives them
/// (`FileIdExtdDirectoryInfo`, or `FileIdBothDirectoryInfo` where the file system has no 128-bit
/// ids), so an entry opened later by its name can be checked to be the one listed (S1208 SF review
/// r7). Starts from the first entry every time.
pub fn list_ids_at(dir: &File) -> io::Result<Vec<Listed>> {
    let listed = match list_records(dir, true) {
        // No 128-bit ids here: the 64-bit ones only where they are unique (S1208 SF review r9).
        Err(err) if class_unsupported(&err) && narrow_ids_safe(dir) => list_records(dir, false),
        other => other,
    };
    // A listing that cannot give ids says so, and what to do (S1208 SF review r8).
    listed.map_err(|err| match (err.kind(), err.raw_os_error()) {
        (io::ErrorKind::Unsupported, _) => err,
        (_, Some(1 | 50 | 87 | 124)) => no_ids(&format!("cannot list a folder with file ids ({err})")),
        _ => err,
    })
}

fn list_records(dir: &File, wide: bool) -> io::Result<Vec<Listed>> {
    let volume = key_of(dir, wide)?.volume;
    let (mut class, next) = if wide {
        (FILE_ID_EXTD_DIRECTORY_RESTART_INFO, FILE_ID_EXTD_DIRECTORY_INFO)
    } else {
        (FILE_ID_BOTH_DIRECTORY_RESTART_INFO, FILE_ID_BOTH_DIRECTORY_INFO)
    };
    let mut buffer = vec![0u64; 8192];
    let size = (buffer.len() * 8) as u32;
    let dot = u16::from(b'.');
    let mut out = Vec::new();
    loop {
        // Zeroed each time, as in `list_at`.
        buffer.fill(0);
        if unsafe { GetFileInformationByHandleEx(dir.as_raw_handle(), class, buffer.as_mut_ptr().cast(), size) } == 0 {
            let err = io::Error::last_os_error();
            if err.raw_os_error() == Some(ERROR_NO_MORE_FILES) {
                return Ok(out);
            }
            return Err(err);
        }
        class = next;
        let bytes: &[u8] = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), buffer.len() * 8) };
        for record in crate::fsutil::dir_records(bytes, wide)? {
            if record.name != [dot] && record.name != [dot, dot] {
                out.push(Listed {
                    name: OsString::from_wide(&record.name),
                    attributes: record.attributes,
                    tag: record.tag,
                    key: Key { wide, volume, id: record.id },
                    change: record.change,
                });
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

#[cfg(test)]
mod tests {
    use super::*;

    /// S1208 SF review r8: the placeholder ids file systems without real ids report are never an
    /// identity.
    #[test]
    fn placeholder_ids_are_not_identities() {
        assert!(!usable_id(true, 0) && !usable_id(false, 0));
        assert!(!usable_id(true, u128::MAX) && !usable_id(false, u128::from(u64::MAX)));
        assert!(usable_id(true, 1) && usable_id(false, 1) && usable_id(true, u128::from(u64::MAX)));
    }
}
