//! Files from outside the vault that the user hands to Grove: copied in a file manager and
//! pasted, or dropped on a window (S1208 TE).
//!
//! WebKitGTK gives the page neither: such a paste or drag carries only `text/uri-list`, with no
//! files and no text. So the page asks here. It can read only what the user just pasted or
//! dropped on that window: each paste or drop replaces the window's list, and any other path is
//! refused, so the page never gets to read the disk at large.

use crate::vault::IMAGE_MAX_BYTES;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// Per window label, the outside files its page may read.
#[derive(Default)]
pub struct OutsideFiles(Mutex<HashMap<String, HashSet<PathBuf>>>);

impl OutsideFiles {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, HashSet<PathBuf>>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The window may read `paths`, and no longer what it was given before.
    pub fn give(&self, window: &str, paths: impl IntoIterator<Item = PathBuf>) {
        self.lock().insert(window.into(), paths.into_iter().collect());
    }

    pub fn forget(&self, window: &str) {
        self.lock().remove(window);
    }

    /// The bytes of a file the window was given, at most [`IMAGE_MAX_BYTES`] (an attachment's limit).
    pub fn read(&self, window: &str, path: &str) -> Result<Vec<u8>, String> {
        let path = Path::new(path);
        if !self.lock().get(window).is_some_and(|given| given.contains(path)) {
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

    #[test]
    fn a_window_reads_only_what_it_was_last_given() {
        let dir = tmp_dir("outside");
        let (a, b, big) = (dir.path.join("a.png"), dir.path.join("b.png"), dir.path.join("big.pdf"));
        std::fs::write(&a, b"AA").unwrap();
        std::fs::write(&b, b"BB").unwrap();
        std::fs::File::create(&big).unwrap().set_len(IMAGE_MAX_BYTES + 1).unwrap();
        let text = |path: &Path| path.to_str().unwrap().to_string();
        let files = OutsideFiles::default();
        assert!(files.read("main", &text(&a)).is_err());
        files.give("main", [a.clone(), big.clone(), dir.path.clone()]);
        assert_eq!(files.read("main", &text(&a)).unwrap(), b"AA");
        assert!(files.read("main", &text(&b)).is_err(), "a file nobody handed over");
        assert!(files.read("note-1", &text(&a)).is_err(), "another window");
        assert_eq!(files.read("main", &text(&big)).unwrap_err(), "it is larger than 20 MB");
        assert_eq!(files.read("main", &text(&dir.path)).unwrap_err(), "it is a folder");
        files.give("main", [b.clone()]);
        assert!(files.read("main", &text(&a)).is_err(), "the paste before last");
        assert_eq!(files.read("main", &text(&b)).unwrap(), b"BB");
        files.forget("main");
        assert!(files.read("main", &text(&b)).is_err());
    }
}
