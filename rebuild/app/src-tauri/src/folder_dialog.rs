//! "Browse" beside a vault folder path: the system's own folder chooser, over the window that
//! asked, with only what the build already compiles.
//!
//! - Linux: GTK's `FileChooserNative` in select-folder mode (gtk 0.18, already a dependency). It
//!   is GTK's own chooser, or the desktop portal's when GTK is set to use one. It is built and
//!   shown on the main thread and answers through its `response` signal, so the event loop keeps
//!   running while it is open. If the window that asked is destroyed first, the chooser is
//!   destroyed with it and the command answers `None`.
//! - Windows: the shell's `IFileOpenDialog` with `FOS_PICKFOLDERS`, through the `windows` crate
//!   Tauri already builds with, and only the features it already turns on. It runs on a thread of
//!   its own (COM single-threaded apartment), owned by the window, so the window waits for it.
//!   Windows destroys an owned dialog with its owner, so `Show` returns then too.
//! - Elsewhere: an error; the path is still typed.
//!
//! One chooser at a time across the app: a second Browse while one is open is refused. A chooser
//! is never opened without the window that asked as its owner; if that window cannot be found the
//! command fails, and the front end says to type the path.
//!
//! The answer is the chosen folder's absolute path, or `None` when the chooser was cancelled.
//! Nothing is opened or created here: the front end fills its path field and the usual
//! `open_vault` / `create_vault` run when the user confirms.

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Runtime, WebviewWindow};

/// The `pick_folder` command (lib.rs): the chosen folder, `None` when cancelled. `start` is
/// where the chooser opens, if that folder exists.
pub(crate) async fn pick<R: Runtime>(window: WebviewWindow<R>, title: String, start: Option<String>) -> Result<Option<String>, String> {
    let _one = InFlight::take()?;
    let start = start.filter(|dir| std::path::Path::new(dir).is_dir());
    let (tx, rx) = std::sync::mpsc::channel::<Result<Option<String>, String>>();
    show(&window, title, start, tx)?;
    // A sender dropped without an answer (the chooser went away some other way) is a cancel.
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(Ok(None)))
        .await
        .map_err(|err| format!("folder chooser: {err}"))?
}

static OPEN: AtomicBool = AtomicBool::new(false);

/// Held while a chooser is open; a second `pick` fails instead of stacking another chooser.
struct InFlight;

impl InFlight {
    fn take() -> Result<Self, String> {
        OPEN.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map(|_| InFlight)
            .map_err(|_| "a folder chooser is already open".to_string())
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        OPEN.store(false, Ordering::Release);
    }
}

type Answer = std::sync::mpsc::Sender<Result<Option<String>, String>>;

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
/// The chosen folder as text, or an error for a path that is not valid Unicode (Grove's paths
/// are strings; a substituted character would name a different folder).
fn path_text(path: std::path::PathBuf) -> Result<String, String> {
    path.into_os_string()
        .into_string()
        .map_err(|_| "folder chooser: the chosen folder's name is not valid Unicode; type its path instead".to_string())
}

#[cfg(target_os = "linux")]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, tx: Answer) -> Result<(), String> {
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            use gtk::prelude::*;
            use std::{cell::RefCell, rc::Rc};
            let Ok(parent) = owner.gtk_window() else {
                let _ = tx.send(Err("folder chooser: the window that asked is gone".into()));
                return;
            };
            let dialog = gtk::FileChooserNative::new(Some(&title), Some(&parent), gtk::FileChooserAction::SelectFolder, Some("_Select"), Some("_Cancel"));
            dialog.set_modal(true);
            dialog.set_create_folders(true);
            if let Some(dir) = start {
                let _ = dialog.set_current_folder(dir);
            }
            // One answer, from whichever comes first: the chooser's response, or the window that
            // asked being destroyed. Until then this keeps the dialog (it must outlive `show()`).
            struct Open {
                tx: Answer,
                dialog: gtk::FileChooserNative,
                parent: gtk::ApplicationWindow,
                gone: Option<gtk::glib::SignalHandlerId>,
            }
            let open: Rc<RefCell<Option<Open>>> = Rc::new(RefCell::new(None));
            let finish: Rc<dyn Fn(Result<Option<String>, String>, bool)> = {
                let open = open.clone();
                Rc::new(move |answer, parent_gone| {
                    let Some(mut was) = open.borrow_mut().take() else { return };
                    if parent_gone {
                        was.dialog.destroy();
                    } else if let Some(id) = was.gone.take() {
                        was.parent.disconnect(id);
                    }
                    let _ = was.tx.send(answer);
                })
            };
            let on_response = finish.clone();
            dialog.connect_response(move |chooser, response| {
                let answer = match (response == gtk::ResponseType::Accept).then(|| chooser.filename()).flatten() {
                    Some(path) => path_text(path).map(Some),
                    None => Ok(None),
                };
                on_response(answer, false);
            });
            let on_gone = finish;
            let gone = parent.connect_destroy(move |_| on_gone(Ok(None), true));
            *open.borrow_mut() = Some(Open { tx, dialog: dialog.clone(), parent, gone: Some(gone) });
            dialog.show();
        })
        .map_err(|err| format!("folder chooser: {err}"))
}

#[cfg(windows)]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, tx: Answer) -> Result<(), String> {
    // A window handle is not `Send`; the number is. No owner, no chooser.
    let owner = window.hwnd().map(|hwnd| hwnd.0 as isize).map_err(|err| format!("folder chooser: the window that asked is gone ({err})"))?;
    std::thread::Builder::new()
        .name("folder-chooser".into())
        .spawn(move || {
            let _ = tx.send(windows_pick(owner, &title, start.as_deref()));
        })
        .map(|_| ())
        .map_err(|err| format!("folder chooser: {err}"))
}

#[cfg(windows)]
fn windows_pick(owner: isize, title: &str, start: Option<&str>) -> Result<Option<String>, String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
    let fail = |err: windows::core::Error| format!("folder chooser: {err}");
    // SAFETY: COM is initialised on this thread (its own) before any call below, and released
    // after them; every interface is dropped before `CoUninitialize`.
    unsafe {
        // S_FALSE (already initialised) counts as success and is balanced the same way.
        CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE).ok().map_err(fail)?;
        let picked = (|| -> Result<Option<String>, String> {
            let dialog: IFileOpenDialog = CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).map_err(fail)?;
            let options = dialog.GetOptions().map_err(fail)?;
            dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST).map_err(fail)?;
            dialog.SetTitle(&HSTRING::from(title)).map_err(fail)?;
            if let Some(dir) = start {
                if let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(&HSTRING::from(dir), None) {
                    let _ = dialog.SetFolder(&folder);
                }
            }
            if let Err(err) = dialog.Show(Some(HWND(owner as *mut core::ffi::c_void))) {
                return if err.code() == ERROR_CANCELLED.to_hresult() { Ok(None) } else { Err(fail(err)) };
            }
            let item = dialog.GetResult().map_err(fail)?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).map_err(fail)?;
            let path = name.to_string().map_err(|_| "folder chooser: the chosen folder's name is not valid Unicode; type its path instead".to_string());
            CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
            path.map(Some)
        })();
        CoUninitialize();
        picked
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
fn show<R: Runtime>(_window: &WebviewWindow<R>, _title: String, _start: Option<String>, _tx: Answer) -> Result<(), String> {
    Err("no folder chooser on this system: type the folder path".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_chooser_at_a_time() {
        let first = InFlight::take().expect("the first chooser opens");
        assert_eq!(InFlight::take().err().as_deref(), Some("a folder chooser is already open"));
        drop(first);
        drop(InFlight::take().expect("a chooser opens again once the first has answered"));
    }

    #[cfg(unix)]
    #[test]
    fn a_path_that_is_not_unicode_is_an_error_not_a_substitute() {
        use std::os::unix::ffi::OsStringExt;
        assert_eq!(path_text("/tmp/Notes".into()).as_deref(), Ok("/tmp/Notes"));
        let bad = std::path::PathBuf::from(std::ffi::OsString::from_vec(b"/tmp/caf\xe9".to_vec()));
        assert!(path_text(bad).unwrap_err().contains("not valid Unicode"));
    }
}
