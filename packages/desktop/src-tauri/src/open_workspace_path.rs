use std::path::{Component, Path, PathBuf, Prefix};

use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

use crate::ipc_error::{IpcError, IpcErrorCode};

const OUTSIDE_WORKSPACE: IpcErrorCode = IpcErrorCode::PathOutsideWorkspace;

fn is_network_or_device(raw: &str) -> bool {
    raw.starts_with("\\\\") || raw.starts_with("//") || raw.contains('\0')
}

fn has_network_prefix(path: &Path) -> bool {
    matches!(
        path.components().next(),
        Some(Component::Prefix(prefix)) if matches!(
            prefix.kind(),
            Prefix::UNC(..) | Prefix::VerbatimUNC(..) | Prefix::DeviceNS(..)
        )
    )
}

fn canonical(path: &Path) -> Result<PathBuf, IpcError> {
    let resolved =
        std::fs::canonicalize(path).map_err(|_| IpcError::new(IpcErrorCode::FileNotFound))?;
    if has_network_prefix(&resolved) {
        return Err(IpcError::new(OUTSIDE_WORKSPACE));
    }
    Ok(resolved)
}

fn workspace_root(workspace: &str) -> Result<PathBuf, IpcError> {
    let raw = Path::new(workspace);
    if workspace.trim().is_empty() || !raw.is_absolute() || is_network_or_device(workspace) {
        return Err(IpcError::new(OUTSIDE_WORKSPACE));
    }
    let root = canonical(raw)?;
    if root.parent().is_none() || !root.is_dir() {
        return Err(IpcError::new(OUTSIDE_WORKSPACE));
    }
    Ok(root)
}

pub(crate) fn resolve_inside_workspace(path: &str, workspace: &str) -> Result<PathBuf, IpcError> {
    if path.trim().is_empty() || is_network_or_device(path) {
        return Err(IpcError::new(OUTSIDE_WORKSPACE));
    }
    let root = workspace_root(workspace)?;
    let requested = Path::new(path);
    let candidate = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        root.join(requested)
    };
    let resolved = canonical(&candidate)?;
    if resolved == root || !resolved.starts_with(&root) {
        return Err(IpcError::new(OUTSIDE_WORKSPACE));
    }
    Ok(resolved)
}

fn opener_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    match text.strip_prefix("\\\\?\\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => rest.to_string(),
        _ => text.into_owned(),
    }
}

#[tauri::command]
#[specta::specta]
pub fn open_workspace_path(
    app: AppHandle,
    path: String,
    workspace: String,
) -> Result<(), IpcError> {
    let target = resolve_inside_workspace(&path, &workspace)?;
    app.opener()
        .open_path(opener_path(&target), None::<&str>)
        .map_err(IpcError::because(IpcErrorCode::OpenFailed))
}

#[cfg(test)]
#[path = "open_workspace_path_tests.rs"]
mod tests;
