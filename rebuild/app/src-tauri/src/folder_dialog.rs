//! "Browse" beside a vault folder path: the system's own folder chooser, over the window that
//! asked, with only what the build already compiles.
//!
//! - Linux: GTK's `FileChooserNative` in select-folder mode (gtk 0.18, already a dependency). It
//!   is GTK's own chooser, or the desktop portal's when GTK is set to use one. It is built and
//!   shown on the main thread and answers through its `response` signal, so the event loop keeps
//!   running while it is open. If the window that asked is destroyed first, the chooser is
//!   destroyed with it and the command answers `None`. A chooser hidden or destroyed with no
//!   response at all answers `None` too.
//! - Windows: the shell's `IFileOpenDialog` with `FOS_PICKFOLDERS`, through the `windows` crate
//!   Tauri already builds with, and only the features it already turns on. It is created and
//!   shown modally on the owner window's own UI thread (Tauri's main thread, a COM
//!   single-threaded apartment). Only that thread can destroy the owner, so the owner checked
//!   right before `Show` is the owner `Show` gets; if the owner is destroyed while the chooser is
//!   open, Windows destroys the owned chooser with it and `Show` returns. The answer, and so the
//!   free slot, comes only after `Show` has returned and the dialog is released.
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
    show(&window, title, start, std::sync::Arc::new(Settle::new(tx)))?;
    tauri::async_runtime::spawn_blocking(move || wait(rx))
        .await
        .map_err(|err| format!("folder chooser: {err}"))?
}

type Answer = std::sync::mpsc::Sender<Result<Option<String>, String>>;

/// The command's answer. A sender dropped without an answer (the chooser went away some other
/// way) is a cancel.
fn wait(rx: std::sync::mpsc::Receiver<Result<Option<String>, String>>) -> Result<Option<String>, String> {
    rx.recv().unwrap_or(Ok(None))
}

/// One answer per chooser: the first of its ways to end (on Linux: its response, a hide or
/// destroy without one, or its window going away). Later ones are dropped.
struct Settle(std::sync::Mutex<Option<Answer>>);

impl Settle {
    fn new(tx: Answer) -> Self {
        Settle(std::sync::Mutex::new(Some(tx)))
    }

    /// True if this was the first answer.
    fn send(&self, answer: Result<Option<String>, String>) -> bool {
        let first = self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
        first.map(|tx| tx.send(answer)).is_some()
    }
}

const OWNER_GONE: &str = "folder chooser: the window that asked is gone";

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

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
/// The chosen folder as text, or an error for a path that is not valid Unicode (Grove's paths
/// are strings; a substituted character would name a different folder).
fn path_text(path: std::path::PathBuf) -> Result<String, String> {
    path.into_os_string()
        .into_string()
        .map_err(|_| "folder chooser: the chosen folder's name is not valid Unicode, so Grove cannot open it".to_string())
}

#[cfg(target_os = "linux")]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, settle: std::sync::Arc<Settle>) -> Result<(), String> {
    let owner = window.clone();
    window
        .run_on_main_thread(move || match owner.gtk_window() {
            Ok(parent) => {
                gtk_chooser(&parent, &title, start.as_deref(), settle);
            }
            Err(_) => {
                settle.send(Err(OWNER_GONE.into()));
            }
        })
        .map_err(|err| format!("folder chooser: {err}"))
}

/// GTK's chooser over `parent`, shown, on the main thread. It answers `settle` once: on its
/// response, when it is hidden or destroyed without one, or when `parent` is destroyed (the
/// chooser is destroyed with it). Returned for the tests that drive it.
#[cfg(target_os = "linux")]
fn gtk_chooser(parent: &impl gtk::glib::IsA<gtk::Window>, title: &str, start: Option<&str>, settle: std::sync::Arc<Settle>) -> gtk::FileChooserNative {
    use gtk::prelude::*;
    use std::{cell::RefCell, rc::Rc};
    let parent: gtk::Window = parent.clone().upcast();
    let dialog = gtk::FileChooserNative::new(Some(title), Some(&parent), gtk::FileChooserAction::SelectFolder, Some("_Select"), Some("_Cancel"));
    dialog.set_modal(true);
    dialog.set_create_folders(true);
    if let Some(dir) = start {
        let _ = dialog.set_current_folder(dir);
    }
    // One answer, from whichever comes first: the chooser's response, the chooser hidden or
    // destroyed without one, or the window that asked being destroyed. Until then this keeps
    // the dialog (it must outlive the caller).
    struct Open {
        dialog: gtk::FileChooserNative,
        parent: gtk::Window,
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
            settle.send(answer);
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
    // GTK hides the chooser (notify::visible) just before it emits `response`, and may hide or
    // destroy it with no response at all. So a hide answers `None`, but only once the loop is
    // idle again, after a response that follows it has answered first.
    let on_hidden = finish.clone();
    dialog.connect_visible_notify(move |chooser| {
        if !chooser.is_visible() {
            let finish = on_hidden.clone();
            after_any_response(move || finish(Ok(None), false));
        }
    });
    let on_gone = finish;
    let gone = parent.connect_destroy(move |_| on_gone(Ok(None), true));
    *open.borrow_mut() = Some(Open { dialog: dialog.clone(), parent, gone: Some(gone) });
    dialog.show();
    dialog
}

/// Run `then` when the main loop is next idle: after the signal being handled, and any signal
/// GTK emits right after it, have run.
#[cfg(target_os = "linux")]
fn after_any_response(then: impl FnOnce() + 'static) {
    gtk::glib::idle_add_local_once(then);
}

#[cfg(windows)]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, settle: std::sync::Arc<Settle>) -> Result<(), String> {
    let owner = window.clone();
    // On the owner's UI thread. While `Show` runs its modal loop there, tao queues its own
    // events (it does not re-enter Tauri's handler), and the owner is disabled behind the chooser.
    // If this task is dropped unrun (the app is closing), `settle` goes with it: a cancel.
    window
        .run_on_main_thread(move || {
            let answer = match owner.hwnd() {
                Ok(hwnd) => windows_pick(hwnd.0 as isize, &title, start.as_deref()),
                Err(err) => Err(format!("{OWNER_GONE} ({err})")),
            };
            settle.send(answer);
        })
        .map_err(|err| format!("folder chooser: {err}"))
}

/// The chooser, modal over `owner`. Runs on `owner`'s own UI thread (see `show`).
#[cfg(windows)]
fn windows_pick(owner: isize, title: &str, start: Option<&str>) -> Result<Option<String>, String> {
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{ERROR_CANCELLED, HWND};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows::Win32::UI::Shell::{FileOpenDialog, IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, SIGDN_FILESYSPATH};
    use windows::Win32::UI::WindowsAndMessaging::IsWindow;
    let fail = |err: windows::core::Error| format!("folder chooser: {err}");
    // SAFETY: COM is initialised on this thread (already an STA for the webview: S_FALSE) before
    // any call below, and released after them; every interface is dropped before
    // `CoUninitialize`.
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
            // Still the window that asked: only this thread can destroy it (Win32's DestroyWindow
            // rule), and nothing runs on this thread between this check and `Show`.
            if !IsWindow(Some(HWND(owner as *mut core::ffi::c_void))).as_bool() {
                return Err(OWNER_GONE.into());
            }
            if let Err(err) = dialog.Show(Some(HWND(owner as *mut core::ffi::c_void))) {
                return if err.code() == ERROR_CANCELLED.to_hresult() { Ok(None) } else { Err(fail(err)) };
            }
            let item = dialog.GetResult().map_err(fail)?;
            let name = item.GetDisplayName(SIGDN_FILESYSPATH).map_err(fail)?;
            let path = name.to_string().map_err(|_| "folder chooser: the chosen folder's name is not valid Unicode, so Grove cannot open it".to_string());
            CoTaskMemFree(Some(name.0 as *const core::ffi::c_void));
            path.map(Some)
        })();
        CoUninitialize();
        picked
    }
}

#[cfg(not(any(target_os = "linux", windows)))]
fn show<R: Runtime>(_window: &WebviewWindow<R>, _title: String, _start: Option<String>, _settle: std::sync::Arc<Settle>) -> Result<(), String> {
    Err("no folder chooser on this system: type the folder path".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The tests that take the app-wide chooser slot run one at a time.
    static SLOT: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn slot() -> std::sync::MutexGuard<'static, ()> {
        SLOT.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// A pick as `pick` runs it, without a window: the slot, the answer, and the waiting command.
    /// Returns the shared answer and the command, which answers and frees the slot when it ends.
    fn a_pick() -> (std::sync::Arc<Settle>, std::thread::JoinHandle<Result<Option<String>, String>>) {
        let one = InFlight::take().expect("no other chooser is open");
        let (tx, rx) = std::sync::mpsc::channel();
        let settle = std::sync::Arc::new(Settle::new(tx));
        let command = std::thread::spawn(move || {
            let _one = one;
            wait(rx)
        });
        (settle, command)
    }

    #[test]
    fn one_chooser_at_a_time() {
        let _slot = slot();
        let first = InFlight::take().expect("the first chooser opens");
        assert_eq!(InFlight::take().err().as_deref(), Some("a folder chooser is already open"));
        drop(first);
        drop(InFlight::take().expect("a chooser opens again once the first has answered"));
    }

    #[test]
    fn the_chooser_answers_once() {
        let _slot = slot();
        let (settle, command) = a_pick();
        assert!(settle.send(Ok(Some("/tmp/Notes".into()))));
        assert!(!settle.send(Ok(None)), "a second answer is dropped");
        assert_eq!(command.join().unwrap(), Ok(Some("/tmp/Notes".into())));
        drop(InFlight::take().expect("Browse is free again"));
    }

    /// Browse stays refused, from every window, until the chooser has closed and answered (on
    /// Windows the answer is sent only after `Show` has returned and the dialog is released).
    #[test]
    fn browse_stays_refused_until_the_chooser_has_answered() {
        let _slot = slot();
        let (settle, command) = a_pick();
        assert_eq!(InFlight::take().err().as_deref(), Some("a folder chooser is already open"));
        std::thread::sleep(std::time::Duration::from_millis(50));
        assert!(!command.is_finished(), "no answer while the chooser is open");
        assert_eq!(InFlight::take().err().as_deref(), Some("a folder chooser is already open"));
        assert!(settle.send(Ok(None)));
        assert_eq!(command.join().unwrap(), Ok(None));
        drop(InFlight::take().expect("Browse is free once the chooser answered"));
    }

    /// A pick whose chooser task never runs (dropped with the app's event loop) is a cancel.
    #[test]
    fn a_chooser_task_dropped_unrun_is_a_cancel() {
        let _slot = slot();
        let (settle, command) = a_pick();
        drop(settle);
        assert_eq!(command.join().unwrap(), Ok(None));
        drop(InFlight::take().expect("Browse is free again"));
    }

    /// GTK's real chooser over a real window, driven through its own signals: hidden with no
    /// response, destroyed with no response, GTK's own dialog answering Select and Cancel, and
    /// the window that asked destroyed while it is open. Each answers once, frees Browse, and
    /// the next chooser opens. Needs a display, so it is ignored in the normal run;
    /// scripts/real-gtk-chooser.sh runs it in a private headless sway (GTK's own chooser, no
    /// portal) with GROVE_SI_GTK_DIR set to a scratch folder to select.
    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "needs a display: scripts/real-gtk-chooser.sh runs it in a private headless sway"]
    fn gtk_chooser_answers_once_however_it_goes_away() {
        use gtk::prelude::*;
        use std::time::{Duration, Instant};
        let _slot = slot();
        let dir = std::env::var("GROVE_SI_GTK_DIR").expect("GROVE_SI_GTK_DIR: a scratch folder to select");
        gtk::init().expect("a display: the private sway's WAYLAND_DISPLAY");
        let context = gtk::glib::MainContext::default();
        let pump = |ms: u64| {
            let until = Instant::now() + Duration::from_millis(ms);
            while Instant::now() < until {
                while context.iteration(false) {}
                std::thread::sleep(Duration::from_millis(10));
            }
        };
        // The command's answer, while GTK runs; a chooser that never answers fails the test.
        let answer = |command: std::thread::JoinHandle<Result<Option<String>, String>>| {
            let until = Instant::now() + Duration::from_secs(5);
            while !command.is_finished() {
                assert!(Instant::now() < until, "the chooser never answered");
                pump(20);
            }
            command.join().unwrap()
        };
        let open = |window: &gtk::Window, start: Option<&str>| {
            let (settle, command) = a_pick();
            let chooser = gtk_chooser(window, "Open vault folder", start, settle);
            pump(800);
            assert!(chooser.is_visible(), "the chooser is shown");
            assert!(!command.is_finished(), "no answer while it is open");
            assert_eq!(InFlight::take().err().as_deref(), Some("a folder chooser is already open"));
            (chooser, command)
        };
        // GTK's own dialog inside the native chooser (no portal here).
        let gtk_dialog = || {
            gtk::Window::list_toplevels()
                .into_iter()
                .filter_map(|w| w.downcast::<gtk::FileChooserDialog>().ok())
                .find(|d| d.is_visible())
                .expect("GTK's own chooser dialog is up")
        };
        let window = gtk::Window::new(gtk::WindowType::Toplevel);
        window.set_default_size(800, 600);
        window.show();
        pump(300);

        let (chooser, command) = open(&window, None);
        chooser.hide();
        assert_eq!(answer(command), Ok(None), "hidden with no response: a cancel");
        eprintln!("PASS hidden with no response: None, and Browse is free");

        let (chooser, command) = open(&window, None);
        chooser.destroy();
        assert_eq!(answer(command), Ok(None), "destroyed with no response: a cancel");
        eprintln!("PASS destroyed with no response: None, and the next chooser opened");

        let (_chooser, command) = open(&window, Some(&dir));
        gtk_dialog().response(gtk::ResponseType::Accept);
        assert_eq!(answer(command), Ok(Some(dir.clone())), "Select: GTK hides, then responds; the folder is kept");
        eprintln!("PASS Select in GTK's own dialog: the folder ({dir})");

        let (_chooser, command) = open(&window, Some(&dir));
        gtk_dialog().response(gtk::ResponseType::Cancel);
        assert_eq!(answer(command), Ok(None), "Cancel");
        eprintln!("PASS Cancel in GTK's own dialog: None");

        let second = gtk::Window::new(gtk::WindowType::Toplevel);
        second.show();
        pump(300);
        let (chooser, command) = open(&window, None);
        // SAFETY: the test owns this window and does not use it afterwards.
        unsafe { window.destroy() };
        assert_eq!(answer(command), Ok(None), "the window that asked is gone: a cancel");
        assert!(!chooser.is_visible(), "and its chooser went with it");
        eprintln!("PASS the window that asked destroyed: None, chooser gone");
        let (_chooser, command) = open(&second, Some(&dir));
        gtk_dialog().response(gtk::ResponseType::Accept);
        assert_eq!(answer(command), Ok(Some(dir.clone())), "a chooser over the other window still works");
        eprintln!("PASS a chooser over the other window opens and answers");
        // SAFETY: as above.
        unsafe { second.destroy() };
        pump(100);
        drop(InFlight::take().expect("Browse is free at the end"));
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
