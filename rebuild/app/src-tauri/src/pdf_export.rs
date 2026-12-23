//! Export to PDF on Linux: WebKitGTK's print dialog, opened on "Print to File" with the file
//! named `<note name>.pdf` in the Documents folder (or the folder the last export went to).
//! `window.print()` opened it on the system's default printer, and "Print to File" there named
//! the file `output.pdf` in the process's current folder.

use std::path::PathBuf;

/// The file name offered for a note: its name with `.pdf`. A slash or NUL (which a file name
/// cannot hold) becomes `-`; an empty name is "Untitled".
pub fn pdf_file_name(name: &str) -> String {
    let name: String = name.trim().chars().map(|c| if c == '/' || c == '\0' { '-' } else { c }).collect();
    format!("{}.pdf", if name.is_empty() { "Untitled" } else { &name })
}

/// Where the first export of a run goes: the Documents folder, else the home folder.
pub fn default_dir(documents: Option<PathBuf>, home: PathBuf) -> PathBuf {
    documents.filter(|d| d.is_dir()).unwrap_or(home)
}

/// The `output-uri` print setting for `name` in `dir`, percent-encoded as GTK's file printer
/// reads it.
#[cfg(target_os = "linux")]
pub fn output_uri(dir: &std::path::Path, name: &str) -> Result<String, String> {
    gtk::glib::filename_to_uri(dir.join(pdf_file_name(name)), None).map(|u| u.to_string()).map_err(|e| e.to_string())
}

/// The folder the user printed to, from the `output-uri` the dialog left in the settings.
#[cfg(target_os = "linux")]
pub fn chosen_dir(uri: &str) -> Option<PathBuf> {
    let (path, _) = gtk::glib::filename_from_uri(uri).ok()?;
    path.parent().filter(|d| d.is_dir()).map(std::path::Path::to_path_buf)
}

#[cfg(target_os = "linux")]
static LAST_DIR: std::sync::Mutex<Option<PathBuf>> = std::sync::Mutex::new(None);

/// Show the print dialog for `window`'s page, set up to save `<name>.pdf`. Resolves once the
/// dialog is cancelled or the PDF is written, so the page can be put back only after WebKit has
/// laid it out for print. Ok(false) where this is not available (the caller uses `window.print()`).
#[cfg(target_os = "linux")]
pub async fn print(window: tauri::WebviewWindow, name: String) -> Result<bool, String> {
    let dir = LAST_DIR.lock().unwrap().clone().filter(|d| d.is_dir());
    let dir = dir.unwrap_or_else(|| default_dir(gtk::glib::user_special_dir(gtk::glib::UserDirectory::Documents), gtk::glib::home_dir()));
    let uri = output_uri(&dir, &name)?;
    let (tx, rx) = std::sync::mpsc::channel::<Result<(), String>>();
    window
        .with_webview(move |webview| {
            use gtk::prelude::{Cast, WidgetExt};
            use std::{cell::RefCell, rc::Rc};
            use webkit2gtk::{PrintOperation, PrintOperationExt, PrintOperationResponse};
            let view = webview.inner();
            let settings = gtk::PrintSettings::new();
            // GTK names its file printer with its own translation of "Print to File".
            settings.set_printer(&gtk::glib::dgettext(Some("gtk30"), "Print to File"));
            settings.set("output-file-format", Some("pdf"));
            settings.set("output-uri", Some(&uri));
            let op = PrintOperation::new(&view);
            op.set_print_settings(&settings);
            // WebKit prints after the dialog returns; this keeps the operation until it is done.
            let keep = Rc::new(RefCell::new(Some(op.clone())));
            let error = Rc::new(RefCell::new(None::<String>));
            let failed = Rc::clone(&error);
            op.connect_failed(move |_, e| *failed.borrow_mut() = Some(e.to_string()));
            let done = tx.clone();
            let kept = Rc::clone(&keep);
            op.connect_finished(move |op| {
                if let Some(dir) = op.print_settings().and_then(|s| s.get("output-uri")).and_then(|u| chosen_dir(&u)) {
                    *LAST_DIR.lock().unwrap() = Some(dir);
                }
                let _ = done.send(error.borrow_mut().take().map_or(Ok(()), Err));
                kept.borrow_mut().take();
            });
            let parent = view.toplevel().and_then(|w| w.downcast::<gtk::Window>().ok());
            if op.run_dialog(parent.as_ref()) != PrintOperationResponse::Print {
                keep.borrow_mut().take();
                let _ = tx.send(Ok(()));
            }
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|_| "print dialog closed without an answer".to_string()))
        .await
        .map_err(|e| e.to_string())??
        .map(|()| true)
}

#[cfg(not(target_os = "linux"))]
pub async fn print(_window: tauri::WebviewWindow, _name: String) -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_name_is_the_note_name() {
        assert_eq!(pdf_file_name("Meeting notes"), "Meeting notes.pdf");
        assert_eq!(pdf_file_name("Café: 2026-12-11 #1"), "Café: 2026-12-11 #1.pdf");
        assert_eq!(pdf_file_name("a/b"), "a-b.pdf");
        assert_eq!(pdf_file_name("  "), "Untitled.pdf");
    }

    #[test]
    fn first_export_goes_to_documents_if_it_exists() {
        let tmp = std::env::temp_dir();
        assert_eq!(default_dir(Some(tmp.clone()), "/home/x".into()), tmp);
        assert_eq!(default_dir(Some("/no/such/grove-dir".into()), "/home/x".into()), PathBuf::from("/home/x"));
        assert_eq!(default_dir(None, "/home/x".into()), PathBuf::from("/home/x"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn output_uri_is_percent_encoded_and_round_trips_to_its_folder() {
        let dir = std::env::temp_dir();
        let uri = output_uri(&dir, "My note #1 ü").unwrap();
        assert!(uri.starts_with("file:///") && uri.ends_with("/My%20note%20%231%20%C3%BC.pdf"), "{uri}");
        assert_eq!(gtk::glib::filename_from_uri(&uri).unwrap().0, dir.join("My note #1 ü.pdf"));
        assert_eq!(chosen_dir(&uri), Some(dir));
        assert_eq!(chosen_dir("file:///no/such/grove-dir/x.pdf"), None);
    }
}
