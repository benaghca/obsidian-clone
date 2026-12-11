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
//!   Tauri already builds with, and only the features it already turns on. It runs on a thread of
//!   its own (COM single-threaded apartment), owned by the window, so the window waits for it.
//!   The owner closing answers `None` at once, whenever it happens: before the chooser shows (it
//!   then never shows: it checks right before `Show`), or while it is open (Windows destroys an
//!   owned dialog with its owner, and any window left on the chooser's thread is closed).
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

/// One answer per chooser: the first of the chooser's own answer and its owner window going
/// away. Later ones are dropped (the command has already answered and freed the slot).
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

    fn is_settled(&self) -> bool {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).is_none()
    }
}

const OWNER_GONE: &str = "folder chooser: the window that asked is gone";

/// Right before a chooser shows: only if nothing has answered yet (the owner closing answers
/// first) and the owner window is still there. Otherwise no chooser opens.
#[cfg_attr(not(windows), allow(dead_code))]
fn may_show(settle: &Settle, owner_is_there: bool) -> Result<(), String> {
    if settle.is_settled() || !owner_is_there {
        return Err(OWNER_GONE.into());
    }
    Ok(())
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

#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
/// The chosen folder as text, or an error for a path that is not valid Unicode (Grove's paths
/// are strings; a substituted character would name a different folder).
fn path_text(path: std::path::PathBuf) -> Result<String, String> {
    path.into_os_string()
        .into_string()
        .map_err(|_| "folder chooser: the chosen folder's name is not valid Unicode; type its path instead".to_string())
}

#[cfg(target_os = "linux")]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, settle: std::sync::Arc<Settle>) -> Result<(), String> {
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            use gtk::prelude::*;
            use std::{cell::RefCell, rc::Rc};
            let Ok(parent) = owner.gtk_window() else {
                settle.send(Err(OWNER_GONE.into()));
                return;
            };
            let dialog = gtk::FileChooserNative::new(Some(&title), Some(&parent), gtk::FileChooserAction::SelectFolder, Some("_Select"), Some("_Cancel"));
            dialog.set_modal(true);
            dialog.set_create_folders(true);
            if let Some(dir) = start {
                let _ = dialog.set_current_folder(dir);
            }
            // One answer, from whichever comes first: the chooser's response, the chooser hidden
            // or destroyed without one, or the window that asked being destroyed. Until then
            // this keeps the dialog (it must outlive `show()`).
            struct Open {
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
            // GTK hides the chooser (notify::visible) just before it emits `response`, and may
            // hide or destroy it with no response at all. So a hide answers `None`, but only once
            // the loop is idle again, after a response that follows it has answered first.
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
        })
        .map_err(|err| format!("folder chooser: {err}"))
}

/// Run `then` when the main loop is next idle: after the signal being handled, and any signal
/// GTK emits right after it, have run.
#[cfg(target_os = "linux")]
fn after_any_response(then: impl FnOnce() + 'static) {
    gtk::glib::idle_add_local_once(then);
}

#[cfg(windows)]
fn show<R: Runtime>(window: &WebviewWindow<R>, title: String, start: Option<String>, settle: std::sync::Arc<Settle>) -> Result<(), String> {
    use std::sync::atomic::AtomicU32;
    use windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    // A window handle is not `Send`; the number is. No owner, no chooser.
    let owner = window.hwnd().map(|hwnd| hwnd.0 as isize).map_err(|err| format!("{OWNER_GONE} ({err})"))?;
    // The thread that owns the window, to tell it from a later window given the same handle.
    // SAFETY: plain query; a handle that is no longer a window gives 0.
    let owner_thread = unsafe { GetWindowThreadProcessId(owner_hwnd(owner), None) };
    if owner_thread == 0 {
        return Err(OWNER_GONE.into());
    }
    // The owner closing answers `None` now, so the command finishes and Browse is free again even
    // if the chooser thread is still starting. It also closes any window that thread has open.
    let chooser_thread = std::sync::Arc::new(AtomicU32::new(0));
    {
        let settle = settle.clone();
        let chooser_thread = chooser_thread.clone();
        window.on_window_event(move |event| {
            if matches!(event, tauri::WindowEvent::Destroyed) && settle.send(Ok(None)) {
                close_windows_of(chooser_thread.load(Ordering::Acquire));
            }
        });
    }
    std::thread::Builder::new()
        .name("folder-chooser".into())
        .spawn(move || {
            // SAFETY: plain query of this thread's own id.
            chooser_thread.store(unsafe { windows::Win32::System::Threading::GetCurrentThreadId() }, Ordering::Release);
            let before_show = || may_show(&settle, owner_is_there(owner, owner_thread));
            settle.send(windows_pick(owner, &title, start.as_deref(), &before_show));
        })
        .map(|_| ())
        .map_err(|err| format!("folder chooser: {err}"))
}

#[cfg(windows)]
fn owner_hwnd(owner: isize) -> windows::Win32::Foundation::HWND {
    windows::Win32::Foundation::HWND(owner as *mut core::ffi::c_void)
}

/// The owner is still a window, and still the one the chooser was asked for (same thread).
#[cfg(windows)]
fn owner_is_there(owner: isize, owner_thread: u32) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsWindow};
    // SAFETY: plain queries on a handle that may be stale; both are defined for any value.
    unsafe { IsWindow(Some(owner_hwnd(owner))).as_bool() && GetWindowThreadProcessId(owner_hwnd(owner), None) == owner_thread }
}

/// Ask every shown top-level window of the chooser's thread (the dialog, if it is up) to close, which
/// cancels it. Only called when the owner went before the chooser answered, so the thread is
/// still running and the id is still its own.
#[cfg(windows)]
fn close_windows_of(thread: u32) {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::WindowsAndMessaging::{EnumThreadWindows, IsWindowVisible, PostMessageW, WM_CLOSE};
    unsafe extern "system" fn close(hwnd: HWND, _: LPARAM) -> BOOL {
        // Only shown windows: the dialog. COM's own hidden window on the thread is left alone.
        // SAFETY: plain query and a posted message, on a handle the system just enumerated.
        unsafe {
            if IsWindowVisible(hwnd).as_bool() {
                let _ = PostMessageW(Some(hwnd), WM_CLOSE, WPARAM(0), LPARAM(0));
            }
        }
        true.into()
    }
    if thread != 0 {
        // SAFETY: the callback only posts messages; it keeps nothing.
        let _ = unsafe { EnumThreadWindows(thread, Some(close), LPARAM(0)) };
    }
}

#[cfg(windows)]
fn windows_pick(owner: isize, title: &str, start: Option<&str>, before_show: &dyn Fn() -> Result<(), String>) -> Result<Option<String>, String> {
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
            // The owner may have closed while COM started and the dialog was set up. A handle
            // destroyed after this check makes `Show` fail (no owner window to create under).
            before_show()?;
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

    /// Windows: the owner closes while the chooser thread is still starting (COM, the dialog's
    /// setup). The command answers `None` at once, Browse is free again, and the chooser never
    /// shows.
    #[test]
    fn owner_closing_before_the_chooser_shows() {
        let _slot = slot();
        let (settle, command) = a_pick();
        // The owner's `Destroyed` event, on the main thread.
        assert!(settle.send(Ok(None)));
        assert_eq!(command.join().unwrap(), Ok(None));
        drop(InFlight::take().expect("Browse is free again, from any other window"));
        // The chooser thread then reaches its check before `Show`, with the owner still looking
        // alive (the handle not yet checked) or not: no chooser either way.
        assert_eq!(may_show(&settle, true), Err(OWNER_GONE.into()));
        assert_eq!(may_show(&settle, false), Err(OWNER_GONE.into()));
        assert!(!settle.send(Err(OWNER_GONE.into())), "its own answer comes too late and is dropped");
    }

    /// Windows: the owner is gone by the time the chooser thread checks, before its `Destroyed`
    /// event is handled. No chooser, and the command answers with the error (the notice says to
    /// type the path).
    #[test]
    fn owner_gone_at_the_check_before_show() {
        let _slot = slot();
        let (settle, command) = a_pick();
        let shown = may_show(&settle, false);
        assert_eq!(shown, Err(OWNER_GONE.into()));
        assert!(settle.send(shown.map(|()| None)));
        assert!(!settle.send(Ok(None)), "the Destroyed event that follows is dropped");
        assert_eq!(command.join().unwrap(), Err(OWNER_GONE.into()));
        drop(InFlight::take().expect("Browse is free again"));
    }

    /// Windows: the owner closes while the chooser is open. The command answers `None` at once;
    /// the chooser's own answer (cancelled as its owner went, or even a folder) is dropped.
    #[test]
    fn owner_closing_while_the_chooser_is_open() {
        let _slot = slot();
        let (settle, command) = a_pick();
        assert_eq!(may_show(&settle, true), Ok(()));
        assert!(settle.send(Ok(None)));
        assert_eq!(command.join().unwrap(), Ok(None));
        drop(InFlight::take().expect("Browse is free again"));
        assert!(!settle.send(Ok(Some("/tmp/late".into()))));
    }

    /// GTK: a chooser hidden just before its response (GTK's normal order) answers with the
    /// response; hidden or destroyed with no response, it answers `None`.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_hidden_chooser_answers_none_unless_a_response_follows() {
        let _slot = slot();
        let context = gtk::glib::MainContext::default();
        let run_idle = || while context.iteration(false) {};

        let (settle, command) = a_pick();
        let on_hidden = settle.clone();
        after_any_response(move || {
            on_hidden.send(Ok(None));
        });
        settle.send(Ok(Some("/tmp/grove-s1208-si-picked".into())));
        run_idle();
        assert_eq!(command.join().unwrap(), Ok(Some("/tmp/grove-s1208-si-picked".into())));

        let (settle, command) = a_pick();
        let on_hidden = settle.clone();
        after_any_response(move || {
            on_hidden.send(Ok(None));
        });
        run_idle();
        assert_eq!(command.join().unwrap(), Ok(None));
        drop(InFlight::take().expect("Browse is free again"));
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
