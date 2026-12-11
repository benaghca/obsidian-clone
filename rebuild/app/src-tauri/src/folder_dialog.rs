//! "Browse" beside a vault folder path: the system's own folder chooser, over the window that
//! asked, with only what the build already compiles.
//!
//! - Linux: GTK's `FileChooserNative` in select-folder mode (gtk 0.18, already a dependency). It
//!   is GTK's own chooser, or the desktop portal's when GTK is set to use one. It is built and
//!   shown on the main thread and answers through its `response` signal, so the event loop keeps
//!   running while it is open.
//! - Windows: the shell's `IFileOpenDialog` with `FOS_PICKFOLDERS`, through the `windows` crate
//!   Tauri already builds with, and only the features it already turns on. It runs on a thread of
//!   its own (COM single-threaded apartment), owned by the window, so the window waits for it.
//! - Elsewhere: an error; the path is still typed.
//!
//! The answer is the chosen folder's absolute path, or `None` when the chooser was cancelled.
//! Nothing is opened or created here: the front end fills its path field and the usual
//! `open_vault` / `create_vault` run when the user confirms.

use tauri::{Runtime, WebviewWindow};

/// The `pick_folder` command (lib.rs): the chosen folder, `None` when cancelled. `start` is
/// where the chooser opens, if that folder exists.
pub(crate) async fn pick<R: Runtime>(window: WebviewWindow<R>, title: String, start: Option<String>) -> Result<Option<String>, String> {
    let start = start.filter(|dir| std::path::Path::new(dir).is_dir());
    let (tx, rx) = std::sync::mpsc::channel::<Result<Option<String>, String>>();
    show(&window, title, start, tx)?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(Ok(None)))
        .await
        .map_err(|err| format!("folder chooser: {err}"))?
}

type Answer = std::sync::mpsc::Sender<Result<Option<String>, String>>;

#[cfg(target_os = "linux")]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, tx: Answer) -> Result<(), String> {
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            use gtk::prelude::*;
            let parent = owner.gtk_window().ok();
            let dialog = gtk::FileChooserNative::new(Some(&title), parent.as_ref(), gtk::FileChooserAction::SelectFolder, Some("_Select"), Some("_Cancel"));
            dialog.set_modal(true);
            dialog.set_create_folders(true);
            if let Some(dir) = start {
                let _ = dialog.set_current_folder(dir);
            }
            // The dialog must outlive `show()`: the response handler keeps it until it answers.
            let keep = std::cell::RefCell::new(Some(dialog.clone()));
            dialog.connect_response(move |chooser, response| {
                let path = (response == gtk::ResponseType::Accept)
                    .then(|| chooser.filename())
                    .flatten()
                    .map(|path| path.to_string_lossy().into_owned());
                let _ = tx.send(Ok(path));
                keep.borrow_mut().take();
            });
            dialog.show();
        })
        .map_err(|err| format!("folder chooser: {err}"))
}

#[cfg(windows)]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, tx: Answer) -> Result<(), String> {
    // A window handle is not `Send`; the number is.
    let owner = window.hwnd().map(|hwnd| hwnd.0 as isize).ok();
    std::thread::Builder::new()
        .name("folder-chooser".into())
        .spawn(move || {
            let _ = tx.send(windows_pick(owner, &title, start.as_deref()));
        })
        .map(|_| ())
        .map_err(|err| format!("folder chooser: {err}"))
}

#[cfg(windows)]
fn windows_pick(owner: Option<isize>, title: &str, start: Option<&str>) -> Result<Option<String>, String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
    let fail = |err: windows::core::Error| format!("folder chooser: {err}");
    // SAFETY: COM is initialised on this thread (its own) for the calls below, and released
    // after them; every interface is dropped before `CoUninitialize`.
    unsafe {
        let init = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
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
            if let Err(err) = dialog.Show(owner.map(|raw| HWND(raw as *mut core::ffi::c_void))) {
                return if err.code() == ERROR_CANCELLED.to_hresult() { Ok(None) } else { Err(fail(err)) };
            }
            let item = dialog.GetResult().map_err(fail)?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).map_err(fail)?;
            let path = name.to_string().map_err(|err| format!("folder chooser: {err}"));
            CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
            path.map(Some)
        })();
        if init.is_ok() {
            CoUninitialize();
        }
        picked
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
fn show<R: Runtime>(_window: &WebviewWindow<R>, _title: String, _start: Option<String>, _tx: Answer) -> Result<(), String> {
    Err("no folder chooser on this system: type the folder path".into())
}
