//! One open vault: filesystem operations plus the in-memory index.
//!
//! `write_note` records the stamp of the file it finished, taken before that file is
//! published, so the watcher can drop the echo of those bytes. A later edit with any other
//! mtime, size, or file identity is a normal external change. The index is updated before
//! the call returns, so the next `list_files`, `search`, or `link_index` already sees the change.

use crate::config_io;
use crate::fsutil;
#[cfg(not(windows))]
use crate::fsutil::atomic_write;
use crate::index::{Index, RescanDiff, Stamp};
use crate::model::{push_change, ChangeKind, FileEntry, VaultChanged};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Read;
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

/// A bounded read for File recovery's comparison. `too_big` means the file was
/// not loaded. `missing` is a deleted note, compared as empty text.
#[derive(Clone, Debug, serde::Serialize)]
pub struct NotePreview {
    pub text: String,
    pub too_big: bool,
    pub missing: bool,
}

/// Identity of one note file. A restore save writes only when the file is still this.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct DiskVersion {
    pub mtime_ms: u64,
    pub size: u64,
    pub dev: u64,
    pub ino: u64,
}

/// Text and identity read from one open file.
#[derive(Clone, Debug, serde::Serialize)]
pub struct NoteDisk {
    pub version: DiskVersion,
    pub text: Option<String>,
}

/// Result of a note write that may be conditional on [`DiskVersion`].
pub enum NoteWrite {
    Saved,
    /// Disk was not the expected file. `preserved` is its text when that text fit in a snapshot.
    /// `version` is the identity read from that same file.
    Conflict { preserved: Option<String>, version: Option<DiskVersion> },
}

/// Linux open flags. A fifo opened without `O_NONBLOCK` waits for a writer.
#[cfg(unix)]
const O_NONBLOCK: i32 = 2048;
#[cfg(unix)]
const O_NOFOLLOW: i32 = 131_072;
/// Same bound as file recovery's per-note snapshot. A larger displaced file is not copied.
const RESTORE_PRESERVE_MAX: u64 = 1024 * 1024;

/// Largest file `read_file_bytes` returns: an image, or audio, video, or PDF.
pub const IMAGE_MAX_BYTES: u64 = 20 * 1024 * 1024;
/// Images an embed can show. These are not sniffed.
const IMAGE_EXTENSIONS: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
/// Audio, video, and PDF. The list and the header check match `src/media.ts`.
const MEDIA_EXTENSIONS: [&str; 14] = [
    "mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "flac", "mp4", "m4v", "mov", "webm", "ogv",
    "pdf",
];

fn starts_at(bytes: &[u8], text: &[u8], at: usize) -> bool {
    bytes.get(at..at + text.len()) == Some(text)
}

/// Markup or a script, even with a media extension. A UTF-8 BOM and leading
/// ASCII space are skipped; the magic itself is not.
fn looks_like_active(bytes: &[u8]) -> bool {
    let mut i = 0;
    if bytes.len() >= 3 && bytes[..3] == [0xef, 0xbb, 0xbf] {
        i = 3;
    }
    while i < bytes.len() && matches!(bytes[i], b' ' | b'\t' | b'\n' | b'\r') {
        i += 1;
    }
    if i >= bytes.len() {
        return false;
    }
    bytes[i] == b'<' || (bytes[i] == b'#' && bytes.get(i + 1) == Some(&b'!'))
}

fn is_ftyp(bytes: &[u8]) -> bool {
    starts_at(bytes, b"ftyp", 4)
}

fn is_quicktime(bytes: &[u8]) -> bool {
    starts_at(bytes, b"moov", 4)
        || starts_at(bytes, b"mdat", 4)
        || starts_at(bytes, b"wide", 4)
        || starts_at(bytes, b"free", 4)
        || starts_at(bytes, b"skip", 4)
        || starts_at(bytes, b"pnot", 4)
}

fn is_mp3(bytes: &[u8]) -> bool {
    starts_at(bytes, b"ID3", 0) || (bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] & 0xe0 == 0xe0)
}

fn is_adts(bytes: &[u8]) -> bool {
    bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] & 0xf6 == 0xf0
}

fn is_wav(bytes: &[u8]) -> bool {
    starts_at(bytes, b"RIFF", 0) && starts_at(bytes, b"WAVE", 8)
}

fn is_ebml(bytes: &[u8]) -> bool {
    bytes.len() >= 4 && bytes[..4] == [0x1a, 0x45, 0xdf, 0xa3]
}

/// True when `bytes` are the audio, video, or PDF that `ext` names.
fn media_bytes_match(ext: &str, bytes: &[u8]) -> bool {
    if looks_like_active(bytes) {
        return false;
    }
    match ext {
        "pdf" => starts_at(bytes, b"%PDF", 0),
        "mp3" => is_mp3(bytes),
        "wav" => is_wav(bytes),
        "flac" => starts_at(bytes, b"fLaC", 0),
        "ogg" | "oga" | "opus" | "ogv" => starts_at(bytes, b"OggS", 0),
        "aac" => is_adts(bytes) || is_ftyp(bytes),
        "m4a" | "mp4" | "m4v" | "mov" => is_ftyp(bytes) || is_quicktime(bytes),
        "webm" => is_ebml(bytes),
        _ => false,
    }
}

#[derive(Clone, Copy, Default)]
struct NoteFormat {
    bom: bool,
    crlf: bool,
}

impl NoteFormat {
    fn apply(self, content: &str) -> std::borrow::Cow<'_, str> {
        if !self.bom && !self.crlf {
            return content.into();
        }
        let body = content.strip_prefix('\u{feff}').unwrap_or(content);
        let body = if self.crlf { body.replace("\r\n", "\n").replace('\n', "\r\n") } else { body.to_string() };
        (if self.bom { format!("\u{feff}{body}") } else { body }).into()
    }
}

/// Windows: std has no stable file identity in `Metadata`, so `dev` and `ino` come from the open
/// file's handle: its volume serial and its file index, folded to what the page can hold
/// ([`crate::win::page_file_id`]; S1208 SF review r1).
fn disk_version(file: &fs::File, meta: &fs::Metadata) -> Result<DiskVersion, String> {
    #[cfg(windows)]
    let (dev, ino) = crate::win::page_file_id(file).map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    let _ = file;
    Ok(DiskVersion {
        mtime_ms: fsutil::mtime_ms(meta),
        size: meta.len(),
        #[cfg(unix)]
        dev: meta.dev(),
        #[cfg(unix)]
        ino: meta.ino(),
        #[cfg(windows)]
        dev,
        #[cfg(windows)]
        ino,
        #[cfg(not(any(unix, windows)))]
        dev: 0,
        #[cfg(not(any(unix, windows)))]
        ino: 0,
    })
}

/// An ordinary save's read of the note it replaces. Unlike [`open_regular`] it follows a
/// symlink, as main's save did (`resolve_in_vault` has already refused one that leads out
/// of the vault), so a note that is a link to another note still saves. It still does not
/// block on a fifo and still requires a regular file.
fn open_note_for_save(path: &Path) -> std::io::Result<fs::File> {
    #[cfg(unix)]
    let file = fs::OpenOptions::new().read(true).custom_flags(O_NONBLOCK).open(path)?;
    // Windows has no FIFO for an open to wait on. The note is opened relative to its held folder
    // and never through a link, as every later step of a Windows save is (S1208 SF review r6).
    #[cfg(windows)]
    let file = crate::win::open_no_follow(path, false)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a regular file"));
    }
    Ok(file)
}

/// An editor save's read of the note it may replace (following a symlink, as
/// [`open_note_for_save`]), or `None` when it is missing.
fn read_for_save(path: &Path) -> Result<Option<String>, String> {
    match open_note_for_save(path) {
        Ok(mut file) => {
            let mut bytes = Vec::new();
            file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            String::from_utf8(bytes).map(Some).map_err(|_| "Note is not UTF-8".to_string())
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

/// File bytes in editor form, for comparing with an editor's base. `None` for bytes that are
/// not UTF-8: such a file is never the base, and is kept as it is, not decoded.
fn editor_form(bytes: &[u8]) -> Option<String> {
    std::str::from_utf8(bytes).ok().map(crate::history::normalize_editor)
}

/// What an editor save did (S1208 RA).
#[derive(Debug, PartialEq)]
pub enum BasedWrite {
    Saved,
    /// Nothing was written: the note holds this text (editor form), for the editor to merge.
    Changed(String),
    /// Saved. Another writer's version had replaced the base just before; it is kept, bytes as
    /// they were, as this conflicted copy (vault-relative).
    Kept(String),
    /// Saved, and another writer's version is kept as in `Kept`, but no copy could be made: it
    /// stays at this hidden aside name (vault-relative), which is not a note and is not announced
    /// (Windows only; S1208 SF review r8). The next vault open's recovery keeps it as a copy.
    KeptHidden(String),
}

/// Where a change kept a version ([`Vault::take_kept`]; S1208 SF review r8).
#[derive(Debug, PartialEq)]
pub enum KeptAt {
    /// A conflicted copy beside the note (vault-relative), listed in the index: a new note.
    Copy(String),
    /// A hidden aside (vault-relative) a version stays at because no copy could be made.
    Aside(String),
    /// A hidden aside (vault-relative) holding a version that needed no keeping, which could not be
    /// removed.
    Left(String),
}

/// Open a regular file without following a symlink or blocking on a fifo.
/// Restore and recovery reads use it; an ordinary save uses [`open_note_for_save`].
fn open_regular(path: &Path) -> std::io::Result<fs::File> {
    #[cfg(unix)]
    let file = fs::OpenOptions::new().read(true).custom_flags(O_NONBLOCK | O_NOFOLLOW).open(path)?;
    #[cfg(windows)]
    let file = crate::win::open_no_follow(path, false)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "not a regular file"));
    }
    Ok(file)
}

/// A save's or restore's move of the note back from its aside, only while its path is free
/// (Windows: through its hold, so exactly the file set aside goes back; S1208 SF review r6). On
/// failure the aside, still held, for a conflicted copy.
fn move_back(held: fsutil::HeldAside, full: &Path) -> Result<(), (std::io::Error, Option<fsutil::HeldAside>)> {
    #[cfg(test)]
    if let Some(err) = fsutil::injected("aside-back") {
        return Err((err, Some(held)));
    }
    held.move_noreplace(full).map_err(|(err, held)| (err, held.ok()))
}

/// `err` after a step failed with the note at its aside: the note is moved back while its path is
/// free, and the message says so, or says where the note is kept when it cannot go back (S1208 SF
/// review r2: a failed rollback is reported, never dropped).
fn back_from_aside(held: fsutil::HeldAside, full: &Path, err: &dyn std::fmt::Display) -> String {
    let aside = held.path().to_path_buf();
    match move_back(held, full) {
        Ok(()) => format!("{err}; the note was put back as it was"),
        Err((back, _)) => format!("{err}; the note could not be put back ({back}) and is kept at {}", aside.display()),
    }
}

/// Why a note set aside could not be held, with the error itself (Windows: another program has it
/// open for writing only when it is a sharing violation; S1208 SF review r3).
fn in_use(err: &std::io::Error) -> String {
    format!("{}; nothing was written", fsutil::hold_refused(err))
}

/// The identity and text of a held aside ([`fsutil::HeldAside`]), as [`read_displaced`] reads a
/// path: on Windows through the held handle.
fn read_held(held: &fsutil::HeldAside) -> Result<(DiskVersion, Option<String>), String> {
    #[cfg(windows)]
    {
        let file = held.file();
        let meta = file.metadata().map_err(|e| e.to_string())?;
        let version = disk_version(file, &meta)?;
        if meta.len() > RESTORE_PRESERVE_MAX {
            return Ok((version, None));
        }
        let bytes = held.read().map_err(|e| e.to_string())?;
        if bytes.len() as u64 > RESTORE_PRESERVE_MAX {
            return Ok((version, None));
        }
        Ok((version, String::from_utf8(bytes).ok()))
    }
    #[cfg(not(windows))]
    {
        #[cfg(test)]
        if let Some(err) = fsutil::injected("aside-read") {
            return Err(err.to_string());
        }
        read_displaced(held.path())
    }
}

fn read_displaced(path: &Path) -> Result<(DiskVersion, Option<String>), String> {
    let mut file = open_regular(path).map_err(|e| e.to_string())?;
    let meta = file.metadata().map_err(|e| e.to_string())?;
    let version = disk_version(&file, &meta)?;
    let text = preserve_body(&mut file, meta.len())?;
    Ok((version, text))
}

fn preserve_body(file: &mut fs::File, len: u64) -> Result<Option<String>, String> {
    if len > RESTORE_PRESERVE_MAX {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    file.take(RESTORE_PRESERVE_MAX.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > RESTORE_PRESERVE_MAX {
        return Ok(None);
    }
    Ok(String::from_utf8(bytes).ok())
}

/// Stamp of a file Grove itself wrote. The watcher ignores an event for this
/// path only while the file on disk is still that write.
#[derive(Clone, Copy)]
struct OwnWrite {
    mtime_ms: u64,
    size: u64,
    /// Device and inode. A same-size replace in one mtime tick is a different file.
    id: Option<(u64, u64)>,
}

pub struct Vault {
    pub root: PathBuf,
    pub index: Index,
    own_writes: HashMap<String, OwnWrite>,
    formats: Mutex<HashMap<String, NoteFormat>>,
    /// Device and inode last seen for a path. A same-size replace in one
    /// clock tick can share a [`Stamp`]; the id tells that apart from the file
    /// that was indexed.
    ids: HashMap<String, (u64, u64)>,
    rescan: Option<Arc<()>>,
    /// Text a successful `write_note` replaced, taken by the command in the
    /// same locked closure and snapshotted only after the lock is dropped.
    recovery_previous: Option<(String, Option<String>)>,
}

/// `O_NONBLOCK` for this process, from libc 0.2.191. `None` on Windows, which has no POSIX FIFO.
/// An unknown Unix target fails the build rather than opening in a way that can block.
fn o_nonblock() -> Option<i32> {
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "tvos",
        target_os = "watchos",
        target_os = "visionos",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly",
    ))]
    {
        return Some(0x4);
    }
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        #[cfg(any(
            target_arch = "mips",
            target_arch = "mips32r6",
            target_arch = "mips64",
            target_arch = "mips64r6",
        ))]
        {
            return Some(128);
        }
        #[cfg(any(target_arch = "sparc", target_arch = "sparc64"))]
        {
            return Some(0x4000);
        }
        #[cfg(not(any(
            target_arch = "mips",
            target_arch = "mips32r6",
            target_arch = "mips64",
            target_arch = "mips64r6",
            target_arch = "sparc",
            target_arch = "sparc64",
        )))]
        {
            return Some(0x800);
        }
    }
    #[cfg(not(unix))]
    {
        return None;
    }
    #[cfg(all(
        unix,
        not(any(
            target_os = "linux",
            target_os = "android",
            target_os = "macos",
            target_os = "ios",
            target_os = "tvos",
            target_os = "watchos",
            target_os = "visionos",
            target_os = "freebsd",
            target_os = "openbsd",
            target_os = "netbsd",
            target_os = "dragonfly",
        )),
    ))]
    {
        compile_error!(
            "O_NONBLOCK is unknown for this Unix target; a blocking open can stall the vault read lock"
        );
    }
}

/// Open for a byte read. Unix uses this target's `O_NONBLOCK` so a FIFO returns at once.
fn open_for_bytes(path: &Path) -> std::io::Result<fs::File> {
    match o_nonblock() {
        Some(flag) => {
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                fs::OpenOptions::new()
                    .read(true)
                    .custom_flags(flag)
                    .open(path)
            }
            #[cfg(not(unix))]
            {
                let _ = flag;
                fs::File::open(path)
            }
        }
        None => fs::File::open(path),
    }
}

impl Vault {
    pub fn open(root: PathBuf) -> Result<Self, String> {
        Self::open_expecting(root, None)
    }

    /// `open`, but when `expect` is given (S1208 SI review r10: a folder Create just made, by its
    /// real path), a root that now resolves anywhere else is refused before any sweep or recovery.
    pub fn open_expecting(root: PathBuf, expect: Option<&Path>) -> Result<Self, String> {
        if !root.is_dir() {
            return Err(format!("not a folder: {}", root.display()));
        }
        // S1208 SF review r1: resolved through fsutil::canonical, so on Windows the root is the plain
        // form wherever that names the same place (main's checks below then use that form).
        let root = fsutil::canonical(&root).map_err(|e| e.to_string())?;
        // S1208 SI review r8: the root is named as text (VaultInfo, config.json), so a real path
        // that is not valid Unicode is refused here, on this one resolution, before any sweep,
        // recovery or scan touches it.
        if root.to_str().is_none() {
            return Err(format!("Grove cannot open a folder whose path is not valid Unicode: {}", root.display()));
        }
        if let Some(expect) = expect.filter(|expect| *expect != root) {
            return Err(format!("the new folder {} now resolves to {}; nothing was opened", expect.display(), root.display()));
        }
        if let Err(error) = fsutil::sweep_temps(&root) {
            eprintln!("Could not clean abandoned Grove temp files: {error}");
        }
        // A save that stopped half way (S1208 RA review r3): a note it moved aside goes back to a
        // path that is still free; other set-aside bytes are kept as conflicted copies.
        match fsutil::recover_asides(&root) {
            Ok(done) => done.iter().for_each(|item| match item {
                fsutil::Recovered::Unrecognised(path) => eprintln!(
                    "A note set aside by an earlier Grove build is still at {}. Grove cannot tell whether it is in use, so it is left as it is. If its note is missing, rename this file back to the note's name.",
                    path.display()
                ),
                item => eprintln!("Recovered after an interrupted save: {item:?}"),
            }),
            Err(error) => eprintln!("Could not recover set-aside notes: {error}"),
        }
        // Windows: the copies recovery kept are in the scan below; none is left to be reported
        // as a later change's (S1208 SF review r7). Elsewhere there are none.
        let _ = fsutil::take_kept();
        let index = Index::scan(&root)?;
        Ok(Self {
            root,
            index,
            own_writes: HashMap::new(),
            formats: Mutex::new(HashMap::new()),
            ids: HashMap::new(),
            rescan: None,
            recovery_previous: None,
        })
    }

    pub fn list_files(&self) -> Vec<FileEntry> {
        self.index.list()
    }

    pub fn read_note(&self, path: &str) -> Result<String, String> {
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        if !full.is_file() {
            return Err(format!("no such file: {path}"));
        }
        let bytes = fs::read(&full).map_err(|e| e.to_string())?;
        if let Ok(text) = std::str::from_utf8(&bytes) {
            self.observe_format(&rel, Some(text));
        }
        let text = String::from_utf8_lossy(&bytes);
        Ok(text.strip_prefix('\u{feff}').unwrap_or(&text).to_string())
    }

    /// Bytes for an image embed, or for an audio, video, or PDF view. The same path checks as
    /// `read_note` (inside the vault, no `..`, no symlink out, nothing in hidden folders), and at
    /// most [`IMAGE_MAX_BYTES`] (the length is checked before the body is read). Images are the
    /// image extensions only and are not sniffed. Audio, video, and PDF must also match their
    /// header (`media_bytes_match`, the same rules as `src/media.ts`); a script or the wrong
    /// container is `not a media file`. Unix opens with this target's `O_NONBLOCK`, then this
    /// checks the opened descriptor: a FIFO or other non-regular file returns without blocking.
    pub fn read_file_bytes(&self, path: &str) -> Result<Vec<u8>, String> {
        let ext = path.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
        let image = ext.as_ref().is_some_and(|e| IMAGE_EXTENSIONS.contains(&e.as_str()));
        let media = ext.as_ref().is_some_and(|e| MEDIA_EXTENSIONS.contains(&e.as_str()));
        if !image && !media {
            return Err(format!("not an image: {path}"));
        }
        let (_rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        // O_NONBLOCK so a FIFO replaced onto this path cannot hold the vault read lock.
        // The descriptor is still fstat'd below, so a swap during the open is caught.
        let file = open_for_bytes(&full).map_err(|_| format!("no such file: {path}"))?;
        let md = file.metadata().map_err(|e| e.to_string())?;
        if !md.is_file() {
            return Err(format!("no such file: {path}"));
        }
        if md.len() > IMAGE_MAX_BYTES {
            return Err(format!("too large to show: {path}"));
        }
        let mut bytes = Vec::with_capacity(md.len() as usize);
        // A file that grew since: still no more than the cap.
        file.take(IMAGE_MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > IMAGE_MAX_BYTES {
            return Err(format!("too large to show: {path}"));
        }
        if media && !media_bytes_match(ext.as_deref().unwrap_or(""), &bytes) {
            return Err(format!("not a media file: {path}"));
        }
        Ok(bytes)
    }

    pub fn write_note(&mut self, path: &str, content: &str) -> Result<(), String> {
        match self.write_note_expected(path, content, None, &[], &mut |_, _| Ok(()))? {
            NoteWrite::Saved => Ok(()),
            NoteWrite::Conflict { .. } => Err("note-changed-on-disk".into()),
        }
    }

    /// Like [`write_note`]. When `expected` is set, the text and identity are read
    /// from one descriptor. A different file is left in place. Publication exchanges
    /// so the inode actually displaced stays linked until `preserve` has stored it,
    /// or until it matches `approved` (already reconciled) and can be released.
    /// `approved` is editor-normalized text.
    pub fn write_note_expected(
        &mut self,
        path: &str,
        content: &str,
        expected: Option<DiskVersion>,
        approved: &[String],
        preserve: &mut dyn FnMut(&str, &str) -> Result<(), String>,
    ) -> Result<NoteWrite, String> {
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        // Windows: the folders the note is in are held for the change, missing ones made first (S1208 SF review r4).
        let _anchor = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &full), cfg!(windows))?;
        if fsutil::is_dir_here(&full) {
            return Err(format!("not a file: {path}"));
        }
        if expected.is_none() {
            return self.replace_note(&rel, &full, content);
        }
        let expected = expected.expect("expected");
        let mut file = match open_regular(&full) {
            Ok(file) => file,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(NoteWrite::Conflict { preserved: None, version: None });
            }
            Err(err) => return Err(err.to_string()),
        };
        let meta = file.metadata().map_err(|e| e.to_string())?;
        let version = disk_version(&file, &meta)?;
        let body = preserve_body(&mut file, meta.len())?;
        drop(file);
        if version != expected {
            return Ok(NoteWrite::Conflict { preserved: body, version: Some(version) });
        }
        let Some(existing) = body else {
            return Ok(NoteWrite::Conflict { preserved: None, version: Some(version) });
        };
        let seen_norm = crate::history::normalize_editor(&existing);
        let written = self.observe_format(&rel, Some(&existing)).apply(content);
        // Windows has no exchange: the note is moved aside instead, without first staging for an
        // exchange that cannot happen (S1208 SF review r1).
        if cfg!(windows) {
            return self.restore_moving_aside(&rel, &full, &written, existing, &seen_norm, expected, approved, preserve);
        }
        let (receipt, displaced) = match fsutil::publish_exchange(&full, written.as_bytes()) {
            Ok(pair) => pair,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound || err.raw_os_error() == Some(2) => {
                return Ok(NoteWrite::Conflict { preserved: None, version: None });
            }
            // Tests run the Windows restore on Linux through a refused exchange. A Linux build on a
            // file system without `RENAME_EXCHANGE` still reports the error, as before.
            Err(err) if cfg!(test) && fsutil::exchange_refused(&err) => {
                return self.restore_moving_aside(&rel, &full, &written, existing, &seen_norm, expected, approved, preserve);
            }
            Err(err) => return Err(err.to_string()),
        };
        let decision = read_displaced(&displaced);
        let (release, conflict_version) = match &decision {
            Ok((displaced_version, displaced_body)) => {
                let displaced_norm = displaced_body.as_deref().map(crate::history::normalize_editor);
                let seen = *displaced_version == expected && displaced_norm.as_deref() == Some(seen_norm.as_str());
                let approved_hit = displaced_norm.as_deref().is_some_and(|text| approved.iter().any(|item| item == text));
                if seen || approved_hit {
                    (true, None)
                } else if let Some(text) = displaced_body.as_deref() {
                    match preserve(&rel, text) {
                        Ok(()) => (true, None),
                        Err(_) => (false, Some(*displaced_version)),
                    }
                } else {
                    (false, Some(*displaced_version))
                }
            }
            Err(_) => (false, None),
        };
        if !release {
            // The temp name still holds the inode we displaced. Put it back before
            // dropping our unpublished bytes. If the swap fails, leave the temp:
            // that inode has not been preserved.
            if fsutil::exchange_paths(&displaced, &full).is_ok() {
                let _ = fs::remove_file(&displaced);
            }
            return Ok(NoteWrite::Conflict { preserved: None, version: conflict_version });
        }
        let _ = fs::remove_file(&displaced);
        let md = receipt.metadata();
        self.index.upsert_note(&self.root, &rel, &written, Stamp::of(md));
        self.record_own(&rel, md);
        self.recovery_previous = Some((rel, Some(existing)));
        Ok(NoteWrite::Saved)
    }

    /// [`Self::write_note_expected`] where the note cannot be exchanged (Windows; S1208 SF review
    /// r1). The note is moved aside, which takes exactly the file that was at the path, and that
    /// file is judged as the exchange judges the one it displaced:
    /// - It may go (the expected version, a text the editor holds, or one `preserve` stored): the
    ///   restored bytes are published only while the path is free, then the aside is removed while
    ///   the restored file is still held. A version the editor holds but that was not expected is
    ///   stored again first (S1208 SF review r11: the copy the page stored earlier may be gone),
    ///   and kept as a conflicted copy when that fails. A file created at the path meanwhile stays
    ///   and the restore is a conflict; a set-aside expected or approved version is stored first,
    ///   or kept as a conflicted copy if that fails.
    /// - Otherwise it is moved back while the path is free, else kept as a conflicted copy.
    ///
    /// The path is empty between the moves. If Grove stops there, the aside keeps the note and
    /// the next vault open puts it back ([`fsutil::recover_asides`]).
    #[allow(clippy::too_many_arguments)]
    fn restore_moving_aside(
        &mut self,
        rel: &str,
        full: &Path,
        written: &str,
        existing: String,
        seen_norm: &str,
        expected: DiskVersion,
        approved: &[String],
        preserve: &mut dyn FnMut(&str, &str) -> Result<(), String>,
    ) -> Result<NoteWrite, String> {
        let staged = fsutil::stage_noreplace(full, written.as_bytes()).map_err(|err| err.to_string())?;
        #[cfg(test)]
        fsutil::fire_step("before-aside", full);
        // Set aside and held from here until it is released or put back: on Windows no other
        // program can write to it meanwhile, so the version judged is the version removed (S1208
        // SF review r2), and Windows holds it before moving it, so every step is on that file
        // (review r6). One that another program still has open for writing is not moved, and
        // nothing is written.
        let held = match fsutil::take_aside(full) {
            Ok(held) => held,
            Err((err, None)) => {
                fsutil::discard(staged);
                if err.kind() == std::io::ErrorKind::NotFound {
                    return Ok(NoteWrite::Conflict { preserved: None, version: None });
                }
                return Err(err.to_string());
            }
            Err((err, Some(unheld))) => {
                fsutil::discard(staged);
                return Err(back_from_aside(unheld, full, &in_use(&err)));
            }
        };
        let aside = held.path().to_path_buf();
        #[cfg(test)]
        fsutil::fire_step("restore-aside", full);
        let kept_at = |err: &dyn std::fmt::Display| format!("{err}; the note is kept at {}", aside.display());
        let taken = |err: &std::io::Error| err.kind() == std::io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17));
        let put_back = |staged: fsutil::Staged, held: fsutil::HeldAside, version: Option<DiskVersion>| {
            fsutil::discard(staged);
            match move_back(held, full) {
                Ok(()) => Ok(NoteWrite::Conflict { preserved: None, version }),
                Err((err, Some(held))) if taken(&err) => {
                    held.keep(full).map_err(|err| kept_at(&err))?;
                    Ok(NoteWrite::Conflict { preserved: None, version: None })
                }
                Err((err, _)) => Err(kept_at(&err)),
            }
        };
        #[cfg(test)]
        fsutil::fire_step("aside-held", &aside);
        let (version, body) = match read_held(&held) {
            Ok(pair) => pair,
            Err(_) => return put_back(staged, held, None),
        };
        let norm = body.as_deref().map(crate::history::normalize_editor);
        let seen = version == expected && norm.as_deref() == Some(seen_norm);
        let approved_hit = norm.as_deref().is_some_and(|text| approved.iter().any(|item| item == text));
        // Whether this call stored the version set aside (S1208 SF review r10: on Windows the bridge's
        // `preserve` keeps what it stored protected until this returns). An approved version that
        // was not expected is stored too (review r11): the approval does not say a copy is still
        // there. Only an expected version goes on the strength of `seen`. Linux, which comes here only
        // when an exchange is refused (tests), keeps trusting an approved version as before.
        let trust_approved = !cfg!(windows) && approved_hit;
        let stored_now = !seen && !trust_approved && body.as_deref().is_some_and(|text| preserve(rel, text).is_ok());
        if !(seen || approved_hit || stored_now) {
            return put_back(staged, held, Some(version));
        }
        match fsutil::publish_staged_kept(staged, full) {
            Ok((receipt, published)) => {
                // The restored file stays held until the version set aside is dealt with (S1208 SF
                // review r11). An approved version this call could not store is kept as a copy.
                if seen || stored_now || trust_approved {
                    #[cfg(test)]
                    fsutil::fire_step("restore-retire", full);
                    fsutil::retire(held);
                } else {
                    held.keep(full).map_err(|err| kept_at(&err))?;
                }
                drop(published);
                let md = receipt.metadata();
                self.index.upsert_note(&self.root, rel, written, Stamp::of(md));
                self.record_own(rel, md);
                // The version actually set aside is the save's previous text (S1208 SF review r11).
                self.recovery_previous = Some((rel.to_string(), Some(body.clone().unwrap_or(existing))));
                Ok(NoteWrite::Saved)
            }
            // The restore failed: the version set aside is let go only when this call stored it, now
            // or above, so that a protected copy holds it (S1208 SF review r10); an expected or
            // approved version alone is not proof that it is anywhere else, and is kept as a copy.
            // Only an expected (or, on Linux, approved) version has not been offered yet.
            Err(err) if taken(&err) => {
                let stored = stored_now || ((seen || trust_approved) && body.as_deref().is_some_and(|text| preserve(rel, text).is_ok()));
                if stored {
                    #[cfg(test)]
                    fsutil::fire_step("restore-retire", full);
                    fsutil::retire(held);
                } else {
                    held.keep(full).map_err(|err| kept_at(&err))?;
                }
                Ok(NoteWrite::Conflict { preserved: None, version: None })
            }
            Err(err) => Err(back_from_aside(held, full, &err)),
        }
    }

    /// An ordinary editor save (S1208 RA): replace the note only while it still holds `base`, the
    /// text the editor last read or wrote, compared in editor form (no BOM, "\n" breaks).
    /// Otherwise nothing is written and the note's text comes back for the editor to merge.
    /// No step here replaces, deletes or decodes a version it has not compared (S1208 RA r2, r3):
    /// - The new bytes are exchanged in. The displaced file lands at an aside name, which the
    ///   temp sweep never removes. If it is not the base (another writer replaced the note in the
    ///   instant after the check), it is moved as it is to a conflicted copy; nothing is swapped
    ///   back, so no later outside save can be caught in a rollback.
    /// - A missing note is created only while it is still missing.
    /// - Without `RENAME_EXCHANGE` the note is moved aside, checked, and the new bytes go in
    ///   only while the path is free. A crash in between leaves the aside, which
    ///   [`fsutil::recover_asides`] puts back when the vault is next opened by this machine.
    /// - Every publish that must not replace uses `RENAME_NOREPLACE` or a hard link, which put a
    ///   finished file on the path in one step. A file system with neither refuses the save
    ///   before anything is moved (S1208 RA review r4).
    pub fn write_note_based(&mut self, path: &str, content: &str, base: &str) -> Result<BasedWrite, String> {
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        // Windows: the folders the note is in are held for the change, missing ones made first (S1208 SF review r4).
        let _anchor = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &full), cfg!(windows))?;
        if fsutil::is_dir_here(&full) {
            return Err(format!("not a file: {path}"));
        }
        let base = crate::history::normalize_editor(base);
        let existing = match read_for_save(&full)? {
            Some(text) => text,
            None => return self.create_for_save(&rel, &full, content),
        };
        if crate::history::normalize_editor(&existing) != base {
            return Ok(BasedWrite::Changed(crate::history::normalize_editor(&existing)));
        }
        // Windows has no exchange: straight to the move-aside save, without first staging bytes
        // for an exchange that cannot happen (S1208 SF review r1).
        if cfg!(windows) {
            return self.replace_moving_aside(&rel, &full, &base, &existing, content);
        }
        let written = self.observe_format(&rel, Some(&existing)).apply(content);
        let (receipt, aside) = match fsutil::publish_exchange_aside(&full, written.as_bytes()) {
            Ok(pair) => pair,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return self.create_for_save(&rel, &full, content),
            Err(err) if fsutil::exchange_refused(&err) => return self.replace_moving_aside(&rel, &full, &base, &existing, content),
            Err(err) => return Err(err.to_string()),
        };
        #[cfg(test)]
        if fsutil::crash_point(fsutil::CrashPoint::AfterExchange) {
            return Err("injected crash after the exchange".into());
        }
        self.saved_over(&rel, &written, receipt.metadata(), Some(existing));
        let displaced = fs::read(&aside).map_err(|err| format!("{err}; the note's previous bytes are kept at {}", aside.display()))?;
        if editor_form(&displaced).as_deref() == Some(base.as_str()) {
            let _ = fs::remove_file(&aside);
            return Ok(BasedWrite::Saved);
        }
        // Another writer replaced the base in the instant between the check and the exchange.
        let copy = fsutil::keep_as_copy(&aside, &full)
            .map_err(|err| format!("the note was saved, and the version another writer saved just before is kept at {} ({err})", aside.display()))?;
        Ok(BasedWrite::Kept(self.note_copy(&copy)))
    }

    fn saved_over(&mut self, rel: &str, written: &str, md: &fs::Metadata, previous: Option<String>) {
        self.index.upsert_note(&self.root, rel, written, Stamp::of(md));
        self.record_own(rel, md);
        self.recovery_previous = Some((rel.to_string(), previous));
    }

    /// A conflicted copy the backend made: indexed now, so it is listed straight away.
    fn note_copy(&mut self, copy: &Path) -> String {
        let rel = self.rel_for(copy);
        self.index.refresh_path(&self.root, &rel);
        rel
    }

    /// `path` relative to the vault (as it is, if it is not in the vault).
    fn rel_for(&self, path: &Path) -> String {
        fsutil::rel_of(&self.root, path).unwrap_or_else(|| path.display().to_string())
    }

    /// The note is missing: create it, but only while it is still missing. A file another writer
    /// put there meanwhile stays, and its text is returned for the editor to merge.
    fn create_for_save(&mut self, rel: &str, full: &Path, content: &str) -> Result<BasedWrite, String> {
        let written = self.observe_format(rel, None).apply(content);
        match fsutil::publish_noreplace(full, written.as_bytes()) {
            Ok(receipt) => {
                self.saved_over(rel, &written, receipt.metadata(), None);
                Ok(BasedWrite::Saved)
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17)) => self.found_instead(full),
            Err(err) => Err(err.to_string()),
        }
    }

    /// Another writer's note is at the path: its text, for the editor to merge.
    fn found_instead(&self, full: &Path) -> Result<BasedWrite, String> {
        match read_for_save(full)? {
            Some(text) => Ok(BasedWrite::Changed(crate::history::normalize_editor(&text))),
            None => Err("the note was created and removed again while saving".into()),
        }
    }

    /// For a file system without `RENAME_EXCHANGE`. The note is moved aside, which takes exactly
    /// the file that was there, and that file is checked:
    /// - The base: the new bytes are published only while the path is free. A file created there
    ///   meanwhile stays and its text is returned; the base set aside is what the editor holds.
    /// - Anything else: moved back while the path is free, else kept as a conflicted copy.
    ///
    /// The path is empty between the two steps. If Grove stops there, the aside name keeps the
    /// note and the next vault open puts it back ([`fsutil::recover_asides`]).
    ///
    /// The new bytes are staged first, and the folder shown to publish without replacing
    /// ([`fsutil::stage_noreplace`]). Where it cannot, the save is refused with the note untouched
    /// (S1208 RA review r4), rather than moving the note away with no safe way back.
    fn replace_moving_aside(&mut self, rel: &str, full: &Path, base: &str, existing: &str, content: &str) -> Result<BasedWrite, String> {
        let written = self.observe_format(rel, Some(existing)).apply(content);
        let staged = fsutil::stage_noreplace(full, written.as_bytes()).map_err(|err| err.to_string())?;
        #[cfg(test)]
        fsutil::fire_step("before-aside", full);
        let held = match fsutil::take_aside(full) {
            Ok(held) => held,
            // Removed meanwhile: create it, only while it is still missing.
            Err((err, None)) if err.kind() == std::io::ErrorKind::NotFound => {
                return match fsutil::publish_staged(staged, full) {
                    Ok(receipt) => {
                        self.saved_over(rel, &written, receipt.metadata(), None);
                        Ok(BasedWrite::Saved)
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17)) => self.found_instead(full),
                    Err(err) => Err(err.to_string()),
                };
            }
            Err((err, None)) => {
                fsutil::discard(staged);
                return Err(err.to_string());
            }
            // Linux only: moved, but not held. Windows holds the note before it moves it.
            Err((err, Some(unheld))) => {
                fsutil::discard(staged);
                return Err(back_from_aside(unheld, full, &in_use(&err)));
            }
        };
        let aside = held.path().to_path_buf();
        #[cfg(test)]
        if fsutil::crash_point(fsutil::CrashPoint::AfterAside) {
            fsutil::discard(staged);
            return Err("injected crash after moving the note aside".into());
        }
        let kept_at = |err: &dyn std::fmt::Display| format!("{err}; the note is kept at {}", aside.display());
        // Held from here until it is removed or moved back: on Windows no other program can write
        // to it meanwhile (S1208 SF review r2), and each step below goes through the hold (review
        // r6). Linux: the path, as before.
        #[cfg(test)]
        fsutil::fire_step("aside-held", &aside);
        let moved = match held.read() {
            Ok(moved) => moved,
            Err(err) => {
                fsutil::discard(staged);
                // Windows: the note's path is empty; put the note back (S1208 SF review r2).
                if cfg!(windows) {
                    return Err(back_from_aside(held, full, &err));
                }
                drop(held);
                return Err(kept_at(&err));
            }
        };
        let taken = |err: &std::io::Error| err.kind() == std::io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17));
        if editor_form(&moved).as_deref() == Some(base) {
            #[cfg(test)]
            fsutil::fire_step("before-publish", full);
            return match fsutil::publish_staged(staged, full) {
                // Windows: the version set aside matched the base only once normalized; when its
                // bytes are not the bytes read before the save (another program changed only its
                // line endings or byte order mark meanwhile), that version is kept as a conflicted
                // copy (S1208 SF review r6). The save is done either way: if no copy can be made,
                // the version stays at its aside name for the next open's recovery.
                // When no copy can be made (every copy name of the minute taken), the editor is told
                // the hidden aside that keeps that version (S1208 SF review r7).
                Ok(receipt) if cfg!(windows) && moved.as_slice() != existing.as_bytes() => {
                    self.saved_over(rel, &written, receipt.metadata(), Some(existing.to_string()));
                    // The copy is listed by `take_kept`, which every change's caller drains (S1208 SF
                    // review r8: once); an aside that stays is not a note, and is told apart.
                    match held.keep(full) {
                        Ok(copy) => Ok(BasedWrite::Kept(self.rel_for(&copy))),
                        Err(_) => Ok(BasedWrite::KeptHidden(self.rel_for(&aside))),
                    }
                }
                Ok(receipt) => {
                    fsutil::retire(held);
                    self.saved_over(rel, &written, receipt.metadata(), Some(existing.to_string()));
                    Ok(BasedWrite::Saved)
                }
                Err(err) if taken(&err) => {
                    // Windows: the version set aside matched the editor's base only once
                    // normalized, and was never compared with the file that took the path: it is
                    // kept beside it as a conflicted copy (S1208 SF review r5). Linux removes it,
                    // as before.
                    if cfg!(windows) {
                        held.keep(full).map_err(|err| kept_at(&err))?;
                    } else {
                        fsutil::retire(held);
                    }
                    self.found_instead(full)
                }
                Err(err) => {
                    // Windows: say where the note is if it cannot go back (S1208 SF review r2).
                    if cfg!(windows) {
                        return Err(back_from_aside(held, full, &err));
                    }
                    drop(held);
                    // Put the note back; if even that fails, the aside keeps it for the next open.
                    let _ = fsutil::move_noreplace(&aside, full);
                    Err(err.to_string())
                }
            };
        }
        fsutil::discard(staged);
        match held.move_noreplace(full) {
            Ok(()) => editor_form(&moved).map(BasedWrite::Changed).ok_or_else(|| "the note on disk is not UTF-8".to_string()),
            Err((err, Ok(held))) if taken(&err) => {
                held.keep(full).map_err(|err| kept_at(&err))?;
                self.found_instead(full)
            }
            Err((err, _)) => Err(kept_at(&err)),
        }
    }

    fn replace_note(&mut self, rel: &str, full: &Path, content: &str) -> Result<NoteWrite, String> {
        let opened = match open_note_for_save(full) {
            Ok(file) => Some(file),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
            Err(err) => return Err(err.to_string()),
        };
        let existing = match opened {
            Some(mut file) => {
                let mut bytes = Vec::new();
                file.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
                Some(String::from_utf8(bytes).map_err(|_| "Note is not UTF-8".to_string())?)
            }
            None => None,
        };
        let written = self.observe_format(rel, existing.as_deref()).apply(content);
        // Windows: the note at the path is moved aside and held, the new text goes in only while
        // the path is free, and the version it displaced is removed only when it is exactly what
        // was read above; any other is kept beside the note as a conflicted copy, and a file that
        // took the path meanwhile stays (a conflict). Linux renames over the note, as before, and
        // a version written there after the read above is replaced unseen (S1208 SF review r5).
        // Once the new text is in, the save is reported as done; where the version it displaced is
        // kept (a conflicted copy, or its hidden aside) goes to the caller ([`Self::take_kept`];
        // S1208 SF review r6, r7).
        #[cfg(windows)]
        let receipt = match fsutil::replace_keeping(full, existing.as_deref().map(str::as_bytes), written.as_bytes()) {
            Ok(fsutil::Replaced::Written(receipt, _)) => receipt,
            Ok(fsutil::Replaced::Taken(_)) => {
                self.index.refresh_path(&self.root, rel);
                return Ok(NoteWrite::Conflict { preserved: None, version: None });
            }
            Err(err) => {
                self.index.refresh_path(&self.root, rel);
                return Err(err.to_string());
            }
        };
        #[cfg(not(windows))]
        let receipt = atomic_write(full, written.as_bytes()).map_err(|e| e.to_string())?;
        let md = receipt.metadata();
        self.index.upsert_note(&self.root, rel, &written, Stamp::of(md));
        self.record_own(rel, md);
        self.recovery_previous = Some((rel.to_string(), existing));
        Ok(NoteWrite::Saved)
    }

    /// The open vault is the one `asked` names. Empty and any other path are refused.
    pub fn serves(&self, asked: &str) -> bool {
        !asked.is_empty() && asked == crate::model::VaultInfo::from_path(&self.root).path
    }

    /// File identity for a restore save, or `None` when the note is not on disk.
    pub fn note_version(&self, path: &str) -> Result<Option<DiskVersion>, String> {
        Ok(self.note_disk(path)?.map(|disk| disk.version))
    }

    /// Text and identity from one descriptor, or `None` when the note is not on disk.
    pub fn note_disk(&self, path: &str) -> Result<Option<NoteDisk>, String> {
        let (_rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        match open_regular(&full) {
            Ok(mut file) => {
                let meta = file.metadata().map_err(|e| e.to_string())?;
                let version = disk_version(&file, &meta)?;
                let text = preserve_body(&mut file, meta.len())?;
                Ok(Some(NoteDisk { version, text }))
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(err) => Err(err.to_string()),
        }
    }

    /// Where this thread's changes kept versions since the last call (S1208 SF review r6, r7, r8),
    /// vault-relative: the conflicted copies (a save with no base, a based save, a restore, a
    /// property edit retry), each listed in the index here, once, for the bridge to announce; the
    /// hidden asides a version stays at when no copy could be made; and the hidden asides of
    /// versions that needed no keeping but could not be removed. The next vault open's recovery
    /// judges the asides again. Windows only ([`fsutil::take_kept`]); elsewhere empty, as before.
    pub fn take_kept(&mut self) -> Vec<KeptAt> {
        let mut out = Vec::new();
        for kept in fsutil::take_kept() {
            match kept {
                // Windows: announced only while the copy is still the file kept there (S1208 SF
                // review r9); one moved or replaced since is reindexed, and the watcher reports it.
                fsutil::Kept::Copy(copy) => {
                    // Reindexed first, then checked, so the check is the last word before the
                    // reply (S1208 SF review r10).
                    let rel = self.note_copy(&copy);
                    #[cfg(windows)]
                    let there = fsutil::kept_still_at(&copy);
                    #[cfg(not(windows))]
                    let there = true;
                    if there {
                        out.push(KeptAt::Copy(rel));
                    }
                }
                fsutil::Kept::Aside(aside) => out.push(KeptAt::Aside(self.rel_for(&aside))),
                fsutil::Kept::Left(aside) => out.push(KeptAt::Left(self.rel_for(&aside))),
            }
        }
        out
    }

    /// The path and previous on-disk text from the last successful `write_note`.
    /// `None` in the pair means the file was created. Clears the slot.
    pub fn take_recovery_previous(&mut self) -> Option<(String, Option<String>)> {
        self.recovery_previous.take()
    }

    /// The note text, or a too-large/missing marker, without reading past `max_bytes`.
    pub fn read_note_preview(&self, path: &str, max_bytes: u64) -> Result<NotePreview, String> {
        let max_bytes = max_bytes.min(200_000);
        let (_rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        let file = match open_regular(&full) {
            Ok(file) => file,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                return Ok(NotePreview { text: String::new(), too_big: false, missing: true });
            }
            Err(err) => return Err(err.to_string()),
        };
        let meta = file.metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() {
            return Err(format!("no such file: {path}"));
        }
        if meta.len() > max_bytes {
            return Ok(NotePreview { text: String::new(), too_big: true, missing: false });
        }
        let mut bytes = Vec::new();
        file.take(max_bytes.saturating_add(1))
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > max_bytes {
            return Ok(NotePreview { text: String::new(), too_big: true, missing: false });
        }
        let text = String::from_utf8_lossy(&bytes);
        let text = text.strip_prefix('\u{feff}').unwrap_or(&text).to_string();
        Ok(NotePreview { text, too_big: false, missing: false })
    }

    fn observe_format(&self, rel: &str, existing: Option<&str>) -> NoteFormat {
        let mut formats = self.formats.lock().unwrap_or_else(|e| e.into_inner());
        let prev = formats.get(rel).copied().unwrap_or_default();
        let fmt = existing.map_or_else(NoteFormat::default, |s| NoteFormat {
            bom: if s.is_empty() { prev.bom } else { s.starts_with('\u{feff}') },
            crlf: if s.contains("\r\n") { true } else if s.contains('\n') { false } else { prev.crlf },
        });
        if fmt.bom || fmt.crlf {
            formats.insert(rel.to_string(), fmt);
        } else {
            formats.remove(rel);
        }
        fmt
    }

    fn relocate_formats(&self, from: &str, to: &str) {
        let mut formats = self.formats.lock().unwrap_or_else(|e| e.into_inner());
        // The destination was not on disk, so any cache there is stale. Drop it
        // even when the source has no format. A watcher echo is not this path.
        evict_format_tree(&mut formats, to);
        relocate_format_map(&mut formats, from, to, &mut HashSet::new(), &mut HashSet::new());
    }

    fn remove_formats(&self, rel: &str) {
        let mut formats = self.formats.lock().unwrap_or_else(|e| e.into_inner());
        evict_format_tree(&mut formats, rel);
    }

    /// A new attachment's bytes. The same path checks as `write_note` (inside the vault, no `..`,
    /// no symlink out, nothing in a hidden folder). Fails if anything is already at `path` or the
    /// bytes are over [`IMAGE_MAX_BYTES`]. Any extension is allowed, including none; empty is fine.
    /// Parents are created. The watcher echo is suppressed, as for `write_note`.
    pub fn write_file_bytes(&mut self, path: &str, bytes: &[u8]) -> Result<FileEntry, String> {
        self.put_file_bytes(path, bytes, false).map(|(entry, _)| entry)
    }

    /// `write_file_bytes` that may also replace a file already at `path` (a drawing exported
    /// again, after the page asked). A folder there is still refused. Also says whether a
    /// file was replaced.
    pub fn replace_file_bytes(
        &mut self,
        path: &str,
        bytes: &[u8],
    ) -> Result<(FileEntry, bool), String> {
        self.put_file_bytes(path, bytes, true)
    }

    fn put_file_bytes(
        &mut self,
        path: &str,
        bytes: &[u8],
        replace: bool,
    ) -> Result<(FileEntry, bool), String> {
        if bytes.len() as u64 > IMAGE_MAX_BYTES {
            return Err(format!("too large to save: {path}"));
        }
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        // Windows: the folders the note is in are held for the change, missing ones made first (S1208 SF review r4).
        let _anchor = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &full), cfg!(windows))?;
        // Windows: the entry itself, relative to its held folder (S1208 SF review r7); Linux by
        // path, as before.
        let existed = fsutil::exists_here(&full);
        if existed && !replace {
            return Err(format!("already exists: {rel}"));
        }
        if fsutil::is_dir_here(&full) {
            return Err(format!("not a file: {rel}"));
        }
        // Windows: a file is put in only while its path is free, so one that arrives after the check
        // stays (S1208 SF review r4), also when a replacement found nothing to replace (review r8).
        // A replacement holds the file there (that hold, not the check above, decides whether one
        // is), sets it aside through the hold, and removes it only once the new file is in; when the
        // new file cannot go in, the old one goes back or is kept as a copy ([`fsutil::replace_file`];
        // S1208 SF review r9). One another program has open without sharing deletion makes it fail.
        // Linux replaces whatever is at the path, as before.
        #[cfg(windows)]
        let (receipt, existed) = if replace {
            match fsutil::replace_file(&full, bytes) {
                Ok((receipt, replaced)) => (Ok(receipt), replaced),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => return Err(format!("already exists: {rel} ({err})")),
                Err(err) => (Err(err), existed),
            }
        } else {
            match fsutil::publish_noreplace(&full, bytes) {
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => return Err(format!("already exists: {rel}")),
                other => (other, existed),
            }
        };
        #[cfg(not(windows))]
        let receipt = atomic_write(&full, bytes);
        let receipt = receipt.map_err(|e| e.to_string())?;
        self.index.refresh_path(&self.root, &rel);
        self.record_own(&rel, receipt.metadata());
        Ok((self.entry_for(&rel), existed))
    }

    pub fn create_note(&mut self, path: &str, content: &str) -> Result<FileEntry, String> {
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        // Windows: the folders the note is in are held for the change, missing ones made first (S1208 SF review r4).
        let _anchor = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &full), cfg!(windows))?;
        if fsutil::exists_here(&full) {
            return Err(format!("already exists: {rel}"));
        }
        let receipt = match fsutil::publish_noreplace(&full, content.as_bytes()) {
            Ok(receipt) => receipt,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists || (cfg!(unix) && err.raw_os_error() == Some(17)) => {
                return Err(format!("already exists: {rel}"));
            }
            Err(err) => return Err(err.to_string()),
        };
        self.remove_formats(&rel);
        self.observe_format(&rel, Some(content));
        let md = receipt.metadata();
        self.index.upsert_note(&self.root, &rel, content, Stamp::of(md));
        self.record_own(&rel, md);
        Ok(self.entry_for(&rel))
    }

    /// Create an empty folder (the file explorer's "New folder"). Missing parents are created and
    /// indexed too. Fails if anything is already there.
    pub fn create_folder(&mut self, path: &str) -> Result<FileEntry, String> {
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        if fsutil::exists_here(&full) {
            return Err(format!("already exists: {rel}"));
        }
        // Windows: the folders above made relative to each other, none through a link or junction
        // (S1208 SF review r4), and the new folder itself only while its name is free, so one
        // another program made first is "already exists" (review r5). Elsewhere `create_dir_all`,
        // as before.
        // Windows: the folders stay held until the new one is indexed (S1208 SF review r6).
        let _anchor = if cfg!(windows) {
            let anchor = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &full), true)?;
            fsutil::create_dir_new(&full).map_err(|err| match err.kind() {
                std::io::ErrorKind::AlreadyExists => format!("already exists: {rel}"),
                _ => err.to_string(),
            })?;
            anchor
        } else {
            fsutil::anchor(&self.root, &full, true)?
        };
        self.index.refresh_path(&self.root, &rel);
        self.remember_id(&rel);
        Ok(self.entry_for(&rel))
    }

    pub fn rename_path(&mut self, from: &str, to: &str) -> Result<(), String> {
        let (from_rel, from_full) = fsutil::resolve_in_vault(&self.root, from)?;
        let (to_rel, to_full) = fsutil::resolve_in_vault(&self.root, to)?;
        // Windows: the folders both names are in are held for the move (S1208 SF review r4).
        let _from = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &from_full), false)?;
        // Windows: the entry is opened once, here, and held until it is moved through this handle,
        // so the entry moved is the one checked (S1208 SF review r8). Linux by path, as before.
        #[cfg(windows)]
        let source = crate::win::take_entry(&from_full).map_err(|err| match err.kind() {
            std::io::ErrorKind::NotFound => format!("no such file: {from}"),
            _ => err.to_string(),
        })?;
        #[cfg(all(windows, test))]
        fsutil::fire_step("entry-taken", &from_full);
        #[cfg(not(windows))]
        if !fsutil::exists_here(&from_full) {
            return Err(format!("no such file: {from}"));
        }
        if to_rel == from_rel {
            return Ok(());
        }
        if to_rel.starts_with(&format!("{from_rel}/")) {
            return Err("can't move a folder into itself".into());
        }
        // Windows names ignore case: `Note.md` to `note.md` is the same file under a new name.
        // Only lets the rename past the check below; the rename itself never replaces on Windows.
        // The folder moved to is held first, and both names are opened relative to their held
        // folders, never by path (S1208 SF review r7).
        #[cfg(windows)]
        let _to = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &to_full), true)?;
        #[cfg(windows)]
        let case_only = to_rel.to_lowercase() == from_rel.to_lowercase() && crate::win::is_entry(&source, &to_full);
        #[cfg(not(windows))]
        let case_only = false;
        if fsutil::exists_here(&to_full) && !case_only {
            return Err(format!("already exists: {to_rel}"));
        }
        #[cfg(not(windows))]
        let _to = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &to_full), true)?;
        // Windows: only while the new name is free, so a file that arrives after the check stays
        // (S1208 SF review r4). A change of case only goes the same way (review r5): the file
        // system lets an entry take its own name in another case without replacing, and a
        // distinct file at that name (a case-sensitive folder) makes it fail.
        #[cfg(windows)]
        crate::win::rename_open(&source, &to_full, false).map_err(|err| match err.kind() {
            std::io::ErrorKind::AlreadyExists => format!("already exists: {to_rel}"),
            _ => err.to_string(),
        })?;
        #[cfg(not(windows))]
        fs::rename(&from_full, &to_full).map_err(|e| e.to_string())?;
        self.relocate_formats(&from_rel, &to_rel);
        // One map rebuild for the move and the reload of the destination.
        {
            let root = &self.root;
            let mut batch = self.index.map_batch();
            batch.relocate(&from_rel, &to_rel);
            batch.refresh_path(root, &to_rel);
        }
        self.relocate_ids(&from_rel, &to_rel);
        self.relocate_own(&from_rel, &to_rel);
        self.remember_id(&to_rel);
        Ok(())
    }

    /// Move a file or folder into `.trash/` inside the vault, or, when `permanent` is set (the
    /// "Deleted files: Permanently delete" setting), remove it for good.
    pub fn delete_path(&mut self, path: &str, permanent: bool) -> Result<(), String> {
        let (rel, full) = fsutil::resolve_in_vault(&self.root, path)?;
        // Windows: the folders the note is in are held for the change (S1208 SF review r4).
        let _anchor = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &full), false)?;
        // Windows: no separate check first; the entry is opened once, for its removal or its move to
        // the trash, and `NotFound` there is "no such file" (S1208 SF review r7, r8).
        if !cfg!(windows) && !fsutil::exists_here(&full) {
            return Err(format!("no such file: {path}"));
        }
        if permanent && cfg!(windows) {
            // Relative to the held folder, folder by folder, each folder held and removed through
            // the handle it was listed through, each entry checked to be the one listed, a link
            // removed itself (S1208 SF review r5, r6, r7).
            fsutil::remove_tree(&full).map_err(|e| match e.kind() {
                std::io::ErrorKind::NotFound => format!("no such file: {path}"),
                _ => e.to_string(),
            })?;
        } else if permanent {
            // symlink_metadata: a symlink is removed itself, never followed.
            let md = fs::symlink_metadata(&full).map_err(|e| e.to_string())?;
            if md.is_dir() {
                fs::remove_dir_all(&full).map_err(|e| e.to_string())?;
            } else {
                fs::remove_file(&full).map_err(|e| e.to_string())?;
            }
        } else {
            // Windows: the entry is opened once and moved through that handle, so the entry moved
            // is the one asked for, held from here on (S1208 SF review r8); only while the trash
            // name is free (review r4).
            #[cfg(windows)]
            let source = crate::win::take_entry(&full).map_err(|err| match err.kind() {
                std::io::ErrorKind::NotFound => format!("no such file: {path}"),
                _ => err.to_string(),
            })?;
            #[cfg(all(windows, test))]
            fsutil::fire_step("entry-taken", &full);
            let dest = trash_dest(&self.root, &rel);
            let _trash = fsutil::anchor(&self.root, fsutil::folder_of(&self.root, &dest), true)?;
            #[cfg(windows)]
            crate::win::rename_open(&source, &dest, false).map_err(|e| e.to_string())?;
            #[cfg(not(windows))]
            fs::rename(&full, &dest).map_err(|e| e.to_string())?;
        }
        self.remove_formats(&rel);
        self.forget_id_tree(&rel);
        self.forget_own_tree(&rel);
        self.index.remove_tree(&rel);
        Ok(())
    }

    /// A settings file from the vault's `.grove/` folder (or, as `obsidian/<name>`, from
    /// `.obsidian/`); `None` if there is none yet. See [`config_io::read`].
    pub fn read_config(&self, name: &str) -> Result<Option<String>, String> {
        config_io::read(&self.root, name)
    }

    /// One allowlisted file from Cinder or Obsidian, or `None` if it is missing.
    /// Never writes. The same size cap and symlink rule as [`Self::read_config`].
    pub fn read_foreign_config(&self, source: &str, name: &str) -> Result<Option<String>, String> {
        let full = fsutil::foreign_config_file(&self.root, source, name)?;
        read_settings_text(&full, &format!("{source}/{name}"))
    }

    /// Write a settings file into `.grove/` (created if missing), atomically. The content must
    /// be JSON, so the folder only ever holds readable settings. An `obsidian/<name>` goes into
    /// the vault's existing `.obsidian/` folder, only onto `base` (see [`config_io::write`]).
    pub fn write_config(&self, name: &str, content: &str, base: Option<Option<&str>>) -> Result<(), String> {
        config_io::write(&self.root, name, content, base)
    }

    /// [`Self::write_config`], refused if the `.obsidian` file's version isn't `version`.
    pub fn write_config_at(&self, name: &str, content: &str, base: Option<Option<&str>>, version: Option<u64>) -> Result<(), String> {
        config_io::write_at(&self.root, name, content, base, version)
    }

    /// An `.obsidian` file's text, version and stopped kept copies ([`config_io::versioned`]).
    pub fn read_config_versioned(&self, name: &str) -> Result<config_io::Versioned, String> {
        config_io::versioned(&self.root, name)
    }

    /// The `.obsidian` file still holds `base` at `version`: count that as written ([`config_io::confirm`]).
    pub fn confirm_config(&self, name: &str, base: Option<&str>, version: u64) -> Result<(), String> {
        config_io::confirm(&self.root, name, base, version)
    }

    /// True when `rel` is still the file Grove wrote. A missing file, or any
    /// other mtime, size, or identity, is someone else's change.
    pub fn is_own_write(&self, rel: &str) -> bool {
        let Some(own) = self.own_writes.get(rel) else {
            return false;
        };
        let Ok(md) = fs::symlink_metadata(self.root.join(rel)) else {
            return false;
        };
        if md.file_type().is_symlink() || !md.is_file() {
            return false;
        }
        if fsutil::mtime_ms(&md) != own.mtime_ms || md.len() != own.size {
            return false;
        }
        match (own.id, file_id(&md)) {
            (Some(known), Some(now)) => known == now,
            _ => true,
        }
    }

    /// Turn a create of a file we already know about into a modify (an editor's atomic save).
    /// A create of a directory we already know about stays a create. That folder was
    /// replaced, and a modify would not refresh the files inside it.
    pub fn normalize(&self, changes: Vec<VaultChanged>) -> Vec<VaultChanged> {
        let mut out = Vec::new();
        for change in changes {
            if change.kind != ChangeKind::Create {
                out.push(change);
                continue;
            }
            let (modified, created) = change.paths.into_iter().partition(|path| {
                self.index.contains(path) && !self.index.is_dir(path)
            });
            push_change(&mut out, ChangeKind::Create, created);
            push_change(&mut out, ChangeKind::Modify, modified);
        }
        out
    }

    /// Apply a watcher batch. Name maps rebuild once, after every path is updated.
    pub fn apply(&mut self, changes: &[VaultChanged]) {
        // One departed identity for each indexed rename source that is no
        // longer the file on disk. Captured before `map_batch`. A path that
        // still matches the index is a later file, or the same file back from
        // a round trip, and is not a move. Landing replaces the identity
        // already at the destination instead of leaving it to be spent again.
        let mut at: HashMap<String, u64> = HashMap::new();
        let mut stayed: HashSet<String> = HashSet::new();
        let mut next_id = 1u64;
        for change in changes {
            if change.kind != ChangeKind::Rename || change.paths.len() != 2 {
                continue;
            }
            for path in [&change.paths[0], &change.paths[1]] {
                if stayed.contains(path) || at.contains_key(path) {
                    continue;
                }
                if self.index.contains(path) && indexed_path_remains(&self.root, &self.index, path, self.ids.get(path).copied()) {
                    stayed.insert(path.clone());
                }
            }
            let from = &change.paths[0];
            if !at.contains_key(from) && self.index.contains(from) && !stayed.contains(from) {
                at.insert(from.clone(), next_id);
                next_id += 1;
            }
        }
        // A create at a folder the index already has is a replacement. Its subtree
        // is rebuilt from disk, so children the new folder lacks leave and the
        // ones it keeps get their new stamps.
        let replaced_dirs: Vec<&String> = changes
            .iter()
            .filter(|change| change.kind == ChangeKind::Create)
            .flat_map(|change| &change.paths)
            .filter(|path| self.index.is_dir(path))
            .collect();
        {
            let root = &self.root;
            let mut batch = self.index.map_batch();
            for change in changes {
                match change.kind {
                    ChangeKind::Remove => {
                        for path in &change.paths {
                            batch.remove_tree(path);
                        }
                    }
                    ChangeKind::Rename => {
                        if change.paths.len() == 2 {
                            batch.relocate(&change.paths[0], &change.paths[1]);
                            batch.refresh_path(root, &change.paths[1]);
                        }
                    }
                    ChangeKind::Create | ChangeKind::Modify => {
                        for path in &change.paths {
                            if change.kind == ChangeKind::Create && replaced_dirs.contains(&path) {
                                batch.remove_tree(path);
                            }
                            batch.refresh_path(root, path);
                        }
                    }
                }
            }
        }
        self.track_ids(changes);
        for path in &replaced_dirs {
            self.forget_id_tree(path);
            self.remember_id(path);
        }
        self.track_own(changes, at.clone(), &stayed);
        // The batch above relocates every rename, including an echo of a move
        // the app already applied. Put a source that is still on disk back.
        // A different file at that path is an outside replacement, not a move.
        let replaced = self.restore_echo_sources(&stayed, changes);
        let mut formats = self.formats.lock().unwrap_or_else(|e| e.into_inner());
        if formats.is_empty() {
            return;
        }
        let mut evict = HashSet::new();
        // Notes whose format this batch just moved. A create of their new parent
        // folder is also in `evict` and must not drop that relocated identity.
        let mut kept = HashSet::new();
        for change in changes {
            match change.kind {
                ChangeKind::Remove | ChangeKind::Create => {
                    evict.extend(change.paths.iter().map(String::as_str));
                }
                ChangeKind::Rename if change.paths.len() == 2 => {
                    let from = &change.paths[0];
                    let to = &change.paths[1];
                    if from == to {
                        continue;
                    }
                    // No departed identity: the app already moved this path, or
                    // this hop was already consumed. Leave both caches where
                    // they are. Relocating here would copy a reused source's
                    // format onto the destination.
                    let Some(id) = at.remove(from) else {
                        continue;
                    };
                    // The indexed file is still at `to`, so this move did not
                    // replace it (a round trip that ended back on that path).
                    if stayed.contains(to) {
                        continue;
                    }
                    at.remove(to);
                    evict_format_tree(&mut formats, to);
                    at.insert(to.clone(), id);
                    relocate_format_map(&mut formats, from, to, &mut evict, &mut kept);
                }
                _ => {}
            }
        }
        formats.retain(|k, _| {
            self.index.contains(k) && !self.index.is_dir(k) && (kept.contains(k) || !has_prefix_in(k, &evict))
        });
        // The file now at a replaced source is not the one whose format we cached.
        for path in &replaced {
            evict_format_tree(&mut formats, path);
        }
    }

    /// Start recording index mutations before releasing the state lock to scan.
    /// The token also rejects a scan if the vault was reopened (even at the same root).
    pub fn begin_rescan(&mut self) -> Arc<()> {
        let token = Arc::new(());
        self.rescan = Some(token.clone());
        self.index.begin_rescan();
        token
    }

    /// Reconcile only paths changed by the app during the scan, then diff and swap.
    /// Both replay and swap hold the state lock: a completed write can never be lost.
    #[cfg(test)]
    pub fn finish_rescan(&mut self, token: &Arc<()>, fresh: Result<Index, String>) -> Vec<VaultChanged> {
        self.finish_rescan_retiring(token, fresh).0
    }

    /// `finish_rescan` in one hold, handing back the index it replaced (or the fresh one, when
    /// the scan is stale), for the caller to drop once it has let go of the state lock (review
    /// 5: freeing a large vault's index is not lock work). Review 8: the watcher finishes in
    /// steps instead (`watch::finish_rescan_in_steps`); this makes the same steps at once.
    pub(crate) fn finish_rescan_retiring(&mut self, token: &Arc<()>, fresh: Result<Index, String>) -> (Vec<VaultChanged>, Option<Index>) {
        if !self.rescan_is(token) {
            // A stale scan: its index goes back too, to be freed off the lock (review 6).
            return (Vec::new(), fresh.ok());
        }
        let Ok(mut fresh) = fresh else {
            self.rescan = None;
            self.index.take_rescan_changes();
            return (Vec::new(), None);
        };
        self.rescan_prepare(&mut fresh);
        let mut diff = self.index.rescan_diff(&fresh);
        while !self.index.rescan_diff_step(&fresh, &mut diff, usize::MAX) {}
        self.finish_rescan_stepped(token, fresh, diff)
    }

    /// Whether `token` is still this vault's rescan (not replaced, nor the vault reopened).
    pub(crate) fn rescan_is(&self, token: &Arc<()>) -> bool {
        self.rescan.as_ref().is_some_and(|current| Arc::ptr_eq(current, token))
    }

    /// Ready a rescan's fresh index for replays: with the live index's deferral (review 3), so a
    /// high-fanout key a replay touches is queued (and resolved later, off the lock).
    pub(crate) fn rescan_prepare(&self, fresh: &mut Index) {
        fresh.defer_links_like(&self.index);
    }

    /// Review 8: a catch-up round. The paths the app changed since the rescan began (or since
    /// the last round), for the watcher to replay into the fresh index without the lock; the
    /// index goes on recording. `None` for a stale rescan.
    pub(crate) fn rescan_catch_up(&mut self, token: &Arc<()>) -> Option<BTreeSet<String>> {
        self.rescan_is(token).then(|| self.index.drain_rescan_changes())
    }

    /// The final hold of a rescan whose comparison `diff` was made in steps: replay what the
    /// app changed since the last catch-up (from disk, as it now stands: every write before
    /// this hold completed), compare those paths again, and swap. A write can never be lost:
    /// each one is recorded until this hold, and replayed here if it came after the last round.
    pub(crate) fn finish_rescan_stepped(&mut self, token: &Arc<()>, mut fresh: Index, diff: RescanDiff) -> (Vec<VaultChanged>, Option<Index>) {
        if !self.rescan_is(token) {
            return (Vec::new(), Some(fresh));
        }
        self.rescan = None;
        let paths = self.index.take_rescan_changes();
        fresh.replay(&self.root, &paths);
        // The page keeps patching its link index across the swap: the history continues from
        // the entries the fresh index holds now, and its queued work (from the replay) stays
        // queued, so settling it later logs the rest.
        let (removed, created, modified) = self.index.finish_rescan_diff(&mut fresh, diff, &paths);
        let retired = std::mem::replace(&mut self.index, fresh);
        let created_set: HashSet<&str> = created.iter().map(String::as_str).collect();
        self.formats
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .retain(|k, _| self.index.contains(k) && !self.index.is_dir(k) && !has_prefix_in(k, &created_set));
        let mut out = Vec::new();
        push_change(&mut out, ChangeKind::Remove, removed);
        push_change(&mut out, ChangeKind::Create, created);
        push_change(&mut out, ChangeKind::Modify, modified);
        (out, Some(retired))
    }

    /// Remember a successful atomic write. `md` is the receipt from before
    /// publication. The same identity goes into the rename preflight, so a
    /// later echo does not treat this file as one that has already left.
    pub(crate) fn record_own(&mut self, rel: &str, md: &fs::Metadata) {
        let id = file_id(md);
        if let Some(id) = id {
            self.ids.insert(rel.to_string(), id);
        }
        self.own_writes.insert(
            rel.to_string(),
            OwnWrite {
                mtime_ms: fsutil::mtime_ms(md),
                size: md.len(),
                id,
            },
        );
    }

    fn forget_own_tree(&mut self, rel: &str) {
        let prefix = format!("{rel}/");
        self.own_writes.retain(|k, _| k != rel && !k.starts_with(&prefix));
    }

    fn relocate_own(&mut self, from: &str, to: &str) {
        if from == to || self.own_writes.is_empty() {
            return;
        }
        let prefix = format!("{from}/");
        let keys: Vec<String> = self
            .own_writes
            .keys()
            .filter(|k| *k == from || k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in keys {
            if let Some(own) = self.own_writes.remove(&key) {
                let dest = if key == from { to.to_string() } else { format!("{to}{}", &key[from.len()..]) };
                self.own_writes.insert(dest, own);
            }
        }
    }

    /// The index batch already ran. Move an own-write record only for an
    /// identity that left its path. An app-rename echo has no departed id, so
    /// a recreated source keeps the stamp of the bytes now on it. Do not
    /// refresh a record from whatever bytes are at the destination.
    fn track_own(
        &mut self,
        changes: &[VaultChanged],
        mut moved: HashMap<String, u64>,
        stayed: &HashSet<String>,
    ) {
        for change in changes {
            match change.kind {
                ChangeKind::Remove => {
                    for path in &change.paths {
                        self.forget_own_tree(path);
                    }
                }
                ChangeKind::Rename if change.paths.len() == 2 => {
                    let from = &change.paths[0];
                    let to = &change.paths[1];
                    if from == to {
                        continue;
                    }
                    let Some(id) = moved.remove(from) else {
                        continue;
                    };
                    if stayed.contains(to) {
                        continue;
                    }
                    moved.remove(to);
                    moved.insert(to.clone(), id);
                    self.relocate_own(from, to);
                }
                _ => {}
            }
        }
    }

    fn remember_id(&mut self, rel: &str) {
        let Ok(md) = fs::symlink_metadata(self.root.join(rel)) else {
            self.ids.remove(rel);
            return;
        };
        if let Some(id) = file_id(&md) {
            self.ids.insert(rel.to_string(), id);
        }
    }

    fn forget_id_tree(&mut self, rel: &str) {
        let prefix = format!("{rel}/");
        self.ids.retain(|k, _| k != rel && !k.starts_with(&prefix));
    }

    fn relocate_ids(&mut self, from: &str, to: &str) {
        if from == to || self.ids.is_empty() {
            return;
        }
        let prefix = format!("{from}/");
        let keys: Vec<String> = self
            .ids
            .keys()
            .filter(|k| *k == from || k.starts_with(&prefix))
            .cloned()
            .collect();
        for key in keys {
            if let Some(id) = self.ids.remove(&key) {
                let dest = if key == from { to.to_string() } else { format!("{to}{}", &key[from.len()..]) };
                self.ids.insert(dest, id);
            }
        }
    }

    /// The index batch already ran. Point stored ids at the files now on disk.
    fn track_ids(&mut self, changes: &[VaultChanged]) {
        for change in changes {
            match change.kind {
                ChangeKind::Remove => {
                    for path in &change.paths {
                        self.forget_id_tree(path);
                    }
                }
                ChangeKind::Rename if change.paths.len() == 2 => {
                    self.relocate_ids(&change.paths[0], &change.paths[1]);
                    self.remember_id(&change.paths[1]);
                    self.remember_id(&change.paths[0]);
                }
                ChangeKind::Create | ChangeKind::Modify => {
                    for path in &change.paths {
                        self.remember_id(path);
                    }
                }
                _ => {}
            }
        }
    }

    /// `map_batch` already ran and relocated every rename source. Index a source
    /// that is still on disk: the same file after an app echo, or a different
    /// file an outside replace left behind. A path that is gone stayed moved.
    /// The receipt stays the own-write record, so a replacement is not ours.
    /// `track_ids` has already pointed the identity cache at the file on disk.
    /// Returned paths are replacements whose cached format belonged to the
    /// file that left.
    fn restore_echo_sources(&mut self, stayed: &HashSet<String>, changes: &[VaultChanged]) -> Vec<String> {
        let mut refresh: Vec<&str> = Vec::new();
        let mut replaced: Vec<String> = Vec::new();
        for change in changes {
            if change.kind != ChangeKind::Rename || change.paths.len() != 2 {
                continue;
            }
            let from = change.paths[0].as_str();
            if from == change.paths[1].as_str() || self.index.contains(from) {
                continue;
            }
            if fs::symlink_metadata(self.root.join(from)).is_err() {
                continue;
            }
            if !refresh.contains(&from) {
                refresh.push(from);
            }
            if !stayed.contains(from) {
                replaced.push(from.to_string());
            }
        }
        if refresh.is_empty() {
            return replaced;
        }
        let root = &self.root;
        let mut batch = self.index.map_batch();
        for path in refresh {
            batch.refresh_path(root, path);
        }
        replaced
    }

    fn entry_for(&self, rel: &str) -> FileEntry {
        self.index.entry(rel).unwrap_or_else(|| FileEntry {
            path: rel.to_string(),
            name: rel.to_string(),
            ..FileEntry::default()
        })
    }
}

fn has_prefix_in(path: &str, set: &HashSet<&str>) -> bool {
    !set.is_empty() && (set.contains(path) || path.match_indices('/').any(|(i, _)| set.contains(&path[..i])))
}

/// Whether `rel` still has the node the index recorded. False after a real
/// rename (the path is gone or a different file is there). `known` is the
/// device and inode from the last vault write; a same-size replace can share
/// a stamp. Directories without an id are compared by modified time only.
fn indexed_path_remains(root: &Path, index: &Index, rel: &str, known: Option<(u64, u64)>) -> bool {
    let Some(stamp) = index.stamp(rel) else {
        return false;
    };
    let Ok(md) = fs::symlink_metadata(root.join(rel)) else {
        return false;
    };
    if md.is_dir() != index.is_dir(rel) {
        return false;
    }
    if let (Some(known), Some(now)) = (known, file_id(&md)) {
        return known == now;
    }
    if md.is_dir() {
        return fsutil::mtime_ms(&md) == stamp.mtime_ms;
    }
    Stamp::of(&md) == stamp
}

/// Device and inode, so two files written in one clock tick stay distinct.
fn file_id(md: &fs::Metadata) -> Option<(u64, u64)> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        Some((md.dev(), md.ino()))
    }
    #[cfg(not(unix))]
    {
        let _ = md;
        None
    }
}

fn evict_format_tree(formats: &mut HashMap<String, NoteFormat>, rel: &str) {
    let prefix = format!("{rel}/");
    formats.retain(|k, _| k != rel && !k.starts_with(&prefix));
}

fn relocate_format_map(
    formats: &mut HashMap<String, NoteFormat>,
    from: &str,
    to: &str,
    evict: &mut HashSet<&str>,
    kept: &mut HashSet<String>,
) {
    if from == to || formats.is_empty() {
        return;
    }
    let prefix = format!("{from}/");
    let keys: Vec<String> = formats
        .keys()
        .filter(|k| (*k == from || k.starts_with(&prefix)) && !has_prefix_in(k, evict))
        .cloned()
        .collect();
    for key in keys {
        if let Some(fmt) = formats.remove(&key) {
            let dest = if key == from { to.to_string() } else { format!("{to}{}", &key[from.len()..]) };
            evict.remove(dest.as_str());
            kept.insert(dest.clone());
            formats.insert(dest, fmt);
        }
    }
}

/// Read a settings file the caller has already confined to the vault.
/// Missing is `None`. A directory, or anything over [`fsutil::CONFIG_MAX_BYTES`], is an error.
fn read_settings_text(full: &Path, label: &str) -> Result<Option<String>, String> {
    let md = match fs::metadata(full) {
        Ok(md) => md,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !md.is_file() || md.len() > fsutil::CONFIG_MAX_BYTES as u64 {
        return Err(format!("not a settings file: {label}"));
    }
    fs::read_to_string(full).map(Some).map_err(|e| e.to_string())
}

fn trash_dest(root: &Path, rel: &str) -> PathBuf {
    let dest = root.join(".trash").join(rel);
    if !dest.exists() {
        return dest;
    }
    let name = dest
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    let parent = dest.parent().unwrap_or(root).to_path_buf();
    let stamp = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    for n in 0..1000 {
        let candidate = parent.join(format!("{stamp}-{n} {name}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(format!("{stamp} {name}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::tmp_dir;
    use std::fs;
    use std::time::{Duration, Instant};

    fn listed(vault: &Vault, path: &str) -> FileEntry {
        vault.list_files().into_iter().find(|e| e.path == path).unwrap()
    }

    fn rename_both(root: &Path, from: &str, to: &str, tracker: usize) -> notify::Event {
        notify::Event::new(notify::EventKind::Modify(notify::event::ModifyKind::Name(
            notify::event::RenameMode::Both,
        )))
        .add_path(root.join(from))
        .add_path(root.join(to))
        .set_tracker(tracker)
    }

    #[test]
    fn canvas_is_listed_and_read_without_rewriting_unknown_fields() {
        let dir = tmp_dir("canvas");
        let source = "{\"future\":42,\"nodes\":[],\"edges\":[] }\n";
        fs::write(dir.path.join("Board.canvas"), source).unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        assert!(vault.list_files().iter().any(|f| f.path == "Board.canvas"));
        assert_eq!(vault.read_note("Board.canvas").unwrap(), source);
        assert_eq!(fs::read_to_string(dir.path.join("Board.canvas")).unwrap(), source);
    }

    /// Clears the publish test hooks on drop, so a failing assertion does not leak them.
    // Only the Unix fallback tests use it (S1208 SF review r5).
    #[cfg(unix)]
    struct PublishHooks;
    #[cfg(unix)]
    impl Drop for PublishHooks {
        fn drop(&mut self) {
            fsutil::refuse_noreplace(None);
            fsutil::refuse_hard_link(None);
            fsutil::before_rename(None);
        }
    }

    fn temps_in(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(fsutil::TEMP_MARK))
            .collect()
    }

    /// A filesystem that refuses `renameat2(RENAME_NOREPLACE)` (NFS, FUSE, 9p: EINVAL, ENOSYS,
    /// EOPNOTSUPP) still creates notes, as main did, and never replaces an existing file:
    /// neither one that was there before nor one that appears while the create is under way.
    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn create_falls_back_when_the_filesystem_refuses_noreplace() {
        let _hooks = PublishHooks;
        let dir = tmp_dir("create-fallback");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        for (i, errno) in [22, 38, 95].into_iter().enumerate() {
            fsutil::refuse_noreplace(Some(errno));
            let name = format!("Hard link {i}.md");
            vault.create_note(&name, "made through a hard link\n").unwrap();
            assert_eq!(fs::read_to_string(dir.path.join(&name)).unwrap(), "made through a hard link\n");
            assert_eq!(vault.read_note(&name).unwrap(), "made through a hard link\n");
        }
        // Hard links refused too. Main renamed the temp onto the path after a check, which could
        // replace a file created in between; r3's exclusive create showed the path before its bytes
        // were written. Now the create is refused and nothing appears (S1208 RA review r4).
        fsutil::refuse_noreplace(Some(22));
        fsutil::refuse_hard_link(Some(1));
        let err = vault.create_note("Refused.md", "not made\n").unwrap_err();
        assert!(err.contains("cannot add a file there"), "{err}");
        assert!(!dir.path.join("Refused.md").exists());
        assert!(!vault.list_files().iter().any(|f| f.path == "Refused.md"));
        assert!(temps_in(&dir.path).is_empty(), "temps left: {:?}", temps_in(&dir.path));
    }

    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn create_fallback_never_overwrites_an_existing_file() {
        let _hooks = PublishHooks;
        let dir = tmp_dir("create-fallback-exists");
        fs::write(dir.path.join("Kept.md"), "already here\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        for hard_link in [None, Some(1)] {
            fsutil::refuse_noreplace(Some(22));
            fsutil::refuse_hard_link(hard_link);
            // There before the create started.
            let err = vault.create_note("Kept.md", "replacement\n").unwrap_err();
            assert!(err.starts_with("already exists"), "{err}");
            assert_eq!(fs::read_to_string(dir.path.join("Kept.md")).unwrap(), "already here\n");
            // Appears after the existence check, while the temp is being published.
            let name = format!("Raced {}.md", hard_link.is_some());
            let at = dir.path.join(&name);
            fsutil::before_rename(Some(Box::new(move |_| fs::write(&at, "written meanwhile\n").unwrap())));
            let err = vault.create_note(&name, "replacement\n").unwrap_err();
            // Without hard links the create is refused whatever is there (r4).
            assert!(err.starts_with("already exists") || hard_link.is_some() && err.contains("cannot add a file there"), "{err}");
            assert_eq!(fs::read_to_string(dir.path.join(&name)).unwrap(), "written meanwhile\n");
        }
        assert!(temps_in(&dir.path).is_empty(), "temps left: {:?}", temps_in(&dir.path));
    }

    /// Any other publish error is still the create's error, as before: no fallback, nothing left.
    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn create_reports_other_publish_errors() {
        let _hooks = PublishHooks;
        let dir = tmp_dir("create-fallback-other");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::refuse_noreplace(Some(13));
        assert!(vault.create_note("Denied.md", "nope\n").is_err());
        assert!(!dir.path.join("Denied.md").exists());
        assert!(temps_in(&dir.path).is_empty(), "temps left: {:?}", temps_in(&dir.path));
    }

    /// An ordinary save of a note that is a symlink to another note in the vault saves, as on
    /// main: the old text is read through the link (it is what File recovery keeps), the new
    /// text lands at the link's path, and the file the link pointed at keeps its text.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_note_inside_the_vault_saves() {
        use std::os::unix::fs::symlink;
        let dir = tmp_dir("save-symlink");
        fs::create_dir(dir.path.join("Real")).unwrap();
        fs::write(dir.path.join("Real").join("Target.md"), "old body\n").unwrap();
        symlink(dir.path.join("Real").join("Target.md"), dir.path.join("Link.md")).unwrap();
        let outside = tmp_dir("save-symlink-out");
        fs::write(outside.path.join("Secret.md"), "outside\n").unwrap();
        symlink(outside.path.join("Secret.md"), dir.path.join("Out.md")).unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();

        assert_eq!(vault.read_note("Link.md").unwrap(), "old body\n");
        vault.write_note("Link.md", "new body\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Link.md")).unwrap(), "new body\n");
        assert_eq!(vault.read_note("Link.md").unwrap(), "new body\n");
        // Nothing lost: the link's old target still has its text.
        assert_eq!(fs::read_to_string(dir.path.join("Real").join("Target.md")).unwrap(), "old body\n");
        assert_eq!(vault.take_recovery_previous(), Some(("Link.md".to_string(), Some("old body\n".to_string()))));
        // A second save of the same path is an ordinary regular-file save.
        vault.write_note("Link.md", "newer body\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Link.md")).unwrap(), "newer body\n");

        // A link out of the vault is still refused, and the outside file is untouched.
        assert!(vault.write_note("Out.md", "overwrite\n").is_err());
        assert_eq!(fs::read_to_string(outside.path.join("Secret.md")).unwrap(), "outside\n");
    }

    #[test]
    fn crlf_and_lf_notes_keep_their_line_endings_on_save() {
        let dir = tmp_dir("eol-crlf");
        fs::write(dir.path.join("Crlf.md"), "first\r\nsecond\r\n").unwrap();
        fs::write(dir.path.join("Lf.md"), "first\nsecond\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("Crlf.md", "first\nrevised\n").unwrap();
        vault.write_note("Lf.md", "first\nrevised\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Crlf.md")).unwrap(), "first\r\nrevised\r\n");
        assert_eq!(fs::read_to_string(dir.path.join("Lf.md")).unwrap(), "first\nrevised\n");
    }

    #[test]
    fn utf8_bom_is_preserved_and_bomless_notes_do_not_gain_one() {
        let dir = tmp_dir("eol-bom");
        fs::write(dir.path.join("Bom.md"), "\u{feff}first\nsecond\n").unwrap();
        fs::write(dir.path.join("Plain.md"), "first\nsecond\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let text = vault.read_note("Bom.md").unwrap();
        assert_eq!(text, "first\nsecond\n");
        vault.write_note("Bom.md", &text.replace("second", "revised")).unwrap();
        vault.write_note("Plain.md", "first\nrevised\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Bom.md")).unwrap(), "\u{feff}first\nrevised\n");
        assert_eq!(fs::read_to_string(dir.path.join("Plain.md")).unwrap(), "first\nrevised\n");
    }

    #[test]
    fn bom_and_crlf_round_trip_while_new_notes_stay_lf_without_bom() {
        let dir = tmp_dir("eol-both");
        fs::write(dir.path.join("Win.md"), "\u{feff}---\r\nstatus: todo\r\n---\r\nbody\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let editor_doc = vault.read_note("Win.md").unwrap().replace("\r\n", "\n");
        vault.write_note("Win.md", &editor_doc.replace("todo", "done")).unwrap();
        assert_eq!(
            fs::read_to_string(dir.path.join("Win.md")).unwrap(),
            "\u{feff}---\r\nstatus: done\r\n---\r\nbody\r\n"
        );
        vault.write_note("New.md", "fresh\nnote\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("New.md")).unwrap(), "fresh\nnote\n");
        vault.create_note("Created.md", "").unwrap();
        vault.write_note("Created.md", "fresh\nnote\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Created.md")).unwrap(), "fresh\nnote\n");
    }

    #[test]
    fn write_note_does_not_overwrite_non_utf8_bytes_with_replacement_chars() {
        let dir = tmp_dir("eol-utf8");
        fs::write(dir.path.join("Latin1.md"), b"caf\xe9\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let lossy = vault.read_note("Latin1.md").unwrap();
        assert_eq!(lossy, "caf\u{fffd}\r\n");
        assert!(vault.write_note("Latin1.md", &lossy.replace("\r\n", "\n")).is_err());
        assert_eq!(fs::read(dir.path.join("Latin1.md")).unwrap(), b"caf\xe9\r\n");
    }

    #[test]
    fn an_editor_save_replaces_only_the_text_it_last_saw() {
        // S1208 RA: another editor's save that reached disk before the watcher told Grove.
        let dir = tmp_dir("based");
        fs::write(dir.path.join("A.md"), "\u{feff}seen\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        // The same text in editor form: written, keeping the file's BOM and CRLF.
        assert_eq!(based(&mut vault, "A.md", "mine\n", "seen\n"), Ok(BasedWrite::Saved));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "\u{feff}mine\r\n");
        // Another writer replaced it: nothing is written, and its text comes back in editor form.
        fs::write(dir.path.join("A.md"), "theirs\r\n").unwrap();
        assert_eq!(based(&mut vault, "A.md", "mine again\n", "mine\n"), Ok(BasedWrite::Changed("theirs\n".into())));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "theirs\r\n");
        // Once the editor has merged that text, it is the base and the save goes through.
        assert_eq!(based(&mut vault, "A.md", "theirs\nmine again\n", "theirs\n"), Ok(BasedWrite::Saved));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "theirs\r\nmine again\r\n");
        // A note deleted outside is created again, as an ordinary save does.
        assert_eq!(based(&mut vault, "Gone.md", "fresh", "old"), Ok(BasedWrite::Saved));
        assert_eq!(fs::read_to_string(dir.path.join("Gone.md")).unwrap(), "fresh");
        assert!(temps_in(&dir.path).is_empty(), "{:?}", temps_in(&dir.path));
        assert!(asides_in(&dir.path).is_empty(), "{:?}", asides_in(&dir.path));
    }

    fn based(vault: &mut Vault, path: &str, content: &str, base: &str) -> Result<BasedWrite, String> {
        vault.write_note_based(path, content, base)
    }

    /// Put `bytes` at `path` the way a sync client does: a new file renamed over it.
    fn replace_outside(path: &Path, bytes: impl AsRef<[u8]>) {
        let tmp = path.with_file_name(format!("outside-writer.{}.part", std::process::id()));
        fs::write(&tmp, bytes).unwrap();
        fs::rename(&tmp, path).unwrap();
    }

    fn asides_in(dir: &Path) -> Vec<String> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains("grove-aside"))
            .collect()
    }

    /// The vault's files a user sees (no hidden, temp or aside names), with their bytes.
    fn visible(dir: &Path) -> Vec<(String, Vec<u8>)> {
        let mut out: Vec<(String, Vec<u8>)> = fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
            .map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read(e.path()).unwrap()))
            .filter(|(name, _)| !name.starts_with('.'))
            .collect();
        out.sort();
        out
    }

    fn copies(dir: &Path) -> Vec<(String, Vec<u8>)> {
        visible(dir).into_iter().filter(|(name, _)| name.contains("(conflicted copy")).collect()
    }

    /// Grove stops and is started again: every temp and aside it left belongs to a process that
    /// is gone, and the vault is opened afresh (sweep, then recovery).
    fn restart(dir: &Path) -> Vault {
        for entry in fs::read_dir(dir).unwrap().filter_map(|e| e.ok()) {
            let name = entry.file_name().to_string_lossy().into_owned();
            for mark in [fsutil::TEMP_MARK, fsutil::ASIDE_MARK] {
                let Some(stem) = name.strip_suffix(mark) else { continue };
                let (rest, nanos) = stem.rsplit_once('.').unwrap();
                let (rest, _pid) = rest.rsplit_once('.').unwrap();
                fs::rename(entry.path(), dir.join(format!("{rest}.4000000000.{nanos}{mark}"))).unwrap();
            }
        }
        Vault::open(dir.to_path_buf()).unwrap()
    }

    struct SaveHooks;
    impl Drop for SaveHooks {
        fn drop(&mut self) {
            fsutil::refuse_noreplace(None);
            fsutil::refuse_hard_link(None);
            fsutil::refuse_exchange(None);
            fsutil::before_rename(None);
            fsutil::after_publish(None);
            fsutil::on_step("rollback", None);
            fsutil::on_step("last-resort", None);
            fsutil::on_step("part-written", None);
            fsutil::on_step("aside-read", None);
            fsutil::on_step("linked", None);
            fsutil::on_step("before-aside", None);
            fsutil::on_step("aside-held", None);
            fsutil::fail_step("publish-staged", None);
            fsutil::fail_step("aside-back", None);
            fsutil::fail_step("aside-read", None);
            fsutil::fail_step("aside-hold", None);
            fsutil::on_step("before-anchor", None);
            fsutil::on_step("original-read", None);
            fsutil::on_step("anchored", None);
            fsutil::on_step("restore-retire", None);
            fsutil::on_step("stage-create", None);
            fsutil::on_step("attachment-retire", None);
            fsutil::on_step("listed", None);
            fsutil::on_step("pinned", None);
            fsutil::on_step("pinned-listed", None);
            fsutil::on_step("entry-taken", None);
            fsutil::on_step("history-merged", None);
            fsutil::on_step("pending-held", None);
            fsutil::on_step("history-safeguard", None);
            fsutil::on_step("history-staged", None);
            fsutil::fail_step("keep-copy", None);
            fsutil::on_step("before-publish", None);
            fsutil::fail_claim_lookup(None);
            fsutil::crash_at(None);
        }
    }

    #[test]
    fn an_editor_save_keeps_a_replace_that_lands_after_its_check_as_a_copy() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-race");
        fs::write(dir.path.join("A.md"), "seen").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        // The other writer lands after the text was compared and before the exchange.
        crate::fsutil::before_rename(Some(Box::new(|path| replace_outside(path, "unseen"))));
        let out = based(&mut vault, "A.md", "mine", "seen").unwrap();
        // Saved, and the other version is a conflicted copy next to the note, as it was.
        let BasedWrite::Kept(copy) = out else { panic!("{out:?}") };
        assert!(copy.starts_with("A (conflicted copy ") && copy.ends_with(").md"), "{copy}");
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine");
        assert_eq!(fs::read_to_string(dir.path.join(&copy)).unwrap(), "unseen");
        assert!(vault.list_files().iter().any(|f| f.path == copy));
        assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty());
    }

    #[test]
    fn an_editor_save_keeps_every_version_it_displaces_while_more_saves_race_it() {
        // S1208 RA review r3: disk A, editor G. B lands after the check; C replaces G after the
        // exchange; D lands while r2's rollback was swapping back. That rollback kept only the
        // last displaced version and dropped B. Now nothing is swapped back: B, the only version
        // Grove takes off the path, is kept as a copy, byte for byte, and survives a restart.
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-bcd");
        let note = dir.path.join("A.md");
        fs::write(&note, "A").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        crate::fsutil::before_rename(Some(Box::new(|path| replace_outside(path, "B"))));
        crate::fsutil::after_publish(Some(Box::new(|path| replace_outside(path, "C"))));
        crate::fsutil::on_step("rollback", Some(Box::new(|path| replace_outside(path, "D"))));
        let out = based(&mut vault, "A.md", "G", "A");
        crate::fsutil::on_step("rollback", None);
        assert!(matches!(out, Ok(BasedWrite::Kept(_))), "{out:?}");
        assert_eq!(fs::read_to_string(&note).unwrap(), "C");
        assert_eq!(copies(&dir.path).iter().map(|(_, b)| b.clone()).collect::<Vec<_>>(), vec![b"B".to_vec()]);
        drop(vault);
        restart(&dir.path);
        assert_eq!(copies(&dir.path).len(), 1);
        assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty());
    }

    #[test]
    fn a_displaced_version_is_kept_byte_for_byte_whatever_its_size_or_encoding() {
        // S1208 RA review r3: a version file recovery refused (too large) stayed only in a temp
        // the next open swept, and one that was not UTF-8 was kept decoded with U+FFFD.
        let _hooks = SaveHooks;
        for (label, outside) in [("large", vec![b'x'; 3 << 20]), ("latin1", b"caf\xe9 \xff\xfe".to_vec())] {
            let dir = tmp_dir(&format!("based-keep-{label}"));
            let note = dir.path.join("A.md");
            fs::write(&note, "A").unwrap();
            let mut vault = Vault::open(dir.path.clone()).unwrap();
            let landed = outside.clone();
            crate::fsutil::before_rename(Some(Box::new(move |path| replace_outside(path, &landed))));
            crate::fsutil::after_publish(Some(Box::new(|path| replace_outside(path, "C"))));
            let out = based(&mut vault, "A.md", "G", "A");
            drop(vault);
            restart(&dir.path);
            assert!(visible(&dir.path).iter().any(|(_, bytes)| *bytes == outside), "{label}: {out:?}, {:?}", visible(&dir.path).iter().map(|(n, b)| (n, b.len())).collect::<Vec<_>>());
            assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty(), "{label}");
        }
    }

    #[test]
    fn a_crash_right_after_the_exchange_loses_no_version() {
        // S1208 RA review r3: the displaced file sat at a temp name until it was checked, and the
        // next open swept temps.
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-crash-exchange");
        let note = dir.path.join("A.md");
        fs::write(&note, "A").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        crate::fsutil::before_rename(Some(Box::new(|path| replace_outside(path, "B from phone"))));
        crate::fsutil::crash_at(Some(crate::fsutil::CrashPoint::AfterExchange));
        assert!(based(&mut vault, "A.md", "G", "A").is_err());
        drop(vault);
        restart(&dir.path);
        assert_eq!(fs::read_to_string(&note).unwrap(), "G");
        assert_eq!(copies(&dir.path).iter().map(|(_, b)| b.clone()).collect::<Vec<_>>(), vec![b"B from phone".to_vec()]);
        assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty());
    }

    #[test]
    fn an_editor_save_creates_a_missing_note_only_while_it_is_still_missing() {
        // S1208 RA review r2: missing when read, then a sync client creates it. The save used to
        // fall back to a plain replace that overwrote it unseen.
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-create");
        let note = dir.path.join("New.md");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        crate::fsutil::before_rename(Some(Box::new(|path| replace_outside(path, "synced\r\n"))));
        assert_eq!(based(&mut vault, "New.md", "mine", ""), Ok(BasedWrite::Changed("synced\n".into())));
        assert_eq!(fs::read_to_string(&note).unwrap(), "synced\r\n");
        // Missing and still missing: created.
        assert_eq!(based(&mut vault, "Fresh.md", "fresh", "old"), Ok(BasedWrite::Saved));
        assert_eq!(fs::read_to_string(dir.path.join("Fresh.md")).unwrap(), "fresh");
        assert!(temps_in(&dir.path).is_empty(), "{:?}", temps_in(&dir.path));
    }

    #[test]
    fn without_rename_exchange_an_editor_save_still_replaces_only_its_base() {
        // S1208 RA review r2: NFS, SMB and most FUSE file systems have no RENAME_EXCHANGE. The
        // save used to fall back to a plain replace after its check.
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-noexchange");
        let note = dir.path.join("A.md");
        fs::write(&note, "\u{feff}seen\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        crate::fsutil::refuse_exchange(Some(22));
        // Nothing else wrote: saved, with the note's BOM and line breaks.
        assert_eq!(based(&mut vault, "A.md", "mine\n", "seen\n"), Ok(BasedWrite::Saved));
        assert_eq!(fs::read_to_string(&note).unwrap(), "\u{feff}mine\r\n");
        // Another writer lands after the check: its version stays and comes back to merge.
        crate::fsutil::before_rename(Some(Box::new(|path| replace_outside(path, "theirs"))));
        assert_eq!(based(&mut vault, "A.md", "mine again\n", "mine\n"), Ok(BasedWrite::Changed("theirs".into())));
        assert_eq!(fs::read_to_string(&note).unwrap(), "theirs");
        assert!(temps_in(&dir.path).is_empty(), "{:?}", temps_in(&dir.path));
        assert!(asides_in(&dir.path).is_empty(), "{:?}", asides_in(&dir.path));
    }

    #[test]
    fn a_crash_after_moving_a_note_aside_is_undone_on_the_next_open() {
        // S1208 RA review r3: without RENAME_EXCHANGE the note is moved aside to be checked. If
        // Grove stopped there, the note was gone from its path for good.
        let _hooks = SaveHooks;
        for phone_meanwhile in [false, true] {
            let dir = tmp_dir(&format!("based-crash-aside-{phone_meanwhile}"));
            let note = dir.path.join("A.md");
            fs::write(&note, "the note\n").unwrap();
            let mut vault = Vault::open(dir.path.clone()).unwrap();
            crate::fsutil::refuse_exchange(Some(22));
            crate::fsutil::crash_at(Some(crate::fsutil::CrashPoint::AfterAside));
            let out = based(&mut vault, "A.md", "mine\n", "the note\n");
            crate::fsutil::refuse_exchange(None);
            drop(vault);
            if phone_meanwhile {
                // A sync client recreates the note before Grove opens again: it is not replaced.
                fs::write(&note, "from phone\n").unwrap();
            }
            let vault = restart(&dir.path);
            if phone_meanwhile {
                assert_eq!(fs::read_to_string(&note).unwrap(), "from phone\n");
                assert_eq!(copies(&dir.path).iter().map(|(_, b)| b.clone()).collect::<Vec<_>>(), vec![b"the note\n".to_vec()]);
            } else {
                // The note is back on its path (it was missing for good before).
                assert_eq!(fs::read_to_string(&note).ok().as_deref(), Some("the note\n"), "{out:?}");
                assert!(copies(&dir.path).is_empty());
                assert!(vault.list_files().iter().any(|f| f.path == "A.md"));
            }
            assert!(asides_in(&dir.path).is_empty(), "{:?}", asides_in(&dir.path));
        }
    }

    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn without_an_atomic_no_replace_publish_a_save_is_refused_and_the_note_left_whole() {
        // S1208 RA review r4: with no RENAME_EXCHANGE, no RENAME_NOREPLACE and no hard links, the
        // new bytes went in through an exclusive create. The note's path showed that file before
        // its bytes were written; if Grove stopped there, the note was left empty or cut short on
        // its path, and the next open took that for a newer note. Now the save is refused before
        // the note is moved, and nothing is created.
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-no-atomic");
        let note = dir.path.join("A.md");
        fs::write(&note, "the note\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::refuse_exchange(Some(22));
        fsutil::refuse_noreplace(Some(22));
        fsutil::refuse_hard_link(Some(1));
        // Where a file appears on the note's path before its bytes are in, Grove stops.
        fsutil::on_step("part-written", Some(Box::new(|_| panic!("Grove stops with the file partly written"))));
        let save = |vault: &mut Vault, path: &str, content: &str, base: &str| {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| based(vault, path, content, base)))
                .unwrap_or_else(|_| Err("stopped".into()))
        };
        let out = save(&mut vault, "A.md", "mine\n", "the note\n");
        assert!(out.is_err(), "{out:?}");
        drop(vault);
        // Grove starts again: the note is whole on its path, and nothing else was made.
        let mut vault = restart(&dir.path);
        assert_eq!(fs::read_to_string(&note).ok().as_deref(), Some("the note\n"));
        assert!(copies(&dir.path).is_empty(), "{:?}", copies(&dir.path));
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
        // A missing note is not created either.
        let fresh = save(&mut vault, "Fresh.md", "fresh\n", "");
        fsutil::on_step("part-written", None);
        assert!(fresh.is_err(), "{fresh:?}");
        assert!(!dir.path.join("Fresh.md").exists());
        assert!(temps_in(&dir.path).is_empty());
    }

    #[test]
    fn recovery_takes_only_asides_it_can_prove_abandoned_and_tells_its_own_bytes_from_a_version() {
        // S1208 RA review r4: recovery judged an aside abandoned when no local process had its
        // pid, and removed an empty one when the note was present. On a vault shared between
        // machines that removed another Grove's placeholder just before it moved a note into it.
        // An empty note set aside, and a draft never exchanged in, were not told apart either.
        let dir = tmp_dir("recover-owner");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let aside = |note: &str, machine: &str, sealed: &[u8], n: u32| {
            dir.path.join(format!(".{note}.{machine}.{}.4000000000.{n}{}", fsutil::seal(sealed), fsutil::ASIDE_MARK))
        };
        // Another machine's Grove, mid-save: its placeholder, and a newer note from a sync client.
        fs::write(dir.path.join("Shared.md"), "newer from sync\n").unwrap();
        let theirs = aside("Shared.md", "0badc0de", b"their placeholder\n", 1);
        fs::write(&theirs, "").unwrap();
        // This machine, a crash after an empty note was moved aside; a new note is at its path.
        fs::write(dir.path.join("Empty.md"), "typed later\n").unwrap();
        let empty = aside("Empty.md", me, b"grove placeholder 1 2\n", 2);
        fs::write(&empty, "").unwrap();
        // This machine, a crash before the exchange: Grove's draft is still at its aside name.
        fs::write(dir.path.join("Draft.md"), "the note\n").unwrap();
        let draft = aside("Draft.md", me, b"my draft\n", 3);
        fs::write(&draft, "my draft\n").unwrap();
        // This machine, a crash before the move: the placeholder alone; the note was deleted since.
        let held = aside("Gone.md", me, b"grove placeholder 9 9\n", 4);
        fs::write(&held, "grove placeholder 9 9\n").unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        assert_eq!(fs::read(&theirs).ok(), Some(Vec::new()), "another machine's aside is left for it");
        assert_eq!(fs::read_to_string(dir.path.join("Empty.md")).unwrap(), "typed later\n");
        let kept: Vec<_> = copies(&dir.path);
        assert_eq!(kept.iter().map(|(name, bytes)| (name.split(" (").next().unwrap().to_string(), bytes.clone())).collect::<Vec<_>>(), vec![("Empty".to_string(), Vec::new())]);
        assert_eq!(fs::read_to_string(dir.path.join("Draft.md")).unwrap(), "the note\n");
        assert!(!draft.exists() && !held.exists() && !empty.exists());
        assert!(!dir.path.join("Gone.md").exists());
        assert!(!vault.list_files().iter().any(|f| f.path == "Gone.md"));
    }

    /// Every file in `dir`, hidden ones included, with its bytes.
    fn all_files(dir: &Path) -> Vec<(String, Vec<u8>)> {
        fs::read_dir(dir)
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
            .map(|e| (e.file_name().to_string_lossy().into_owned(), fs::read(e.path()).unwrap()))
            .collect()
    }

    #[test]
    fn recovery_never_removes_a_note_that_a_writer_it_takes_for_dead_moves_in_meanwhile() {
        // S1208 RA review r5: two machines with one cloned machine id, or two pid namespaces,
        // each take the other's Grove for dead. Recovery read the other's placeholder (its seal
        // matched), the other Grove then moved its note into that name, and recovery removed the
        // name: the note was gone. Now recovery first moves the aside to a name of its own and
        // judges only the file that move took.
        let _hooks = SaveHooks;
        let dir = tmp_dir("recover-race");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let note = dir.path.join("A.md");
        fs::write(&note, "the note\n").unwrap();
        let placeholder = b"grove placeholder 7 7\n";
        let aside = dir.path.join(format!(".A.md.{me}.{}.4000000000.7{}", fsutil::seal(placeholder), fsutil::ASIDE_MARK));
        fs::write(&aside, placeholder).unwrap();
        // The other Grove moves its note aside right after recovery read the placeholder.
        let (from, to) = (note.clone(), aside.clone());
        fsutil::on_step("aside-read", Some(Box::new(move |_| fs::rename(&from, &to).unwrap())));
        let _vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::on_step("aside-read", None);
        let files = all_files(&dir.path);
        assert!(files.iter().any(|(_, bytes)| bytes == b"the note\n"), "the note is gone: {files:?}");
    }

    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn recovery_without_rename_noreplace_claims_an_aside_in_one_step() {
        // S1208 RA review r6: without RENAME_NOREPLACE (NFS) the claim fell back to a hard link to
        // the new name and then an unlink of the old name. A writer taken for dead that moved its
        // note into the old name between the two had it unlinked.
        let _hooks = SaveHooks;
        let dir = tmp_dir("recover-claim-link");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let note = dir.path.join("A.md");
        fs::write(&note, "the note\n").unwrap();
        let placeholder = b"grove placeholder 8 8\n";
        let aside = dir.path.join(format!(".A.md.{me}.{}.4000000000.8{}", fsutil::seal(placeholder), fsutil::ASIDE_MARK));
        fs::write(&aside, placeholder).unwrap();
        fsutil::refuse_noreplace(Some(22));
        // Between a link and the unlink of the old name, the other Grove moves its note in.
        let (from, to) = (note.clone(), aside.clone());
        fsutil::on_step("linked", Some(Box::new(move |_| fs::rename(&from, &to).unwrap())));
        let done = fsutil::recover_asides(&dir.path);
        fsutil::on_step("linked", None);
        fsutil::refuse_noreplace(None);
        let files = all_files(&dir.path);
        assert!(files.iter().any(|(_, bytes)| bytes == b"the note\n"), "the note is gone: {done:?} {files:?}");
    }

    // The Unix fallbacks; Windows has none (S1208 SF review r5).
    #[cfg(unix)]
    #[test]
    fn a_claim_whose_target_cannot_be_looked_up_leaves_the_aside() {
        // S1208 RA review r7: without RENAME_NOREPLACE the claim renames onto its fresh name once
        // nothing is there. A lookup that failed for another reason (EIO, EACCES) was taken for
        // "nothing there", and the plain rename could replace whatever was.
        let _hooks = SaveHooks;
        let dir = tmp_dir("recover-claim-lookup");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let placeholder = b"grove placeholder 8 8\n";
        let aside = dir.path.join(format!(".A.md.{me}.{}.4000000000.8{}", fsutil::seal(placeholder), fsutil::ASIDE_MARK));
        fs::write(&aside, placeholder).unwrap();
        fsutil::refuse_noreplace(Some(22));
        fsutil::fail_claim_lookup(Some(5));
        let done = fsutil::recover_asides(&dir.path);
        fsutil::fail_claim_lookup(None);
        fsutil::refuse_noreplace(None);
        assert_eq!(done.ok(), Some(vec![fsutil::Recovered::Left(aside.clone())]));
        assert_eq!(fs::read(&aside).ok().as_deref(), Some(&placeholder[..]), "the aside was claimed");
    }

    /// S1208 SF review r3: recovery holds the aside it claimed before it judges it. One it cannot
    /// hold (Windows: a program that had the note open still has it open for writing) is kept
    /// under its claimed name, even though the note holds the same bytes, and nothing is removed;
    /// a later Grove judges it again. Run here through an injected hold failure.
    #[test]
    fn recovery_keeps_an_aside_it_cannot_hold() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("recover-unheld");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let note = dir.path.join("A.md");
        fs::write(&note, "the note\n").unwrap();
        let aside = dir.path.join(format!(".A.md.{me}.{}.4000000000.9{}", fsutil::seal(b"grove placeholder 9 9\n"), fsutil::ASIDE_MARK));
        fs::write(&aside, "the note\n").unwrap();
        fsutil::fail_step("aside-hold", Some(5));
        let done = fsutil::recover_asides(&dir.path).unwrap();
        let [fsutil::Recovered::Left(kept)] = done.as_slice() else { panic!("{done:?}") };
        // Linux claims it first, then the hold fails; Windows holds before it claims (S1208 SF
        // review r6), so it is left at its own name.
        if cfg!(windows) {
            assert_eq!(kept, &aside);
        } else {
            assert_ne!(kept, &aside);
        }
        assert_eq!(fs::read_to_string(kept).unwrap(), "the note\n");
        assert_eq!(fs::read_to_string(&note).unwrap(), "the note\n");
        assert_eq!(asides_in(&dir.path).len(), 1);
    }

    /// S1208 SF review r3 (Windows): Grove stopped after moving a note aside; the program that had
    /// the note open still has the aside open for writing, sharing delete as most programs do, and
    /// another sync recreated the note with the bytes the aside first held. Recovery cannot hold
    /// the aside, so it keeps it, and what that program writes afterwards is kept. Compiled, not
    /// run, on Linux.
    #[cfg(windows)]
    #[test]
    fn recovery_keeps_an_aside_a_writer_still_has_open_on_windows() {
        use std::io::{Seek, Write};
        let _hooks = SaveHooks;
        let dir = tmp_dir("recover-writer");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let note = dir.path.join("A.md");
        let aside = dir.path.join(format!(".A.md.{me}.{}.4000000000.10{}", fsutil::seal(b"grove placeholder 10 10\n"), fsutil::ASIDE_MARK));
        fs::write(&aside, "the note\n").unwrap();
        fs::write(&note, "the note\n").unwrap();
        let mut writer = fs::OpenOptions::new().write(true).open(&aside).unwrap();
        let done = fsutil::recover_asides(&dir.path).unwrap();
        let [fsutil::Recovered::Left(kept)] = done.as_slice() else { panic!("{done:?}") };
        // Refused by the hold, which Windows takes before the claim (S1208 SF review r6): left where
        // it was.
        assert_eq!(kept, &aside);
        writer.rewind().unwrap();
        writer.set_len(0).unwrap();
        writer.write_all(b"late\n").unwrap();
        drop(writer);
        assert_eq!(fs::read_to_string(kept).unwrap(), "late\n");
        assert_eq!(fs::read_to_string(&note).unwrap(), "the note\n");
    }

    /// S1208 SF review r4 (Windows): recovery compares an aside with a note recreated at its path
    /// with the same bytes. The note is held from before it is read until the aside is removed, so
    /// another program can neither delete nor rewrite it in between, and the bytes survive in the
    /// note. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn recovery_holds_the_note_it_compares_with_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("recover-note-held");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let note = dir.path.join("A.md");
        let aside = dir.path.join(format!(".A.md.{me}.{}.4000000000.11{}", fsutil::seal(b"grove placeholder 11 11\n"), fsutil::ASIDE_MARK));
        fs::write(&aside, "the note\n").unwrap();
        fs::write(&note, "the note\n").unwrap();
        let changed = std::rc::Rc::new(std::cell::Cell::new(None));
        let seen = std::rc::Rc::clone(&changed);
        fsutil::on_step(
            "original-read",
            Some(Box::new(move |path| {
                let removed = fs::remove_file(path).is_ok();
                let written = fs::write(path, "other\n").is_ok();
                seen.set(Some(removed || written));
            })),
        );
        let done = fsutil::recover_asides(&dir.path).unwrap();
        assert_eq!(changed.get(), Some(false));
        assert!(matches!(done.as_slice(), [fsutil::Recovered::Removed(_)]), "{done:?}");
        assert_eq!(fs::read_to_string(&note).unwrap(), "the note\n");
    }

    /// S1208 SF review r4 (Windows): the folder a note is in is swapped for a junction to a folder
    /// outside the vault after the path was checked. Before the folders are held, holding them
    /// refuses the junction and nothing outside is touched; once they are held, the swap itself
    /// fails and the save lands in the vault. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_folder_swapped_for_a_junction_is_refused_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("swap-vault");
        let outside = tmp_dir("swap-outside");
        fs::create_dir(dir.path.join("sub")).unwrap();
        fs::write(dir.path.join("sub/A.md"), "seen\n").unwrap();
        fs::write(outside.path.join("A.md"), "seen\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let (sub, moved, target) = (dir.path.join("sub"), dir.path.join("sub-moved"), outside.path.clone());
        let (sub2, moved2) = (sub.clone(), moved.clone());
        fsutil::on_step(
            "before-anchor",
            Some(Box::new(move |_| {
                fs::rename(&sub2, &moved2).unwrap();
                fsutil::junction(&target, &sub2);
            })),
        );
        assert!(based(&mut vault, "sub/A.md", "mine\n", "seen\n").is_err());
        assert_eq!(fs::read_to_string(outside.path.join("A.md")).unwrap(), "seen\n");
        assert_eq!(fs::read_dir(&outside.path).unwrap().count(), 1);
        assert_eq!(fs::read_to_string(moved.join("A.md")).unwrap(), "seen\n");
        // The junction itself goes; the folder comes back.
        fs::remove_dir(&sub).unwrap();
        fs::rename(&moved, &sub).unwrap();
        let swapped = std::rc::Rc::new(std::cell::Cell::new(None));
        let seen = std::rc::Rc::clone(&swapped);
        let (sub3, moved3) = (sub.clone(), moved.clone());
        fsutil::on_step("before-aside", Some(Box::new(move |_| seen.set(Some(fs::rename(&sub3, &moved3).is_ok())))));
        assert_eq!(based(&mut vault, "sub/A.md", "mine\n", "seen\n"), Ok(BasedWrite::Saved));
        assert_eq!(swapped.get(), Some(false));
        assert_eq!(fs::read_to_string(sub.join("A.md")).unwrap(), "mine\n");
        assert_eq!(fs::read_to_string(outside.path.join("A.md")).unwrap(), "seen\n");
    }

    /// S1208 SF review r4 (Windows): a file that arrives at a rename's new name, or at the trash
    /// name, after the check is never replaced: the move fails and both files stay. A change of
    /// case still renames. Compiled, not run, on Linux (which keeps its replacing rename).
    #[cfg(windows)]
    #[test]
    fn moves_never_replace_a_file_that_arrives_after_the_check_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("move-noreplace");
        fs::write(dir.path.join("A.md"), "mine\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        // The first anchor (the folder moved from) arms the next (the folder moved to), which
        // puts a file at the new name: after the check that it is free.
        let arrive = |at: PathBuf| -> Box<dyn FnMut(&Path)> {
            Box::new(move |_| {
                let at = at.clone();
                fsutil::on_step(
                    "before-anchor",
                    Some(Box::new(move |_| {
                        fs::create_dir_all(at.parent().unwrap()).unwrap();
                        fs::write(&at, "theirs\n").unwrap();
                    })),
                );
            })
        };
        fsutil::on_step("before-anchor", Some(arrive(dir.path.join("B.md"))));
        assert!(vault.rename_path("A.md", "B.md").unwrap_err().contains("already exists"));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n");
        assert_eq!(fs::read_to_string(dir.path.join("B.md")).unwrap(), "theirs\n");
        fsutil::on_step("before-anchor", Some(arrive(dir.path.join(".trash/A.md"))));
        assert!(vault.delete_path("A.md", false).is_err());
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n");
        assert_eq!(fs::read_to_string(dir.path.join(".trash/A.md")).unwrap(), "theirs\n");
        vault.rename_path("A.md", "a.md").unwrap();
        let names: Vec<String> = fs::read_dir(&dir.path).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(names.contains(&"a.md".to_string()) && !names.contains(&"A.md".to_string()), "{names:?}");
    }

    /// S1208 SF review r3: a save whose aside cannot be held puts the note back and reports the
    /// error itself; "open in another program" only for a Windows sharing violation.
    #[test]
    fn a_save_that_cannot_hold_its_aside_puts_the_note_back_and_says_why() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("save-unheld");
        fs::write(dir.path.join("A.md"), "seen\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::refuse_exchange(Some(22));
        fsutil::fail_step("aside-hold", Some(5));
        let err = based(&mut vault, "A.md", "mine\n", "seen\n").unwrap_err();
        // Windows holds before it moves: the note was never moved (S1208 SF review r6).
        let undone = if cfg!(windows) { "left as it was" } else { "put back as it was" };
        assert!(err.contains("could not be held") && err.contains(undone), "{err}");
        assert!(!err.contains("open in another program"), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "seen\n");
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
    }

    #[test]
    fn an_aside_from_an_earlier_build_is_left_and_reported() {
        // S1208 RA review r5: names from before r4 have no machine tag or seal. Recovery skipped
        // them without a word, and a note missing since then gave no clue where it was.
        let dir = tmp_dir("recover-legacy");
        let legacy = dir.path.join(".A.md.4000000000.5.grove-aside");
        fs::write(&legacy, "the note\n").unwrap();
        let done = fsutil::recover_asides(&dir.path).unwrap();
        assert_eq!(done, vec![fsutil::Recovered::Unrecognised(legacy.clone())]);
        assert_eq!(fs::read_to_string(&legacy).unwrap(), "the note\n");
        assert!(!dir.path.join("A.md").exists());
    }

    #[test]
    fn crlf_and_bom_survive_single_line_or_empty_saves_and_renames() {
        let dir = tmp_dir("eol-single");
        fs::write(dir.path.join("Crlf.md"), "a\r\nb\r\n").unwrap();
        fs::write(dir.path.join("Empty.md"), "\u{feff}a\r\nb\r\n").unwrap();
        fs::create_dir(dir.path.join("sub")).unwrap();
        fs::write(dir.path.join("sub/Move.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();

        vault.write_note("Crlf.md", "single").unwrap();
        vault.write_note("Crlf.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Crlf.md")).unwrap(), "single\r\nnext");

        vault.write_note("Empty.md", "").unwrap();
        vault.write_note("Empty.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Empty.md")).unwrap(), "\u{feff}single\r\nnext");

        vault.write_note("sub/Move.md", "single").unwrap();
        vault.rename_path("sub/Move.md", "sub/Renamed.md").unwrap();
        vault.rename_path("sub", "moved").unwrap();
        vault.write_note("moved/Renamed.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("moved/Renamed.md")).unwrap(), "single\r\nnext");
    }

    #[test]
    fn failed_rename_keeps_original_format_and_leaves_destination_uncached() {
        let dir = tmp_dir("eol-fail-rename");
        fs::write(dir.path.join("Orig.md"), "a\r\nb\r\n").unwrap();
        fs::write(dir.path.join("blocker"), "x").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();

        vault.write_note("Orig.md", "single").unwrap();
        assert!(vault.rename_path("Orig.md", "blocker/Dest.md").is_err());
        vault.write_note("Orig.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Orig.md")).unwrap(), "single\r\nnext");
        assert!(!vault.formats.lock().unwrap().contains_key("blocker/Dest.md"));
    }

    #[test]
    fn watcher_apply_and_rescan_maintain_and_prune_format_cache() {
        let dir = tmp_dir("eol-watch-rescan");
        fs::create_dir(dir.path.join("sub")).unwrap();
        fs::write(dir.path.join("sub/Note.md"), "a\r\nb\r\n").unwrap();
        fs::write(dir.path.join("Gone.md"), "\u{feff}a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();

        vault.write_note("sub/Note.md", "single").unwrap();
        fs::rename(dir.path.join("sub/Note.md"), dir.path.join("sub/Renamed.md")).unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["sub/Note.md".into(), "sub/Renamed.md".into()],
        }]);
        fs::rename(dir.path.join("sub"), dir.path.join("moved")).unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["sub".into(), "moved".into()],
        }]);
        let atomic = vault.normalize(vec![VaultChanged {
            kind: ChangeKind::Create,
            paths: vec!["moved/Renamed.md".into()],
        }]);
        vault.apply(&atomic);
        vault.write_note("moved/Renamed.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("moved/Renamed.md")).unwrap(), "single\r\nnext");

        vault.write_note("Gone.md", "single").unwrap();
        fs::remove_file(dir.path.join("Gone.md")).unwrap();
        vault.apply(&[VaultChanged { kind: ChangeKind::Remove, paths: vec!["Gone.md".into()] }]);
        fs::write(dir.path.join("Gone.md"), "fresh").unwrap();
        vault.apply(&[VaultChanged { kind: ChangeKind::Create, paths: vec!["Gone.md".into()] }]);
        vault.write_note("Gone.md", "fresh\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("Gone.md")).unwrap(), "fresh\nnext");

        for i in 0..5 {
            let p = format!("churn-{i}.md");
            fs::write(dir.path.join(&p), "a\r\nb\r\n").unwrap();
            vault.read_note(&p).unwrap();
            fs::remove_file(dir.path.join(&p)).unwrap();
        }
        assert_eq!(vault.formats.lock().unwrap().len(), 6);
        let token = vault.begin_rescan();
        let fresh = Index::scan(&vault.root);
        vault.finish_rescan(&token, fresh);
        let formats = vault.formats.lock().unwrap();
        assert_eq!(formats.len(), 1);
        assert!(formats.contains_key("moved/Renamed.md"));
    }

    #[test]
    fn app_rename_watcher_echo_preserves_cached_format() {
        let dir = tmp_dir("eol-rename-echo");
        fs::create_dir(dir.path.join("sub")).unwrap();
        fs::write(dir.path.join("sub/Note.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();

        vault.write_note("sub/Note.md", "single").unwrap();
        vault.rename_path("sub/Note.md", "sub/Renamed.md").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["sub/Note.md".into(), "sub/Renamed.md".into()],
        }]);
        vault.rename_path("sub", "moved").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["sub".into(), "moved".into()],
        }]);
        vault.write_note("moved/Renamed.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("moved/Renamed.md")).unwrap(), "single\r\nnext");
    }

    #[test]
    fn chained_watcher_renames_and_batched_eviction_keep_and_prune_formats() {
        let dir = tmp_dir("eol-chain-rename");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        fs::create_dir(dir.path.join("dir1")).unwrap();
        fs::write(dir.path.join("dir1/Note.md"), "\u{feff}a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();

        vault.write_note("A.md", "single").unwrap();
        vault.write_note("dir1/Note.md", "single").unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("C.md")).unwrap();
        fs::rename(dir.path.join("dir1"), dir.path.join("dir3")).unwrap();
        vault.apply(&[
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "C.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir1".into(), "dir2".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir2".into(), "dir3".into()] },
        ]);
        vault.write_note("C.md", "single\nnext").unwrap();
        vault.write_note("dir3/Note.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("C.md")).unwrap(), "single\r\nnext");
        assert_eq!(fs::read_to_string(dir.path.join("dir3/Note.md")).unwrap(), "\u{feff}single\r\nnext");

        let removed: Vec<String> = (0..200)
            .map(|i| {
                let p = format!("bulk/item-{i}.md");
                vault.observe_format(&p, Some("a\r\nb\r\n"));
                p
            })
            .collect();
        let start = Instant::now();
        vault.apply(&[VaultChanged { kind: ChangeKind::Remove, paths: removed }]);
        assert!(start.elapsed() < Duration::from_millis(50));
        assert_eq!(vault.formats.lock().unwrap().len(), 2);
    }

    /// Create of the destination folder must not drop a format just moved into it.
    #[test]
    fn destination_dir_create_keeps_relocated_crlf_format() {
        let dir = tmp_dir("eol-dest-dir");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        fs::create_dir(dir.path.join("New")).unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("New/A.md")).unwrap();
        let create = notify::Event::new(notify::EventKind::Create(notify::event::CreateKind::Folder))
            .add_path(dir.path.join("New"));
        let rename = notify::Event::new(notify::EventKind::Modify(notify::event::ModifyKind::Name(
            notify::event::RenameMode::Both,
        )))
        .add_path(dir.path.join("A.md"))
        .add_path(dir.path.join("New/A.md"))
        .set_tracker(1);
        let changes = vault.normalize(crate::watch::coalesce(&dir.path, &[create, rename], |_| false));
        assert_eq!(
            changes,
            vec![
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "New/A.md".into()] },
                VaultChanged { kind: ChangeKind::Create, paths: vec!["New".into()] },
            ]
        );
        vault.apply(&changes);
        vault.write_note("New/A.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("New/A.md")).unwrap(), "single\r\nnext");
    }

    /// An app rename onto an externally deleted path must not inherit that path's old format.
    #[test]
    fn external_delete_then_app_rename_drops_stale_destination_format() {
        let dir = tmp_dir("eol-stale-dest");
        fs::write(dir.path.join("A.md"), "plain\n").unwrap();
        fs::write(dir.path.join("B.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.write_note("B.md", "single").unwrap();
        fs::remove_file(dir.path.join("B.md")).unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        // The watcher echo of that rename must not put the stale format back.
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["A.md".into(), "B.md".into()],
        }]);
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("B.md")).unwrap(), "single\nnext");
    }

    /// External delete of B then rename of A onto B, coalesced to one Rename.
    /// A plain LF source must not inherit B's cached CRLF or BOM.
    #[test]
    fn external_delete_and_rename_does_not_inherit_destination_format() {
        fn case(label: &str, source_save: &str, dest_seed: &str, dest_save: &str) -> String {
            let dir = tmp_dir(label);
            fs::write(dir.path.join("A.md"), "plain\n").unwrap();
            fs::write(dir.path.join("B.md"), dest_seed).unwrap();
            let mut vault = Vault::open(dir.path.clone()).unwrap();
            vault.write_note("A.md", source_save).unwrap();
            vault.write_note("B.md", dest_save).unwrap();
            fs::remove_file(dir.path.join("B.md")).unwrap();
            fs::rename(dir.path.join("A.md"), dir.path.join("B.md")).unwrap();
            let remove = notify::Event::new(notify::EventKind::Remove(notify::event::RemoveKind::File))
                .add_path(dir.path.join("B.md"));
            let rename = notify::Event::new(notify::EventKind::Modify(notify::event::ModifyKind::Name(
                notify::event::RenameMode::Both,
            )))
            .add_path(dir.path.join("A.md"))
            .add_path(dir.path.join("B.md"))
            .set_tracker(1);
            let changes = vault.normalize(crate::watch::coalesce(&dir.path, &[remove, rename], |_| false));
            assert_eq!(
                changes,
                vec![VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] }]
            );
            vault.apply(&changes);
            vault.write_note("B.md", "single\nnext").unwrap();
            fs::read_to_string(dir.path.join("B.md")).unwrap()
        }
        let lf = case("eol-ext-rename-lf", "single", "a\r\nb\r\n", "single");
        let bom = case("eol-ext-rename-bom", "", "\u{feff}a\r\nb\r\n", "");
        assert_eq!((lf.as_str(), bom.as_str()), ("single\nnext", "single\nnext"));
    }

    /// Two coalesced `Rename(A, B)` records (distinct trackers). The second must
    /// not wipe the format the first one just moved.
    #[test]
    fn replay_duplicate_coalesced_file_rename_keeps_crlf() {
        let dir = tmp_dir("eol-replay-file");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("B.md")).unwrap();
        let changes = vault.normalize(crate::watch::coalesce(
            &dir.path,
            &[
                rename_both(&dir.path, "A.md", "B.md", 1),
                rename_both(&dir.path, "A.md", "B.md", 2),
            ],
            |_| false,
        ));
        assert_eq!(
            changes,
            vec![
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
            ]
        );
        vault.apply(&changes);
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("B.md")).unwrap(), "single\r\nnext");
    }

    /// Same replay for a folder: the note moved with the folder keeps CRLF.
    #[test]
    fn replay_duplicate_coalesced_folder_rename_keeps_crlf() {
        let dir = tmp_dir("eol-replay-folder");
        fs::create_dir(dir.path.join("dir1")).unwrap();
        fs::write(dir.path.join("dir1/Note.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("dir1/Note.md", "single").unwrap();
        fs::rename(dir.path.join("dir1"), dir.path.join("dir2")).unwrap();
        let changes = vault.normalize(crate::watch::coalesce(
            &dir.path,
            &[
                rename_both(&dir.path, "dir1", "dir2", 1),
                rename_both(&dir.path, "dir1", "dir2", 2),
            ],
            |_| false,
        ));
        assert_eq!(
            changes,
            vec![
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir1".into(), "dir2".into()] },
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir1".into(), "dir2".into()] },
            ]
        );
        vault.apply(&changes);
        vault.write_note("dir2/Note.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("dir2/Note.md")).unwrap(), "single\r\nnext");
    }

    /// A later hop repeated in the same batch must not drop the format the first
    /// hop already carried forward.
    #[test]
    fn replay_repeated_chain_hop_keeps_crlf() {
        let dir = tmp_dir("eol-replay-hop");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        fs::create_dir(dir.path.join("dir1")).unwrap();
        fs::write(dir.path.join("dir1/Note.md"), "\u{feff}a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.write_note("dir1/Note.md", "single").unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("C.md")).unwrap();
        fs::rename(dir.path.join("dir1"), dir.path.join("dir3")).unwrap();
        vault.apply(&[
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "C.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "C.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir1".into(), "dir2".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir2".into(), "dir3".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["dir2".into(), "dir3".into()] },
        ]);
        vault.write_note("C.md", "single\nnext").unwrap();
        vault.write_note("dir3/Note.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("C.md")).unwrap(), "single\r\nnext");
        assert_eq!(fs::read_to_string(dir.path.join("dir3/Note.md")).unwrap(), "\u{feff}single\r\nnext");
    }

    /// App rename, then a new plain file at the old path, then the watcher echo.
    /// The echo is the old move, not a move of the new file.
    #[test]
    fn replay_app_rename_reused_source_echo_keeps_crlf() {
        let dir = tmp_dir("eol-echo-reused");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "plain\n").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["A.md".into(), "B.md".into()],
        }]);
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("B.md")).unwrap(), "single\r\nnext");
    }

    /// The new file at the old path really is renamed onto the destination.
    /// That replacement still drops the format the app move left behind.
    #[test]
    fn replay_reused_source_external_rename_drops_stale_format() {
        let dir = tmp_dir("eol-reused-real");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "plain\n").unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("B.md")).unwrap();
        let changes = vault.normalize(crate::watch::coalesce(
            &dir.path,
            &[rename_both(&dir.path, "A.md", "B.md", 1)],
            |_| false,
        ));
        assert_eq!(
            changes,
            vec![VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] }]
        );
        vault.apply(&changes);
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("B.md")).unwrap(), "single\nnext");
    }

    /// A → B → A → B in one batch is a second real move, not a duplicate pair.
    /// The format has to finish on B.
    #[test]
    fn replay_round_trip_keeps_crlf_on_the_final_hop() {
        let dir = tmp_dir("eol-round-trip");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("B.md")).unwrap();
        vault.apply(&[
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "A.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
        ]);
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("B.md")).unwrap(), "single\r\nnext");
    }

    /// App rename of a plain single-line note, then a new CRLF file at the old
    /// path, then the delayed echo. The echo must not give B the new file's
    /// endings, and the new file keeps its own.
    #[test]
    fn replay_app_echo_keeps_reused_crlf_source_and_lf_dest() {
        let dir = tmp_dir("eol-echo-crlf-src");
        fs::write(dir.path.join("A.md"), "plain\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "a\r\nb\r\n").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["A.md".into(), "B.md".into()],
        }]);
        vault.write_note("B.md", "single\nnext").unwrap();
        vault.write_note("A.md", "a\nnext\n").unwrap();
        assert_eq!(
            (
                fs::read_to_string(dir.path.join("B.md")).unwrap(),
                fs::read_to_string(dir.path.join("A.md")).unwrap(),
            ),
            ("single\nnext".to_string(), "a\r\nnext\r\n".to_string())
        );
    }

    /// The echo also must not replace a destination that already remembers CRLF
    /// with the new file's format.
    #[test]
    fn replay_app_echo_keeps_dest_crlf_when_reused_source_has_bom() {
        let dir = tmp_dir("eol-echo-bom-src");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "\u{feff}only\n").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["A.md".into(), "B.md".into()],
        }]);
        vault.write_note("B.md", "single\nnext").unwrap();
        vault.write_note("A.md", "only\nnext").unwrap();
        assert_eq!(
            (
                fs::read_to_string(dir.path.join("B.md")).unwrap(),
                fs::read_to_string(dir.path.join("A.md")).unwrap(),
            ),
            ("single\r\nnext".to_string(), "\u{feff}only\nnext".to_string())
        );
    }

    /// B was indexed, then deleted, and A moved A → B → C. A second B → C must
    /// not clear C. Coalesce drops the delete because B is a rename endpoint.
    #[test]
    fn replay_preindexed_intermediate_hop_keeps_crlf() {
        let dir = tmp_dir("eol-indexed-hop");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        fs::write(dir.path.join("B.md"), "other\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        fs::remove_file(dir.path.join("B.md")).unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("B.md")).unwrap();
        fs::rename(dir.path.join("B.md"), dir.path.join("C.md")).unwrap();
        let remove = notify::Event::new(notify::EventKind::Remove(notify::event::RemoveKind::File))
            .add_path(dir.path.join("B.md"));
        let changes = vault.normalize(crate::watch::coalesce(
            &dir.path,
            &[
                remove,
                rename_both(&dir.path, "A.md", "B.md", 1),
                rename_both(&dir.path, "B.md", "C.md", 2),
                rename_both(&dir.path, "B.md", "C.md", 3),
            ],
            |_| false,
        ));
        assert_eq!(
            changes,
            vec![
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "C.md".into()] },
                VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "C.md".into()] },
            ]
        );
        vault.apply(&changes);
        vault.write_note("C.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("C.md")).unwrap(), "single\r\nnext");
    }

    /// External A → B → A finishes with the original file back at A. B was
    /// indexed and is gone. That must not clear A's remembered CRLF.
    #[test]
    fn replay_round_trip_back_to_resident_source_keeps_crlf() {
        let dir = tmp_dir("eol-round-trip-home");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        fs::write(dir.path.join("B.md"), "other\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        fs::remove_file(dir.path.join("B.md")).unwrap();
        fs::rename(dir.path.join("A.md"), dir.path.join("B.md")).unwrap();
        fs::rename(dir.path.join("B.md"), dir.path.join("A.md")).unwrap();
        vault.apply(&[
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] },
            VaultChanged { kind: ChangeKind::Rename, paths: vec!["B.md".into(), "A.md".into()] },
        ]);
        vault.write_note("A.md", "single\nnext").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "single\r\nnext");
    }

    /// Single-line save before the echo. CRLF is only in the cache, so pruning
    /// the recreated source cannot be repaired from the bytes on disk.
    #[test]
    fn replay_echo_single_line_keeps_reused_crlf_source() {
        let dir = tmp_dir("eol-echo-single-crlf");
        fs::write(dir.path.join("A.md"), "plain\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "a\r\nb\r\n").unwrap();
        vault.write_note("A.md", "only").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["A.md".into(), "B.md".into()],
        }]);
        assert!(vault.index.contains("A.md"), "recreated source dropped out of the index");
        assert!(vault.index.contains("B.md"), "destination dropped out of the index");
        vault.write_note("A.md", "only\nnext").unwrap();
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(
            (
                fs::read_to_string(dir.path.join("A.md")).unwrap(),
                fs::read_to_string(dir.path.join("B.md")).unwrap(),
            ),
            ("only\r\nnext".to_string(), "single\nnext".to_string())
        );
    }

    /// Same echo, with the new source remembering a BOM and the destination
    /// remembering CRLF. Both files stay indexed and keep their own bytes.
    #[test]
    fn replay_echo_single_line_keeps_reused_bom_source() {
        let dir = tmp_dir("eol-echo-single-bom");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "\u{feff}only\n").unwrap();
        vault.write_note("A.md", "only").unwrap();
        vault.apply(&[VaultChanged {
            kind: ChangeKind::Rename,
            paths: vec!["A.md".into(), "B.md".into()],
        }]);
        assert!(vault.index.contains("A.md"), "recreated source dropped out of the index");
        assert!(vault.index.contains("B.md"), "destination dropped out of the index");
        vault.write_note("A.md", "only\nnext").unwrap();
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(
            (
                fs::read_to_string(dir.path.join("A.md")).unwrap(),
                fs::read_to_string(dir.path.join("B.md")).unwrap(),
            ),
            ("\u{feff}only\nnext".to_string(), "single\r\nnext".to_string())
        );
    }

    /// Coalesce drops creates and modifies on a rename endpoint, so the echo
    /// batch has no later refresh of the recreated source.
    #[test]
    fn replay_echo_single_line_coalesce_keeps_reused_crlf_source() {
        let dir = tmp_dir("eol-echo-single-crlf-coalesce");
        fs::write(dir.path.join("A.md"), "plain\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "a\r\nb\r\n").unwrap();
        vault.write_note("A.md", "only").unwrap();
        let create = notify::Event::new(notify::EventKind::Create(notify::event::CreateKind::File))
            .add_path(dir.path.join("A.md"));
        let modify = notify::Event::new(notify::EventKind::Modify(notify::event::ModifyKind::Data(
            notify::event::DataChange::Any,
        )))
        .add_path(dir.path.join("A.md"));
        let changes = vault.normalize(crate::watch::coalesce(
            &dir.path,
            &[create, rename_both(&dir.path, "A.md", "B.md", 1), modify],
            |_| false,
        ));
        assert_eq!(
            changes,
            vec![VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] }]
        );
        vault.apply(&changes);
        assert!(vault.index.contains("A.md"), "recreated source dropped out of the index");
        assert!(vault.index.contains("B.md"), "destination dropped out of the index");
        vault.write_note("A.md", "only\nnext").unwrap();
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(
            (
                fs::read_to_string(dir.path.join("A.md")).unwrap(),
                fs::read_to_string(dir.path.join("B.md")).unwrap(),
            ),
            ("only\r\nnext".to_string(), "single\nnext".to_string())
        );
    }

    /// The coalesced echo also keeps a BOM-only cache on the recreated source
    /// and the CRLF cache on the destination.
    #[test]
    fn replay_echo_single_line_coalesce_keeps_reused_bom_source() {
        let dir = tmp_dir("eol-echo-single-bom-coalesce");
        fs::write(dir.path.join("A.md"), "a\r\nb\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_note("A.md", "single").unwrap();
        vault.rename_path("A.md", "B.md").unwrap();
        vault.create_note("A.md", "\u{feff}only\n").unwrap();
        vault.write_note("A.md", "only").unwrap();
        let create = notify::Event::new(notify::EventKind::Create(notify::event::CreateKind::File))
            .add_path(dir.path.join("A.md"));
        let modify = notify::Event::new(notify::EventKind::Modify(notify::event::ModifyKind::Data(
            notify::event::DataChange::Any,
        )))
        .add_path(dir.path.join("A.md"));
        let changes = vault.normalize(crate::watch::coalesce(
            &dir.path,
            &[create, rename_both(&dir.path, "A.md", "B.md", 1), modify],
            |_| false,
        ));
        assert_eq!(
            changes,
            vec![VaultChanged { kind: ChangeKind::Rename, paths: vec!["A.md".into(), "B.md".into()] }]
        );
        vault.apply(&changes);
        assert!(vault.index.contains("A.md"), "recreated source dropped out of the index");
        assert!(vault.index.contains("B.md"), "destination dropped out of the index");
        vault.write_note("A.md", "only\nnext").unwrap();
        vault.write_note("B.md", "single\nnext").unwrap();
        assert_eq!(
            (
                fs::read_to_string(dir.path.join("A.md")).unwrap(),
                fs::read_to_string(dir.path.join("B.md")).unwrap(),
            ),
            ("\u{feff}only\nnext".to_string(), "single\r\nnext".to_string())
        );
    }

    #[test]
    fn write_create_rename_and_trash_round_trip() {
        let dir = tmp_dir("vault");
        fs::write(dir.path.join("Old.md"), "see [[Target]]\n").unwrap();
        fs::create_dir(dir.path.join("sub")).unwrap();
        fs::write(dir.path.join("sub").join("Target.md"), "hello\n").unwrap();

        let mut vault = Vault::open(dir.path.clone()).unwrap();
        assert_eq!(
            vault.index.resolve("Old.md", "Target").as_deref(),
            Some("sub/Target.md")
        );

        vault
            .write_note("Old.md", "see [[Target]]\nrevised\n")
            .unwrap();
        assert_eq!(
            vault.read_note("Old.md").unwrap(),
            "see [[Target]]\nrevised\n"
        );
        assert!(vault.is_own_write("Old.md"));
        let names: Vec<_> = fs::read_dir(&dir.path)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert!(names.iter().all(|n| !n.contains(fsutil::TEMP_MARK)));

        let created = vault.create_note("sub/New.md", "[[old]]\n").unwrap();
        assert_eq!(created.path, "sub/New.md");
        assert_eq!(created.name, "New");
        assert!(!created.is_dir);
        assert!(vault.create_note("sub/New.md", "x").is_err());
        assert_eq!(
            vault.index.resolve("sub/New.md", "old").as_deref(),
            Some("Old.md")
        );

        vault.rename_path("sub/Target.md", "Renamed.md").unwrap();
        assert!(!dir.path.join("sub").join("Target.md").exists());
        assert_eq!(
            fs::read_to_string(dir.path.join("Renamed.md")).unwrap(),
            "hello\n"
        );
        assert_eq!(
            vault.index.resolve("Old.md", "Renamed").as_deref(),
            Some("Renamed.md")
        );
        assert!(vault.index.resolve("Old.md", "Target").is_none());
        assert_eq!(listed(&vault, "Renamed.md").name, "Renamed");
        vault.rename_path("Renamed.md", "fresh/Moved.md").unwrap();
        assert!(dir.path.join("fresh").join("Moved.md").is_file());
        let parent = listed(&vault, "fresh");
        assert!(parent.is_dir);
        assert_eq!(parent.size, 0);
        assert_eq!(listed(&vault, "fresh/Moved.md").name, "Moved");
        assert!(vault.rename_path("nope.md", "x.md").is_err());
        assert!(vault.rename_path("../outside.md", "x.md").is_err());

        fs::create_dir(dir.path.join("box")).unwrap();
        fs::write(dir.path.join("box").join("a.md"), "in\n").unwrap();
        vault.index.refresh_path(&vault.root, "box");
        vault.rename_path("box", "carton").unwrap();
        assert!(dir.path.join("carton").join("a.md").is_file());
        assert!(listed(&vault, "carton").is_dir);
        assert_eq!(listed(&vault, "carton/a.md").path, "carton/a.md");
        assert!(vault.rename_path("carton", "carton/inner").is_err());

        vault.delete_path("fresh/Moved.md", false).unwrap();
        assert!(!dir.path.join("fresh").join("Moved.md").exists());
        assert!(dir.path.join(".trash/fresh/Moved.md").is_file());
        assert!(!vault
            .list_files()
            .iter()
            .any(|e| e.path == "fresh/Moved.md"));
        assert!(vault.index.resolve("Old.md", "Renamed").is_none());
        assert!(vault.index.resolve("Old.md", "Moved").is_none());
    }

    #[test]
    fn permanent_delete_removes_files_and_folders_without_trash() {
        let dir = tmp_dir("delete-permanent");
        fs::write(dir.path.join("Gone.md"), "bye\n").unwrap();
        fs::create_dir(dir.path.join("box")).unwrap();
        fs::write(dir.path.join("box").join("a.md"), "in\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.delete_path("Gone.md", true).unwrap();
        vault.delete_path("box", true).unwrap();
        assert!(!dir.path.join("Gone.md").exists());
        assert!(!dir.path.join("box").exists());
        assert!(!dir.path.join(".trash").exists());
        assert!(vault.list_files().is_empty());
        assert!(vault.delete_path("Gone.md", true).is_err());
        assert!(vault.delete_path("../outside", true).is_err());
    }

    #[test]
    fn config_files_round_trip_and_stay_hidden() {
        let dir = tmp_dir("config");
        fs::write(dir.path.join("Note.md"), "app.json mention\n").unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        assert_eq!(vault.read_config("app.json").unwrap(), None);
        vault
            .write_config("app.json", "{\n  \"useWikilinks\": false\n}", None)
            .unwrap();
        let back = vault.read_config("app.json").unwrap().unwrap();
        assert!(back.contains("useWikilinks"));
        assert!(dir.path.join(".grove").join("app.json").is_file());
        // Not JSON, or a name outside the folder: refused, nothing written.
        assert!(vault.write_config("app.json", "{oops", None).is_err());
        assert!(vault.write_config("../x.json", "{}", None).is_err());
        assert!(vault.read_config("../Note.md").is_err());
        assert_eq!(
            vault.read_config("app.json").unwrap().unwrap(),
            back,
            "a refused write leaves the file as it was"
        );
        // The folder is never listed, indexed or searched.
        let reopened = Vault::open(dir.path.clone()).unwrap();
        assert!(reopened
            .list_files()
            .iter()
            .all(|e| !e.path.starts_with(".grove")));
        assert!(reopened
            .index.search("useWikilinks", 10)
            .iter()
            .all(|h| !h.path.starts_with(".grove")));
        // No temp files left behind.
        let names: Vec<_> = fs::read_dir(dir.path.join(".grove"))
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(names, vec!["app.json".to_string()]);
    }

    #[test]
    fn obsidian_settings_write_back_in_place_and_nothing_else_changes() {
        let dir = tmp_dir("obsidian-write");
        let obsidian = dir.path.join(".obsidian");
        fs::create_dir_all(obsidian.join("plugins/x")).unwrap();
        let app = "{\n  \"newFileLocation\": \"folder\",\n  \"futureKey\": [1, 2]\n}";
        let workspace = "{\"main\":{\"id\":\"a\"}}";
        fs::write(obsidian.join("app.json"), app).unwrap();
        fs::write(obsidian.join("workspace.json"), workspace).unwrap();
        fs::write(obsidian.join("plugins/x/data.json"), "{}").unwrap();
        fs::write(dir.path.join("Note.md"), "hi\n").unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        assert_eq!(vault.read_config("obsidian/app.json").unwrap().as_deref(), Some(app));
        let next = "{\n  \"newFileLocation\": \"folder\",\n  \"futureKey\": [1, 2],\n  \"spellcheck\": false\n}";
        vault.write_config("obsidian/app.json", next, Some(Some(app))).unwrap();
        assert_eq!(fs::read_to_string(obsidian.join("app.json")).unwrap(), next);
        // A new Obsidian file goes into the existing folder; refused names write nothing.
        vault.write_config("obsidian/bookmarks.json", "{\"items\":[]}", Some(None)).unwrap();
        assert!(vault.write_config("obsidian/workspace.json", "{}", Some(None)).is_err());
        assert!(vault.write_config("obsidian/app.json", "{not json", Some(Some(next))).is_err());
        assert_eq!(fs::read_to_string(obsidian.join("app.json")).unwrap(), next);
        assert_eq!(fs::read_to_string(obsidian.join("workspace.json")).unwrap(), workspace);
        let mut names: Vec<_> = fs::read_dir(&obsidian)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        assert_eq!(names, ["app.json", "bookmarks.json", "plugins", "workspace.json"]);
        assert!(!dir.path.join(".grove").exists(), "an Obsidian write makes no .grove folder");
        assert!(vault.list_files().iter().all(|e| !e.path.starts_with(".obsidian")));
    }

    #[test]
    fn cinder_stays_hidden_and_foreign_config_reads_the_allowlist() {
        let dir = tmp_dir("foreign");
        fs::create_dir_all(dir.path.join(".cinder")).unwrap();
        fs::create_dir_all(dir.path.join("notes/.cinder")).unwrap();
        fs::create_dir_all(dir.path.join(".obsidian")).unwrap();
        let cinder = "{\"dailyFolder\":\"Daily\"}\n";
        let daily = "{\"folder\":\"Daily\"}\n";
        let templates = "{\"folder\":\"Templates\"}\n";
        let app = "{\"attachmentFolderPath\":\"Attachments\"}\n";
        fs::write(dir.path.join(".cinder/settings.json"), cinder).unwrap();
        fs::write(dir.path.join(".cinder/settings.md"), "cinder-only-token\n").unwrap();
        fs::write(dir.path.join(".cinder/README.md"), "see [[Visible]]\n").unwrap();
        fs::write(dir.path.join("notes/.cinder/hidden.md"), "nested-cinder-token\n").unwrap();
        fs::write(dir.path.join(".obsidian/daily-notes.json"), daily).unwrap();
        fs::write(dir.path.join(".obsidian/templates.json"), templates).unwrap();
        fs::write(dir.path.join(".obsidian/app.json"), app).unwrap();
        fs::write(dir.path.join(".obsidian/appearance.json"), "{\"theme\":\"moonstone\"}\n").unwrap();
        fs::write(dir.path.join("Visible.md"), "visible-token\n").unwrap();

        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let paths: Vec<_> = vault.list_files().into_iter().map(|e| e.path).collect();
        assert_eq!(paths, vec!["Visible.md".to_string(), "notes".to_string()]);
        assert!(vault.index.search("cinder-only-token", 10).is_empty());
        assert!(vault.index.search("nested-cinder-token", 10).is_empty());
        assert!(vault
            .index
            .search("visible-token", 10)
            .iter()
            .any(|hit| hit.path == "Visible.md"));
        assert!(vault.index.backlinks(&["Visible.md".into()]).is_empty());
        for path in [
            ".cinder/settings.md",
            ".cinder/README.md",
            ".cinder/settings.json",
            "notes/.cinder/hidden.md",
        ] {
            assert!(vault.read_note(path).is_err(), "{path} should be refused");
            assert!(vault.write_note(path, "nope").is_err(), "{path}");
        }
        assert!(vault.create_note(".cinder/New.md", "nope").is_err());
        assert!(vault.create_folder(".cinder/folder").is_err());
        assert!(!dir.path.join(".cinder/New.md").exists());

        assert_eq!(
            vault.read_foreign_config("cinder", "settings.json").unwrap().as_deref(),
            Some(cinder)
        );
        assert_eq!(
            vault.read_config("obsidian/daily-notes.json").unwrap().as_deref(),
            Some(daily)
        );
        assert_eq!(
            vault.read_config("obsidian/templates.json").unwrap().as_deref(),
            Some(templates)
        );
        assert_eq!(vault.read_config("obsidian/app.json").unwrap().as_deref(), Some(app));
        assert_eq!(vault.read_config("obsidian/hotkeys.json").unwrap(), None);
        // Missing is none, and a read does not create the folder or the file.
        assert_eq!(
            vault.read_foreign_config("cinder", "settings.json").unwrap().as_deref(),
            Some(cinder)
        );
        let empty = tmp_dir("foreign-missing");
        let empty_vault = Vault::open(empty.path.clone()).unwrap();
        assert_eq!(empty_vault.read_foreign_config("cinder", "settings.json").unwrap(), None);
        assert_eq!(
            empty_vault.read_config("obsidian/app.json").unwrap_err(),
            crate::fsutil::NO_OBSIDIAN
        );
        assert!(empty_vault.write_config("obsidian/app.json", "{}", Some(None)).is_err());
        assert!(!empty.path.join(".cinder").exists());
        assert!(!empty.path.join(".obsidian").exists());

        for (source, name) in [
            ("cinder", "settings.md"),
            ("cinder", "README.md"),
            ("cinder", "app.json"),
            ("obsidian", "settings.json"),
            ("obsidian", "appearance.json"),
            ("obsidian", "app.json"),
            ("obsidian", "community-plugins.json"),
            ("notion", "settings.json"),
            ("cinder", "../Visible.md"),
            ("", ""),
        ] {
            assert!(
                vault.read_foreign_config(source, name).is_err(),
                "{source}/{name} should be refused"
            );
        }
        assert_eq!(fs::read_to_string(dir.path.join(".cinder/settings.json")).unwrap(), cinder);
        assert_eq!(fs::read_to_string(dir.path.join(".cinder/README.md")).unwrap(), "see [[Visible]]\n");
        assert_eq!(
            fs::read_to_string(dir.path.join(".obsidian/appearance.json")).unwrap(),
            "{\"theme\":\"moonstone\"}\n"
        );

        fs::remove_file(dir.path.join(".cinder/settings.json")).unwrap();
        fs::create_dir(dir.path.join(".cinder/settings.json")).unwrap();
        assert!(vault.read_foreign_config("cinder", "settings.json").is_err());
        let huge = dir.path.join(".obsidian/templates.json");
        fs::File::create(&huge)
            .unwrap()
            .set_len(crate::fsutil::CONFIG_MAX_BYTES as u64 + 1)
            .unwrap();
        assert!(vault.read_config("obsidian/templates.json").is_err());
        assert_eq!(
            fs::metadata(&huge).unwrap().len(),
            crate::fsutil::CONFIG_MAX_BYTES as u64 + 1
        );
    }

    #[cfg(unix)]
    #[test]
    fn foreign_config_refuses_a_symlink_out_of_the_vault() {
        let dir = tmp_dir("foreign-vault-link");
        let outside = tmp_dir("foreign-vault-out");
        let secret = "{\"token\":\"outside-secret\"}\n";
        fs::write(outside.path.join("settings.json"), secret).unwrap();
        fs::write(outside.path.join("app.json"), secret).unwrap();
        std::os::unix::fs::symlink(&outside.path, dir.path.join(".cinder")).unwrap();
        fs::create_dir(dir.path.join(".obsidian")).unwrap();
        std::os::unix::fs::symlink(
            outside.path.join("app.json"),
            dir.path.join(".obsidian/app.json"),
        )
        .unwrap();
        fs::write(dir.path.join(".obsidian/daily-notes.json"), "{\"folder\":\"In\"}\n").unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        assert!(vault.read_foreign_config("cinder", "settings.json").is_err());
        assert!(vault.read_config("obsidian/app.json").is_err());
        assert!(vault.write_config("obsidian/app.json", "{}", Some(None)).is_err());
        assert_eq!(
            vault.read_config("obsidian/daily-notes.json").unwrap().as_deref(),
            Some("{\"folder\":\"In\"}\n")
        );
        assert_eq!(fs::read_to_string(outside.path.join("settings.json")).unwrap(), secret);
        assert_eq!(fs::read_to_string(outside.path.join("app.json")).unwrap(), secret);
        assert!(vault.list_files().is_empty());
    }

    #[test]
    fn read_file_bytes_reads_vault_images_only() {
        let dir = tmp_dir("bytes");
        fs::create_dir(dir.path.join("pics")).unwrap();
        fs::write(dir.path.join("pics").join("a.PNG"), [137, 80, 78, 71]).unwrap();
        fs::write(dir.path.join("Note.md"), "text").unwrap();
        fs::create_dir(dir.path.join(".grove")).unwrap();
        fs::write(dir.path.join(".grove").join("x.png"), [1]).unwrap();
        let outside = tmp_dir("bytes-outside");
        fs::write(outside.path.join("secret.png"), [2]).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path.join("secret.png"), dir.path.join("link.png"))
            .unwrap();
        // Bigger than the cap, without writing 20 MB.
        fs::File::create(dir.path.join("huge.png"))
            .unwrap()
            .set_len(IMAGE_MAX_BYTES + 1)
            .unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        assert_eq!(
            vault.read_file_bytes("pics/a.PNG").unwrap(),
            vec![137, 80, 78, 71]
        );
        assert!(vault.read_file_bytes("Note.md").is_err(), "not an image");
        assert!(vault.read_file_bytes("pics/../../x.png").is_err());
        assert!(vault.read_file_bytes("/etc/x.png").is_err());
        assert!(vault.read_file_bytes(".grove/x.png").is_err());
        assert!(vault.read_file_bytes("missing.png").is_err());
        assert!(vault.read_file_bytes("pics").is_err());
        assert!(vault.read_file_bytes("huge.png").is_err());
        #[cfg(unix)]
        assert!(
            vault.read_file_bytes("link.png").is_err(),
            "a symlink out of the vault"
        );
    }

    #[test]
    fn read_file_bytes_reads_media_that_matches_its_header() {
        let dir = tmp_dir("media-bytes");
        let ok: &[(&str, &[u8])] = &[
            ("notes/a.pdf", b"%PDF-1.4"),
            ("clip.mp3", b"ID3\x03"),
            ("frame.mp3", b"\xff\xfb\x90\x00"),
            ("sound.wav", b"RIFF\x00\x00\x00\x00WAVE"),
            ("song.ogg", b"OggS"),
            ("song.oga", b"OggS"),
            ("song.opus", b"OggS"),
            ("song.flac", b"fLaC"),
            ("voice.aac", b"\xff\xf1\x50\x80"),
            ("voice.m4a", b"\x00\x00\x00\x18ftyp"),
            ("movie.mp4", b"\x00\x00\x00\x18ftypisom"),
            ("movie.MP4", b"\x00\x00\x00\x18ftypisom"),
            ("movie.m4v", b"\x00\x00\x00\x08moov"),
            ("movie.mov", b"\x00\x00\x00\x08mdat"),
            ("movie.webm", &[0x1a, 0x45, 0xdf, 0xa3]),
            ("movie.ogv", b"OggS"),
        ];
        for (path, bytes) in ok {
            if let Some(parent) = Path::new(path).parent() {
                if !parent.as_os_str().is_empty() {
                    fs::create_dir_all(dir.path.join(parent)).unwrap();
                }
            }
            fs::write(dir.path.join(path), bytes).unwrap();
        }
        fs::write(dir.path.join("script.mp3"), b"<script>alert(1)</script>").unwrap();
        fs::write(dir.path.join("bang.mp4"), b"#!/bin/sh\n").unwrap();
        fs::write(dir.path.join("bom.html.pdf"), b"\xef\xbb\xbf\n  <html>").unwrap();
        fs::write(dir.path.join("empty.pdf"), b"").unwrap();
        fs::write(dir.path.join("wrong.mp4"), &[0x1a, 0x45, 0xdf, 0xa3]).unwrap();
        fs::write(dir.path.join("avi.wav"), b"RIFF\x00\x00\x00\x00AVI ").unwrap();
        fs::write(dir.path.join("Note.md"), b"%PDF").unwrap();
        fs::create_dir(dir.path.join(".grove")).unwrap();
        fs::write(dir.path.join(".grove").join("x.mp3"), b"ID3").unwrap();
        fs::File::create(dir.path.join("huge.mp4"))
            .unwrap()
            .set_len(IMAGE_MAX_BYTES + 1)
            .unwrap();
        let outside = tmp_dir("media-bytes-out");
        fs::write(outside.path.join("secret.mp3"), b"ID3").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path.join("secret.mp3"), dir.path.join("link.mp3")).unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        for (path, bytes) in ok {
            assert_eq!(vault.read_file_bytes(path).unwrap(), *bytes, "{path}");
        }
        for path in ["script.mp3", "bang.mp4", "bom.html.pdf", "empty.pdf", "wrong.mp4", "avi.wav"] {
            assert_eq!(
                vault.read_file_bytes(path).unwrap_err(),
                format!("not a media file: {path}")
            );
        }
        assert!(vault.read_file_bytes("Note.md").unwrap_err().contains("not an image"));
        assert!(vault.read_file_bytes("huge.mp4").unwrap_err().contains("too large"));
        assert!(vault.read_file_bytes(".grove/x.mp3").is_err());
        assert!(vault.read_file_bytes("pics/../../x.mp3").is_err());
        #[cfg(unix)]
        assert!(vault.read_file_bytes("link.mp3").is_err(), "a symlink out of the vault");
    }

    #[test]
    fn byte_open_uses_this_targets_nonblocking_flag() {
        let flag = o_nonblock();
        #[cfg(any(target_os = "linux", target_os = "android"))]
        {
            let expected = if cfg!(any(
                target_arch = "mips",
                target_arch = "mips32r6",
                target_arch = "mips64",
                target_arch = "mips64r6",
            )) {
                128
            } else if cfg!(any(target_arch = "sparc", target_arch = "sparc64")) {
                0x4000
            } else {
                0x800
            };
            assert_eq!(flag, Some(expected));
        }
        #[cfg(any(
            target_os = "macos",
            target_os = "ios",
            target_os = "tvos",
            target_os = "watchos",
            target_os = "visionos",
            target_os = "freebsd",
            target_os = "openbsd",
            target_os = "netbsd",
            target_os = "dragonfly",
        ))]
        assert_eq!(flag, Some(0x4));
        #[cfg(not(unix))]
        assert_eq!(flag, None);
    }

    /// A media or image path replaced with a FIFO must return. The old note read
    /// checked `is_file` before opening; this command holds the vault read lock.
    #[cfg(unix)]
    #[test]
    fn read_file_bytes_does_not_block_on_a_fifo() {
        let dir = tmp_dir("fifo-bytes");
        let vault = Vault::open(dir.path.clone()).unwrap();
        let clip = dir.path.join("clip.mp3");
        let shot = dir.path.join("shot.png");
        for node in [&clip, &shot] {
            let status = std::process::Command::new("mkfifo").arg(node).status().unwrap();
            assert!(status.success(), "mkfifo {}", node.display());
        }
        std::os::unix::fs::symlink(&clip, dir.path.join("link.mp3")).unwrap();
        let expect_refused = |rel: &str, node: &Path| {
            let (tx, rx) = std::sync::mpsc::channel();
            let rel = rel.to_string();
            std::thread::scope(|scope| {
                scope.spawn(|| {
                    let result = vault.read_file_bytes(&rel);
                    let _ = tx.send(result.map(|bytes| bytes.len()));
                });
                match rx.recv_timeout(Duration::from_secs(2)) {
                    Ok(Err(msg)) => assert!(
                        msg.contains("no such file"),
                        "{rel}: {msg}"
                    ),
                    Ok(Ok(n)) => panic!("{rel} was read as a file ({n} bytes)"),
                    Err(_) => {
                        // Unblock a stuck open so this test can finish, then fail.
                        let _ = fs::OpenOptions::new().write(true).open(node);
                        panic!("{rel} blocked in read_file_bytes");
                    }
                }
            });
        };
        expect_refused("clip.mp3", &clip);
        expect_refused("shot.png", &shot);
        expect_refused("link.mp3", &clip);
        fs::write(dir.path.join("ok.mp3"), b"ID3\x03").unwrap();
        assert_eq!(vault.read_file_bytes("ok.mp3").unwrap(), b"ID3\x03");
    }

    #[test]
    fn write_file_bytes_stays_inside_the_vault() {
        let dir = tmp_dir("attach");
        let outside = tmp_dir("attach-out");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&outside.path, dir.path.join("out")).unwrap();
        #[cfg(not(unix))]
        let _ = outside;
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let png = vec![137, 80, 78, 71];
        let made = vault
            .write_file_bytes("Pasted image 20261023201500.png", &png)
            .unwrap();
        assert_eq!(made.path, "Pasted image 20261023201500.png");
        assert!(!made.is_dir);
        assert_eq!(
            fs::read(dir.path.join("Pasted image 20261023201500.png")).unwrap(),
            png
        );
        assert_eq!(
            vault.read_file_bytes("Pasted image 20261023201500.png").unwrap(),
            png
        );
        assert!(listed(&vault, "Pasted image 20261023201500.png").size >= 4);
        // Does not overwrite.
        assert!(vault
            .write_file_bytes("Pasted image 20261023201500.png", &[1])
            .is_err());
        assert_eq!(
            fs::read(dir.path.join("Pasted image 20261023201500.png")).unwrap(),
            png
        );
        // Parents are created and listed. Empty bytes and a non-image are allowed.
        let nested = vault.write_file_bytes("pics/shot.png", &[]).unwrap();
        assert_eq!(nested.path, "pics/shot.png");
        assert!(dir.path.join("pics").join("shot.png").is_file());
        assert!(listed(&vault, "pics").is_dir);
        assert_eq!(vault.read_file_bytes("pics/shot.png").unwrap(), Vec::<u8>::new());
        vault.write_file_bytes("notes/file.pdf", b"%PDF").unwrap();
        assert!(dir.path.join("notes").join("file.pdf").is_file());
        assert_eq!(vault.read_file_bytes("notes/file.pdf").unwrap(), b"%PDF");
        vault.write_file_bytes("notes/run.sh", b"#!/bin/sh\n").unwrap();
        assert!(
            vault.read_file_bytes("notes/run.sh").unwrap_err().contains("not an image"),
            "a script is not a media file"
        );
        assert!(vault.write_file_bytes("../x.png", &[1]).is_err());
        assert!(vault.write_file_bytes("/etc/x.png", &[1]).is_err());
        assert!(vault.write_file_bytes(".grove/x.png", &[1]).is_err());
        assert!(vault.write_file_bytes(".obsidian/x.png", &[1]).is_err());
        assert!(vault.write_file_bytes(".git/x.png", &[1]).is_err());
        assert!(vault.write_file_bytes(".trash/x.png", &[1]).is_err());
        assert!(vault
            .write_file_bytes("huge.png", &vec![0; IMAGE_MAX_BYTES as usize + 1])
            .is_err());
        assert!(!dir.path.join("huge.png").exists());
        #[cfg(unix)]
        assert!(
            vault.write_file_bytes("out/secret.png", &[1]).is_err(),
            "a symlink out of the vault"
        );
        #[cfg(unix)]
        assert!(!outside.path.join("secret.png").exists());
    }

    #[test]
    fn replace_file_bytes_overwrites_a_file_but_not_a_folder() {
        let dir = tmp_dir("replace");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        vault.write_file_bytes("Sketch.png", &[1, 2]).unwrap();
        let (again, replaced) = vault
            .replace_file_bytes("Sketch.png", &[137, 80, 78, 71])
            .unwrap();
        assert_eq!(again.path, "Sketch.png");
        assert!(replaced);
        assert_eq!(fs::read(dir.path.join("Sketch.png")).unwrap(), [137, 80, 78, 71]);
        assert!(listed(&vault, "Sketch.png").size >= 4);
        // A new path works as well, and the same checks as write_file_bytes apply.
        assert!(!vault.replace_file_bytes("out/New.png", &[1]).unwrap().1);
        assert!(dir.path.join("out").join("New.png").is_file());
        fs::create_dir(dir.path.join("Folder.png")).unwrap();
        assert!(vault.replace_file_bytes("Folder.png", &[1]).is_err());
        assert!(vault.replace_file_bytes("../x.png", &[1]).is_err());
        assert!(vault.replace_file_bytes(".grove/x.png", &[1]).is_err());
        assert!(vault
            .replace_file_bytes("Sketch.png", &vec![0; IMAGE_MAX_BYTES as usize + 1])
            .is_err());
        assert_eq!(fs::read(dir.path.join("Sketch.png")).unwrap(), [137, 80, 78, 71]);
    }

    #[test]
    fn create_folder_makes_an_empty_listed_folder_once() {
        let dir = tmp_dir("folder");
        fs::create_dir(dir.path.join("sub")).unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let made = vault.create_folder("sub/Untitled").unwrap();
        assert_eq!(made.path, "sub/Untitled");
        assert!(made.is_dir);
        assert!(dir.path.join("sub").join("Untitled").is_dir());
        assert!(listed(&vault, "sub/Untitled").is_dir);
        assert!(vault.create_folder("sub/Untitled").is_err());
        assert!(vault.create_folder("../outside").is_err());
        assert!(vault.create_folder(".obsidian/x").is_err());
    }

    #[test]
    fn create_folder_indexes_missing_parents() {
        let dir = tmp_dir("folder-parents");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let made = vault.create_folder("new/deeper/leaf").unwrap();
        assert_eq!(made.path, "new/deeper/leaf");
        let files = vault.list_files();
        for path in ["new", "new/deeper", "new/deeper/leaf"] {
            assert!(
                files.iter().any(|e| e.path == path && e.is_dir),
                "{path} should be listed as a folder"
            );
        }
    }

    #[test]
    fn create_of_a_known_path_is_a_modify() {
        let dir = tmp_dir("norm");
        fs::write(dir.path.join("a.md"), "x").unwrap();
        let vault = Vault::open(dir.path.clone()).unwrap();
        let changes = vec![VaultChanged {
            kind: ChangeKind::Create,
            paths: vec!["a.md".into(), "b.md".into()],
        }];
        let out = vault.normalize(changes);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].kind, ChangeKind::Create);
        assert_eq!(out[0].paths, vec!["b.md".to_string()]);
        assert_eq!(out[1].kind, ChangeKind::Modify);
        assert_eq!(out[1].paths, vec!["a.md".to_string()]);
    }

    /// S1208 SF review r2 (Windows): a program that has the note open for writing, sharing delete
    /// as most programs do. Grove cannot hold the note against that handle, so it leaves the note
    /// where it is (review r6: the hold comes before the move, review r7: the message says so) and
    /// writes nothing, and what the program writes afterwards lands in the note. Saves and
    /// restores alike. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_writer_holding_the_note_keeps_what_it_writes_later_on_windows() {
        use std::io::{Seek, Write};
        let _hooks = SaveHooks;
        let dir = tmp_dir("held-writer");
        let note = dir.path.join("A.md");
        fs::write(&note, "seen\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let mut writer = fs::OpenOptions::new().write(true).open(&note).unwrap();
        let err = based(&mut vault, "A.md", "mine\n", "seen\n").unwrap_err();
        assert!(err.contains("open in another program") && err.contains("left as it was"), "{err}");
        writer.rewind().unwrap();
        writer.write_all(b"late\n").unwrap();
        drop(writer);
        assert_eq!(fs::read_to_string(&note).unwrap(), "late\n");
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());

        let version = vault.note_version("A.md").unwrap().unwrap();
        let mut writer = fs::OpenOptions::new().write(true).open(&note).unwrap();
        let err = vault.write_note_expected("A.md", "restored", Some(version), &[], &mut |_, _| Ok(())).err().unwrap();
        assert!(err.contains("open in another program") && err.contains("left as it was"), "{err}");
        writer.rewind().unwrap();
        writer.write_all(b"later\n").unwrap();
        drop(writer);
        assert_eq!(fs::read_to_string(&note).unwrap(), "later\n");
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
    }

    /// S1208 SF review r8 (Windows): a rename and a move to the trash open the entry once and move
    /// it through that handle; meanwhile no other program can move or delete it, so the entry moved
    /// is the one checked. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_rename_and_a_trash_move_the_entry_they_checked_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("entry-taken");
        fs::write(dir.path.join("A.md"), "mine\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let tried = std::rc::Rc::new(std::cell::Cell::new(0));
        for (from, to) in [("A.md", Some("B.md")), ("B.md", None)] {
            let (seen, path) = (std::rc::Rc::clone(&tried), dir.path.join(from));
            fsutil::on_step(
                "entry-taken",
                Some(Box::new(move |_| {
                    assert!(fs::rename(&path, path.with_file_name("away.md")).is_err(), "moved while held");
                    assert!(fs::remove_file(&path).is_err(), "deleted while held");
                    seen.set(seen.get() + 1);
                })),
            );
            match to {
                Some(to) => vault.rename_path(from, to).unwrap(),
                None => vault.delete_path(from, false).unwrap(),
            }
        }
        assert_eq!(tried.get(), 2);
        assert!(!dir.path.join("A.md").exists() && !dir.path.join("B.md").exists() && !dir.path.join("away.md").exists());
        let trashed = fs::read_dir(dir.path.join(".trash")).unwrap().flatten().map(|e| e.path()).collect::<Vec<_>>();
        assert_eq!(trashed.len(), 1, "{trashed:?}");
        assert_eq!(fs::read_to_string(&trashed[0]).unwrap(), "mine\n");
    }

    /// S1208 SF review r8 (Windows): an attachment Grove was asked to replace is created only while
    /// its name is free when nothing was there, and otherwise replaces exactly the file it found,
    /// held from the check on. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn an_attachment_replacement_replaces_only_the_file_it_found_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("attach-replace");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let target = dir.path.join("img.png");
        let planted = target.clone();
        fsutil::before_rename(Some(Box::new(move |_| fs::write(&planted, b"theirs").unwrap())));
        let err = vault.replace_file_bytes("img.png", b"mine").unwrap_err();
        assert!(err.contains("already exists"), "{err}");
        assert_eq!(fs::read(&target).unwrap(), b"theirs");
        // S1208 SF review r9: the file found is set aside through its hold before the new one goes
        // in, and stays held there: it cannot be written to or removed meanwhile.
        let (folder, gone, tried) = (dir.path.clone(), target.clone(), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&tried);
        fsutil::before_rename(Some(Box::new(move |_| {
            assert!(!gone.exists(), "the old file was not set aside");
            let [aside] = <[_; 1]>::try_from(asides_in(&folder)).expect("one aside");
            let aside = folder.join(aside);
            assert_eq!(fs::read(&aside).unwrap(), b"theirs");
            assert!(fs::OpenOptions::new().write(true).open(&aside).is_err(), "written while held");
            assert!(fs::remove_file(&aside).is_err(), "removed while held");
            seen.set(true);
        })));
        let (_, replaced) = vault.replace_file_bytes("img.png", b"mine").unwrap();
        assert!(replaced && tried.get());
        assert_eq!(fs::read(&target).unwrap(), b"mine");
        assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty());
        // S1208 SF review r10: when the old file is let go, the new one is in and held: it cannot
        // be moved or removed at that moment, so the old one is never removed for a file not there.
        fsutil::before_rename(None);
        let (folder, new, retired) = (dir.path.clone(), target.clone(), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&retired);
        fsutil::on_step(
            "attachment-retire",
            Some(Box::new(move |_| {
                assert_eq!(fs::read(&new).unwrap(), b"newer");
                assert!(fs::remove_file(&new).is_err(), "the new file was removed");
                assert!(fs::rename(&new, new.with_file_name("moved.png")).is_err(), "the new file was moved");
                assert_eq!(asides_in(&folder).len(), 1, "the old file is still aside");
                seen.set(true);
            })),
        );
        vault.replace_file_bytes("img.png", b"newer").unwrap();
        assert!(retired.get());
        assert_eq!(fs::read(&target).unwrap(), b"newer");
        assert!(asides_in(&dir.path).is_empty());
    }

    /// Tests (S1208 SF review r12): a restore of `A.md` (read as `old`) whose note another writer
    /// replaces with an approved version only once the restore has started (at `before-aside`, past
    /// the version check), with File recovery storing (`stores`) or refusing it, and, when `taken`,
    /// a third version put at the path while it is empty. The outcome, the number of times the
    /// approved version was offered, the note's text, and the conflicted copies' texts.
    #[cfg(windows)]
    fn approved_restore(label: &str, stores: bool, taken: bool) -> (NoteWrite, usize, String, Vec<String>) {
        let dir = tmp_dir(label);
        let note = dir.path.join("A.md");
        fs::write(&note, "old\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        fsutil::on_step("before-aside", Some(Box::new(|path| fs::write(path, "approved text\n").unwrap())));
        if taken {
            let planted = note.clone();
            fsutil::on_step("aside-held", Some(Box::new(move |_| fs::write(&planted, "a third version\n").unwrap())));
        }
        let calls = std::rc::Rc::new(std::cell::Cell::new(0));
        let counted = std::rc::Rc::clone(&calls);
        let mut preserve = move |_: &str, text: &str| -> Result<(), String> {
            assert_eq!(text, "approved text\n");
            counted.set(counted.get() + 1);
            if stores { Ok(()) } else { Err("full".into()) }
        };
        let written = vault.write_note_expected("A.md", "restored\n", Some(version), &["approved text\n".into()], &mut preserve).unwrap();
        fsutil::on_step("before-aside", None);
        fsutil::on_step("aside-held", None);
        let copies = fs::read_dir(&dir.path).unwrap().flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().contains("conflicted copy")).map(|p| fs::read_to_string(p).unwrap()).collect();
        (written, calls.get(), fs::read_to_string(&note).unwrap(), copies)
    }

    /// S1208 SF review r11, r12 (Windows): a restore whose note became an approved version (not the
    /// expected one) after it started, and that cannot store that version in File recovery now,
    /// still restores, and keeps that version as a conflicted copy instead of letting it go on the
    /// list's word. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_restore_keeps_an_approved_version_it_could_not_store_on_windows() {
        let _hooks = SaveHooks;
        let (written, calls, note, copies) = approved_restore("restore-approved-ok", false, false);
        assert!(matches!(written, NoteWrite::Saved));
        assert_eq!(calls, 1, "the version set aside was not offered to File recovery");
        assert_eq!(note, "restored\n");
        assert_eq!(copies, vec!["approved text\n".to_string()]);
    }

    /// S1208 SF review r12 (Windows): the same restore, File recovery storing the approved version:
    /// it is let go only after that, while the restored note is held (it cannot be written to or
    /// removed when the version set aside is released), and no copy is left. Compiled, not run, on
    /// Linux.
    #[cfg(windows)]
    #[test]
    fn a_restore_stores_an_approved_version_and_holds_the_restored_note_on_windows() {
        let _hooks = SaveHooks;
        let tried = std::rc::Rc::new(std::cell::Cell::new(false));
        let seen = std::rc::Rc::clone(&tried);
        fsutil::on_step(
            "restore-retire",
            Some(Box::new(move |path| {
                assert_eq!(fs::read_to_string(path).unwrap(), "restored\n");
                assert!(fs::OpenOptions::new().write(true).open(path).is_err(), "the restored note was written to");
                assert!(fs::remove_file(path).is_err(), "the restored note was removed");
                seen.set(true);
            })),
        );
        let (written, calls, note, copies) = approved_restore("restore-approved-stored", true, false);
        assert!(matches!(written, NoteWrite::Saved));
        assert!(tried.get());
        assert_eq!(calls, 1);
        assert_eq!(note, "restored\n");
        assert!(copies.is_empty(), "{copies:?}");
    }

    /// S1208 SF review r10, r12 (Windows): a restore whose note became an approved version after it
    /// started and whose publish then fails because another file took the path keeps that version
    /// when it cannot store it in File recovery, instead of letting it go on the list's word.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_failed_restore_keeps_an_approved_version_it_could_not_store_on_windows() {
        let _hooks = SaveHooks;
        let (written, calls, note, copies) = approved_restore("restore-approved", false, true);
        assert!(matches!(written, NoteWrite::Conflict { .. }));
        assert_eq!(calls, 1, "the version set aside was not offered to File recovery");
        assert_eq!(note, "a third version\n");
        assert_eq!(copies, vec!["approved text\n".to_string()]);
    }

    /// S1208 SF review r9 (Windows): when the new attachment cannot be put in after the old one was
    /// selected and set aside, the old one goes back, as it was. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_failed_attachment_replacement_puts_the_old_file_back_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("attach-fail");
        let target = dir.path.join("img.png");
        fs::write(&target, b"old").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::fail_step("publish-staged", Some(5));
        let err = vault.replace_file_bytes("img.png", b"new").unwrap_err();
        assert!(err.contains("put back"), "{err}");
        assert_eq!(fs::read(&target).unwrap(), b"old");
        assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty());
        // And when another file takes the name first, the old one is kept beside it as a copy.
        let planted = target.clone();
        fsutil::before_rename(Some(Box::new(move |_| fs::write(&planted, b"theirs").unwrap())));
        let err = vault.replace_file_bytes("img.png", b"new").unwrap_err();
        assert!(err.contains("already exists") && err.contains("kept at"), "{err}");
        assert_eq!(fs::read(&target).unwrap(), b"theirs");
        let copies: Vec<_> = fs::read_dir(&dir.path).unwrap().flatten().map(|e| e.path()).filter(|p| p.to_string_lossy().contains("conflicted copy")).collect();
        assert_eq!(copies.len(), 1, "{copies:?}");
        assert_eq!(fs::read(&copies[0]).unwrap(), b"old");
    }

    /// S1208 SF review r8 (Windows): the startup walk goes into a folder only while it is the
    /// folder it listed; one put at its name after the listing is skipped, temps and all.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn the_startup_walk_skips_a_folder_replaced_after_its_listing_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("walk-replaced");
        let outside = tmp_dir("walk-replaced-out");
        fs::create_dir(dir.path.join("Sub")).unwrap();
        let dead = fsutil::dead_temp("A.md", 7);
        let (sub, away, name) = (dir.path.join("Sub"), outside.path.join("Sub"), dead.clone());
        fsutil::on_step(
            "listed",
            Some(Box::new(move |_| {
                fs::rename(&sub, &away).unwrap();
                fs::create_dir(&sub).unwrap();
                fs::write(sub.join(&name), "temp").unwrap();
            })),
        );
        assert_eq!(fsutil::sweep_temps(&dir.path).unwrap(), 0);
        assert!(dir.path.join("Sub").join(&dead).exists());
    }

    /// S1208 SF review r9 (Windows): the whole restore, through the bridge's `preserve_guarded`: when
    /// the version it set aside is released, the snapshot holding that version is still held (it
    /// cannot be written to or removed), its history folder cannot be moved, and maintenance on a
    /// zero budget leaves it. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_restore_keeps_its_stored_version_protected_until_the_aside_is_released_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("restore-guard");
        let hist = tmp_dir("restore-guard-store");
        let note = dir.path.join("A.md");
        fs::write(&note, "old\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        fs::write(&note, "theirs, saved meanwhile\n").unwrap();
        let store = crate::history::Store::at(hist.path.clone(), dir.path.clone());
        let policy = crate::history::Policy { interval_ms: 0, ..crate::history::Policy::default() };
        let folder = hist.path.join("notes").join("A.md");
        let maintained = crate::history::Store::at(hist.path.clone(), dir.path.clone());
        let (at, tried) = (folder.clone(), std::rc::Rc::new(std::cell::Cell::new(false)));
        let seen = std::rc::Rc::clone(&tried);
        fsutil::on_step(
            "restore-retire",
            Some(Box::new(move |_| {
                let snap = at.join("1000.snap");
                assert_eq!(fs::read_to_string(&snap).unwrap(), "theirs, saved meanwhile\n");
                assert!(fs::OpenOptions::new().write(true).open(&snap).is_err(), "written");
                assert!(fs::remove_file(&snap).is_err(), "removed");
                assert!(fs::rename(&at, at.with_file_name("moved")).is_err(), "the history moved");
                let none = crate::history::Policy { max_total_bytes: 0, max_entries: 0, ..crate::history::Policy::default() };
                crate::history::maintain(&maintained, 5000, &none).unwrap();
                assert!(snap.exists(), "pruned before the aside was released");
                seen.set(true);
            })),
        );
        let mut guards = Vec::new();
        let mut stored = |rel: &str, text: &str| crate::history::preserve_guarded(&store, rel, text, 1000, &policy).map(|guard| guards.push(guard));
        let written = vault.write_note_expected("A.md", "restored\n", Some(version), &[], &mut stored).unwrap();
        assert!(matches!(written, NoteWrite::Saved), "the restore did not go in");
        assert!(tried.get(), "the aside was never released");
        drop(guards);
        assert_eq!(fs::read_to_string(&note).unwrap(), "restored\n");
        assert!(asides_in(&dir.path).is_empty());
    }

    /// S1208 SF review r7 (Windows): a restore that finds a version saved meanwhile stores it in File
    /// recovery through a temp held from its creation. A snapshot that appears at the number the
    /// version was to take stays as it is, the version takes the next number, and only then is the
    /// note restored. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_restore_stores_the_version_it_displaces_without_replacing_a_snapshot_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("restore-history");
        let hist = tmp_dir("restore-history-store");
        let note = dir.path.join("A.md");
        fs::write(&note, "old\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let version = vault.note_version("A.md").unwrap().unwrap();
        fs::write(&note, "theirs, saved meanwhile\n").unwrap();
        fn files(dir: &Path, out: &mut Vec<PathBuf>) {
            for entry in fs::read_dir(dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() { files(&path, out) } else { out.push(path) }
            }
        }
        let (root, planted) = (hist.path.clone(), std::rc::Rc::new(std::cell::Cell::new(0)));
        let seen = std::rc::Rc::clone(&planted);
        fsutil::on_step(
            "history-staged",
            Some(Box::new(move |tmp| {
                let mut all = Vec::new();
                files(&root, &mut all);
                let temp = all.into_iter().find(|f| f.file_name() == tmp.file_name()).expect("the staged temp");
                assert!(fs::OpenOptions::new().write(true).open(&temp).is_err(), "written");
                assert!(fs::remove_file(&temp).is_err(), "removed");
                fs::write(temp.with_file_name("1000.snap"), "planted").unwrap();
                seen.set(seen.get() + 1);
            })),
        );
        let store = crate::history::Store::at(hist.path.clone(), dir.path.clone());
        let policy = crate::history::Policy { interval_ms: 0, ..crate::history::Policy::default() };
        let mut stored = |rel: &str, text: &str| crate::history::preserve(&store, rel, text, 1000, &policy);
        let written = vault.write_note_expected("A.md", "restored\n", Some(version), &[], &mut stored).unwrap();
        assert!(matches!(written, NoteWrite::Saved), "the restore did not go in");
        assert_eq!(planted.get(), 1);
        assert_eq!(fs::read_to_string(&note).unwrap(), "restored\n");
        let mut all = Vec::new();
        files(&hist.path, &mut all);
        let snap = |id: u64| all.iter().find(|f| f.ends_with(format!("{id}.snap"))).map(|f| fs::read_to_string(f).unwrap());
        assert_eq!(snap(1000).as_deref(), Some("planted"));
        assert_eq!(snap(1001).as_deref(), Some("theirs, saved meanwhile\n"));
        assert!(!all.iter().any(|f| f.extension().is_some_and(|e| e == "tmp")), "{all:?}");
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
    }

    /// S1208 SF review r2 (Windows): while Grove holds the aside, no other program can open it for
    /// writing, move it or delete it. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_held_aside_cannot_be_written_moved_or_deleted_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("held-aside");
        let note = dir.path.join("A.md");
        fs::write(&note, "seen\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let refused = std::rc::Rc::new(std::cell::Cell::new(false));
        let seen = std::rc::Rc::clone(&refused);
        fsutil::on_step(
            "aside-held",
            Some(Box::new(move |aside| {
                let write = fs::OpenOptions::new().write(true).open(aside);
                let moved = fs::rename(aside, aside.with_file_name("elsewhere.md"));
                let removed = fs::remove_file(aside);
                seen.set(write.is_err() && moved.is_err() && removed.is_err());
            })),
        );
        assert_eq!(based(&mut vault, "A.md", "mine\n", "seen\n"), Ok(BasedWrite::Saved));
        assert!(refused.get());
        assert_eq!(fs::read_to_string(&note).unwrap(), "mine\n");
        assert!(asides_in(&dir.path).is_empty() && !dir.path.join("elsewhere.md").exists());
    }

    /// S1208 SF review r2 (Windows): a short vault root is kept plain and a long note under it
    /// canonicalizes to its `\\?\` form; both are still inside the vault, for a note that exists
    /// and for a new one under a long folder. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn notes_under_a_long_folder_are_inside_a_short_vault_on_windows() {
        let dir = tmp_dir("long-folder");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let folder = (0..6).map(|i| format!("folder-{i}-{}", "x".repeat(40))).collect::<Vec<_>>().join("/");
        fs::create_dir_all(dir.path.join(&folder)).unwrap();
        fs::write(dir.path.join(&folder).join("A.md"), "long").unwrap();
        assert!(dir.path.join(&folder).join("A.md").as_os_str().len() > 260);
        assert_eq!(vault.read_note(&format!("{folder}/A.md")).unwrap(), "long");
        vault.create_note(&format!("{folder}/B.md"), "new").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join(&folder).join("B.md")).unwrap(), "new");
    }

    /// S1208 SF review r5 (Windows): the walks at vault open (temp sweep, recovery) hold each folder
    /// before they list it, and the folder below before they walk it. A folder swapped for a
    /// junction to a folder outside after it was listed is not walked: a dead temp there and an
    /// aside whose note holds its bytes are both left. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_folder_swapped_after_it_was_listed_is_not_walked_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("walk-swap");
        let outside = tmp_dir("walk-outside");
        let me = fsutil::machine_tag().expect("this machine has an id");
        fs::create_dir(dir.path.join("sub")).unwrap();
        // A temp this PC's sweep would remove if it walked there (S1208 SF review r7).
        fs::write(outside.path.join(fsutil::dead_temp("A.md", 5)), "temp").unwrap();
        fs::write(outside.path.join(format!(".A.md.{me}.{}.4000000000.12{}", fsutil::seal(b"grove placeholder 12 12\n"), fsutil::ASIDE_MARK)), "the note\n").unwrap();
        fs::write(outside.path.join("A.md"), "the note\n").unwrap();
        let before = all_files(&outside.path);
        let swap = |vault: PathBuf, target: PathBuf| -> Box<dyn FnMut(&Path)> {
            Box::new(move |_| {
                fs::rename(vault.join("sub"), vault.join("sub-moved")).unwrap();
                fsutil::junction(&target, &vault.join("sub"));
            })
        };
        let restore = |vault: &Path| {
            fs::remove_dir(vault.join("sub")).unwrap();
            fs::rename(vault.join("sub-moved"), vault.join("sub")).unwrap();
        };
        fsutil::on_step("listed", Some(swap(dir.path.clone(), outside.path.clone())));
        assert_eq!(fsutil::sweep_temps(&dir.path).unwrap(), 0);
        assert_eq!(all_files(&outside.path), before);
        restore(&dir.path);
        fsutil::on_step("listed", Some(swap(dir.path.clone(), outside.path.clone())));
        let done = fsutil::recover_asides(&dir.path).unwrap();
        assert!(done.is_empty(), "{done:?}");
        assert_eq!(all_files(&outside.path), before);
        restore(&dir.path);
    }

    /// S1208 SF review r5 (Windows): an empty folder a change is made in is turned into a junction
    /// to a folder outside where it is, after Grove held it. The change's file calls go through the
    /// held handle, never the folder's path again, so nothing lands outside: a rename into it, and
    /// a new note in it. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn an_empty_held_folder_turned_into_a_junction_does_not_redirect_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("inplace-vault");
        let outside = tmp_dir("inplace-outside");
        fs::create_dir(dir.path.join("dest")).unwrap();
        fs::create_dir(dir.path.join("empty")).unwrap();
        fs::write(dir.path.join("A.md"), "mine\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        // "anchored" fires once each folder is held: for the rename, first the folder moved from,
        // then the one moved to, which is the one converted.
        // S1208 SF review r6: each conversion is checked to have happened, and the vault is checked
        // afterwards: the change either refused (and the note is where it was) or landed in the
        // converted folder itself, never outside.
        let converted = std::rc::Rc::new(std::cell::Cell::new(0));
        let (dest, target, seen) = (dir.path.join("dest"), outside.path.clone(), std::rc::Rc::clone(&converted));
        fsutil::on_step(
            "anchored",
            Some(Box::new(move |_| {
                let (dest, target, seen) = (dest.clone(), target.clone(), std::rc::Rc::clone(&seen));
                fsutil::on_step(
                    "anchored",
                    Some(Box::new(move |_| {
                        crate::win::make_junction_in_place(&dest, &target).unwrap();
                        seen.set(seen.get() + 1);
                    })),
                );
            })),
        );
        // S1208 SF review r7: each converted folder's own entries are read through a handle on the
        // folder taken before the conversion (relative opens through it are not redirected), so
        // what the change put there, or that it put nothing there, is checked.
        let dest_dir = crate::win::open_folder(&dir.path.join("dest")).unwrap();
        let empty_dir = crate::win::open_folder(&dir.path.join("empty")).unwrap();
        let held_bytes = |folder: &std::fs::File, name: &str| -> Option<Vec<u8>> {
            let mut file = crate::win::open_file_at(folder, std::ffi::OsStr::new(name)).ok()?;
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut file, &mut bytes).ok()?;
            Some(bytes)
        };
        match vault.rename_path("A.md", "dest/A.md") {
            Ok(()) => {
                assert!(!dir.path.join("A.md").exists());
                assert_eq!(held_bytes(&dest_dir, "A.md").as_deref(), Some(&b"mine\n"[..]));
            }
            Err(err) => {
                assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n", "{err}");
                assert_eq!(held_bytes(&dest_dir, "A.md"), None, "{err}");
            }
        }
        assert_eq!(converted.get(), 1, "the folder was not converted while held");
        assert_eq!(fs::read_dir(&outside.path).unwrap().count(), 0, "a file landed outside the vault");
        let (target, seen) = (outside.path.clone(), std::rc::Rc::clone(&converted));
        fsutil::on_step(
            "anchored",
            Some(Box::new(move |held| {
                crate::win::make_junction_in_place(held, &target).unwrap();
                seen.set(seen.get() + 1);
            })),
        );
        // The create must reach its file step in the held folder (S1208 SF review r10), where a
        // folder converted meanwhile can refuse it.
        let reached = std::rc::Rc::new(std::cell::Cell::new(0));
        let step = std::rc::Rc::clone(&reached);
        fsutil::on_step("stage-create", Some(Box::new(move |_| step.set(step.get() + 1))));
        let created = vault.create_note("empty/B.md", "new\n");
        fsutil::on_step("stage-create", None);
        assert_eq!(converted.get(), 2, "the folder was not converted while held");
        assert_eq!(fs::read_dir(&outside.path).unwrap().count(), 0, "a file landed outside the vault");
        match created {
            Ok(_) => assert_eq!(held_bytes(&empty_dir, "B.md").as_deref(), Some(&b"new\n"[..])),
            // Refused (NTFS can refuse a new entry in a folder that is now a reparse point). S1208 SF
            // review r9: no error code is guessed; what is checked is where the refusal came (after
            // the folder was held and converted, counted above, and not Grove's own refusals before
            // it: a name taken, a folder held under two spellings) and what it left: nothing in the
            // folder, nothing outside the vault, no temp, and no note listed.
            Err(err) => {
                assert_eq!(reached.get(), 1, "refused before the create in the held folder: {err}");
                assert!(!err.contains("already exists") && !err.contains("names two different folders"), "refused before the folder was used: {err}");
                assert!(!vault.list_files().iter().any(|entry| entry.path == "empty/B.md"), "{err}");
                assert_eq!(held_bytes(&empty_dir, "B.md"), None, "{err}");
                assert!(crate::win::list_at(&empty_dir).unwrap().is_empty(), "{err}");
                assert!(temps_in(&dir.path).is_empty(), "{err}");
            }
        }
    }

    /// S1208 SF review r5 (Windows): a save with no base (the bridge's plain save) whose note
    /// another program rewrote after Grove read it. The new text goes in, and the version it
    /// displaced is kept as a conflicted copy, never lost. Compiled, not run, on Linux (which
    /// renames over the note, as before).
    #[cfg(windows)]
    #[test]
    fn a_save_with_no_base_keeps_a_version_written_after_its_read_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("unbased-keep");
        fs::write(dir.path.join("A.md"), "old\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::on_step("before-aside", Some(Box::new(|path| fs::write(path, "theirs\n").unwrap())));
        vault.write_note("A.md", "mine\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n");
        let copies: Vec<_> = all_files(&dir.path).into_iter().filter(|(name, _)| name.contains("conflicted copy")).collect();
        assert_eq!(copies.len(), 1, "{copies:?}");
        assert_eq!(copies[0].1, b"theirs\n");
        // S1208 SF review r6, r7: the copy is named to the caller, once.
        let [KeptAt::Copy(named)] = <[_; 1]>::try_from(vault.take_kept()).unwrap() else { panic!("the copy is named") };
        assert!(named.contains("conflicted copy") && copies[0].0.ends_with(&named), "{named} {copies:?}");
        assert!(vault.take_kept().is_empty());
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
        // S1208 SF review r7: when no copy can be made (every copy name taken), the save is still
        // done, and the hidden aside that keeps the other version is named to the caller.
        fsutil::on_step("before-aside", Some(Box::new(|path| fs::write(path, "theirs again\n").unwrap())));
        fsutil::fail_step("keep-copy", Some(183));
        vault.write_note("A.md", "mine again\n").unwrap();
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine again\n");
        let [KeptAt::Aside(aside)] = <[_; 1]>::try_from(vault.take_kept()).unwrap() else { panic!("the aside is named") };
        assert_eq!(asides_in(&dir.path), [aside.clone()]);
        assert_eq!(fs::read(dir.path.join(&aside)).unwrap(), b"theirs again\n");
    }

    /// S1208 SF review r5 (Windows): an editor save whose publish finds a file put at the empty
    /// path keeps the version it set aside (which matched the base only once normalized) as a
    /// conflicted copy, and gives the editor the newcomer. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_based_save_keeps_its_set_aside_version_when_a_file_takes_the_path_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-collision");
        fs::write(dir.path.join("A.md"), "seen\r\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::on_step("before-publish", Some(Box::new(|path| fs::write(path, "newcomer\n").unwrap())));
        assert_eq!(based(&mut vault, "A.md", "mine\n", "seen\n"), Ok(BasedWrite::Changed("newcomer\n".into())));
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "newcomer\n");
        let copies: Vec<_> = all_files(&dir.path).into_iter().filter(|(name, _)| name.contains("conflicted copy")).collect();
        assert_eq!(copies.len(), 1, "{copies:?}");
        assert_eq!(copies[0].1, b"seen\r\n");
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
    }

    /// S1208 SF review r5 (Windows): in a case-sensitive folder, `A.md` and `a.md` are two names
    /// of one file (a hard link), so a rename between them passes as a change of case; then `a.md`
    /// becomes a file of its own. The rename never replaces it. Skipped where a folder cannot be
    /// made case-sensitive. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_case_only_rename_never_replaces_a_distinct_file_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("case-sensitive");
        let folder = dir.path.join("cs");
        fs::create_dir(&folder).unwrap();
        let enabled = std::process::Command::new("fsutil.exe")
            .args(["file", "setCaseSensitiveInfo"])
            .arg(&folder)
            .arg("enable")
            .output()
            .is_ok_and(|out| out.status.success());
        if !enabled {
            eprintln!("skipped: this Windows cannot make a folder case-sensitive");
            return;
        }
        fs::write(folder.join("A.md"), "mine\n").unwrap();
        fs::hard_link(folder.join("A.md"), folder.join("a.md")).unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        // Both folders are held before the check (S1208 SF review r7); `a.md` becomes another file
        // once the second (the folder moved to) is about to be.
        let other = folder.join("a.md");
        fsutil::on_step(
            "before-anchor",
            Some(Box::new(move |_| {
                let other = other.clone();
                fsutil::on_step(
                    "before-anchor",
                    Some(Box::new(move |_| {
                        fs::remove_file(&other).unwrap();
                        fs::write(&other, "theirs\n").unwrap();
                    })),
                );
            })),
        );
        assert!(vault.rename_path("cs/A.md", "cs/a.md").is_err());
        assert_eq!(fs::read_to_string(folder.join("A.md")).unwrap(), "mine\n");
        assert_eq!(fs::read_to_string(folder.join("a.md")).unwrap(), "theirs\n");
        // S1208 SF review r7: `Work` and `work` are two folders here. A move from one to the other
        // holds both, and their one spelling is refused rather than taken for either, so the note in
        // `work` is never the one moved.
        fs::create_dir(folder.join("Work")).unwrap();
        fs::create_dir(folder.join("work")).unwrap();
        fs::write(folder.join("Work/A.md"), "work A\n").unwrap();
        fs::write(folder.join("work/A.md"), "other A\n").unwrap();
        let err = vault.rename_path("cs/Work/A.md", "cs/work/B.md").unwrap_err();
        assert!(err.contains("names two different folders"), "{err}");
        assert_eq!(fs::read_to_string(folder.join("Work/A.md")).unwrap(), "work A\n");
        assert_eq!(fs::read_to_string(folder.join("work/A.md")).unwrap(), "other A\n");
        assert!(!folder.join("work/B.md").exists() && !folder.join("Work/B.md").exists());
    }

    /// S1208 SF review r5 (Windows): a move without replacing that the file system refuses has no
    /// fallback there (no link and unlink, no check and replace): the new note is not created.
    /// Compiled, not run, on Linux (whose fallbacks the tests above cover).
    #[cfg(windows)]
    #[test]
    fn a_refused_no_replace_move_has_no_fallback_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("no-fallback");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::refuse_noreplace(Some(50));
        assert!(vault.create_note("A.md", "new\n").is_err());
        fsutil::refuse_noreplace(None);
        assert!(!dir.path.join("A.md").exists());
        assert!(temps_in(&dir.path).is_empty());
    }

    /// S1208 SF review r5 (Windows): a folder another program makes first, after Grove checked the
    /// name was free, is "already exists", never taken for the one Grove made. Compiled, not run,
    /// on Linux.
    #[cfg(windows)]
    #[test]
    fn a_new_folder_another_program_made_first_already_exists_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("folder-race");
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let at = dir.path.join("New");
        fsutil::on_step("anchored", Some(Box::new(move |_| fs::create_dir(&at).unwrap())));
        assert!(vault.create_folder("New").unwrap_err().contains("already exists"));
    }

    /// S1208 SF review r6 (Windows): the staged file is held from its creation until it is
    /// published or removed. Another program can neither write to it, rename it nor delete it,
    /// before publication or before the cleanup after a failed one, so what is published is what
    /// Grove wrote, and the cleanup removes only that. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_staged_file_cannot_be_changed_before_it_is_published_or_removed_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("staged-held");
        fs::write(dir.path.join("A.md"), "old\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let tried = std::rc::Rc::new(std::cell::Cell::new(0));
        let attempt = |tried: std::rc::Rc<std::cell::Cell<u32>>| -> Box<dyn FnMut(&Path)> {
            Box::new(move |note| {
                let folder = note.parent().unwrap();
                for temp in temps_in(folder) {
                    let temp = folder.join(temp);
                    assert!(fs::OpenOptions::new().write(true).open(&temp).is_err(), "written");
                    assert!(fs::rename(&temp, folder.join("moved.md")).is_err(), "renamed");
                    assert!(fs::remove_file(&temp).is_err(), "removed");
                    tried.set(tried.get() + 1);
                }
            })
        };
        fsutil::on_step("before-aside", Some(attempt(std::rc::Rc::clone(&tried))));
        vault.write_note("A.md", "mine\n").unwrap();
        assert_eq!(tried.get(), 1);
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n");
        // Before the cleanup of a publication that fails: still held, then removed.
        fsutil::on_step("before-publish", Some(attempt(std::rc::Rc::clone(&tried))));
        fsutil::fail_step("publish-staged", Some(5));
        assert!(vault.write_note("A.md", "lost\n").is_err());
        assert_eq!(tried.get(), 2);
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n");
        assert!(temps_in(&dir.path).is_empty() && asides_in(&dir.path).is_empty());
        assert!(!dir.path.join("moved.md").exists());
    }

    /// S1208 SF review r6 (Windows): a folder deleted for good is held from when it is chosen
    /// until it is removed through that same handle. Another program cannot move it away in
    /// between, so Grove never empties a moved folder and then removes another at its old name.
    /// Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_folder_deleted_for_good_cannot_be_moved_while_it_is_emptied_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("pinned-delete");
        fs::create_dir_all(dir.path.join("F/sub")).unwrap();
        fs::write(dir.path.join("F/sub/x.md"), "x\n").unwrap();
        fs::write(dir.path.join("F/y.md"), "y\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let refused = std::rc::Rc::new(std::cell::Cell::new(false));
        let seen = std::rc::Rc::clone(&refused);
        fsutil::on_step(
            "pinned",
            Some(Box::new(move |folder| {
                let moved = fs::rename(folder, folder.with_file_name("F2"));
                seen.set(moved.is_err());
            })),
        );
        vault.delete_path("F", true).unwrap();
        assert!(refused.get(), "the folder could be moved while Grove emptied it");
        assert!(!dir.path.join("F").exists() && !dir.path.join("F2").exists());
        assert_eq!(vault.delete_path("F", true).unwrap_err(), "no such file: F");
        // S1208 SF review r7: a folder inside it is moved out after the listing and another tree is
        // put at its name. The tree put there is not the folder listed: the delete fails before
        // touching it, and the folder moved out is untouched too.
        let outside = tmp_dir("pinned-delete-out");
        fs::create_dir_all(dir.path.join("G/a")).unwrap();
        fs::create_dir_all(dir.path.join("G/b/deep")).unwrap();
        fs::write(dir.path.join("G/b/deep/listed.md"), "listed\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        let moved = outside.path.join("b-moved");
        let (put, away) = (dir.path.join("G/b"), moved.clone());
        fsutil::on_step(
            "pinned-listed",
            Some(Box::new(move |_| {
                fs::rename(&put, &away).unwrap();
                fs::create_dir_all(put.join("deep")).unwrap();
                fs::write(put.join("deep/theirs.md"), "theirs\n").unwrap();
            })),
        );
        let err = vault.delete_path("G", true).unwrap_err();
        assert!(err.contains("changed after Grove listed it"), "{err}");
        assert_eq!(fs::read_to_string(dir.path.join("G/b/deep/theirs.md")).unwrap(), "theirs\n");
        assert_eq!(fs::read_to_string(moved.join("deep/listed.md")).unwrap(), "listed\n");
    }

    /// S1208 SF review r6 (Windows): the held-folder registry knows a held folder by other
    /// spellings of its path (another case, the verbatim `\\?\` form, a share's `\\?\UNC\`
    /// form), and refuses a change in a folder of a held vault that is not itself held. Compiled,
    /// not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn held_folders_are_known_by_other_spellings_and_unheld_ones_refuse_changes_on_windows() {
        let dir = tmp_dir("registry");
        fs::create_dir_all(dir.path.join("Sub/deep")).unwrap();
        fs::create_dir(dir.path.join("Other")).unwrap();
        let root = fs::canonicalize(&dir.path).unwrap();
        let plain = PathBuf::from(root.to_string_lossy().trim_start_matches(r"\\?\").to_string());
        {
            let _held = fsutil::anchor(&root, &root.join("Sub"), false).unwrap();
            assert!(crate::win::is_held(&root.join("Sub")));
            assert!(crate::win::is_held(&plain.join("sub")));
            assert!(crate::win::is_held(Path::new(&root.join("Sub").to_string_lossy().to_uppercase())));
            assert!(crate::win::is_held(&plain.join("Sub/")));
            // In the held vault, not held: a change is refused, never made by path.
            let err = fsutil::create_dir_new(&root.join("Other").join("new")).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied, "{err}");
            let err = fsutil::create_dir_new(&root.join("Sub/deep").join("new")).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied, "{err}");
            assert!(!root.join("Other/new").exists() && !root.join("Sub/deep/new").exists());
            // A held folder: made relative to its handle.
            fsutil::create_dir_new(&plain.join("SUB").join("made")).unwrap();
            assert!(root.join("Sub/made").is_dir());
            // S1208 SF review r7: the held folder reached by another name (a junction outside the
            // vault to it) is refused, by identity, as is a folder below it reached that way.
            let outside = tmp_dir("registry-alias");
            fsutil::junction(&root.join("Sub"), &outside.path.join("alias"));
            let err = fsutil::create_dir_new(&outside.path.join("alias").join("new")).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied, "{err}");
            let err = fsutil::create_dir_new(&outside.path.join("alias").join("deep").join("new")).unwrap_err();
            assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied, "{err}");
            assert!(!root.join("Sub/new").exists() && !root.join("Sub/deep/new").exists());
            fs::remove_dir(outside.path.join("alias")).unwrap();
        }
        assert!(!crate::win::is_held(&root.join("Sub")));
        // A share's two spellings, where this machine's administrative share can be reached.
        let text = plain.to_string_lossy().to_string();
        if let Some((drive, rest)) = text.split_once(':') {
            let unc = PathBuf::from(format!(r"\\localhost\{drive}${rest}"));
            if unc.is_dir() {
                let _held = fsutil::anchor(&unc, &unc.join("Sub"), false).unwrap();
                let verbatim = PathBuf::from(format!(r"\\?\UNC\localhost\{drive}${rest}"));
                assert!(crate::win::is_held(&verbatim.join("sub")));
            } else {
                eprintln!("skipped the share spelling: {} cannot be reached", unc.display());
            }
        }
    }

    /// S1208 SF review r6 (Windows): Windows temps carry the machine that made them, and the
    /// sweep at vault open removes only this machine's dead ones. Another machine's temp on a
    /// shared vault, and a temp named before temps carried a machine, are left. Compiled, not run,
    /// on Linux.
    #[cfg(windows)]
    #[test]
    fn the_sweep_leaves_temps_it_cannot_tell_are_its_own_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("sweep-machine");
        let me = fsutil::machine_tag().expect("this machine has an id");
        let other = if me == "w0000000000000000" { "w0000000000000001" } else { "w0000000000000000" };
        let ours = fsutil::dead_temp("A.md", 1);
        let theirs = format!(".A.md.{}.1.{other}{}", u32::MAX, fsutil::TEMP_MARK);
        // Named as Linux names temps, and as r6 named Windows temps (an 8-digit machine first).
        let legacy = format!(".A.md.{}.1{}", u32::MAX, fsutil::TEMP_MARK);
        let r6 = format!(".A.md.0badc0de.{}.1{}", u32::MAX, fsutil::TEMP_MARK);
        for name in [&ours, &theirs, &legacy, &r6] {
            fs::write(dir.path.join(name), "temp").unwrap();
        }
        assert_eq!(fsutil::sweep_temps(&dir.path).unwrap(), 1);
        assert!(!dir.path.join(&ours).exists());
        assert!([&theirs, &legacy, &r6].iter().all(|name| dir.path.join(name).exists()));
        // S1208 SF review r7: a file put at a dead temp's name after the listing is not the temp
        // listed, and is left.
        let stale = fsutil::dead_temp("B.md", 2);
        fs::write(dir.path.join(&stale), "temp").unwrap();
        let path = dir.path.join(&stale);
        fsutil::on_step(
            "listed",
            Some(Box::new(move |_| {
                fs::remove_file(&path).unwrap();
                fs::write(&path, "someone else's\n").unwrap();
            })),
        );
        assert_eq!(fsutil::sweep_temps(&dir.path).unwrap(), 0);
        assert_eq!(fs::read_to_string(dir.path.join(&stale)).unwrap(), "someone else's\n");
        // The same for an aside: one put at its name after the listing is left as it is.
        let aside = dir.path.join(format!(".C.md.{me}.{}.4000000000.13{}", fsutil::seal(b"grove placeholder 13 13\n"), fsutil::ASIDE_MARK));
        fs::write(&aside, "the note\n").unwrap();
        let put = aside.clone();
        fsutil::on_step(
            "listed",
            Some(Box::new(move |_| {
                fs::remove_file(&put).unwrap();
                fs::write(&put, "a replacement\n").unwrap();
            })),
        );
        let done = fsutil::recover_asides(&dir.path).unwrap();
        assert_eq!(done, [fsutil::Recovered::Left(aside.clone())]);
        assert_eq!(fs::read_to_string(&aside).unwrap(), "a replacement\n");
        assert!(!dir.path.join("C.md").exists());
    }

    /// S1208 SF review r6 (Windows): an editor save whose note another program rewrote with only
    /// other line endings after Grove read it. The version set aside matches the base once
    /// normalized, so the save goes in, and those bytes, not the ones Grove read, are kept as a
    /// conflicted copy and named to the editor. Compiled, not run, on Linux.
    #[cfg(windows)]
    #[test]
    fn a_based_save_keeps_a_version_that_differs_only_in_line_endings_on_windows() {
        let _hooks = SaveHooks;
        let dir = tmp_dir("based-bytes");
        fs::write(dir.path.join("A.md"), "seen\n").unwrap();
        let mut vault = Vault::open(dir.path.clone()).unwrap();
        fsutil::on_step("before-aside", Some(Box::new(|path| fs::write(path, "seen\r\n").unwrap())));
        let Ok(BasedWrite::Kept(copy)) = based(&mut vault, "A.md", "mine\n", "seen\n") else { panic!("not kept") };
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "mine\n");
        assert_eq!(fs::read(dir.path.join(&copy)).unwrap(), b"seen\r\n");
        assert!(asides_in(&dir.path).is_empty() && temps_in(&dir.path).is_empty());
        // S1208 SF review r7: when no copy can be made, the editor is told the hidden aside that
        // keeps those bytes.
        fsutil::on_step("before-aside", Some(Box::new(|path| fs::write(path, "mine\r\n").unwrap())));
        fsutil::fail_step("keep-copy", Some(183));
        // S1208 SF review r8: told apart from a copy, so it is never announced as a new note.
        let Ok(BasedWrite::KeptHidden(aside)) = based(&mut vault, "A.md", "again\n", "mine\n") else { panic!("not kept") };
        assert!(vault.take_kept().is_empty(), "a hidden aside was reported as a copy");
        assert_eq!(asides_in(&dir.path), [aside.clone()]);
        assert_eq!(fs::read(dir.path.join(&aside)).unwrap(), b"mine\r\n");
        assert_eq!(fs::read_to_string(dir.path.join("A.md")).unwrap(), "again\n");
    }
}

#[cfg(test)]
#[path = "vault_batch_tests.rs"]
mod batch_tests;
