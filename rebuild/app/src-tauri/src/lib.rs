//! Tauri commands for the notes vault.
//!
//! The front end calls these with `invoke`. Paths are vault-relative and use `/`.
//! `write_note` does not emit `vault-changed` to the window that saved (the save is its own write,
//! ignored for 500ms), only to other windows (a note's own window, or the main one). `create_note`, `rename_path`, and `delete_path` update the index before they
//! return, and the watcher also emits `vault-changed` about 100ms later. Treat that event as
//! idempotent and call `list_files` / `link_index` for the authoritative state.
//!
//! `vault-changed` is `{ kind: "create"|"modify"|"remove"|"rename", paths: string[] }`.
//! A rename's `paths` are `[from, to]`. A renamed directory covers every file under that prefix.
//!
//! Search hits use 1-based `line`. A file-name match uses `line: 0` and `text` equal to the
//! display name. Several words must all occur on the same line. Link paths keep the file's real
//! casing. Notes with no resolved links are omitted from `outgoing` and `backlinks`.
//! `last_vault` does not open the folder; call `open_vault` with its path.
//! `create_vault` makes one new empty folder (the parent must already exist; an
//! existing path is refused) and then opens it the same way as `open_vault`.

mod clipboard;
mod config;
mod config_io;
mod edit;
#[cfg(test)]
mod edit_fuzz;
#[cfg(test)]
mod link_page_tests;
#[cfg(test)]
mod smoke;
mod folder_dialog;
mod fsutil;
mod history;
/// Fix B (piece HZ, prototype): `GROVE_FRAME_PACING=compositor`.
#[cfg(target_os = "linux")]
mod frame_pacing;
mod index;
mod link_reads;
mod lockdown;
mod outside;
mod model;
mod pdf_export;
mod queue;
mod search_scan;
mod vault;
/// Fix A2 (piece HZ): exported through `main.rs`. Public only for that.
#[cfg(target_os = "linux")]
#[doc(hidden)]
pub mod vblank;
mod watch;
/// Windows forms of the Linux file system calls (`renameat2`, `openat`, `/proc`).
#[cfg(windows)]
mod win;
mod write_dispatch;

use crate::index::NoteProperties;
use crate::model::{Backlink, EmbeddedHit, FileEntry, LinkChanges, LinkIndex, SearchHit, SearchNote, SearchLine, VaultInfo};
use crate::queue::{invoke_key, Reply, WriteQueue, WriteTicket};
use crate::watch::WatchMsg;
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::{mpsc, Arc, RwLock, RwLockReadGuard, RwLockWriteGuard};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct AppState {
    pub(crate) inner: Arc<RwLock<Inner>>,
    pub(crate) write_queue: WriteQueue,
    pub(crate) watch_tx: mpsc::Sender<WatchMsg>,
    /// One search generation per window, so a newer query stops the older scan.
    pub(crate) search_gen: search_scan::SearchSlots,
}

pub struct Inner {
    pub(crate) config_dir: std::path::PathBuf,
    pub(crate) vault: Option<vault::Vault>,
}

pub(crate) fn read<T>(rw: &RwLock<T>) -> RwLockReadGuard<'_, T> { rw.read().unwrap_or_else(|e| e.into_inner()) }
pub(crate) fn lock<T>(rw: &RwLock<T>) -> RwLockWriteGuard<'_, T> { rw.write().unwrap_or_else(|e| e.into_inner()) }

/// Writers (saves and other mutations, watcher batches) waiting for the vault lock. Link
/// settling and link replies (`link_reads`) step aside while any are.
pub(crate) static WRITERS_WAITING: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

/// `lock` for a mutation: counted in `WRITERS_WAITING` until it holds the lock.
pub(crate) fn write_lock<T>(rw: &RwLock<T>) -> RwLockWriteGuard<'_, T> {
    use std::sync::atomic::Ordering;
    WRITERS_WAITING.fetch_add(1, Ordering::SeqCst);
    let guard = lock(rw);
    WRITERS_WAITING.fetch_sub(1, Ordering::SeqCst);
    guard
}

fn wrap_handler<R: tauri::Runtime>(handler: impl Fn(tauri::ipc::Invoke<R>) -> bool) -> impl Fn(tauri::ipc::Invoke<R>) -> bool {
    move |invoke| {
        let is_write = WriteQueue::is_write_command(invoke.message.command());
        let key = invoke_key(&invoke.message);
        let shared = Arc::clone(&invoke.message.webview_ref().state::<AppState>().write_queue.shared);
        if !is_write {
            return handler(invoke);
        }
        // The lease is moved into the spawned future, so dropping that task before
        // `take_ingress` skips the save. A live lease or ticket withholds exit.
        let Some(lease) = WriteQueue::arm_accepted(&shared, key) else {
            return handler(invoke);
        };
        let message = invoke.message;
        let resolver = invoke.resolver;
        let acl = invoke.acl;
        resolver.respond_async_serialized(async move { write_dispatch::run(lease, message, acl, key).await });
        true
    }
}

pub fn run() {
    #[cfg(target_os = "linux")]
    graphics_env();
    tauri::Builder::default()
        // Only the front end's own trusted-click handler may open links. The
        // plugin's injected page script would also send any <a target=_blank>
        // click (even a scripted one) to the system browser, so it is off.
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .setup(|app| {
            let (tx, rx) = mpsc::channel();
            let config_dir = app.path().app_config_dir().unwrap_or_else(|_| fallback_config_dir());
            let _ = std::fs::create_dir_all(&config_dir);
            app.manage(AppState {
                inner: Arc::new(RwLock::new(Inner { config_dir, vault: None })),
                write_queue: WriteQueue::default(),
                watch_tx: tx.clone(),
                search_gen: search_scan::SearchSlots::default(),
            });
            app.manage(lockdown::FrameOrigins::new());
            app.manage(lockdown::PdfBlobs::new());
            app.manage(lockdown::PdfFrameFlags::new());
            app.manage(outside::OutsideFiles::default());
            let handle: AppHandle = app.handle().clone();
            std::thread::Builder::new()
                .name("vault-watch".into())
                .spawn(move || watch::run(handle, tx, rx))
                .map_err(|err| -> Box<dyn std::error::Error> { Box::new(err) })?;
            // Last, so the state its commands use is in place before the page loads.
            lockdown::create_main_window(app.handle())?;
            Ok(())
        })
        .invoke_handler(wrap_handler(tauri::generate_handler![
            open_vault, create_vault, last_vault, list_files, read_note, read_file_bytes,
            read_clipboard_image, read_clipboard_text, write_clipboard_image, clipboard_files, read_outside_file, set_property, write_note, write_file_bytes,
            create_note, create_folder, rename_path, delete_path, search, search_notes,
            search_lines, search_match, search_embedded, link_index, link_changes, backlinks, link_sources, frontmatter,
            properties, tags, read_config, write_config, read_foreign_config,
            open_note_window, allow_frame_origin, allow_pdf_blob, release_pdf_blob, print_pdf, list_snapshots,
            read_snapshot, read_note_preview, note_version, clear_file_recovery, preserve_snapshot,
            pick_folder,
        ]))
        .build(tauri::generate_context!())
        .expect("error while building grove")
        .run(|app, event| match event {
            tauri::RunEvent::ExitRequested { code, api, .. } => {
                let handle = app.clone();
                app.state::<AppState>().write_queue.on_exit_requested(code, || api.prevent_exit(), move |c| handle.exit(c));
            }
            tauri::RunEvent::Exit => app.state::<AppState>().write_queue.shutdown(),
            _ => {}
        });
}

/// Keeps WebKitGTK's GPU (DMA-BUF) renderer on where it works. Without it WebKit paints every
/// frame on the CPU: zooming a one-card canvas took a whole core and fell below 60 fps
/// (rebuild/WEBKIT_PERF_NOTES.md).
///
/// On Wayland, NVIDIA's EGL turns on explicit sync for the window's surface. GTK 3 then commits
/// a plain buffer there with no sync point, and Hyprland closes the connection ("Error 71
/// (Protocol error)": "Missing acquire timeline"). So explicit sync is turned off instead; only
/// NVIDIA's driver reads that variable. Under X11 the renderer could not make its buffers on
/// NVIDIA, so it stays off there. A variable the user has already set wins.
#[cfg(target_os = "linux")]
fn graphics_env() {
    let default = |name: &str, value: &str| {
        if std::env::var_os(name).is_none() {
            std::env::set_var(name, value);
        }
    };
    let display = std::env::var_os("WAYLAND_DISPLAY").unwrap_or_default();
    if gdk_uses_wayland(!display.is_empty(), &std::env::var("GDK_BACKEND").unwrap_or_default()) {
        default("__NV_DISABLE_EXPLICIT_SYNC", "1");
    } else {
        default("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }
}

/// GDK tries the backends in `GDK_BACKEND` order (`*` or unset: Wayland first).
#[cfg(target_os = "linux")]
fn gdk_uses_wayland(has_display: bool, backend: &str) -> bool {
    has_display && matches!(backend.split(',').next().unwrap_or("").trim(), "" | "*" | "wayland")
}

#[cfg(all(test, target_os = "linux"))]
#[test]
fn gdk_backend_choice() {
    assert!(gdk_uses_wayland(true, ""));
    assert!(gdk_uses_wayland(true, "wayland,x11,*"));
    assert!(gdk_uses_wayland(true, "*"));
    assert!(!gdk_uses_wayland(true, "x11"));
    assert!(!gdk_uses_wayland(true, "x11,wayland"));
    assert!(!gdk_uses_wayland(false, "wayland"));
}

fn fallback_config_dir() -> std::path::PathBuf {
    if let Some(config) = std::env::var_os("XDG_CONFIG_HOME") {
        return std::path::PathBuf::from(config).join("com.benaghca.grove");
    }
    if let Some(home) = std::env::var_os("HOME") {
        return std::path::PathBuf::from(home).join(".config").join("com.benaghca.grove");
    }
    std::env::temp_dir().join("grove")
}

/// Run a read-only `f` on the open vault, or fail when none is open.
fn read_vault<T>(state: &AppState, f: impl FnOnce(&vault::Vault) -> Result<T, String>) -> Result<T, String> {
    f(read(&state.inner).vault.as_ref().ok_or("no vault open")?)
}

/// Run a mutating `f` on the open vault on the dedicated writer in FIFO ingress order.
fn write_vault<T: Send + 'static>(state: &AppState, ticket: WriteTicket, f: impl FnOnce(&mut vault::Vault) -> Result<T, String> + Send + 'static) -> Reply<Result<T, String>> {
    let inner = Arc::clone(&state.inner);
    ticket.submit(move || f(write_lock(&inner).vault.as_mut().ok_or("no vault open")?))
}

/// Remember `raw`, watch it, and hand back its name. Shared by open and create. `made`: `prepare`
/// returns the real path of a folder it just made (Create), and only that folder may be installed.
fn install_vault(state: &AppState, ticket: WriteTicket, made: bool, prepare: impl FnOnce() -> Result<std::path::PathBuf, String> + Send + 'static) -> Reply<Result<VaultInfo, String>> {
    let (inner, watch_tx) = (Arc::clone(&state.inner), state.watch_tx.clone());
    ticket.submit(move || {
        // Vault::open resolves the path once and refuses a root that is not valid Unicode before
        // it sweeps, recovers or scans; that resolution is the root installed and named here.
        let path = prepare()?;
        // Review r10: a new folder replaced between its making and this open is refused on the
        // open's own resolution, before it sweeps or recovers anything in the replacement.
        let mut opened = vault::Vault::open_expecting(path.clone(), made.then_some(path.as_path()))?;
        opened.index.set_defer_links(true);
        let (info, root) = (VaultInfo::from_path(&opened.root), opened.root.clone());
        let config_dir = read(&inner).config_dir.clone();
        config::remember(&config_dir, &root)?;
        write_lock(&inner).vault = Some(opened);
        let _ = watch_tx.send(WatchMsg::Watch(root.clone()));
        history::refresh_policy_cache(&root);
        history::submit_maintain(config_dir, root);
        Ok(info)
    })
}

fn emit_other_windows<R: tauri::Runtime>(window: &tauri::Window<R>, kind: model::ChangeKind, path: String) {
    let change = model::VaultChanged { kind, paths: vec![path] };
    let me = window.label().to_owned();
    let _ = window.emit_filter("vault-changed", change, |target| match target {
        tauri::EventTarget::WebviewWindow { label } | tauri::EventTarget::Window { label } => *label != me,
        _ => false,
    });
}

#[tauri::command(async)]
fn open_vault(ticket: WriteTicket, state: State<'_, AppState>, path: String, exact: Option<bool>) -> Reply<Result<VaultInfo, String>> {
    install_vault(&state, ticket, false, move || vault_folder(&path, exact.unwrap_or(false)))
}

/// The folder `open_vault` opens. A typed path is trimmed and `~` expanded, as always. An
/// `exact` path (one the system's chooser answered, or one the backend gave back: the last or a
/// recent vault) is that folder or nothing: a name may end in a space, and if the folder is gone
/// it is refused, never swapped for a trimmed sibling.
fn vault_folder(path: &str, exact: bool) -> Result<std::path::PathBuf, String> {
    if exact && cfg!(windows) && win32_drops_a_trailing_dot_or_space(path) {
        return Err(format!("Grove cannot open a folder whose name ends in a dot or a space on Windows: {path}"));
    }
    let raw = if exact { std::path::PathBuf::from(path) } else { fsutil::expand_user(path.trim()) };
    if !raw.is_dir() || (exact && !raw.is_absolute()) { return Err(format!("not a folder: {}", raw.display())); }
    Ok(raw)
}

/// Ordinary Windows paths (not `\\?\`) lose a trailing dot or space from each folder name:
/// `C:\x\Vault ` names `C:\x\Vault`. The shell's chooser answers ordinary paths, so an exact path
/// with such a name could open its sibling; on Windows it is refused instead. A UNC host and
/// share are the root, not folder names (`\\host.example.com.\share` is a fully qualified host).
fn win32_drops_a_trailing_dot_or_space(path: &str) -> bool {
    if path.starts_with(r"\\?\") {
        return false;
    }
    let mut names = path.split(['\\', '/']).filter(|name| !name.is_empty());
    if path.starts_with(r"\\") || path.starts_with("//") {
        names.next();
        names.next();
    }
    names.any(|name| name != "." && name != ".." && (name.ends_with('.') || name.ends_with(' ')))
}

/// A folder's real path (canonical), refused if it is not valid Unicode: the backend names vault
/// roots as text (`VaultInfo`, config.json), and a lossy name could find another folder. Create
/// checks the new folder's parent with it; `Vault::open` checks the root the same way.
fn unicode_root(raw: &std::path::Path) -> Result<std::path::PathBuf, String> {
    // Resolved as `Vault::open` resolves its root ([`fsutil::canonical`]; S1208 SF integration),
    // so on Windows both are the same form and the checks below compare like with like.
    let root = fsutil::canonical(raw).map_err(|e| e.to_string())?;
    if root.to_str().is_none() {
        return Err(format!("Grove cannot open a folder whose path is not valid Unicode: {}", root.display()));
    }
    Ok(root)
}

/// A new empty vault folder, then the same remember-and-watch path as `open_vault`.
#[tauri::command(async)]
fn create_vault(ticket: WriteTicket, state: State<'_, AppState>, path: String) -> Reply<Result<VaultInfo, String>> {
    install_vault(&state, ticket, true, move || new_vault_dir(&path))
}

/// Make the new vault folder inside its parent's real path, checked (`unicode_root`) first: a
/// refusal of the path or its parent comes before mkdir and leaves no folder behind, and the
/// folder is made where the check looked, not through the typed spelling again. The name itself
/// came as text, so it is Unicode. Returns the folder's real path, confirmed after mkdir to be in
/// the checked parent (`made_in`; a refusal there can leave the folder it made).
fn new_vault_dir(path: &str) -> Result<std::path::PathBuf, String> {
    let raw = fsutil::expand_user(path.trim());
    if path.trim().is_empty() || raw.as_os_str().is_empty() {
        return Err("empty path".into());
    }
    // Review r10: `New/.` names no new folder (mkdir refuses it), but `Path` drops a last `.`,
    // which would make `New`. A trailing separator (`New/`) is ordinary and kept.
    if ends_in_dot(&raw) {
        return Err(format!("not a folder name: the path ends in \".\": {}", raw.display()));
    }
    let parent = raw.parent().filter(|parent| !parent.as_os_str().is_empty() && parent.is_dir());
    let (Some(parent), Some(name)) = (parent, raw.file_name()) else {
        return Err(format!("parent is not a folder: {}", raw.display()));
    };
    // Review r9: joined on its own, a name such as Windows' `D:New` (the last part of
    // `C:\Vaults\D:New`) would replace the checked parent.
    if !one_folder_name(name) {
        return Err(format!("not a folder name: {}", name.to_string_lossy()));
    }
    let checked = unicode_root(parent)?;
    let target = checked.join(name);
    if target.symlink_metadata().is_ok() {
        return Err(format!("already exists: {}", raw.display()));
    }
    std::fs::create_dir(&target).map_err(|err| err.to_string())?;
    made_in(&checked, &target)
}

/// The path's last part, written out, is `.` (`New/.`, `New/./`), which `Path::components` drops.
fn ends_in_dot(path: &std::path::Path) -> bool {
    let seps: &[char] = if cfg!(windows) { &['/', '\\'] } else { &['/'] };
    let text = path.to_string_lossy();
    text.trim_end_matches(seps).rsplit(seps).next() == Some(".")
}

/// `name` is one ordinary folder name standing alone: no separator, no drive or UNC prefix, not
/// `.` or `..`, so joining it to a parent can only make a child of that parent.
fn one_folder_name(name: &std::ffi::OsStr) -> bool {
    let mut parts = std::path::Path::new(name).components();
    matches!((parts.next(), parts.next()), (Some(std::path::Component::Normal(part)), None) if part == name)
}

/// Whether `made`, a real path, is `target`'s name in the folder `checked`. The parent is given its
/// form apart from the child (S1208 SF integration review r1): on Windows a child too long for the
/// plain form keeps `\\?\`, and so would its parent, though `checked` is plain.
fn is_child_made(checked: &std::path::Path, target: &std::path::Path, made: &std::path::Path) -> bool {
    made.parent().map(fsutil::plain_form).as_deref() == Some(checked) && made.file_name() == target.file_name()
}

/// The folder just made at `target`, by its real path, if that is still a child of `checked`. If
/// the parent was replaced (by a link elsewhere) between the check and the mkdir, the folder is
/// refused: it is left where it was made, empty, and named so the user can find it.
fn made_in(checked: &std::path::Path, target: &std::path::Path) -> Result<std::path::PathBuf, String> {
    // Review r10: where the path resolves now is all that is known; a link swapped in after the
    // mkdir can point at a folder that was already there.
    // Resolved as `unicode_root` and `Vault::open` resolve ([`fsutil::canonical`]; S1208 SF
    // integration), so it equals the root the open expects.
    let made = fsutil::canonical(target).map_err(|e| {
        format!("{} was made but cannot be found again ({e}); a folder may have been left there; nothing was opened", target.display())
    })?;
    if !is_child_made(checked, target, &made) {
        return Err(format!(
            "the folder changed while it was being created: {} now resolves to {}; a folder may have been left at either; nothing was opened",
            target.display(),
            made.display()
        ));
    }
    Ok(made)
}

#[tauri::command(async)]
fn last_vault(state: State<'_, AppState>) -> Result<Option<VaultInfo>, String> {
    let inner = read(&state.inner);
    Ok(config::last_vault(&inner.config_dir).map(|path| VaultInfo::from_path(&path)))
}

#[tauri::command(async)]
fn list_files(state: State<'_, AppState>) -> Result<Vec<FileEntry>, String> {
    read_vault(&state, |v| Ok(v.list_files()))
}

#[tauri::command(async)]
fn read_note(state: State<'_, AppState>, path: String, vault: Option<String>) -> Result<String, String> {
    read_vault(&state, |v| {
        if let Some(asked) = vault.as_deref() {
            if !v.serves(asked) {
                return Err("file recovery is for a different vault".into());
            }
        }
        v.read_note(&path)
    })
}

/// Sent as raw bytes (an ArrayBuffer in the page), not as a JSON array of numbers.
#[tauri::command(async)]
fn read_file_bytes(state: State<'_, AppState>, path: String) -> Result<tauri::ipc::Response, String> {
    read_vault(&state, |v| v.read_file_bytes(&path)).map(tauri::ipc::Response::new)
}

/// Put a PNG (the raw body) on the system clipboard, off the GTK thread: a drawing's
/// "Copy as PNG". A missing `wl-copy` or `xclip` is an error. See `clipboard`.
#[tauri::command(async)]
fn write_clipboard_image(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => clipboard::write_clipboard_png(bytes),
        tauri::ipc::InvokeBody::Json(_) => Err("write_clipboard_image expects a raw body, not JSON".into()),
    }
}

/// The clipboard's image, off the GTK thread. `null` when there is no image.
/// A missing `wl-paste` or `xclip` is an error. See `clipboard`.
#[tauri::command(async)]
fn read_clipboard_image() -> Result<clipboard::ClipboardBody, String> {
    clipboard::command_body()
}

/// Header for the vault-relative path on a raw `write_file_bytes` body.
const WRITE_PATH_HEADER: &str = "x-grove-path";
/// `write_file_bytes` replaces a file already at the path only when this header is `1`.
const REPLACE_HEADER: &str = "x-grove-replace";

/// Percent-encode a vault path for [`WRITE_PATH_HEADER`].
///
/// `/` and `A-Za-z0-9-._~` stay as themselves. Every other byte is `%HH` with
/// uppercase hex. A space is `%20`, not `+`. The desktop app encodes in
/// `src/api.ts`; this copy is what the round-trip test checks.
#[cfg(test)]
fn encode_grove_path(path: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(path.len());
    for &byte in path.as_bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => out.push(byte as char),
            _ => {
                out.push('%');
                out.push(HEX[(byte >> 4) as usize] as char);
                out.push(HEX[(byte & 0xf) as usize] as char);
            }
        }
    }
    out
}

fn hex_val(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// Decode [`WRITE_PATH_HEADER`]. Raw bytes are ASCII; anything else is refused.
fn decode_grove_path(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() { return Err("invalid x-grove-path".into()); }
            let hi = hex_val(bytes[i + 1]).ok_or("invalid x-grove-path")?;
            let lo = hex_val(bytes[i + 2]).ok_or("invalid x-grove-path")?;
            out.push((hi << 4) | lo);
            i += 3;
        } else if bytes[i].is_ascii() {
            out.push(bytes[i]);
            i += 1;
        } else {
            return Err("invalid x-grove-path".into());
        }
    }
    String::from_utf8(out).map_err(|_| "invalid x-grove-path".into())
}

fn path_from_headers(headers: &tauri::http::HeaderMap) -> Result<String, String> {
    let value = headers.get(WRITE_PATH_HEADER).ok_or("missing x-grove-path")?.to_str().map_err(|_| "invalid x-grove-path")?;
    decode_grove_path(value)
}

/// Whether `x-grove-replace` is `1`. Anything else, or no header, keeps the file that is there.
fn replace_from_headers(headers: &tauri::http::HeaderMap) -> bool {
    headers.get(REPLACE_HEADER).is_some_and(|value| value.as_bytes() == b"1")
}

fn bytes_from_body(body: &tauri::ipc::InvokeBody) -> Result<&[u8], String> {
    match body {
        tauri::ipc::InvokeBody::Raw(bytes) => Ok(bytes),
        tauri::ipc::InvokeBody::Json(_) => Err("write_file_bytes expects a raw body, not JSON".into()),
    }
}

enum WriteOutcome {
    Saved(String),
    /// `text` is the disk body when it fit in a snapshot. The page retries from this view.
    Conflict { version: Option<vault::DiskVersion>, text: Option<String> },
    /// An ordinary save found other text than its `base` (S1208 RA): nothing was written.
    Changed(String),
    /// An ordinary save was written, and another writer's version that replaced the base just
    /// before it is kept as the conflicted copy `copy` (S1208 RA review r3).
    Kept { rel: String, copy: String },
    /// As `Kept`, but that version stays at the hidden aside `aside`: the page is told its name,
    /// and no window is told of a new note (Windows only; S1208 SF review r8).
    KeptHidden { rel: String, aside: String },
}

/// Announce the versions a change kept ([`vault::Vault::take_kept`]; Windows only, S1208 SF review
/// r6, r7, r8): each conflicted copy to every window, this one too (only Grove knows of it until a
/// watcher sees it), except `told`, which the reply itself names. A hidden aside is not a note and
/// is never announced as one: one a version stays at because no copy could be made, and one that
/// could not be removed though its version needed no keeping, are each logged with their name; the
/// next vault open's recovery judges them again.
fn announce_kept<R: tauri::Runtime>(window: &tauri::Window<R>, kept: Vec<vault::KeptAt>, told: Option<&str>) {
    for kept in kept {
        match kept {
            vault::KeptAt::Copy(copy) if Some(copy.as_str()) == told => {}
            vault::KeptAt::Copy(copy) => {
                let _ = window.emit("vault-changed", model::VaultChanged { kind: model::ChangeKind::Create, paths: vec![copy] });
            }
            vault::KeptAt::Aside(aside) => eprintln!("A version Grove's change displaced is kept at {aside} (no conflicted copy could be made); the next vault open keeps it as a copy"),
            vault::KeptAt::Left(aside) => eprintln!("A note's earlier copy, which matched what Grove read, could not be removed and is left at {aside}; the next vault open tries again"),
        }
    }
}

fn disk_conflict_message(version: Option<vault::DiskVersion>, text: Option<&str>) -> String {
    let Some(text) = text else {
        return "note-changed-on-disk: couldn't preserve the file on disk".into();
    };
    let view = serde_json::json!({
        "version": version,
        "text": history::normalize_editor(text),
    });
    format!("note-changed-on-disk\n{view}")
}

#[tauri::command(async)]
fn write_note<R: tauri::Runtime>(ticket: WriteTicket, window: tauri::Window<R>, state: State<'_, AppState>, path: String, content: String, expected: Option<vault::DiskVersion>, vault: Option<String>, approved: Option<Vec<String>>, base: Option<String>) -> impl Future<Output = Result<(), String>> {
    // The history event is queued on this writer, before the reply, so it cannot
    // be overtaken by a later rename or clear. The worker does the I/O.
    // Policy is refreshed when the vault opens and when its settings change.
    // `expected` is only set by a restore save. `base` is set by an editor save: the text it last
    // read or wrote, which is all it may replace. Other writers still replace the file.
    let config_dir = read(&state.inner).config_dir.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let approved: Vec<String> = approved.unwrap_or_default().iter().map(|text| history::normalize_editor(text)).collect();
    let fut = write_vault(&state, ticket, move |v| {
        // Every version the change kept is reported, whatever its outcome (S1208 SF review r7).
        let outcome = (|| -> Result<WriteOutcome, String> {
            if let Some(asked) = vault.as_deref() {
                if !v.serves(asked) {
                    return Err("file recovery is for a different vault".into());
                }
            }
            let mut kept = None;
            let outcome = match expected {
                None => match base {
                    None => {
                        v.write_note(&path, &content)?;
                        vault::NoteWrite::Saved
                    }
                    Some(base) => match v.write_note_based(&path, &content, &base)? {
                        vault::BasedWrite::Saved => vault::NoteWrite::Saved,
                        vault::BasedWrite::Changed(text) => return Ok(WriteOutcome::Changed(text)),
                        vault::BasedWrite::Kept(copy) => {
                            kept = Some((copy, false));
                            vault::NoteWrite::Saved
                        }
                        vault::BasedWrite::KeptHidden(aside) => {
                            kept = Some((aside, true));
                            vault::NoteWrite::Saved
                        }
                    },
                },
                Some(version) => {
                    let root = v.root.clone();
                    let config = config_dir.clone();
                    // Windows: each version the restore stores stays protected (held, attached and
                    // kept from pruning) until the restore has finished with the version it set aside
                    // (S1208 SF review r9); these drop only once `write_note_expected` returns.
                    #[cfg(windows)]
                    let mut safeguards = Vec::new();
                    #[cfg(windows)]
                    let written = v.write_note_expected(&path, &content, Some(version), &approved, &mut |rel, text| {
                        history::preserve_guarded(&history::Store::new(&config, &root), rel, text, history::now_ms(), &history::policy_from_vault(&root)).map(|guard| safeguards.push(guard))
                    })?;
                    #[cfg(not(windows))]
                    let written = v.write_note_expected(&path, &content, Some(version), &approved, &mut |rel, text| {
                        history::preserve(&history::Store::new(&config, &root), rel, text, history::now_ms(), &history::policy_from_vault(&root))
                    })?;
                    written
                }
            };
            match outcome {
                vault::NoteWrite::Saved => {
                    let (rel, previous) = match v.take_recovery_previous() {
                        Some(pair) => pair,
                        None => (path.clone(), None),
                    };
                    history::submit_save(config_dir, v.root.clone(), rel.clone(), content, previous);
                    Ok(match kept {
                        Some((copy, false)) => WriteOutcome::Kept { rel, copy },
                        Some((aside, true)) => WriteOutcome::KeptHidden { rel, aside },
                        None => WriteOutcome::Saved(rel),
                    })
                }
                vault::NoteWrite::Conflict { preserved: Some(text), version } => {
                    history::submit_preserve(config_dir, v.root.clone(), path, text.clone(), tx);
                    Ok(WriteOutcome::Conflict { version, text: Some(text) })
                }
                vault::NoteWrite::Conflict { preserved: None, version } => Ok(WriteOutcome::Conflict { version, text: None }),
            }
        })();
        Ok((outcome, v.take_kept()))
    });
    async move {
        let (outcome, kept) = fut.await?;
        let told = match &outcome {
            Ok(WriteOutcome::Kept { copy, .. }) => Some(copy.clone()),
            _ => None,
        };
        // Windows: the copy the reply names is announced as created only while it is still the file
        // kept there (S1208 SF review r9: [`vault::Vault::take_kept`] lists only those); elsewhere
        // as before.
        let told_there = !cfg!(windows) || kept.iter().any(|item| matches!(item, vault::KeptAt::Copy(copy) if Some(copy) == told.as_ref()));
        announce_kept(&window, kept, told.as_deref());
        match outcome? {
            WriteOutcome::Saved(path) => {
                emit_other_windows(&window, model::ChangeKind::Modify, path);
                Ok(())
            }
            WriteOutcome::Conflict { version, text: Some(text) } => {
                let message = disk_conflict_message(version, Some(&text));
                match tauri::async_runtime::spawn_blocking(move || rx.recv()).await {
                    Ok(Ok(Ok(()))) => Err(message),
                    Ok(Ok(Err(err))) => Err(format!("note-changed-on-disk: {err}")),
                    Ok(Err(_)) => Err("note-changed-on-disk: file recovery stopped".into()),
                    Err(err) => Err(format!("note-changed-on-disk: {err}")),
                }
            }
            WriteOutcome::Conflict { text: None, .. } => Err("note-changed-on-disk: couldn't preserve the file on disk".into()),
            WriteOutcome::Changed(text) => Err(format!("note-changed-since-read\n{text}")),
            WriteOutcome::Kept { rel, copy } => {
                emit_other_windows(&window, model::ChangeKind::Modify, rel);
                if told_there {
                    emit_other_windows(&window, model::ChangeKind::Create, copy.clone());
                }
                Err(format!("note-saved-other-kept\n{copy}"))
            }
            // The page names where the other version is; no window lists a hidden file.
            WriteOutcome::KeptHidden { rel, aside } => {
                emit_other_windows(&window, model::ChangeKind::Modify, rel);
                Err(format!("note-saved-other-kept\n{aside}"))
            }
        }
    }
}

/// Fresh-file property CAS, off the GTK thread; only real writes notify other windows.
#[tauri::command(async)]
fn set_property<R: tauri::Runtime>(ticket: WriteTicket, window: tauri::Window<R>, state: State<'_, AppState>, path: String, edit: edit::PropertyEdit, dry_run: Option<bool>) -> impl Future<Output = Result<edit::EditResult, String>> {
    let dry_run = dry_run.unwrap_or(false);
    // A conflicted copy a retry kept is announced (S1208 SF review r7; Windows only).
    let fut = write_vault(&state, ticket, move |v| {
        let result = v.set_property(&path, &edit, dry_run);
        Ok((result, path, v.take_kept()))
    });
    async move {
        let (result, path, kept) = fut.await?;
        announce_kept(&window, kept, None);
        let result = result?;
        if !dry_run && result.done() { emit_other_windows(&window, model::ChangeKind::Modify, path); }
        Ok(result)
    }
}

/// The write's result, and the versions it kept ([`vault::Vault::take_kept`]), drained by this
/// command itself (S1208 SF review r10: an attachment replacement that kept the old file as a copy
/// is announced here, never by a later command).
type FileBytesWrite = (Result<(FileEntry, bool), String>, Vec<vault::KeptAt>);

fn enqueue_write_file_bytes(state: &AppState, ticket: WriteTicket, headers: &tauri::http::HeaderMap, body: &tauri::ipc::InvokeBody) -> Reply<Result<FileBytesWrite, String>> {
    match path_from_headers(headers).and_then(|path| Ok((path, bytes_from_body(body)?.to_vec(), replace_from_headers(headers)))) {
        Ok((path, bytes, replace)) => write_vault(state, ticket, move |v| {
            let result = if replace { v.replace_file_bytes(&path, &bytes) } else { v.write_file_bytes(&path, &bytes).map(|entry| (entry, false)) };
            Ok((result, v.take_kept()))
        }),
        Err(err) => Reply::ready(Err(err)),
    }
}

/// A new file's raw bytes (a pasted image or a dropped file), at most 20 MB.
/// The path is the `x-grove-path` header, not a JSON field. Runs off the GTK thread.
/// With `x-grove-replace: 1` a file already at the path is replaced (a drawing's PNG
/// export, after the page asked); without it that is an error.
/// Other windows get a `vault-changed` `create` (`modify` for a replaced file); the window
/// that saved does not (it refreshes itself).
#[tauri::command(async)]
fn write_file_bytes<R: tauri::Runtime>(ticket: WriteTicket, window: tauri::Window<R>, state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> impl Future<Output = Result<FileEntry, String>> {
    let fut = enqueue_write_file_bytes(&state, ticket, request.headers(), request.body());
    async move {
        let (result, kept) = fut.await?;
        announce_kept(&window, kept, None);
        let (entry, existed) = result?;
        emit_other_windows(&window, if existed { model::ChangeKind::Modify } else { model::ChangeKind::Create }, entry.path.clone());
        Ok(entry)
    }
}

/// The files copied in a file manager that a paste into this window means, which the page may then
/// read with `read_outside_file`. Empty when the clipboard holds none, and when the user pressed no
/// paste key here just now (`outside`). `at`: when that key was pressed, by the page's clock. Off the
/// GTK thread: it waits on the app that owns the clipboard.
#[tauri::command(async)]
fn clipboard_files<R: tauri::Runtime>(window: tauri::Window<R>, outside: State<'_, outside::OutsideFiles>, at: f64) -> outside::Handed {
    outside.paste(window.label(), at)
}

/// The clipboard's text for a paste WebKitGTK does not let the page make: a menu's Paste, "Paste as
/// plain text" and Ctrl+Shift+V of what another program copied (S1208 TJ). Only just after the user
/// pressed a key or a mouse button in the window, once for each; `null` otherwise, and where the
/// webview reads the clipboard itself. Off the GTK thread: it waits on the app that owns the clipboard.
#[tauri::command(async)]
fn read_clipboard_text(window: tauri::WebviewWindow, outside: State<'_, outside::OutsideFiles>) -> Result<Option<clipboard::ClipboardText>, String> {
    if !outside.take_act(window.label()) {
        return Ok(None);
    }
    #[cfg(target_os = "linux")]
    return clipboard::read_text(&window).map(Some);
    #[cfg(not(target_os = "linux"))]
    Ok(None)
}

/// The bytes of a file just pasted (`clipboard_files`) or dropped (`outside-drop`) on this window,
/// at most 20 MB, once. Any other path is refused. The error says why, to follow "was not added: ".
#[tauri::command(async)]
fn read_outside_file<R: tauri::Runtime>(window: tauri::Window<R>, outside: State<'_, outside::OutsideFiles>, grant: u64, path: String) -> Result<tauri::ipc::Response, String> {
    outside.read(window.label(), grant, &path).map(tauri::ipc::Response::new)
}

/// "Browse" beside a vault folder path: the system's own folder chooser over this window
/// (`folder_dialog`). The chosen folder's path, or `None` when it was cancelled. Opens nothing.
#[tauri::command]
async fn pick_folder<R: tauri::Runtime>(window: tauri::WebviewWindow<R>, title: String, start: Option<String>) -> Result<Option<String>, String> {
    folder_dialog::pick(window, title, start).await
}

/// "Open in new window": the note (a percent-encoded vault path) in a window of its own, with the
/// page's name for that window.
#[tauri::command]
async fn open_note_window(app: AppHandle, note: String, id: String) -> Result<(), String> {
    lockdown::create_note_window(&app, &note, &id)
}

/// Export to PDF: the print dialog on "Print to File", offering `<name>.pdf` (`pdf_export`).
/// Resolves when the dialog is cancelled or the file is written; false where the page should
/// call `window.print()` itself (not Linux).
#[tauri::command(async)]
async fn print_pdf(window: tauri::WebviewWindow, name: String) -> Result<bool, String> {
    pdf_export::print(window, name).await
}

/// Register one http(s) origin so an embedded frame may load it. The main frame may not.
#[tauri::command(async)]
fn allow_frame_origin(origins: State<'_, lockdown::FrameOrigins>, origin: String) -> Result<(), String> {
    origins.allow(&origin)
}

/// Hold one reference to a PDF `blob:` URL so an embedded frame may navigate to it.
/// Refuses when this window's Linux response-policy hook is not connected, without
/// recording the blob. The main frame may not navigate there either (`lockdown`).
#[tauri::command(async)]
fn allow_pdf_blob<R: tauri::Runtime>(
    window: tauri::Window<R>,
    frames: State<'_, lockdown::PdfFrameFlags>,
    pdf: State<'_, lockdown::PdfBlobs>,
    url: String,
) -> Result<(), String> {
    frames.allow_blob(window.label(), &pdf, &url)
}

/// Drop one reference this window holds from [`allow_pdf_blob`]. The last one removes the URL.
#[tauri::command(async)]
fn release_pdf_blob<R: tauri::Runtime>(
    window: tauri::Window<R>,
    pdf: State<'_, lockdown::PdfBlobs>,
    url: String,
) -> Result<(), String> {
    pdf.release(window.label(), &url);
    Ok(())
}

#[tauri::command(async)]
fn create_note(ticket: WriteTicket, state: State<'_, AppState>, path: String, content: String, vault: Option<String>) -> impl Future<Output = Result<FileEntry, String>> {
    let config_dir = read(&state.inner).config_dir.clone();
    let fut = write_vault(&state, ticket, move |v| {
        if let Some(asked) = vault.as_deref() {
            if !v.serves(asked) {
                return Err("file recovery is for a different vault".into());
            }
        }
        let entry = v.create_note(&path, &content)?;
        history::submit_save(config_dir, v.root.clone(), entry.path.clone(), content, None);
        Ok(entry)
    });
    async move { fut.await }
}

#[tauri::command(async)]
fn create_folder(ticket: WriteTicket, state: State<'_, AppState>, path: String) -> Reply<Result<FileEntry, String>> {
    write_vault(&state, ticket, move |v| v.create_folder(&path))
}

#[tauri::command(async)]
fn rename_path(ticket: WriteTicket, state: State<'_, AppState>, from: String, to: String) -> impl Future<Output = Result<(), String>> {
    let config_dir = read(&state.inner).config_dir.clone();
    let fut = write_vault(&state, ticket, move |v| {
        v.rename_path(&from, &to)?;
        // Move history even when the plugin is off, so a rename does not orphan it.
        history::submit_rename(config_dir, v.root.clone(), from, to);
        Ok(())
    });
    async move { fut.await }
}

fn snapshot_store(state: &AppState, vault: &str) -> Result<(history::Store, std::path::PathBuf), String> {
    let inner = read(&state.inner);
    let opened = inner.vault.as_ref().ok_or("no vault open")?;
    if !opened.serves(vault) {
        return Err("file recovery is for a different vault".into());
    }
    let root = opened.root.clone();
    Ok((history::Store::new(&inner.config_dir, &root), root))
}

/// One page of notes, and one page of revisions for `path` when it is set.
/// Offsets are clamped. The reply never lists the whole history.
#[derive(serde::Serialize)]
struct RecoveryPage {
    notes: Vec<history::RecoveryNote>,
    note_offset: u64,
    note_total: u64,
    revisions: Vec<history::SnapshotInfo>,
    revision_offset: u64,
    revision_total: u64,
}

#[tauri::command(async)]
fn list_snapshots(
    state: State<'_, AppState>,
    vault: String,
    note_offset: Option<u32>,
    note_limit: Option<u32>,
    path: Option<String>,
    revision_offset: Option<u32>,
    revision_limit: Option<u32>,
) -> Result<RecoveryPage, String> {
    let (store, root) = snapshot_store(&state, &vault)?;
    let now = history::now_ms();
    let policy = history::policy_from_vault(&root);
    let notes = history::list_notes(&store, now, &policy, note_offset.unwrap_or(0), note_limit.unwrap_or(40))?;
    let revisions = match path {
        Some(path) => history::list_revisions(&store, now, &policy, &path, revision_offset.unwrap_or(0), revision_limit.unwrap_or(30))?,
        None => history::RevisionPage { snapshots: Vec::new(), offset: 0, total: 0 },
    };
    Ok(RecoveryPage {
        notes: notes.notes,
        note_offset: notes.offset,
        note_total: notes.total,
        revisions: revisions.snapshots,
        revision_offset: revisions.offset,
        revision_total: revisions.total,
    })
}

/// A note body for the comparison, or a too-large/missing marker. Never reads past the cap.
#[tauri::command(async)]
fn read_note_preview(state: State<'_, AppState>, vault: String, path: String, max_bytes: u64) -> Result<vault::NotePreview, String> {
    read_vault(&state, |v| {
        if !v.serves(&vault) {
            return Err("file recovery is for a different vault".into());
        }
        v.read_note_preview(&path, max_bytes)
    })
}

/// File identity for a restore save, or null when the note is not a regular file.
#[tauri::command(async)]
fn note_version(state: State<'_, AppState>, vault: String, path: String) -> Result<Option<vault::NoteDisk>, String> {
    read_vault(&state, |v| {
        if !v.serves(&vault) {
            return Err("file recovery is for a different vault".into());
        }
        let mut disk = v.note_disk(&path)?;
        if let Some(disk) = disk.as_mut() {
            if let Some(text) = disk.text.as_mut() {
                *text = history::normalize_editor(text);
            }
        }
        Ok(disk)
    })
}

/// The text of one snapshot. The path is vault-relative; `id` is the snapshot's timestamp.
#[tauri::command(async)]
fn read_snapshot(state: State<'_, AppState>, vault: String, path: String, id: u64) -> Result<String, String> {
    let (store, _) = snapshot_store(&state, &vault)?;
    history::read(&store, &path, id)
}

/// Delete every snapshot for the open vault. Does not change notes.
/// Waits until the delete has run after every history event already queued.
#[tauri::command(async)]
fn clear_file_recovery(ticket: WriteTicket, state: State<'_, AppState>, vault: String) -> impl Future<Output = Result<(), String>> {
    let config_dir = read(&state.inner).config_dir.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let fut = write_vault(&state, ticket, move |v| {
        if !v.serves(&vault) {
            return Err("file recovery is for a different vault".into());
        }
        history::submit_clear(config_dir, v.root.clone(), tx);
        Ok(())
    });
    async move {
        fut.await?;
        match tauri::async_runtime::spawn_blocking(move || rx.recv()).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("file recovery stopped".into()),
            Err(err) => Err(format!("{err}")),
        }
    }
}

/// Keep `text` as a snapshot before a restore replaces it. Finishes before the caller continues.
#[tauri::command(async)]
fn preserve_snapshot(ticket: WriteTicket, state: State<'_, AppState>, vault: String, path: String, text: String) -> impl Future<Output = Result<(), String>> {
    let config_dir = read(&state.inner).config_dir.clone();
    let (tx, rx) = std::sync::mpsc::channel();
    let fut = write_vault(&state, ticket, move |v| {
        if !v.serves(&vault) {
            return Err("file recovery is for a different vault".into());
        }
        history::submit_preserve(config_dir, v.root.clone(), path, text, tx);
        Ok(())
    });
    async move {
        fut.await?;
        match tauri::async_runtime::spawn_blocking(move || rx.recv()).await {
            Ok(Ok(result)) => result,
            Ok(Err(_)) => Err("file recovery stopped".into()),
            Err(err) => Err(format!("{err}")),
        }
    }
}

/// `permanent` (optional, default false) removes the file instead of moving it to `.trash/`.
#[tauri::command(async)]
fn delete_path(ticket: WriteTicket, state: State<'_, AppState>, path: String, permanent: Option<bool>) -> Reply<Result<(), String>> {
    write_vault(&state, ticket, move |v| v.delete_path(&path, permanent.unwrap_or(false)))
}

/// A settings file from the vault's `.grove/` folder, or `obsidian/<name>` from `.obsidian/`
/// (`None` if missing).
#[tauri::command(async)]
fn read_config(state: State<'_, AppState>, name: String, versioned: Option<bool>) -> Result<ConfigRead, String> {
    if versioned == Some(true) {
        return read_vault(&state, |v| v.read_config_versioned(&name)).map(ConfigRead::Versioned);
    }
    read_vault(&state, |v| v.read_config(&name)).map(ConfigRead::Text)
}

/// A plain read is the text (or null); `versioned` asks for `{ text, version, kept }`.
#[derive(serde::Serialize)]
#[serde(untagged)]
enum ConfigRead {
    Text(Option<String>),
    Versioned(config_io::Versioned),
}

/// The text an `.obsidian` write was merged onto: `{ "text": null }` when the file was missing,
/// and the version it was read at. `confirm`: write nothing, only count the file as written
/// if it still holds that text at that version (config_io::confirm).
#[derive(serde::Deserialize)]
pub(crate) struct ConfigBase {
    text: Option<String>,
    version: Option<u64>,
    confirm: Option<bool>,
}

/// Write a settings file (JSON) into the vault's `.grove/` folder, or `obsidian/<name>` into
/// its existing `.obsidian/` folder, atomically. An `obsidian/` write needs `base` and is
/// refused with `config-changed-on-disk` when the file no longer holds it.
#[tauri::command(async)]
fn write_config(ticket: WriteTicket, state: State<'_, AppState>, name: String, content: String, base: Option<ConfigBase>) -> Reply<Result<(), String>> {
    write_vault(&state, ticket, move |v| {
        if let Some(ConfigBase { text, version: Some(version), confirm: Some(true) }) = &base {
            return v.confirm_config(&name, text.as_deref(), *version);
        }
        v.write_config_at(&name, &content, base.as_ref().map(|b| b.text.as_deref()), base.as_ref().and_then(|b| b.version))?;
        if matches!(name.as_str(), "core-plugins.json" | "file-recovery.json" | "obsidian/core-plugins.json") {
            history::refresh_policy_cache(&v.root);
        }
        Ok(())
    })
}

/// One allowlisted Cinder or Obsidian settings file (`None` if missing). Never writes.
#[tauri::command(async)]
fn read_foreign_config(state: State<'_, AppState>, source: String, name: String) -> Result<Option<String>, String> {
    read_vault(&state, |v| v.read_foreign_config(&source, &name))
}

#[tauri::command(async)]
fn search(state: State<'_, AppState>, query: String, limit: u32) -> Result<Vec<SearchHit>, String> {
    read_vault(&state, |v| Ok(v.index.search(&query, limit)))
}

#[tauri::command(async)]
fn link_index(state: State<'_, AppState>) -> Result<LinkIndex, String> {
    link_reads::link_index(&state.inner)
}

/// The link index since an earlier reply (`id` and `version` from it), or all of it when
/// both are absent or that reply can't be continued (another vault, a reopen, or too far
/// behind). See `index::link_table`.
#[tauri::command(async)]
fn link_changes(state: State<'_, AppState>, id: Option<u64>, version: Option<u64>) -> Result<LinkChanges, String> {
    link_reads::link_changes(&state.inner, id.zip(version))
}

/// Linked mentions for the requested target paths only; empty targets are omitted.
#[tauri::command(async)]
fn backlinks(state: State<'_, AppState>, paths: Vec<String>) -> Result<BTreeMap<String, Vec<Backlink>>, String> {
    link_reads::backlinks(&state.inner, &paths)
}

/// Notes that might link to `paths`, for a rename. Fetched before `rename_path`.
#[tauri::command(async)]
fn link_sources(state: State<'_, AppState>, paths: Vec<String>) -> Result<Vec<String>, String> {
    read_vault(&state, |v| Ok(v.index.link_sources(&paths)))
}

/// Each note's frontmatter block (only `paths`' when given), for the properties index.
#[tauri::command(async)]
fn frontmatter(state: State<'_, AppState>, paths: Option<Vec<String>>) -> Result<BTreeMap<String, String>, String> {
    read_vault(&state, |v| Ok(v.index.frontmatter(paths.as_deref())))
}

/// Each note's tags (only `paths`' when given), for the Tags view, `tag:` search, the graph and
/// Bases. Notes without tags are left out.
#[tauri::command(async)]
fn tags(state: State<'_, AppState>, paths: Option<Vec<String>>) -> Result<BTreeMap<String, Vec<String>>, String> {
    read_vault(&state, |v| Ok(v.index.tags(paths.as_deref())))
}

/// Saved properties parsed once while indexing; source-only/no-frontmatter notes are omitted.
#[tauri::command(async)]
fn properties(state: State<'_, AppState>, paths: Option<Vec<String>>) -> Result<BTreeMap<String, NoteProperties>, String> {
    read_vault(&state, |v| Ok(v.index.properties(paths.as_deref())))
}

/// Matching notes and exact occurrence counts, in vault path order.
/// `request` is the page's order for this window. A newer id stops an older scan
/// at the next note. An older id is `cancelled` and does not move that window's id.
#[tauri::command(async)]
fn search_notes<R: tauri::Runtime>(window: tauri::Window<R>, state: State<'_, AppState>, query: String, match_case: bool, request: u64) -> Result<Vec<SearchNote>, String> {
    search_scan::run(&state, window.label(), request, &query, match_case)
}

/// A separately evaluated page of shown lines; paths no longer matching are omitted.
#[tauri::command(async)]
fn search_lines(state: State<'_, AppState>, query: String, match_case: bool, paths: Vec<String>, limit: u32) -> Result<BTreeMap<String, Vec<SearchLine>>, String> {
    read_vault(&state, |v| Ok(v.index.search_lines(&query, match_case, &paths, limit)))
}

/// Graph filter/colour-group matches, including attachments but never folders.
#[tauri::command(async)]
fn search_match(state: State<'_, AppState>, queries: Vec<String>) -> Result<Vec<Vec<String>>, String> {
    read_vault(&state, |v| Ok(v.index.search_match(&queries)))
}

/// Embedded ```query blocks. The request id is per window and per page load (`session`),
/// so one note window does not cancel another, and a reload starts again at request 1.
/// The search view uses a different slot, so the two do not cancel each other.
/// The snapshot includes attachments, is taken under the read lock, and the scan runs
/// after that lock is dropped. An older id on the same session is `cancelled`.
#[tauri::command(async)]
fn search_embedded<R: tauri::Runtime>(
    window: tauri::Window<R>,
    state: State<'_, AppState>,
    query: String,
    request: u64,
    session: Option<String>,
) -> Result<Vec<EmbeddedHit>, String> {
    let session = session.unwrap_or_default();
    let key = search_scan::embedded_slot_key(window.label(), &session);
    let (slot, owned) = state.search_gen.claim(&key, request);
    if !owned {
        return Err("cancelled".to_string());
    }
    let snap = {
        let guard = read(&state.inner);
        let vault = guard.vault.as_ref().ok_or_else(|| "no vault open".to_string())?;
        vault.index.search_embedded_snap()
    };
    snap.search_embedded(&query, || slot.load(std::sync::atomic::Ordering::Acquire) == request)
        .map_err(|()| "cancelled".to_string())
}

/// Registers the commands the headless smoke invokes. The command macros exist
/// only in this module, so the handler cannot be built from `smoke`.
#[cfg(test)]
fn smoke_commands(
    builder: tauri::Builder<tauri::test::MockRuntime>,
) -> tauri::Builder<tauri::test::MockRuntime> {
    builder.invoke_handler(wrap_handler(tauri::generate_handler![open_vault, create_vault, write_note, rename_path, preserve_snapshot, clear_file_recovery]))
}

#[cfg(test)]
mod tests {
    /// A typed path is trimmed. An exact one (browsed, or given back by the backend) is used as
    /// given, and refused when it is not an absolute path to a folder.
    #[test]
    fn open_vault_trims_a_typed_path_and_refuses_a_missing_exact_one() {
        let tmp = if cfg!(windows) { std::env::temp_dir() } else { std::path::PathBuf::from("/tmp") };
        let root = tmp.join(format!("grove-s1208-si-unit-typed-{}", std::process::id()));
        let only = root.join("Only");
        std::fs::create_dir_all(&only).unwrap();
        let text = only.to_str().unwrap().to_string();
        assert_eq!(super::vault_folder(&format!("  {text}  "), false), Ok(only.clone()));
        assert_eq!(super::vault_folder(&text, true), Ok(only.clone()));
        // An exact path is that folder or nothing: not relative, not a file.
        assert!(super::vault_folder("Only", true).unwrap_err().contains("not a folder"));
        std::fs::write(root.join("note.md"), "").unwrap();
        assert!(super::vault_folder(root.join("note.md").to_str().unwrap(), true).unwrap_err().contains("not a folder"));
        assert!(super::vault_folder("  ", false).unwrap_err().contains("not a folder"));
        assert!(super::vault_folder("", true).unwrap_err().contains("not a folder"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// The Windows rule `open_vault` applies to exact paths, checked here on any system.
    #[test]
    fn a_windows_name_ending_in_a_dot_or_space_is_seen() {
        let drops = super::win32_drops_a_trailing_dot_or_space;
        assert!(drops(r"C:\Users\me\Vault "));
        assert!(drops(r"C:\Users\me\Vault."));
        assert!(drops(r"C:\Users\Odd \Vault"));
        assert!(drops(r"\\server\share\Vault."));
        assert!(!drops(r"C:\Users\me\Vault"));
        assert!(!drops(r"C:\Users\me\.hidden vault"));
        assert!(!drops(r"C:\Users\me\..\me\.\Vault"));
        assert!(!drops(r"\\?\C:\Users\me\Vault "));
        assert!(!drops(r"C:\"));
        // The UNC host and share are the root: a fully qualified host ends in a dot.
        assert!(!drops(r"\\server.example.com.\share\Vault"));
        assert!(!drops(r"\\server.example.com.\share"));
        assert!(drops(r"\\server.example.com.\share\Vault "));
    }

    /// Review r8: Create makes the folder in the parent's checked real path, not through the
    /// typed spelling again. Under /tmp/grove-s1208-si-unit-create-*.
    #[cfg(unix)]
    #[test]
    fn a_root_that_is_created_through_a_link_is_made_in_the_checked_parent() {
        let root = std::path::PathBuf::from(format!("/tmp/grove-s1208-si-unit-create-{}", std::process::id()));
        let real = root.join("Real");
        std::fs::create_dir_all(&real).unwrap();
        std::os::unix::fs::symlink(&real, root.join("Alias")).unwrap();
        let made = super::new_vault_dir(&format!("{}/Alias/New", root.display())).unwrap();
        assert_eq!(made, real.join("New"));
        assert!(real.join("New").is_dir());
        let err = super::new_vault_dir(&format!("{}/Alias/New", root.display())).unwrap_err();
        assert!(err.starts_with("already exists"), "{err}");
        let err = super::new_vault_dir(&format!("{}/Missing/New", root.display())).unwrap_err();
        assert!(err.starts_with("parent is not a folder"), "{err}");
        assert_eq!(super::new_vault_dir("  "), Err("empty path".to_string()));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// S1208 SF integration review r1 (Windows): the folder made is accepted in the parent checked
    /// at 247 units, the longest plain path, and at 248, where only the child keeps `\\?\`; one in
    /// another parent, or by another name, is refused at both.
    #[cfg(windows)]
    #[test]
    fn a_folder_made_at_the_plain_path_limit_is_in_its_checked_parent_on_windows() {
        use std::path::{Path, PathBuf};
        for child_len in [247, 248] {
            let fill = child_len - r"C:\".len() - r"\New".len();
            let real = |letter: &str, name: &str| {
                crate::fsutil::plain_form(&PathBuf::from(format!(r"\\?\C:\{}\{name}", letter.repeat(fill))))
            };
            let checked = PathBuf::from(format!(r"C:\{}", "p".repeat(fill)));
            let target = checked.join("New");
            let made = real("p", "New");
            assert_eq!(made.as_path() == Path::new(&target), child_len == 247);
            assert!(super::is_child_made(&checked, &target, &made), "{child_len}");
            assert!(!super::is_child_made(&checked, &target, &real("q", "New")), "{child_len}");
            assert!(!super::is_child_made(&checked, &target, &real("p", "Old")), "{child_len}");
        }
    }

    /// Review r9: a parent replaced by a link between the check and the mkdir (done here in
    /// sequence) puts the folder elsewhere; it is refused, and left there. A parent that stayed is
    /// accepted. Under /tmp/grove-s1208-si-unit-moved-*.
    #[cfg(unix)]
    #[test]
    fn a_root_that_moved_while_it_was_created_is_refused() {
        let root = std::path::PathBuf::from(format!("/tmp/grove-s1208-si-unit-moved-{}", std::process::id()));
        let (here, other) = (root.join("Here"), root.join("Other"));
        std::fs::create_dir_all(&here).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let checked = super::unicode_root(&here).unwrap();
        std::fs::create_dir(checked.join("Stayed")).unwrap();
        assert_eq!(super::made_in(&checked, &checked.join("Stayed")), Ok(checked.join("Stayed")));
        std::fs::rename(&here, root.join("Gone")).unwrap();
        std::os::unix::fs::symlink(&other, &here).unwrap();
        std::fs::create_dir(checked.join("New")).unwrap();
        let err = super::made_in(&checked, &checked.join("New")).unwrap_err();
        assert!(err.contains("changed while it was being created") && err.contains("Other/New"), "{err}");
        assert!(other.join("New").is_dir(), "the empty folder is left where it was made");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Review r10: Create's new folder, already a link to an existing vault when it is opened, is
    /// refused through the real `install_vault` before the open sweeps a dead temp file or
    /// recovers a set-aside note in that vault; nothing is installed or remembered. The control
    /// opens the same vault plainly and does both, so the fixtures are ones the open acts on.
    /// Under /tmp/grove-s1208-si-unit-swapped-*.
    #[cfg(unix)]
    #[test]
    fn a_new_folder_swapped_for_a_link_is_refused_before_its_target_is_touched() {
        use crate::fsutil::{machine_tag, seal, ASIDE_MARK, TEMP_MARK};
        let root = std::path::PathBuf::from(format!("/tmp/grove-s1208-si-unit-swapped-{}", std::process::id()));
        let (parent, existing) = (root.join("Parent"), root.join("Existing"));
        std::fs::create_dir_all(&parent).unwrap();
        std::fs::create_dir_all(&existing).unwrap();
        let temp = existing.join(format!(".Note.md.99999999.1{TEMP_MARK}"));
        let aside = existing.join(format!(".Note.md.{}.{}.99999999.1{ASIDE_MARK}", machine_tag().unwrap_or("unknown"), seal(b"a placeholder")));
        let fixtures = || {
            std::fs::write(&temp, "left by a crash").unwrap();
            std::fs::write(&aside, "the note, set aside").unwrap();
        };
        fixtures();
        // The folder Create made, by its real path, then swapped for a link to the existing vault.
        let made = super::unicode_root(&parent).unwrap().join("New");
        std::os::unix::fs::symlink(&existing, &made).unwrap();

        let (watch_tx, _rx) = std::sync::mpsc::channel();
        let inner = std::sync::Arc::new(std::sync::RwLock::new(super::Inner { config_dir: root.join(".cfg"), vault: None }));
        let state = super::AppState { inner, write_queue: super::WriteQueue::default(), watch_tx, search_gen: super::search_scan::SearchSlots::default() };
        let path = made.clone();
        let result = tauri::async_runtime::block_on(super::install_vault(&state, state.write_queue.take_ingress(0), true, move || Ok(path)));
        let err = result.err().expect("the swapped folder must not open");
        assert!(err.contains("now resolves to") && err.contains("Existing"), "{err}");
        assert!(temp.is_file(), "no temp file was swept in the replacement");
        assert!(aside.is_file() && !existing.join("Note.md").exists(), "no set-aside note was recovered in the replacement");
        assert!(crate::lock(&state.inner).vault.is_none(), "nothing was installed");
        assert!(!root.join(".cfg").join("config.json").exists(), "nothing was remembered");

        // The control: a plain open of that vault sweeps the temp file and puts the note back.
        let opened = crate::vault::Vault::open(existing.clone()).unwrap();
        assert!(!temp.exists(), "the control open sweeps the dead temp file");
        assert_eq!(std::fs::read_to_string(existing.join("Note.md")).ok().as_deref(), Some("the note, set aside"), "the control open recovers the note");
        drop(opened);
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Review r9: only a single ordinary name is joined to the checked parent.
    #[test]
    fn a_new_folder_name_is_one_name_on_its_own() {
        use std::ffi::OsStr;
        assert!(super::one_folder_name(OsStr::new("New")));
        assert!(super::one_folder_name(OsStr::new("New vault.d")));
        for bad in ["", ".", "..", "a/b", "/New"] {
            assert!(!super::one_folder_name(OsStr::new(bad)), "{bad:?}");
        }
        // A drive-relative or prefixed name replaces the parent when joined on Windows.
        #[cfg(windows)]
        for bad in ["D:New", "D:", r"a\b", r"\\server\share", r"\\?\C:\New", r"\New"] {
            assert!(!super::one_folder_name(OsStr::new(bad)), "{bad:?}");
        }
        // On Linux `D:New` is an ordinary name.
        #[cfg(target_os = "linux")]
        assert!(super::one_folder_name(OsStr::new("D:New")));
    }

    /// A Unicode link to a folder whose name is not Unicode would be named (canonically, as text)
    /// with replacement characters, which could name another folder; it is refused. Linux only:
    /// its file names are bytes.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_root_that_is_not_unicode_is_refused_before_it_is_installed() {
        use std::os::unix::ffi::OsStrExt;
        let root = std::path::PathBuf::from(format!("/tmp/grove-s1208-si-unit-lossy-{}", std::process::id()));
        let odd = root.join(std::ffi::OsStr::from_bytes(b"Odd\xff"));
        let lossy = root.join("Odd\u{fffd}");
        std::fs::create_dir_all(&odd).unwrap();
        std::fs::create_dir_all(&lossy).unwrap();
        std::os::unix::fs::symlink(&odd, root.join("Link")).unwrap();
        let err = super::unicode_root(&root.join("Link")).unwrap_err();
        assert!(err.contains("not valid Unicode"), "{err}");
        assert!(super::unicode_root(&odd).is_err());
        assert_eq!(super::unicode_root(&lossy), Ok(lossy.clone()));
        assert_eq!(super::unicode_root(&root), Ok(root.clone()));
        // The open itself refuses it on its one resolution (review r8), and opens the U+FFFD folder.
        let err = crate::vault::Vault::open(root.join("Link")).err().expect("the link must not open");
        assert!(err.contains("not valid Unicode"), "{err}");
        assert_eq!(crate::vault::Vault::open(lossy.clone()).map(|vault| vault.root), Ok(lossy.clone()));
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// `Vault ` and `Vault` are two folders on Linux (ordinary Windows paths drop a trailing
    /// space, so this fixture is Linux only). A browsed `Vault ` opens itself, and once it is
    /// gone it is refused instead of opening its sibling; typed, it is trimmed to `Vault`.
    #[cfg(target_os = "linux")]
    #[test]
    fn open_vault_never_swaps_a_browsed_folder_for_its_trimmed_sibling() {
        let root = std::path::PathBuf::from(format!("/tmp/grove-s1208-si-unit-{}", std::process::id()));
        let spaced = root.join("Vault ");
        let plain = root.join("Vault");
        for dir in [&spaced, &plain] {
            std::fs::create_dir_all(dir).unwrap();
        }
        let text = |p: &std::path::Path| p.to_str().unwrap().to_string();
        assert_eq!(super::vault_folder(&text(&spaced), true), Ok(spaced.clone()));
        assert_eq!(super::vault_folder(&text(&plain), true), Ok(plain.clone()));
        assert_eq!(super::vault_folder(&text(&spaced), false), Ok(plain.clone()));
        assert!(super::vault_folder(&format!("{} ", text(&spaced)), true).is_err(), "an exact path is not trimmed");
        std::fs::rename(&spaced, root.join("Renamed")).unwrap();
        let err = super::vault_folder(&text(&spaced), true).unwrap_err();
        assert!(err.contains("not a folder") && err.ends_with("Vault "), "{err}");
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// A command that takes a `WriteTicket` only gets one through the write ingress: it must be
    /// listed in `is_write_command` and dispatched by `write_dispatch::run`. File recovery's
    /// restore and clear were neither, so in the app both failed with "vault write queue is closed".
    #[test]
    fn every_ticket_command_goes_through_the_write_ingress() {
        let lib = include_str!("lib.rs");
        let dispatch = include_str!("write_dispatch.rs");
        let (_, rest) = lib.split_once("tauri::generate_handler![").unwrap();
        let (handler, _) = rest.split_once(']').unwrap();
        let mut checked = 0;
        for name in handler.split(',').map(str::trim).filter(|s| !s.is_empty()) {
            let head = [format!("fn {name}("), format!("fn {name}<")]
                .iter()
                .find_map(|p| lib.find(p.as_str()))
                .unwrap_or_else(|| panic!("missing fn {name}"));
            let sig = &lib[head..head + lib[head..].find('{').unwrap()];
            if !sig.contains("WriteTicket") {
                continue;
            }
            checked += 1;
            assert!(crate::queue::WriteQueue::is_write_command(name), "{name} takes a WriteTicket but is not a write command");
            assert!(dispatch.contains(&format!("\"{name}\" =>")), "{name} takes a WriteTicket but write_dispatch::run does not handle it");
        }
        assert_eq!(checked, 12, "ticket commands in the handler");
    }

    #[test]
    fn every_command_is_in_build_manifest_and_default_capability() {
        let lib = include_str!("lib.rs");
        let build = include_str!("../build.rs");
        let cap = include_str!("../capabilities/default.json");

        let (_, rest) = lib.split_once("tauri::generate_handler![").unwrap();
        let (handler, _) = rest.split_once(']').unwrap();
        let names: Vec<&str> = handler.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
        assert!(!names.is_empty());

        for name in names {
            let quoted = format!("\"{name}\"");
            assert!(build.contains(&quoted), "command `{name}` in generate_handler! is missing from build.rs");
            let perm = format!("\"allow-{}\"", name.replace('_', "-"));
            assert!(cap.contains(&perm), "command `{name}` in generate_handler! is missing {perm} in capabilities/default.json");
        }
    }

    #[test]
    fn presentation_may_fullscreen_the_window() {
        let cap = include_str!("../capabilities/default.json");
        assert!(cap.contains("\"core:window:allow-set-fullscreen\""), "presentation mode needs core:window:allow-set-fullscreen");
    }

    #[test]
    fn grove_path_header_round_trips() {
        for path in ["pics/shot.png", "Pasted image 20261023201500.png", "café.png", "100%.png", "a/b"] {
            let encoded = super::encode_grove_path(path);
            assert!(encoded.is_ascii() && !encoded.contains(' '), "{path} -> {encoded}");
            assert_eq!(super::decode_grove_path(&encoded).unwrap(), path);
        }
        assert_eq!(super::encode_grove_path("pics/shot.png"), "pics/shot.png");
        assert_eq!(super::encode_grove_path("Pasted image 20261023201500.png"), "Pasted%20image%2020261023201500.png");
        // A plus is not a space.
        assert_eq!(super::decode_grove_path("a+b").unwrap(), "a+b");
        assert_eq!(super::decode_grove_path("%2f").unwrap(), "/");
        assert!(super::decode_grove_path("%").is_err());
        assert!(super::decode_grove_path("%2").is_err());
        assert!(super::decode_grove_path("%GG").is_err());
        assert!(super::decode_grove_path("%C3").is_err());
    }

    #[test]
    fn write_file_bytes_reads_a_raw_body_and_refuses_json() {
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert(
            tauri::http::HeaderName::from_static("x-grove-path"),
            tauri::http::HeaderValue::from_str(&super::encode_grove_path("Pasted image 20261023201500.png")).unwrap(),
        );
        assert_eq!(super::path_from_headers(&headers).unwrap(), "Pasted image 20261023201500.png");
        let raw = tauri::ipc::InvokeBody::Raw(vec![1, 2, 3]);
        assert_eq!(super::bytes_from_body(&raw).unwrap(), &[1, 2, 3]);
        let json = tauri::ipc::InvokeBody::Json(serde_json::json!({ "path": "a.png", "bytes": [1] }));
        let err = super::bytes_from_body(&json).unwrap_err();
        assert_eq!(err, "write_file_bytes expects a raw body, not JSON");
        assert_eq!(super::path_from_headers(&tauri::http::HeaderMap::new()).unwrap_err(), "missing x-grove-path");
    }

    /// `#[tauri::command(async)]` runs the body inside `async_runtime::spawn`, which is
    /// off the thread that received the IPC (the GTK thread in the app).
    #[test]
    fn write_10mb_stays_off_the_calling_thread() {
        let src = include_str!("lib.rs");
        for name in [
            "open_vault", "create_vault", "write_note", "set_property", "write_file_bytes",
            "create_note", "create_folder", "rename_path", "delete_path", "write_config",
            "read_clipboard_image", "read_clipboard_text", "write_clipboard_image", "clipboard_files", "read_outside_file",
        ] {
            let plain = format!("\nfn {name}(");
            let generic = format!("\nfn {name}<");
            let idx = src.find(&plain).or_else(|| src.find(&generic)).unwrap_or_else(|| panic!("missing {name}"));
            let before = &src[..idx];
            let start = before.rfind("\n#[").map(|i| i + 1).unwrap();
            let attr = before[start..].trim();
            assert!(attr.contains("tauri::command(async)"), "{name} must be an async command so it stays off the GTK thread: {attr}");
        }

        let dir = crate::fsutil::tmp_dir("write-10mb");
        let root = dir.path.clone();
        let caller = std::thread::current().id();
        let (tx, rx) = std::sync::mpsc::channel();
        tauri::async_runtime::spawn(async move {
            let writer = std::thread::current().id();
            let started = std::time::Instant::now();
            let mut vault = crate::vault::Vault::open(root).expect("vault");
            let bytes = vec![b'a'; 10 * 1024 * 1024];
            vault.write_file_bytes("ten.bin", &bytes).expect("write");
            tx.send((writer, started.elapsed())).expect("send");
        });
        let (writer, elapsed) = rx.recv_timeout(std::time::Duration::from_secs(60)).expect("10 MB write did not finish");
        assert_ne!(writer, caller, "10 MB write ran on the calling thread");
        assert_eq!(std::fs::metadata(dir.path.join("ten.bin")).unwrap().len(), 10 * 1024 * 1024);
        eprintln!("write_10mb_ms={:.1}", elapsed.as_secs_f64() * 1000.0);
    }

    pub(crate) fn test_state(root: &std::path::Path) -> super::AppState {
        let (watch_tx, _rx) = std::sync::mpsc::channel();
        let inner = std::sync::Arc::new(std::sync::RwLock::new(super::Inner { config_dir: root.join(".cfg"), vault: None }));
        let state = super::AppState { inner, write_queue: super::WriteQueue::default(), watch_tx, search_gen: super::search_scan::SearchSlots::default() };
        let r = root.to_path_buf();
        tauri::async_runtime::block_on(super::install_vault(&state, state.write_queue.take_ingress(0), false, move || Ok(r))).unwrap();
        state
    }
    pub(crate) fn sync_write<T: Send + 'static>(state: &super::AppState, f: impl FnOnce(&mut crate::vault::Vault) -> Result<T, String> + Send + 'static) -> Result<T, String> {
        tauri::async_runtime::block_on(super::write_vault(state, state.write_queue.take_ingress(0), f))
    }

    #[test]
    fn reads_overlap_while_writes_stay_exclusive() {
        use std::{sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, Arc}, time::Duration};
        let dir = crate::fsutil::tmp_dir("rwlock-overlap");
        let state = &test_state(&dir.path);
        sync_write(state, |v| v.create_note("Note.md", "initial")).unwrap();
        let ((r1_tx, r1_rx), (r2_tx, r2_rx), (rel_tx, rel_rx)) = (std::sync::mpsc::channel(), std::sync::mpsc::channel(), std::sync::mpsc::channel());
        let (write_entered, active_writers) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicUsize::new(0)));
        std::thread::scope(|s| {
            let r1 = s.spawn(move || super::read_vault(state, |v| {
                r1_tx.send(()).unwrap();
                r2_rx.recv_timeout(Duration::from_millis(200)).expect("second read was blocked by the first read");
                rel_rx.recv_timeout(Duration::from_secs(2)).unwrap();
                v.read_note("Note.md")
            }));
            r1_rx.recv_timeout(Duration::from_secs(2)).unwrap();
            let r2 = s.spawn(move || super::read_vault(state, |v| { r2_tx.send(()).unwrap(); assert_eq!(v.index.search("initial", 10).len(), 1); v.read_note("Note.md") }));
            assert_eq!(r2.join().unwrap().unwrap(), "initial");
            let we = Arc::clone(&write_entered);
            let w = s.spawn(move || sync_write(state, move |v| { we.store(true, Ordering::SeqCst); v.write_note("Note.md", "updated") }));
            std::thread::sleep(Duration::from_millis(20));
            assert!(!write_entered.load(Ordering::SeqCst));
            rel_tx.send(()).unwrap();
            assert_eq!(r1.join().unwrap().unwrap(), "initial");
            w.join().unwrap().unwrap();
            for i in 0..4 {
                let aw = Arc::clone(&active_writers);
                s.spawn(move || sync_write(state, move |v| { assert_eq!(aw.fetch_add(1, Ordering::SeqCst), 0); let res = v.write_note("Note.md", &format!("v{i}")); assert_eq!(aw.fetch_sub(1, Ordering::SeqCst), 1); res }).unwrap());
            }
        });
    }

    #[test]
    fn queued_writes_and_renames_stay_in_submission_order() {
        use std::{sync::Arc, time::Duration};
        let dir = crate::fsutil::tmp_dir("write-order");
        let (state, order, mut joins) = (Arc::new(test_state(&dir.path)), Arc::new(std::sync::Mutex::new(Vec::new())), Vec::new());
        sync_write(&state, |v| v.create_note("Note.md", "zero")).unwrap();
        for (key, delay_ms, label, op) in [
            (1usize, 40u64, "write-1", Box::new(|v: &mut crate::vault::Vault| v.write_note("Note.md", "first")) as Box<dyn FnOnce(&mut crate::vault::Vault) -> Result<(), String> + Send>),
            (2, 20, "write-2", Box::new(|v| v.write_note("Note.md", "second"))),
            (3, 0, "rename", Box::new(|v| v.rename_path("Note.md", "Sub/Moved.md"))),
            (4, 0, "write-moved", Box::new(|v| v.write_note("Sub/Moved.md", "final"))),
        ] {
            state.write_queue.reserve_ingress(key);
            let (st, ord) = (Arc::clone(&state), Arc::clone(&order));
            joins.push(tauri::async_runtime::spawn(async move {
                if delay_ms > 0 { std::thread::sleep(Duration::from_millis(delay_ms)); }
                super::write_vault(&st, st.write_queue.take_ingress(key), move |v| { ord.lock().unwrap().push(label); op(v) }).await
            }));
        }
        for j in joins { tauri::async_runtime::block_on(j).unwrap().unwrap(); }
        assert_eq!(*order.lock().unwrap(), vec!["write-1", "write-2", "rename", "write-moved"]);
        assert!(!dir.path.join("Note.md").exists());
        assert_eq!(super::read_vault(&state, |v| v.read_note("Sub/Moved.md")).unwrap(), "final");
    }

    #[test]
    fn queued_writes_do_not_starve_async_reads_and_ipc() {
        use std::{sync::{mpsc, Arc}, time::Duration};
        let dir = crate::fsutil::tmp_dir("async-responsive");
        let state = Arc::new(test_state(&dir.path));
        sync_write(&state, |v| v.create_note("Note.md", "hello")).unwrap();
        let ((started_tx, started_rx), (release_tx, release_rx)) = (mpsc::channel(), mpsc::channel());
        state.write_queue.reserve_ingress(100);
        let (st0, root) = (Arc::clone(&state), dir.path.clone());
        let slow = tauri::async_runtime::spawn(async move {
            super::install_vault(&st0, st0.write_queue.take_ingress(100), false, move || { started_tx.send(()).unwrap(); release_rx.recv_timeout(Duration::from_secs(2)).unwrap(); Ok(root) }).await
        });
        started_rx.recv_timeout(Duration::from_secs(2)).unwrap();
        let workers = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(8) * 2;
        let mut writes = Vec::new();
        for i in 0..workers {
            let (key, st) = (200 + i, Arc::clone(&state));
            state.write_queue.reserve_ingress(key);
            writes.push(tauri::async_runtime::spawn(async move { super::write_vault(&st, st.write_queue.take_ingress(key), move |v| v.write_note("Note.md", &format!("w{i}"))).await }));
        }
        std::thread::sleep(Duration::from_millis(30));
        let ((read_tx, read_rx), (ipc_tx, ipc_rx), st_read) = (mpsc::channel(), mpsc::channel(), Arc::clone(&state));
        tauri::async_runtime::spawn(async move { read_tx.send(super::read_vault(&st_read, |v| v.read_note("Note.md")).unwrap()).unwrap(); });
        tauri::async_runtime::spawn(async move { ipc_tx.send(crate::lockdown::FrameOrigins::new().allow("https://example.com")).unwrap(); });
        assert_eq!(read_rx.recv_timeout(Duration::from_millis(300)).expect("queued writes starved async read"), "hello");
        assert!(ipc_rx.recv_timeout(Duration::from_millis(300)).expect("queued writes starved unrelated async IPC").is_ok());
        release_tx.send(()).unwrap();
        tauri::async_runtime::block_on(slow).unwrap().unwrap();
        for w in writes { tauri::async_runtime::block_on(w).unwrap().unwrap(); }
        assert_eq!(super::read_vault(&state, |v| v.read_note("Note.md")).unwrap(), format!("w{}", workers - 1));
    }

    mod queue_exit;

}
