//! Files from outside the vault that the user hands to Grove: copied in a file manager and
//! pasted, or dropped on a window (S1208 TE).
//!
//! WebKitGTK gives the page neither: such a paste or drag carries only `text/uri-list`, with no
//! files and no text. So the page asks here, and never gets to read the disk at large:
//!
//! - Each paste or drop is a grant of its own: the window it was made on may read each of its
//!   files once, as it was then: a file replaced or changed since is refused ([`Stamp`]), or, on
//!   a drive that cannot tell a replacement, never looked at ([`Held`]). Another paste or drop
//!   meanwhile leaves it alone.
//! - A drop is the window system's word. The page's word is not enough for a paste, which would
//!   tell it what is on the clipboard. The files are what the clipboard offered when the user
//!   pressed a paste key in the window ([`OutsideFiles::pressed`]); what is on it by the time the
//!   page asks is never read.

use crate::vault::IMAGE_MAX_BYTES;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs::File;
#[cfg(unix)]
use std::fs::Metadata;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant, SystemTime};

/// How long after a paste key the page may ask for the copied files.
const PRESS_LASTS: Duration = Duration::from_secs(2);
/// How long the app that owns the clipboard has to answer.
const OWNER_LASTS: Duration = Duration::from_secs(10);
/// A grant nothing was read from for this long is gone (a drop where no note takes it).
const GRANT_LASTS: Duration = Duration::from_secs(300);
/// The most grants, and paste keys, a window has waiting; the oldest goes first.
const MOST: usize = 16;
/// The most files held open at once ([`Held`]).
const HELD_MOST: usize = 4096;

const CHANGED: &str = "it changed after it was pasted or dropped";
const NO_ID: &str = "its drive does not say which file it is";

/// What the page is told of a paste or drop: the grant to read with, and what it holds.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Handed {
    pub grant: u64,
    pub paths: Vec<String>,
}

impl Handed {
    /// Each thing once, however often it is listed.
    fn new(grant: u64, items: &[PathBuf]) -> Self {
        let mut seen = HashSet::new();
        let paths = items.iter().filter(|path| seen.insert(*path)).filter_map(|path| path.to_str().map(String::from)).collect();
        Self { grant, paths }
    }
}

/// Which file it is, and when anything about it last changed, a time programs do not normally set: a file
/// swapped for one of the same size and date differs here. Device, inode and `ctime`.
#[cfg(unix)]
type Id = (u64, u64, i64, i64);
/// The same on Windows: volume and file id, and `ChangeTime`. Where a drive has no `ChangeTime`
/// this is not enough ([`Held`]).
#[cfg(windows)]
type Id = (crate::win::Key, Option<i64>);

/// Which file a path was, and which version of it.
#[derive(Clone, Copy, PartialEq)]
struct Stamp {
    size: u64,
    modified: Option<SystemTime>,
    id: Id,
}

impl Stamp {
    /// `None` when the drive does not say which file it is.
    fn open(file: &File) -> Option<Self> {
        #[cfg(unix)]
        return Self::of(&file.metadata().ok()?);
        #[cfg(windows)]
        {
            let meta = file.metadata().ok()?;
            let id = (crate::win::file_key(file).ok()?, crate::win::change_time(file).ok());
            Some(Self { size: meta.len(), modified: meta.modified().ok(), id })
        }
    }

    #[cfg(unix)]
    fn of(meta: &Metadata) -> Option<Self> {
        use std::os::unix::fs::MetadataExt;
        let id = (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec());
        Some(Self { size: meta.len(), modified: meta.modified().ok(), id })
    }

    /// Whether a file that stayed open since this was taken of it was not written meanwhile. Not
    /// by its change time on Windows, where reading an online-only file downloads it, which may
    /// move that; nor for a file held open, which may have been deleted.
    fn unwritten(&self, now: &Self, held: bool) -> bool {
        if cfg!(windows) || held { (self.size, self.modified) == (now.size, now.modified) } else { self == now }
    }
}

/// A file kept open from the paste or drop until it is read, and read through that: for a drive
/// whose ids do not outlast the file. On FAT an id is a place in a folder, which a new file takes
/// over once the old one is deleted, and there is no `ChangeTime` to tell the two apart. At most
/// [`HELD_MOST`] at once.
struct Held(File, Arc<AtomicUsize>);

impl Held {
    fn new(file: File, held: &Arc<AtomicUsize>) -> Option<Self> {
        // Counted first; dropped again, and so uncounted, when it is one too many.
        let before = held.fetch_add(1, Ordering::Relaxed);
        let this = Self(file, held.clone());
        (before < HELD_MOST).then_some(this)
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        self.1.fetch_sub(1, Ordering::Relaxed);
    }
}

/// What a file was when it was handed over, and the file itself where only that can tell.
struct Given(Stamp, Option<Held>);

struct Grant {
    id: u64,
    /// Not read yet, each with what it was when handed over, or why it cannot be read.
    files: Vec<(PathBuf, Result<Given, &'static str>)>,
    used: Instant,
}

/// A paste key, and where the files the clipboard offered at that moment arrive (`None`: it
/// offered no file list).
struct Press {
    at: Instant,
    /// The same moment by the clock the page has, in milliseconds since 1970: which paste asks.
    time: f64,
    copied: Receiver<Option<Vec<PathBuf>>>,
}

#[derive(Default)]
struct Window {
    /// Pastes and drops whose files are being looked at.
    named: Vec<u64>,
    grants: Vec<Grant>,
    presses: Vec<Press>,
    /// When the user last pressed a key or a mouse button in it ([`OutsideFiles::acted`]).
    acted: Option<Instant>,
}

#[derive(Default)]
struct State {
    last: u64,
    /// By label.
    windows: HashMap<String, Window>,
}

pub struct OutsideFiles {
    state: Mutex<State>,
    /// How many files are held open.
    held: Arc<AtomicUsize>,
    /// Whether the id of an open file, with its change time, still tells it from a later file once
    /// it is closed. `None`: always.
    lasting: Option<fn(&File) -> bool>,
}

impl Default for OutsideFiles {
    fn default() -> Self {
        #[cfg(unix)]
        let lasting = None;
        // NTFS and ReFS.
        #[cfg(windows)]
        let lasting: Option<fn(&File) -> bool> = Some(|file| crate::win::version_mark(file).is_ok());
        Self { state: Mutex::default(), held: Arc::default(), lasting }
    }
}

/// The clock the page has too (`performance.timeOrigin`), in milliseconds since 1970.
fn now_ms() -> f64 {
    SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0.0, |since| since.as_secs_f64() * 1000.0)
}

/// Add to a list that keeps its newest [`MOST`].
fn push<T>(list: &mut Vec<T>, item: T) {
    if list.len() >= MOST {
        list.remove(0);
    }
    list.push(item);
}

impl OutsideFiles {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Number a drop on an open window, and name what it holds. Nothing may be read until
    /// [`OutsideFiles::allow`]. Touches no file.
    pub fn name(&self, window: &str, items: &[PathBuf]) -> Handed {
        let mut state = self.lock();
        state.last += 1;
        let grant = state.last;
        state.windows.entry(window.into()).or_default().named.push(grant);
        Handed::new(grant, items)
    }

    /// What the file at `path` is now, or why it cannot be read later.
    fn look(&self, path: &Path) -> Result<Given, &'static str> {
        let meta = std::fs::metadata(path).map_err(|_| CHANGED)?;
        #[cfg(unix)]
        if self.lasting.is_none() {
            return Stamp::of(&meta).map(|stamp| Given(stamp, None)).ok_or(NO_ID);
        }
        // Reading says what it is instead. Opening a named pipe would wait for a writer.
        if !meta.is_file() {
            return Err(CHANGED);
        }
        let file = File::open(path).map_err(|_| "it could not be opened")?;
        let stamp = Stamp::open(&file).ok_or(NO_ID)?;
        if self.lasting.is_none_or(|lasting| lasting(&file)) {
            return Ok(Given(stamp, None));
        }
        let held = Held::new(file, &self.held).ok_or("too many files from its drive are waiting")?;
        Ok(Given(stamp, Some(held)))
    }

    /// The window may read each file of `handed`, once. The rest (a web link dragged from a
    /// browser) was only passed on. Looks at each file, so not on the GTK thread: a dead network
    /// drive would hold it. Nothing comes of it when the window was closed meanwhile.
    pub fn allow(&self, window: &str, handed: &Handed) {
        let paths = handed.paths.iter().map(PathBuf::from).filter(|path| path.is_absolute());
        let files: Vec<_> = paths.map(|path| { let given = self.look(&path); (path, given) }).collect();
        let mut state = self.lock();
        let Some(Window { named, grants, .. }) = state.windows.get_mut(window) else { return };
        let Some(at) = named.iter().position(|grant| *grant == handed.grant) else { return };
        named.remove(at);
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        if !files.is_empty() {
            push(grants, Grant { id: handed.grant, files, used: Instant::now() });
        }
    }

    /// How long the window's grant may still hold files open. `None`: it holds none.
    fn holds(&self, window: &str, id: u64) -> Option<Duration> {
        let mut state = self.lock();
        let grants = &mut state.windows.get_mut(window)?.grants;
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        let grant = grants.iter().find(|grant| grant.id == id)?;
        let holds = grant.files.iter().any(|(_, given)| matches!(given, Ok(Given(_, Some(_)))));
        holds.then(|| GRANT_LASTS.saturating_sub(grant.used.elapsed()))
    }

    /// Wait until the grant holds no file open: read, closed with its window, or lapsed. An open
    /// file keeps its drive from being ejected, so one that no note took must not wait for the
    /// next paste or drop to lapse.
    pub fn let_go(&self, window: &str, id: u64) {
        while let Some(left) = self.holds(window, id) {
            std::thread::sleep(left + Duration::from_millis(10));
        }
    }

    /// The user pressed a paste key in the window: send the files the clipboard offers now, or
    /// `None` when it offers no file list.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))] // Paste keys are watched on Linux only.
    pub fn pressed(&self, window: &str) -> Sender<Option<Vec<PathBuf>>> {
        let (tx, copied) = channel();
        push(&mut self.lock().windows.entry(window.into()).or_default().presses, Press { at: Instant::now(), time: now_ms(), copied });
        tx
    }

    /// The user pressed a key or a mouse button in the window.
    #[cfg_attr(not(target_os = "linux"), allow(dead_code))] // Watched on Linux only.
    pub fn acted(&self, window: &str) {
        self.lock().windows.entry(window.into()).or_default().acted = Some(Instant::now());
    }

    /// Whether the user did so just now, which is good for one read of the clipboard's text: a
    /// menu's Paste, or the key for a plain paste.
    pub fn take_act(&self, window: &str) -> bool {
        self.lock().windows.get_mut(window).and_then(|w| w.acted.take()).is_some_and(|at| at.elapsed() < PRESS_LASTS)
    }

    /// The paste key pressed in the window at `time` (the nearest to it), just now, and the number
    /// of its paste. Each answers once, and only for its own paste: of two in a row, the first may
    /// ask after the second was pressed, with something else copied in between (S1208 TJ review r1).
    fn take_press(&self, window: &str, time: f64) -> Option<(Press, u64)> {
        let mut state = self.lock();
        let grant = state.last + 1;
        let Window { named, presses, .. } = state.windows.get_mut(window)?;
        presses.retain(|press| press.at.elapsed() < PRESS_LASTS);
        let off = |press: &Press| (press.time - time).abs();
        let at = (0..presses.len()).min_by(|a, b| off(&presses[*a]).total_cmp(&off(&presses[*b])))?;
        let press = presses.remove(at);
        named.push(grant);
        state.last = grant;
        Some((press, grant))
    }

    /// The files of a paste: those copied when the user pressed the key for it, at `time`. Waits
    /// for the clipboard's owner, so not on the GTK thread.
    pub fn paste(&self, window: &str, time: f64) -> Handed {
        let Some((press, grant)) = self.take_press(window, time) else { return Handed::default() };
        let files = press.copied.recv_timeout(OWNER_LASTS).ok().flatten();
        let handed = Handed::new(grant, files.as_deref().unwrap_or_default());
        self.allow(window, &handed);
        if files.is_some() { handed } else { Handed::default() }
    }

    pub fn forget(&self, window: &str) {
        self.lock().windows.remove(window);
    }

    /// Take a file out of the window's grant, with what it was then: whatever comes of reading it,
    /// it is not read again.
    fn take(&self, window: &str, id: u64, path: &Path) -> Option<Result<Given, &'static str>> {
        let mut state = self.lock();
        let grants = &mut state.windows.get_mut(window)?.grants;
        grants.retain(|grant| grant.used.elapsed() < GRANT_LASTS);
        let grant = grants.iter_mut().find(|grant| grant.id == id)?;
        let at = grant.files.iter().position(|(file, _)| file == path)?;
        let (_, given) = grant.files.remove(at);
        grant.used = Instant::now();
        grants.retain(|grant| !grant.files.is_empty());
        Some(given)
    }

    /// The bytes of a file in one of the window's grants, at most [`IMAGE_MAX_BYTES`] (an
    /// attachment's limit).
    pub fn read(&self, window: &str, grant: u64, path: &str) -> Result<Vec<u8>, String> {
        let path = Path::new(path);
        let given = self.take(window, grant, path).ok_or("it was not pasted or dropped here")?;
        let held = matches!(given, Ok(Given(_, Some(_))));
        let opened;
        let (stamp, mut file) = match &given {
            // The file handed over itself, whatever is at its path by now.
            Ok(Given(stamp, Some(held))) => (*stamp, &held.0),
            _ => {
                // Checked before the open: opening a named pipe would wait for a writer.
                let meta = std::fs::metadata(path).map_err(|err| err.to_string())?;
                if meta.is_dir() {
                    return Err("it is a folder".into());
                }
                if !meta.is_file() {
                    return Err("it is not a file".into());
                }
                let Given(stamp, _) = given?;
                opened = File::open(path).map_err(|err| err.to_string())?;
                // Of the open file, so what is checked is what is read, whatever happens to the path.
                if Stamp::open(&opened).ok_or(NO_ID)? != stamp {
                    return Err(CHANGED.into());
                }
                (stamp, &opened)
            }
        };
        let mut bytes = Vec::new();
        Read::take(&mut file, IMAGE_MAX_BYTES + 1).read_to_end(&mut bytes).map_err(|err| err.to_string())?;
        if !Stamp::open(file).is_some_and(|now| stamp.unwritten(&now, held)) {
            return Err(CHANGED.into());
        }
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
#[cfg_attr(not(target_os = "linux"), allow(dead_code))] // Paste keys are watched on Linux only.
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

    /// S1208 TJ review r1: typing, a click, and the text they let the page read give no files.
    #[test]
    fn typing_and_clicking_give_no_files() {
        let outside = OutsideFiles::default();
        for _ in 0..3 {
            outside.acted("main");
        }
        assert_eq!(outside.paste("main", now_ms()), Handed::default());
        assert!(outside.take_act("main"));
        assert_eq!(outside.paste("main", now_ms()), Handed::default());
        let source = include_str!("clipboard.rs");
        let read_text = &source[source.find("pub fn read_text").unwrap()..source.find("fn decode_html").unwrap()];
        assert!(!read_text.contains("OutsideFiles"), "reading the text hands no files over");
    }

    /// S1208 TJ review r1: two pastes in a row, each asked for after both keys were pressed.
    #[test]
    fn overlapping_pastes_keep_their_own_files() {
        let dir = tmp_dir("outside-overlap");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let files = OutsideFiles::default();
        let press = |copied: Option<Vec<PathBuf>>| {
            files.pressed("main").send(copied).unwrap();
            let time = files.lock().windows["main"].presses.last().unwrap().time;
            std::thread::sleep(Duration::from_millis(5));
            time
        };
        let (first, text, second) = (press(Some(vec![a])), press(None), press(Some(vec![b])));
        // A little later than the key, as the page's clock may say.
        let (one, none, two) = (files.paste("main", first + 1.0), files.paste("main", text + 1.0), files.paste("main", second + 1.0));
        assert_eq!((&one.paths, &two.paths), (&vec![a_text.clone()], &vec![b_text.clone()]));
        assert_eq!(none, Handed::default(), "a paste of text gets no other paste's files");
        assert_eq!(files.read("main", one.grant, &b_text).unwrap_err(), NOT_HANDED);
        assert_eq!(files.read("main", two.grant, &b_text).unwrap(), b"b.png");
        assert_eq!(files.read("main", one.grant, &a_text).unwrap(), b"a.png");
    }

    /// S1208 TJ: script cannot read the clipboard by itself, nor twice for one press.
    #[test]
    fn the_clipboard_text_needs_a_press_in_that_window_each_time() {
        let outside = OutsideFiles::default();
        assert!(!outside.take_act("main"));
        outside.acted("main");
        assert!(!outside.take_act("note-1"));
        assert!(outside.take_act("main"));
        assert!(!outside.take_act("main"));
        outside.lock().windows.get_mut("main").unwrap().acted = Instant::now().checked_sub(PRESS_LASTS);
        assert!(!outside.take_act("main"));
        outside.acted("main");
        outside.forget("main");
        assert!(!outside.take_act("main"));
    }

    const NOT_HANDED: &str = "it was not pasted or dropped here";

    impl OutsideFiles {
        /// A drop whose files are looked at at once.
        fn give(&self, window: &str, items: &[PathBuf]) -> Handed {
            let handed = self.name(window, items);
            self.allow(window, &handed);
            handed
        }
    }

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
        let dir = tmp_dir("outside-replaced");
        let ([a, b, c], [a_text, b_text, c_text]) = three(&dir.path);
        let late = dir.path.join("late.png");
        // Opened again by path, whatever drive the temporary folder of a Windows machine is on.
        let files = OutsideFiles {
            #[cfg(windows)]
            lasting: Some(|_| true),
            ..Default::default()
        };
        let given = files.give("main", &[a, b.clone(), c.clone(), late.clone()]);
        assert!(files.read("main", given.grant, &a_text).is_ok());
        // Another file at the same path, of the same size and date.
        let date = std::fs::metadata(&b).unwrap().modified().unwrap();
        let other = dir.path.join("other");
        std::fs::write(&other, "B.PNG").unwrap();
        std::fs::File::options().write(true).open(&other).unwrap().set_modified(date).unwrap();
        std::fs::rename(&other, &b).unwrap();
        let swapped = std::fs::metadata(&b).unwrap();
        assert_eq!((swapped.len(), swapped.modified().unwrap()), (5, date), "only its identity tells");
        assert_eq!(files.read("main", given.grant, &b_text).unwrap_err(), CHANGED);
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
    fn a_drop_is_named_before_its_files_may_be_read() {
        let dir = tmp_dir("outside-named");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let files = OutsideFiles::default();
        let first = files.name("main", &[a.clone(), a]);
        let second = files.name("main", &[b]);
        assert_eq!((&first.paths, &second.paths), (&vec![a_text.clone()], &vec![b_text.clone()]));
        assert_eq!(files.read("main", first.grant, &a_text).unwrap_err(), NOT_HANDED, "not yet");
        // Looked at in the other order: each still reads its own.
        files.allow("main", &second);
        assert_eq!(files.read("main", first.grant, &a_text).unwrap_err(), NOT_HANDED);
        files.allow("main", &first);
        assert_eq!(files.read("main", first.grant, &b_text).unwrap_err(), NOT_HANDED);
        assert_eq!(files.read("main", first.grant, &a_text).unwrap(), b"a.png");
        assert_eq!(files.read("main", second.grant, &b_text).unwrap(), b"b.png");
    }

    #[test]
    fn a_window_closed_while_its_drop_is_looked_at_gets_nothing() {
        let dir = tmp_dir("outside-closed");
        let ([a, ..], [a_text, ..]) = three(&dir.path);
        let files = reused_ids();
        let named = files.name("note-1", &[a.clone()]);
        files.forget("note-1");
        files.allow("note-1", &named);
        assert!(files.lock().windows.is_empty(), "nothing is kept for it");
        assert_eq!(files.held.load(Ordering::Relaxed), 0);
        // Nor for another window that has its name by then.
        let named = files.name("main", &[a.clone()]);
        files.forget("main");
        let now = files.name("main", &[a.clone()]);
        files.allow("main", &named);
        assert_eq!(files.read("main", named.grant, &a_text).unwrap_err(), NOT_HANDED);
        files.allow("main", &now);
        assert!(files.read("main", now.grant, &a_text).is_ok());
        // A paste whose window closes before the clipboard's owner answers.
        let offered = files.pressed("note-2");
        std::thread::scope(|scope| {
            let paste = scope.spawn(|| files.paste("note-2", now_ms()));
            while files.lock().windows["note-2"].named.is_empty() {
                // It ends by itself, at the latest when the clipboard's owner is given up on.
                assert!(!paste.is_finished(), "the paste ended before its window could be closed");
                std::thread::sleep(Duration::from_millis(1));
            }
            files.forget("note-2");
            offered.send(Some(vec![a])).unwrap();
        });
        assert!(!files.lock().windows.contains_key("note-2"));
        // Pastes of something else leave no number behind.
        files.pressed("main").send(None).unwrap();
        files.paste("main", now_ms());
        assert!(files.lock().windows["main"].named.is_empty());
    }

    /// A drive like FAT, where a new file can have the id and the times of one deleted before it.
    fn reused_ids() -> OutsideFiles {
        OutsideFiles { lasting: Some(|_| false), ..Default::default() }
    }

    #[test]
    fn a_file_whose_id_is_taken_over_is_not_read_in_its_place() {
        let dir = tmp_dir("outside-reused");
        let ([a, b, c], [a_text, b_text, c_text]) = three(&dir.path);
        let files = reused_ids();
        let open = || files.held.load(Ordering::Relaxed);
        let given = files.give("main", &[a, b.clone(), c.clone(), dir.path.clone()]);
        assert_eq!(open(), 3);
        assert_eq!(files.read("main", given.grant, &a_text).unwrap(), b"a.png");
        // Deleted, and another made at its path with its size and date. Whatever id it has, what is
        // read is what was handed over.
        let date = std::fs::metadata(&b).unwrap().modified().unwrap();
        // (Windows frees the name of a file that is held open only on some drives.)
        std::fs::rename(&b, dir.path.join("gone")).unwrap();
        std::fs::remove_file(dir.path.join("gone")).unwrap();
        std::fs::write(&b, "B.PNG").unwrap();
        std::fs::File::options().write(true).open(&b).unwrap().set_modified(date).unwrap();
        assert_eq!(files.read("main", given.grant, &b_text).unwrap(), b"b.png");
        // Written in place: it is still the file, and it changed.
        std::fs::write(&c, "something else").unwrap();
        assert_eq!(files.read("main", given.grant, &c_text).unwrap_err(), CHANGED);
        assert_eq!(files.read("main", given.grant, dir.path.to_str().unwrap()).unwrap_err(), "it is a folder");
        assert_eq!(open(), 0, "each is closed once it is read");
    }

    #[test]
    fn files_held_open_are_bounded_and_let_go() {
        let dir = tmp_dir("outside-held");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let files = reused_ids();
        let open = || files.held.load(Ordering::Relaxed);
        files.held.store(HELD_MOST - 1, Ordering::Relaxed);
        let given = files.give("main", &[a.clone(), b]);
        assert_eq!(open(), HELD_MOST);
        assert_eq!(files.read("main", given.grant, &b_text).unwrap_err(), "too many files from its drive are waiting");
        assert!(files.read("main", given.grant, &a_text).is_ok());
        files.held.store(0, Ordering::Relaxed);
        // A closed window's.
        files.give("note-1", &[a.clone()]);
        assert_eq!(open(), 1);
        files.forget("note-1");
        assert_eq!(open(), 0);
        // One that nothing took lapses by itself.
        let left = files.give("main", &[a]);
        assert!(files.holds("main", left.grant).is_some_and(|left| left <= GRANT_LASTS));
        let Some(long_ago) = Instant::now().checked_sub(GRANT_LASTS - Duration::from_millis(50)) else { return };
        files.lock().windows.get_mut("main").unwrap().grants[0].used = long_ago;
        files.let_go("main", left.grant);
        assert_eq!(open(), 0);
    }

    #[test]
    fn a_paste_is_what_was_copied_when_its_key_was_pressed() {
        let dir = tmp_dir("outside-paste");
        let ([a, b, _], [a_text, b_text, _]) = three(&dir.path);
        let files = OutsideFiles::default();
        let nothing = |window: &str| files.paste(window, now_ms()) == Handed::default();
        assert!(nothing("main"), "only the page asked");
        // A key press is good for one paste, in its own window.
        files.pressed("main").send(Some(vec![a.clone()])).unwrap();
        assert!(nothing("note-1"));
        let given = files.paste("main", now_ms());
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
        assert_eq!(files.paste("main", now_ms()).paths, [b_text]);
        assert!(nothing("main"));
        // The clipboard's owner answers late, after another copy: still what was offered at the key.
        let offered = files.pressed("main");
        std::thread::scope(|scope| {
            let asked = scope.spawn(|| files.paste("main", now_ms()));
            std::thread::sleep(Duration::from_millis(50));
            offered.send(Some(vec![a.clone()])).unwrap();
            assert_eq!(asked.join().unwrap().paths, [a_text.clone()]);
        });
        // An owner that went away, and a list with no files of this machine.
        drop(files.pressed("main"));
        assert!(nothing("main"));
        files.pressed("main").send(Some(vec![])).unwrap();
        assert!(files.paste("main", now_ms()).paths.is_empty());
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
