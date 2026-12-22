//! Write-command bodies, spawned by `wrap_handler` with an [`IngressLease`] in the future.
//!
//! The lease is captured when the future is built, so dropping the task before its first poll
//! skips the reservation. `take_ingress` then hands that ownership to `WriteTicket` for the rest
//! of argument parsing and `submit`.

use crate::queue::IngressLease;
use crate::{
    clear_file_recovery, create_folder, create_note, create_vault, delete_path, open_vault,
    preserve_snapshot, rename_path, set_property, write_config, write_file_bytes, write_note,
    AppState,
};
use tauri::ipc::{CommandArg, CommandItem, InvokeError, InvokeResponseBody, IpcResponse};
use tauri::{Manager, Runtime, State};

type Acl = Option<Vec<tauri::utils::acl::resolved::ResolvedCommand>>;

pub(crate) async fn run<R: Runtime>(
    lease: IngressLease,
    message: tauri::ipc::InvokeMessage<R>,
    acl: Acl,
    key: usize,
) -> Result<InvokeResponseBody, InvokeError> {
    let _lease = lease;
    let cmd = message.command().to_string();
    let ticket = message
        .webview_ref()
        .state::<AppState>()
        .write_queue
        .take_ingress(key);
    match cmd.as_str() {
        "open_vault" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "open_vault", "state")?;
            let path = arg::<String, R>(&message, &acl, "open_vault", "path")?;
            let exact = arg::<Option<bool>, R>(&message, &acl, "open_vault", "exact")?;
            settle(open_vault(ticket, state, path, exact).await)
        }
        "create_vault" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "create_vault", "state")?;
            let path = arg::<String, R>(&message, &acl, "create_vault", "path")?;
            settle(create_vault(ticket, state, path).await)
        }
        "write_note" => {
            let window = arg::<tauri::Window<R>, R>(&message, &acl, "write_note", "window")?;
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "write_note", "state")?;
            let path = arg::<String, R>(&message, &acl, "write_note", "path")?;
            let content = arg::<String, R>(&message, &acl, "write_note", "content")?;
            let expected = arg::<Option<crate::vault::DiskVersion>, R>(&message, &acl, "write_note", "expected")?;
            let vault = arg::<Option<String>, R>(&message, &acl, "write_note", "vault")?;
            let approved = arg::<Option<Vec<String>>, R>(&message, &acl, "write_note", "approved")?;
            let base = arg::<Option<String>, R>(&message, &acl, "write_note", "base")?;
            settle(write_note(ticket, window, state, path, content, expected, vault, approved, base).await)
        }
        "set_property" => {
            let window = arg::<tauri::Window<R>, R>(&message, &acl, "set_property", "window")?;
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "set_property", "state")?;
            let path = arg::<String, R>(&message, &acl, "set_property", "path")?;
            let edit = arg::<crate::edit::PropertyEdit, R>(&message, &acl, "set_property", "edit")?;
            let dry_run = arg::<Option<bool>, R>(&message, &acl, "set_property", "dryRun")?;
            settle(set_property(ticket, window, state, path, edit, dry_run).await)
        }
        "write_file_bytes" => {
            let window = arg::<tauri::Window<R>, R>(&message, &acl, "write_file_bytes", "window")?;
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "write_file_bytes", "state")?;
            let request =
                arg::<tauri::ipc::Request, R>(&message, &acl, "write_file_bytes", "request")?;
            settle(write_file_bytes(ticket, window, state, request).await)
        }
        "create_note" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "create_note", "state")?;
            let path = arg::<String, R>(&message, &acl, "create_note", "path")?;
            let content = arg::<String, R>(&message, &acl, "create_note", "content")?;
            let vault = arg::<Option<String>, R>(&message, &acl, "create_note", "vault")?;
            settle(create_note(ticket, state, path, content, vault).await)
        }
        "create_folder" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "create_folder", "state")?;
            let path = arg::<String, R>(&message, &acl, "create_folder", "path")?;
            settle(create_folder(ticket, state, path).await)
        }
        "rename_path" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "rename_path", "state")?;
            let from = arg::<String, R>(&message, &acl, "rename_path", "from")?;
            let to = arg::<String, R>(&message, &acl, "rename_path", "to")?;
            settle(rename_path(ticket, state, from, to).await)
        }
        "delete_path" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "delete_path", "state")?;
            let path = arg::<String, R>(&message, &acl, "delete_path", "path")?;
            let permanent = arg::<Option<bool>, R>(&message, &acl, "delete_path", "permanent")?;
            settle(delete_path(ticket, state, path, permanent).await)
        }
        "write_config" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "write_config", "state")?;
            let name = arg::<String, R>(&message, &acl, "write_config", "name")?;
            let content = arg::<String, R>(&message, &acl, "write_config", "content")?;
            let base = arg::<Option<crate::ConfigBase>, R>(&message, &acl, "write_config", "base")?;
            settle(write_config(ticket, state, name, content, base).await)
        }
        "preserve_snapshot" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "preserve_snapshot", "state")?;
            let vault = arg::<String, R>(&message, &acl, "preserve_snapshot", "vault")?;
            let path = arg::<String, R>(&message, &acl, "preserve_snapshot", "path")?;
            let text = arg::<String, R>(&message, &acl, "preserve_snapshot", "text")?;
            settle(preserve_snapshot(ticket, state, vault, path, text).await)
        }
        "clear_file_recovery" => {
            let state = arg::<State<'_, AppState>, R>(&message, &acl, "clear_file_recovery", "state")?;
            let vault = arg::<String, R>(&message, &acl, "clear_file_recovery", "vault")?;
            settle(clear_file_recovery(ticket, state, vault).await)
        }
        _ => Err(InvokeError::from(format!("unknown write command {cmd}"))),
    }
}

fn arg<'a, T, R: Runtime>(
    message: &'a tauri::ipc::InvokeMessage<R>,
    acl: &'a Acl,
    name: &'static str,
    key: &'static str,
) -> Result<T, InvokeError>
where
    T: CommandArg<'a, R>,
{
    T::from_command(CommandItem {
        plugin: None,
        name,
        key,
        message,
        acl,
    })
}

fn settle<T: serde::Serialize>(
    result: Result<T, String>,
) -> Result<InvokeResponseBody, InvokeError> {
    IpcResponse::body(result.map_err(InvokeError::from)?).map_err(InvokeError::from)
}
