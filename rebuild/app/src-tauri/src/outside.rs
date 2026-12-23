//! Files from outside the vault that the user hands to Grove: copied in a file manager and
//! pasted, or dropped on a window (S1208 TE).
//!
//! WebKitGTK gives the page neither: such a paste or drag carries only `text/uri-list`, with no
//! files and no text. So the page asks here, and never gets to read the disk at large:
//!
//! - Each paste or drop is a grant of its own: the window it was made on may read each of its
//!   files once, as it was then: a file replaced or changed since is refused ([`Stamp`]). Another
//!   paste or drop meanwhile leaves it alone.
//! - A drop is the window system's word. The page's word is not enough for a paste, which would
//!   tell it what is on the clipboard. The files are what the clipboard offered when the user
//!   pressed a paste key in the window ([`OutsideFiles::pressed`]); what is on it by the time the
//!   page asks is never read.

use crate::vault::IMAGE_MAX_BYTES;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::Metadata;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

/// How long after a paste key the page may ask for the copied files.
const PRESS_LASTS: Duration = Duration::from_secs(2);
/// How long the app that owns the clipboard has to answer.
const OWNER_LASTS: Duration = Duration::from_secs(10);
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

/// Which file a path was, and which version of it.
#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
    /// Device, inode, and the change time no program can set: a file swapped for one of the same
    /// size and date differs here.
    #[cfg(unix)]
    file: (u64, u64, i64, i64),
}

impl Stamp {
    fn of(meta: &Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;
        Self {
            size: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            file: (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec()),
        }
    }
}

struct Grant {
    id: u64,
    /// Not read yet, each with what it was when handed over (`None`: not there).
    files: Vec<(PathBuf, Option<Stamp>)>,
    used: Instant,
}

/// A paste key, and where the files the clipboard offered at that moment arrive (`None`: it
/// offered no file list).
struct Press {
    at: Instant,
    copied: Receiver<Option<Vec<PathBuf>>>,
}

#[derive(Default)]
struct Window {
    grants: Vec<Grant>,
    presses: Vec<Press>,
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

    /// The window may read each of `items` that is a file's path, once, however often it is
    /// listed. The rest (a web link dragged from a browser) is only passed on. Looks at each file,
    /// so not on the GTK thread: a dead network drive would hold it.
    pub fn give(&self, window: &str, items: &[PathBuf]) -> Handed {
        let mut seen = HashSet::new();
        let items: Vec<&PathBuf> = items.iter().filter(|path| seen.insert(*path)).collect();
        let files: Vec<_> = items
            .iter()
            .filter(|path| path.is_absolute())
            .map(|path| ((*path).clone(), std::fs::metadata(path).ok().map(|meta| Stamp::of(&meta))))
            .collect();
        let mut state = self.lock();
        state.last += 1;
        let id = state.last;
        let grants = &mut state.windows.entry(window.into()).or_default().grants;
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        if !files.is_empty() {
            push(grants, Grant { id, files, used: Instant::now() });
        }
        Handed { grant: id, paths: items.iter().filter_map(|path| path.to_str().map(String::from)).collect() }
    }

    /// The user pressed a paste key in the window: send the files the clipboard offers now, or
    /// `None` when it offers no file list.
    pub fn pressed(&self, window: &str) -> Sender<Option<Vec<PathBuf>>> {
        let (tx, copied) = channel();
        push(&mut self.lock().windows.entry(window.into()).or_default().presses, Press { at: Instant::now(), copied });
        tx
    }

    /// The newest paste key pressed in the window just now. Each answers once.
    fn take_press(&self, window: &str) -> Option<Press> {
        let mut state = self.lock();
        let presses = &mut state.windows.get_mut(window)?.presses;
        presses.retain(|press| press.at.elapsed() < PRESS_LASTS);
        presses.pop()
    }

    /// The files of a paste: those copied when the user pressed the key for it. A press with no
    /// file list on the clipboard was a paste of something else, and is passed over. Waits for the
    /// clipboard's owner, so not on the GTK thread.
    pub fn paste(&self, window: &str) -> Handed {
        while let Some(press) = self.take_press(window) {
            match press.copied.recv_timeout(OWNER_LASTS) {
                Ok(Some(files)) => return self.give(window, &files),
                Ok(None) | Err(RecvTimeoutError::Disconnected) => {}
                Err(RecvTimeoutError::Timeout) => break,
            }
        }
        Handed::default()
    }

    pub fn forget(&self, window: &str) {
        self.lock().windows.remove(window);
    }

    /// Take a file out of the window's grant, with what it was then: whatever comes of reading it,
    /// it is not read again.
    fn take(&self, window: &str, id: u64, path: &Path) -> Option<Option<Stamp>> {
        let mut state = self.lock();
        let grants = &mut state.windows.get_mut(window)?.grants;
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        let grant = grants.iter_mut().find(|grant| grant.id == id)?;
        let at = grant.files.iter().position(|(file, _)| file == path)?;
        let (_, stamp) = grant.files.remove(at);
        grant.used = Instant::now();
        grants.retain(|grant| !grant.files.is_empty());
        Some(stamp)
    }

    /// The bytes of a file in one of the window's grants, at most [`IMAGE_MAX_BYTES`] (an
    /// attachment's limit).
    pub fn read(&self, window: &str, grant: u64, path: &str) -> Result<Vec<u8>, String> {
        let path = Path::new(path);
        let given = self.take(window, grant, path).ok_or("it was not pasted or dropped here")?;
        let same = |meta: &Metadata| if Some(Stamp::of(meta)) == given { Ok(()) } else { Err("it changed after it was pasted or dropped") };
        // Checked before the open: opening a named pipe would wait for a writer.
        let meta = std::fs::metadata(path).map_err(|err| err.to_string())?;
        if meta.is_dir() {
            return Err("it is a folder".into());
        }
        if !meta.is_file() {
            return Err("it is not a file".into());
        }
        same(&meta)?;
        let mut bytes = Vec::new();
        let mut file = std::fs::File::open(path).map_err(|err| err.to_string())?;
        Read::take(&mut file, IMAGE_MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|err| err.to_string())?;
        // And of the file that was opened, once it is read: it may have been swapped or written since.
        same(&file.metadata().map_err(|err| err.to_string())?)?;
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
    fn a_file_listed_twice_is_read_once() {
        let dir = tmp_dir("outside-twice");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let files = OutsideFiles::default();
        let given = files.give("main", &[a.clone(), b, a.clone()]);
        assert_eq!(given.paths, [a_text.clone(), b_text]);
        let again = files.give("main", &[a]);
        assert!(files.read("main", given.grant, &a_text).is_ok());
        assert_eq!(files.read("main", given.grant, &a_text).unwrap_err(), NOT_HANDED);
        assert!(files.read("main", again.grant, &a_text).is_ok(), "another paste of the same file");
    }

    #[test]
    fn a_file_replaced_after_it_was_handed_over_is_refused() {
        const CHANGED: &str = "it changed after it was pasted or dropped";
        let dir = tmp_dir("outside-replaced");
        let ([a, b, c], [a_text, b_text, c_text]) = three(&dir.path);
        let late = dir.path.join("late.png");
        let files = OutsideFiles::default();
        let given = files.give("main", &[a, b.clone(), c.clone(), late.clone()]);
        assert!(files.read("main", given.grant, &a_text).is_ok());
        // Another file at the same path, of the same size and date.
        let date = std::fs::metadata(&b).unwrap().modified().unwrap();
        let other = dir.path.join("other");
        std::fs::write(&other, "B.PNG").unwrap();
        std::fs::File::options().write(true).open(&other).unwrap().set_modified(date).unwrap();
        std::fs::rename(&other, &b).unwrap();
        #[cfg(unix)]
        assert_eq!(files.read("main", given.grant, &b_text).unwrap_err(), CHANGED);
        #[cfg(not(unix))]
        let _ = b_text;
        // The same file, written again.
        std::fs::write(&c, "something else").unwrap();
        assert_eq!(files.read("main", given.grant, &c_text).unwrap_err(), CHANGED);
        // One that was not there.
        std::fs::write(&late, "late").unwrap();
        assert_eq!(files.read("main", given.grant, late.to_str().unwrap()).unwrap_err(), CHANGED);
        let now = files.give("main", &[b.clone()]);
        assert_eq!(files.read("main", now.grant, b.to_str().unwrap()).unwrap(), b"B.PNG", "handed over anew");
    }

    #[test]
    fn a_paste_is_what_was_copied_when_its_key_was_pressed() {
        let dir = tmp_dir("outside-paste");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let files = OutsideFiles::default();
        let nothing = |window: &str| files.paste(window) == Handed::default();
        assert!(nothing("main"), "only the page asked");
        // A key press is good for one paste, in its own window.
        files.pressed("main").send(Some(vec![a.clone()])).unwrap();
        assert!(nothing("note-1"));
        let given = files.paste("main");
        assert_eq!(given.paths, [a_text.clone()]);
        assert!(nothing("main"));
        assert!(files.read("main", given.grant, &a_text).is_ok());
        assert_eq!(files.read("main", given.grant, &a_text).unwrap_err(), NOT_HANDED, "consumed");
        // Text pasted, then files copied and not pasted: the text's key does not give them.
        files.pressed("main").send(None).unwrap();
        assert!(nothing("main"));
        // Text pasted, then files: the files' key does.
        files.pressed("main").send(None).unwrap();
        files.pressed("main").send(Some(vec![b])).unwrap();
        assert_eq!(files.paste("main").paths, [b_text]);
        assert!(nothing("main"));
        // The clipboard's owner answers late, after another copy: still what was offered at the key.
        let offered = files.pressed("main");
        std::thread::scope(|scope| {
            let asked = scope.spawn(|| files.paste("main"));
            std::thread::sleep(Duration::from_millis(50));
            offered.send(Some(vec![a.clone()])).unwrap();
            assert_eq!(asked.join().unwrap().paths, [a_text.clone()]);
        });
        // An owner that went away, and a list with no files of this machine.
        drop(files.pressed("main"));
        assert!(nothing("main"));
        files.pressed("main").send(Some(vec![])).unwrap();
        assert!(files.paste("main").paths.is_empty());
        // Too long ago.
        files.pressed("main").send(Some(vec![a])).unwrap();
        files.lock().windows.get_mut("main").unwrap().presses[0].at -= PRESS_LASTS;
        assert!(nothing("main"));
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
