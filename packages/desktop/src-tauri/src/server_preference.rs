use tauri::AppHandle;
use tauri_plugin_store::StoreExt;

use crate::constants::{DEFAULT_SERVER_URL_KEY, SETTINGS_STORE};
use crate::ipc_error::{IpcError, IpcErrorCode};

fn settings(
    app: &AppHandle,
) -> Result<std::sync::Arc<tauri_plugin_store::Store<tauri::Wry>>, IpcError> {
    app.store(SETTINGS_STORE)
        .map_err(IpcError::because(IpcErrorCode::SettingsUnavailable))
}

#[tauri::command]
#[specta::specta]
pub fn read_saved_server_url(app: AppHandle) -> Result<Option<String>, IpcError> {
    Ok(settings(&app)?
        .get(DEFAULT_SERVER_URL_KEY)
        .and_then(|value| value.as_str().map(str::to_owned)))
}

#[cfg(debug_assertions)]
#[tauri::command]
#[specta::specta]
pub async fn save_server_url(app: AppHandle, url: Option<String>) -> Result<(), IpcError> {
    let store = settings(&app)?;
    match url {
        Some(address) => store.set(DEFAULT_SERVER_URL_KEY, serde_json::Value::String(address)),
        None => {
            store.delete(DEFAULT_SERVER_URL_KEY);
        }
    }
    store
        .save()
        .map_err(IpcError::because(IpcErrorCode::SettingsUnavailable))
}
