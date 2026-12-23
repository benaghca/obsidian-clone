//! Files from outside the vault that the user hands to Grove: copied in a file manager and
//! pasted, or dropped on a window (S1208 TE).
//!
//! WebKitGTK gives the page neither: such a paste or drag carries only `text/uri-list`, with no
//! files and no text. So the page asks here, and never gets to read the disk at large:
//!
//! - Each paste or drop is a grant of its own: the window it was made on may read each of its
//!   files once. Another paste or drop meanwhile leaves it alone.
//! - A drop is the window system's word. The page's word is not enough for a paste, which would
//!   tell it what is on the clipboard: the user pressed a paste key in the window just now
//!   ([`OutsideFiles::pressed`]), or it gets nothing.

use crate::vault::IMAGE_MAX_BYTES;
use serde::Serialize;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

/// How long after a paste key the page may ask for the copied files.
const PRESS_LASTS: Duration = Duration::from_secs(2);
/// A grant nothing was read from for this long is gone (a drop where no note takes it).
const GRANT_LASTS: Duration = Duration::from_secs(300);
/// The most grants, and paste keys, a window has waiting; the oldest goes first.
const MOST: usize = 16;

/// What the page is told of a paste or drop: the grant to read with, and what it holds.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Handed {
    pub grant: u64,
    pub paths: Vec<String>,
}

struct Grant {
    id: u64,
    /// Not read yet.
    files: Vec<PathBuf>,
    used: Instant,
}

#[derive(Default)]
struct Window {
    grants: Vec<Grant>,
    presses: Vec<Instant>,
}

#[derive(Default)]
struct State {
    last: u64,
    /// By label.
    windows: HashMap<String, Window>,
}

#[derive(Default)]
pub struct OutsideFiles(Mutex<State>);

/// Add to a list that keeps its newest [`MOST`].
fn push<T>(list: &mut Vec<T>, item: T) {
    if list.len() >= MOST {
        list.remove(0);
    }
    list.push(item);
}

impl OutsideFiles {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The window may read each of `items` that is a file's path, once. The rest (a web link
    /// dragged from a browser) is only passed on.
    pub fn give(&self, window: &str, items: &[PathBuf]) -> Handed {
        let mut state = self.lock();
        state.last += 1;
        let id = state.last;
        let files: Vec<PathBuf> = items.iter().filter(|path| path.is_absolute()).cloned().collect();
        let grants = &mut state.windows.entry(window.into()).or_default().grants;
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        if !files.is_empty() {
            push(grants, Grant { id, files, used: Instant::now() });
        }
        Handed { grant: id, paths: items.iter().filter_map(|path| path.to_str().map(String::from)).collect() }
    }

    /// The user pressed a paste key in the window.
    pub fn pressed(&self, window: &str) {
        push(&mut self.lock().windows.entry(window.into()).or_default().presses, Instant::now());
    }

    /// Whether the user pressed a paste key in the window just now. Each press answers once.
    fn take_press(&self, window: &str) -> bool {
        let mut state = self.lock();
        let Some(window) = state.windows.get_mut(window) else { return false };
        window.presses.retain(|at| at.elapsed() < PRESS_LASTS);
        !window.presses.is_empty() && { window.presses.remove(0); true }
    }

    /// The files `copied` finds on the clipboard, for a paste the user pressed a key for. Without
    /// one the clipboard is not even read.
    pub fn paste(&self, window: &str, copied: impl FnOnce() -> Vec<PathBuf>) -> Handed {
        if !self.take_press(window) {
            return Handed::default();
        }
        self.give(window, &copied())
    }

    pub fn forget(&self, window: &str) {
        self.lock().windows.remove(window);
    }

    /// Take a file out of the window's grant: whatever comes of reading it, it is not read again.
    fn take(&self, window: &str, id: u64, path: &Path) -> bool {
        let mut state = self.lock();
        let Some(Window { grants, .. }) = state.windows.get_mut(window) else { return false };
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        let Some(grant) = grants.iter_mut().find(|grant| grant.id == id) else { return false };
        let Some(at) = grant.files.iter().position(|file| file == path) else { return false };
        grant.files.remove(at);
        grant.used = Instant::now();
        grants.retain(|grant| !grant.files.is_empty());
        true
    }

    /// The bytes of a file in one of the window's grants, at most [`IMAGE_MAX_BYTES`] (an
    /// attachment's limit).
    pub fn read(&self, window: &str, grant: u64, path: &str) -> Result<Vec<u8>, String> {
        let path = Path::new(path);
        if !self.take(window, grant, path) {
            return Err("it was not pasted or dropped here".into());
        }
        // Checked before the open: opening a named pipe would wait for a writer.
        let meta = std::fs::metadata(path).map_err(|err| err.to_string())?;
        if meta.is_dir() {
            return Err("it is a folder".into());
        }
        if !meta.is_file() {
            return Err("it is not a file".into());
        }
        let mut bytes = Vec::new();
        std::fs::File::open(path)
            .and_then(|file| file.take(IMAGE_MAX_BYTES + 1).read_to_end(&mut bytes))
            .map_err(|err| err.to_string())?;
        if bytes.len() as u64 > IMAGE_MAX_BYTES {
            return Err("it is larger than 20 MB".into());
        }
        Ok(bytes)
    }
}

/// Whether a key press pastes, as WebKitGTK reads it: Ctrl+V, Shift+Insert or a Paste key.
/// Ctrl+Shift+V is the plain paste, which takes no files.
#[cfg(target_os = "linux")]
pub fn is_paste_key(key: gtk::gdk::keys::Key, code: u16, state: gtk::gdk::ModifierType) -> bool {
    use gtk::gdk::{keys::constants, ModifierType};
    /// The V key's place, for a layout with no Latin letters.
    const V: u16 = 55;
    let mods = state & (ModifierType::CONTROL_MASK | ModifierType::SHIFT_MASK | ModifierType::MOD1_MASK);
    if key == constants::Paste {
        return mods.is_empty();
    }
    if key == constants::Insert || key == constants::KP_Insert {
        return mods == ModifierType::SHIFT_MASK;
    }
    mods == ModifierType::CONTROL_MASK
        && match key.to_unicode() {
            Some(c) if c.is_ascii() => c.eq_ignore_ascii_case(&'v'),
            _ => code == V,
        }
}

/// The local files a `text/uri-list` names. Comments, other schemes, another host's files and
/// names that are not Unicode (the page could not ask for them) are left out.
pub fn files_in(list: &str) -> Vec<PathBuf> {
    list.lines()
        .map(str::trim)
        .filter(|line| !line.starts_with('#'))
        .filter_map(|line| tauri::Url::parse(line).ok())
        .filter(|url| url.scheme() == "file")
        .filter_map(|url| url.to_file_path().ok())
        .filter(|path| path.to_str().is_some())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fsutil::tmp_dir;

    #[cfg(unix)]
    #[test]
    fn reads_a_uri_list() {
        let list = "# copied\r\nfile:///tmp/My%20shot.png\r\nhttps://example.org/a.png\r\nfile://elsewhere/x.png\r\nfile:///tmp/%FF.png\r\nfile:///tmp/r%C3%A9sum%C3%A9.pdf\r\n";
        assert_eq!(files_in(list), [PathBuf::from("/tmp/My shot.png"), PathBuf::from("/tmp/résumé.pdf")]);
        assert!(files_in("plain text\n/tmp/a.png").is_empty());
    }

    const NOT_HANDED: &str = "it was not pasted or dropped here";

    /// Three small files, as paths and as the text the page has.
    fn three(dir: &Path) -> ([PathBuf; 3], [String; 3]) {
        let files = ["a.png", "b.png", "c.png"].map(|name| dir.join(name));
        for file in &files {
            std::fs::write(file, file.file_name().unwrap().as_encoded_bytes()).unwrap();
        }
        let text = files.clone().map(|file| file.to_str().unwrap().to_string());
        (files, text)
    }

    #[test]
    fn a_window_reads_what_it_was_given_once() {
        let dir = tmp_dir("outside");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let big = dir.path.join("big.pdf");
        std::fs::File::create(&big).unwrap().set_len(IMAGE_MAX_BYTES + 1).unwrap();
        let files = OutsideFiles::default();
        assert_eq!(files.read("main", 0, &a_text).unwrap_err(), NOT_HANDED);
        let given = files.give("main", &[a, big.clone(), dir.path.clone(), PathBuf::from("https://example.org/a")]);
        assert_eq!(given.paths.len(), 4, "a link is passed on");
        assert_eq!(files.read("main", given.grant, &b_text).unwrap_err(), NOT_HANDED, "a file nobody handed over");
        assert_eq!(files.read("note-1", given.grant, &a_text).unwrap_err(), NOT_HANDED, "another window");
        assert_eq!(files.read("main", given.grant, &a_text).unwrap(), b"a.png");
        assert_eq!(files.read("main", given.grant, &a_text).unwrap_err(), NOT_HANDED, "a second time");
        assert_eq!(files.read("main", given.grant, big.to_str().unwrap()).unwrap_err(), "it is larger than 20 MB");
        assert_eq!(files.read("main", given.grant, dir.path.to_str().unwrap()).unwrap_err(), "it is a folder");
        assert!(files.lock().windows["main"].grants.is_empty(), "nothing left to read, no grant");
        let again = files.give("main", &[b]);
        files.forget("main");
        assert_eq!(files.read("main", again.grant, &b_text).unwrap_err(), NOT_HANDED);
    }

    #[test]
    fn overlapping_batches_keep_their_files() {
        let dir = tmp_dir("outside-overlap");
        let ([a, b, c], [a_text, b_text, c_text]) = three(&dir.path);
        let files = OutsideFiles::default();
        let pasted = files.give("main", &[a, b.clone()]);
        assert!(files.read("main", pasted.grant, &a_text).is_ok());
        // Dropped while the paste is being read; one of its files is in both.
        let dropped = files.give("main", &[c, b]);
        let other = files.give("note-1", &[]);
        assert_ne!(pasted.grant, dropped.grant);
        assert_eq!(files.read("main", pasted.grant, &c_text).unwrap_err(), NOT_HANDED, "the other batch's file");
        assert_eq!(files.read("note-1", dropped.grant, &c_text).unwrap_err(), NOT_HANDED, "another window's batch");
        assert_eq!(files.read("note-1", other.grant, &c_text).unwrap_err(), NOT_HANDED);
        assert_eq!(files.read("main", pasted.grant, &b_text).unwrap(), b"b.png");
        assert_eq!(files.read("main", dropped.grant, &b_text).unwrap(), b"b.png");
        assert_eq!(files.read("main", dropped.grant, &c_text).unwrap(), b"c.png");
    }

    #[test]
    fn grants_are_bounded_and_lapse() {
        let dir = tmp_dir("outside-bounded");
        let ([a, ..], [a_text, ..]) = three(&dir.path);
        let files = OutsideFiles::default();
        let first = files.give("main", &[a.clone()]);
        for _ in 0..MOST {
            files.give("main", &[a.clone()]);
        }
        assert_eq!(files.lock().windows["main"].grants.len(), MOST);
        assert_eq!(files.read("main", first.grant, &a_text).unwrap_err(), NOT_HANDED);
        let last = files.give("main", &[a]);
        let Some(long_ago) = Instant::now().checked_sub(GRANT_LASTS) else { return };
        files.lock().windows.get_mut("main").unwrap().grants.last_mut().unwrap().used = long_ago;
        assert_eq!(files.read("main", last.grant, &a_text).unwrap_err(), NOT_HANDED);
    }

    #[test]
    fn a_paste_needs_a_paste_key() {
        let dir = tmp_dir("outside-paste");
        let ([a, b, _], [a_text, ..]) = three(&dir.path);
        let files = OutsideFiles::default();
        let copied = || vec![a.clone(), b.clone()];
        let refused = |window: &str| files.paste(window, || panic!("the clipboard was read")) == Handed::default();
        // Only the page asked.
        assert!(refused("main"));
        assert_eq!(files.read("main", 0, &a_text).unwrap_err(), NOT_HANDED);
        // A key press is good for one paste, in its own window, for a moment.
        files.pressed("main");
        assert!(refused("note-1"));
        let given = files.paste("main", copied);
        assert_eq!(given.paths.len(), 2);
        assert!(refused("main"));
        assert!(files.read("main", given.grant, &a_text).is_ok());
        assert_eq!(files.read("main", given.grant, &a_text).unwrap_err(), NOT_HANDED, "consumed");
        files.pressed("main");
        files.lock().windows.get_mut("main").unwrap().presses[0] -= PRESS_LASTS;
        assert!(refused("main"), "too long ago");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_paste_keys() {
        use gtk::gdk::{keys::constants as k, ModifierType as M};
        let (none, ctrl, shift, alt) = (M::empty(), M::CONTROL_MASK, M::SHIFT_MASK, M::MOD1_MASK);
        for (key, code, state, pastes) in [
            (k::v, 55, ctrl, true),
            (k::V, 55, ctrl | M::LOCK_MASK, true),
            (k::Cyrillic_em, 55, ctrl, true),
            (k::Insert, 118, shift, true),
            (k::Paste, 0, none, true),
            (k::v, 55, none, false),
            (k::v, 55, ctrl | shift, false),
            (k::v, 55, ctrl | alt, false),
            (k::k, 55, ctrl, false), // Dvorak's K is where V is
            (k::Insert, 118, ctrl, false),
        ] {
            assert_eq!(is_paste_key(key.clone(), code, state), pastes, "{key:?} {state:?}");
        }
    }
}
