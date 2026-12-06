use tokio::sync::mpsc;

use crate::state::{AppEvent, AppState};
use crate::{clipboard, prefs};

pub(crate) fn copy_to_clipboard(app: &mut AppState, text: String) {
    let message = match clipboard::copy_to_clipboard(&text, &mut std::io::stdout()) {
        Ok(outcome) => outcome.message(),
        Err(_) => String::from("copy failed · try /export"),
    };
    app.apply(AppEvent::Toast(message));
}

pub(crate) fn export_transcript(
    tx: &mpsc::Sender<AppEvent>,
    path: String,
    markdown: String,
    open_after: bool,
) {
    let tx = tx.clone();
    tokio::spawn(async move {
        let target = path.clone();
        let written = tokio::task::spawn_blocking(move || write_new_file(&target, &markdown)).await;
        match written {
            Ok(Ok(())) => {
                let _ = tx
                    .send(AppEvent::Toast(format!("exported to {path}")))
                    .await;
                if open_after {
                    let _ = tx.send(AppEvent::OpenEditorFile(path)).await;
                }
            }
            Ok(Err(_)) | Err(_) => {
                let _ = tx
                    .send(AppEvent::Toast(String::from(
                        "export failed: choose a file name that does not exist yet",
                    )))
                    .await;
            }
        }
    });
}

pub(crate) fn write_new_file(path: &str, contents: &str) -> anyhow::Result<()> {
    use std::io::Write;
    let mut file =
        ellmgate_local_storage::scratch_file::create_new_private(std::path::Path::new(path))?;
    file.write_all(contents.as_bytes())?;
    file.sync_all()?;
    Ok(())
}

pub(crate) fn save_prefs(contents: String) {
    let Some(path) = prefs::prefs_path() else {
        return;
    };
    tokio::task::spawn_blocking(move || {
        if let Err(error) = prefs::write_atomic(&path, &contents) {
            tracing::warn!(%error, "tui: preferences were not saved");
        }
    });
}

pub(crate) fn save_history(app: &AppState, contents: String) {
    let Some(scope) = app.sensitive_scope.clone() else {
        return;
    };
    tokio::task::spawn_blocking(move || {
        let _ = prefs::save_history(&scope, &contents);
    });
}

pub(crate) fn save_drafts(app: &AppState, contents: String) {
    let Some(scope) = app.sensitive_scope.clone() else {
        return;
    };
    tokio::task::spawn_blocking(move || {
        let _ = prefs::save_drafts(&scope, &contents);
    });
}
