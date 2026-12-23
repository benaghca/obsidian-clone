//! Headless smoke of the real vault commands.
//!
//! `MockRuntime` builds no GTK or WebKit window. The commands, the vault, and the
//! watcher flush are the ones the app uses. The temp vault stays under the system
//! temp directory and is removed when the test drops it.

use super::{smoke_commands, AppState, Inner};
use crate::fsutil::tmp_dir;
use crate::model::ChangeKind;
use crate::queue::WriteQueue;
use notify::event::{DataChange, ModifyKind};
use notify::{Event, EventKind};
use std::fs;
use std::sync::{mpsc, Arc, RwLock};
use std::time::Duration;
use tauri::test::{get_ipc_response, mock_builder, mock_context, noop_assets, INVOKE_KEY};
use tauri::{Listener, Manager};

fn invoke(
    window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    body: serde_json::Value,
) {
    if let Err(err) = try_invoke(window, cmd, body) {
        panic!("{cmd} failed: {err}");
    }
}

fn try_invoke(
    window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    body: serde_json::Value,
) -> Result<tauri::ipc::InvokeResponseBody, serde_json::Value> {
    get_ipc_response(
        window,
        tauri::webview::InvokeRequest {
            cmd: cmd.into(),
            callback: tauri::ipc::CallbackFn(0),
            error: tauri::ipc::CallbackFn(1),
            url: "tauri://localhost".parse().unwrap(),
            body: tauri::ipc::InvokeBody::Json(body),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
}

/// Save, rename, and a watcher flush, through the real commands, with no window.
#[test]
fn save_rename_and_flush_round_trip_through_ipc() {
    let dir = tmp_dir("s8-smoke");
    let temp = std::env::temp_dir();
    assert!(
        dir.path.starts_with(&temp),
        "smoke vault must stay under the temp dir, got {}",
        dir.path.display()
    );

    // The watcher thread is not started. `open_vault` only queues a Watch message.
    let (watch_tx, _watch_rx) = mpsc::channel();
    let app = smoke_commands(mock_builder())
        .manage(AppState {
            inner: Arc::new(RwLock::new(Inner {
                config_dir: dir.path.join("cfg"),
                vault: None,
            })),
            write_queue: WriteQueue::default(),
            watch_tx,
            search_gen: crate::search_scan::SearchSlots::default(),
        })
        .build(mock_context(noop_assets()))
        .expect("mock app");

    let saver = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("saver window");
    let other = tauri::WebviewWindowBuilder::new(&app, "note-other", Default::default())
        .build()
        .expect("other window");

    let (saver_tx, saver_rx) = mpsc::channel();
    saver.listen("vault-changed", move |event| {
        let _ = saver_tx.send(event.payload().to_string());
    });
    let (other_tx, other_rx) = mpsc::channel();
    other.listen("vault-changed", move |event| {
        let _ = other_tx.send(event.payload().to_string());
    });

    invoke(
        &saver,
        "open_vault",
        serde_json::json!({ "path": dir.path.display().to_string() }),
    );
    assert!(
        dir.path.join("cfg").join("config.json").is_file(),
        "open remembers the vault under the temp config dir"
    );

    let body = "hello from the real backend\n";
    invoke(
        &saver,
        "write_note",
        serde_json::json!({ "path": "Note.md", "content": body }),
    );
    assert_eq!(fs::read_to_string(dir.path.join("Note.md")).unwrap(), body);
    assert!(
        saver_rx.try_recv().is_err(),
        "the window that saved must not hear its own write"
    );
    let heard: serde_json::Value = serde_json::from_str(
        &other_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("the other window should hear vault-changed"),
    )
    .unwrap();
    assert_eq!(heard["kind"], "modify");
    assert_eq!(heard["paths"], serde_json::json!(["Note.md"]));
    assert!(other_rx.try_recv().is_err(), "one save is one event");

    invoke(
        &saver,
        "rename_path",
        serde_json::json!({ "from": "Note.md", "to": "Renamed.md" }),
    );
    assert!(!dir.path.join("Note.md").exists());
    assert_eq!(
        fs::read_to_string(dir.path.join("Renamed.md")).unwrap(),
        body
    );
    assert!(saver_rx.try_recv().is_err());
    assert!(other_rx.try_recv().is_err(), "rename_path does not emit");

    // Dropping these handles does not close, destroy, or quit, and it does not
    // drain a pending save. The bytes are already on disk; a new open reads them back.
    drop(saver);
    drop(other);
    let root = {
        let state = app.state::<AppState>();
        let guard = crate::lock(&state.inner);
        guard.vault.as_ref().expect("vault still open").root.clone()
    };
    assert!(root.starts_with(&temp), "{}", root.display());
    let reopened = crate::vault::Vault::open(root.clone()).unwrap();
    assert_eq!(reopened.read_note("Renamed.md").unwrap(), body);
    assert!(reopened.read_note("Note.md").is_err());

    // An edit that did not come from the app, flushed the way the watcher flushes a batch.
    let external = "from outside the app\n";
    fs::write(root.join("external.md"), external).unwrap();
    let event = Event::new(EventKind::Modify(ModifyKind::Data(DataChange::Any)))
        .add_path(root.join("external.md"));
    let state = app.state::<AppState>();
    let changes = crate::watch::flush_changes(&state.inner, &[event], crate::index::Index::scan);
    assert!(
        changes
            .iter()
            .any(|change| { change.kind == ChangeKind::Modify && change.paths == ["external.md"] }),
        "flush should report the external edit, got {changes:?}"
    );
    let guard = crate::lock(&state.inner);
    let vault = guard.vault.as_ref().unwrap();
    assert!(
        vault
            .list_files()
            .iter()
            .any(|entry| entry.path == "external.md"),
        "the open index should see the flushed file"
    );
    assert_eq!(vault.read_note("external.md").unwrap(), external);
    assert_eq!(vault.read_note("Renamed.md").unwrap(), body);
}

fn smoke_app(config_dir: &std::path::Path) -> tauri::App<tauri::test::MockRuntime> {
    let (watch_tx, _watch_rx) = mpsc::channel();
    smoke_commands(mock_builder())
        .manage(AppState {
            inner: Arc::new(RwLock::new(Inner {
                config_dir: config_dir.to_path_buf(),
                vault: None,
            })),
            write_queue: WriteQueue::default(),
            watch_tx,
            search_gen: crate::search_scan::SearchSlots::default(),
        })
        .build(mock_context(noop_assets()))
        .expect("mock app")
}

fn request(cmd: &str, body: serde_json::Value) -> tauri::webview::InvokeRequest {
    tauri::webview::InvokeRequest {
        cmd: cmd.into(),
        callback: tauri::ipc::CallbackFn(0),
        error: tauri::ipc::CallbackFn(1),
        url: "tauri://localhost".parse().unwrap(),
        body: tauri::ipc::InvokeBody::Json(body),
        headers: Default::default(),
        invoke_key: INVOKE_KEY.to_string(),
    }
}

/// Spawn the command and return immediately. The caller decides how long to wait.
fn dispatch(
    window: &tauri::WebviewWindow<tauri::test::MockRuntime>,
    cmd: &str,
    body: serde_json::Value,
) -> mpsc::Receiver<tauri::ipc::InvokeResponse> {
    let (tx, rx) = mpsc::sync_channel(1);
    window.as_ref().clone().on_message(
        request(cmd, body),
        Box::new(move |_window, _cmd, response, _callback, _error| {
            let _ = tx.send(response);
        }),
    );
    rx
}

fn expect_ok(rx: &mpsc::Receiver<tauri::ipc::InvokeResponse>, cmd: &str) {
    match rx.recv_timeout(Duration::from_secs(2)) {
        Ok(tauri::ipc::InvokeResponse::Ok(_)) => {}
        Ok(tauri::ipc::InvokeResponse::Err(err)) => panic!("{cmd} failed: {err:?}"),
        Err(_) => panic!("{cmd} stalled"),
    }
}

/// A missing argument must settle the reserved ticket. The next save still runs.
#[test]
fn malformed_write_does_not_stall_the_next_ipc_save() {
    let dir = tmp_dir("s8-smoke-malformed");
    let app = smoke_app(&dir.path.join("cfg"));
    let saver = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("saver window");
    expect_ok(
        &dispatch(
            &saver,
            "open_vault",
            serde_json::json!({ "path": dir.path.display().to_string() }),
        ),
        "open_vault",
    );
    let bad = dispatch(&saver, "write_note", serde_json::json!({ "path": "Note.md" }));
    match bad.recv_timeout(Duration::from_secs(2)) {
        Ok(tauri::ipc::InvokeResponse::Err(_)) => {}
        Ok(tauri::ipc::InvokeResponse::Ok(body)) => panic!("missing content was accepted: {body:?}"),
        Err(_) => panic!("malformed write_note stalled the queue"),
    }
    let body = "after the bad request\n";
    expect_ok(
        &dispatch(
            &saver,
            "write_note",
            serde_json::json!({ "path": "Note.md", "content": body }),
        ),
        "write_note",
    );
    assert_eq!(fs::read_to_string(dir.path.join("Note.md")).unwrap(), body);
}

/// Write and rename are both accepted before either reply. Poll order must not rename first.
#[test]
fn in_flight_write_then_rename_keeps_ipc_submission_order() {
    let dir = tmp_dir("s8-smoke-order");
    let app = smoke_app(&dir.path.join("cfg"));
    let saver = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("saver window");
    expect_ok(
        &dispatch(
            &saver,
            "open_vault",
            serde_json::json!({ "path": dir.path.display().to_string() }),
        ),
        "open_vault",
    );
    expect_ok(
        &dispatch(
            &saver,
            "write_note",
            serde_json::json!({ "path": "Note.md", "content": "initial\n" }),
        ),
        "write_note",
    );
    let body = "queued-body\n";
    let write = dispatch(
        &saver,
        "write_note",
        serde_json::json!({ "path": "Note.md", "content": body }),
    );
    let rename = dispatch(
        &saver,
        "rename_path",
        serde_json::json!({ "from": "Note.md", "to": "Queued.md" }),
    );
    expect_ok(&write, "write_note");
    expect_ok(&rename, "rename_path");
    assert!(!dir.path.join("Note.md").exists(), "rename ran before the queued write");
    assert_eq!(fs::read_to_string(dir.path.join("Queued.md")).unwrap(), body);
}

/// File recovery's Clear history and the Preserve before a restore go through the write ingress
/// like a save (S1208 RW: both failed in the app with "vault write queue is closed"). Clear runs
/// after a save accepted before it, so that save's snapshot is cleared too; Preserve answers once
/// its snapshot is kept, so the restore that follows it never runs ahead of it.
#[test]
fn file_recovery_clear_and_preserve_run_through_ipc() {
    // File recovery keeps its snapshots outside the vault, so the config dir is beside it.
    let dir = tmp_dir("s8-smoke-recovery");
    let config_dir = dir.path.join("cfg");
    let vault_dir = dir.path.join("vault");
    fs::create_dir_all(&vault_dir).unwrap();
    let app = smoke_app(&config_dir);
    let saver = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .expect("saver window");
    expect_ok(
        &dispatch(
            &saver,
            "open_vault",
            serde_json::json!({ "path": vault_dir.display().to_string() }),
        ),
        "open_vault",
    );
    let root = {
        let state = app.state::<AppState>();
        let guard = crate::lock(&state.inner);
        guard.vault.as_ref().expect("vault open").root.clone()
    };
    let vault = crate::model::VaultInfo::from_path(&root).path;
    let store = crate::history::Store::new(&config_dir, &root);
    let policy = crate::history::Policy::default();
    let notes = || crate::history::list_notes(&store, crate::history::now_ms(), &policy, 0, 40).unwrap().total;

    // There is history to clear: the first save of a note is kept as a snapshot.
    expect_ok(
        &dispatch(
            &saver,
            "write_note",
            serde_json::json!({ "path": "Note.md", "content": "draft\n" }),
        ),
        "write_note",
    );
    let deadline = std::time::Instant::now() + Duration::from_secs(2);
    while notes() == 0 && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(notes(), 1, "the first save was kept as a snapshot");

    // A save accepted ahead of Clear: Clear's answer comes after that save's history work.
    let save = dispatch(
        &saver,
        "write_note",
        serde_json::json!({ "path": "Note.md", "content": "first version\n" }),
    );
    let clear = dispatch(&saver, "clear_file_recovery", serde_json::json!({ "vault": vault }));
    expect_ok(&save, "write_note");
    expect_ok(&clear, "clear_file_recovery");
    assert_eq!(notes(), 0, "Clear history left snapshots of the save accepted before it");

    // Preserve: once it answers, the kept text is a snapshot of the note.
    let kept = "text kept before a restore\n";
    expect_ok(
        &dispatch(
            &saver,
            "preserve_snapshot",
            serde_json::json!({ "vault": vault, "path": "Note.md", "text": kept }),
        ),
        "preserve_snapshot",
    );
    let page = crate::history::list_revisions(&store, crate::history::now_ms(), &policy, "Note.md", 0, 30).unwrap();
    assert!(
        page.snapshots.iter().any(|s| crate::history::read(&store, "Note.md", s.id).as_deref() == Ok(kept)),
        "Preserve answered before its snapshot was kept ({} snapshots)",
        page.snapshots.len()
    );
    assert_eq!(fs::read_to_string(vault_dir.join("Note.md")).unwrap(), "first version\n", "Preserve does not change the note");
}

/// S1208 SI review r7: through the real open and create commands. A Unicode link to a folder whose
/// name is not Unicode is refused by both, before anything is installed or remembered, and the
/// refused create leaves no new folder behind in the real parent. Linux only (byte file names);
/// under /tmp/grove-s1208-si-unit-smoke-*.
#[cfg(target_os = "linux")]
#[test]
fn a_unicode_link_to_a_folder_that_is_not_unicode_is_not_opened_or_created_in() {
    use std::os::unix::ffi::OsStrExt;
    let root = std::path::PathBuf::from(format!("/tmp/grove-s1208-si-unit-smoke-{}", std::process::id()));
    let odd = root.join(std::ffi::OsStr::from_bytes(b"Odd\xff"));
    fs::create_dir_all(&odd).unwrap();
    std::os::unix::fs::symlink(&odd, root.join("Link")).unwrap();
    // A dead Grove temp file, which an open would sweep: refused first, it must stay (review r8).
    let temp = odd.join(format!(".Note.md.99999999.1{}", crate::fsutil::TEMP_MARK));
    fs::write(&temp, "left by a crash").unwrap();
    let cfg = root.join("cfg");
    let (watch_tx, _watch_rx) = mpsc::channel();
    let app = smoke_commands(mock_builder())
        .manage(AppState {
            inner: Arc::new(RwLock::new(Inner { config_dir: cfg.clone(), vault: None })),
            write_queue: WriteQueue::default(),
            watch_tx,
            search_gen: crate::search_scan::SearchSlots::default(),
        })
        .build(mock_context(noop_assets()))
        .expect("mock app");
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default()).build().expect("window");
    let link = root.join("Link").to_str().unwrap().to_string();

    for body in [serde_json::json!({ "path": link, "exact": true }), serde_json::json!({ "path": link })] {
        let err = try_invoke(&window, "open_vault", body).expect_err("the link must not open");
        assert!(err.to_string().contains("not valid Unicode"), "{err}");
    }
    let err = try_invoke(&window, "create_vault", serde_json::json!({ "path": format!("{link}/New") })).expect_err("nothing is created through the link");
    assert!(err.to_string().contains("not valid Unicode"), "{err}");
    assert!(!odd.join("New").exists(), "a refused create leaves no folder behind");
    assert!(temp.is_file(), "the refused open swept nothing in the folder it did not open");
    assert!(!cfg.join("config.json").exists(), "nothing was remembered");
    assert!(crate::lock(&app.state::<AppState>().inner).vault.is_none(), "nothing was installed");

    // The control: a Unicode folder beside it opens through the same command.
    let plain = root.join("Plain");
    fs::create_dir_all(&plain).unwrap();
    invoke(&window, "open_vault", serde_json::json!({ "path": plain.to_str().unwrap(), "exact": true }));
    assert!(cfg.join("config.json").is_file());

    // Review r10, through the real create command: a path that ends in `.` makes nothing (Path
    // would drop the `.` and make `New`); a trailing separator is an ordinary name.
    for dotted in [format!("{}/New/.", plain.display()), format!("{}/New/./", plain.display())] {
        let err = try_invoke(&window, "create_vault", serde_json::json!({ "path": dotted })).expect_err("a path ending in . makes nothing");
        assert!(err.to_string().contains("ends in"), "{err}");
    }
    assert!(!plain.join("New").exists(), "no New was made for New/.");
    invoke(&window, "create_vault", serde_json::json!({ "path": format!("{}/New/", plain.display()) }));
    assert!(plain.join("New").is_dir(), "New/ makes New");
    drop(window);
    drop(app);
    fs::remove_dir_all(&root).unwrap();
}
