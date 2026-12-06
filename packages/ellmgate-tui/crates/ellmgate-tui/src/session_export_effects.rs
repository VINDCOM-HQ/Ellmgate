use ellmgate_client::Client;
use tokio::sync::mpsc;

use crate::state::{AppEvent, SessionExportEffect, SessionExportEvent};

async fn resolve(client: &Client, effect: SessionExportEffect) -> SessionExportEvent {
    match effect {
        SessionExportEffect::SearchAudience { query } => {
            let result = client.search_export_audience(&query).await;
            SessionExportEvent::Audience { query, result }
        }
        SessionExportEffect::Preview { session_id } => {
            SessionExportEvent::Preview(client.preview_session_export(&session_id, None).await)
        }
        SessionExportEffect::Export {
            session_id,
            request,
        } => SessionExportEvent::Exported(client.export_session(&session_id, &request).await),
        SessionExportEffect::List { scope } => {
            let result = client.list_session_exports(scope).await;
            SessionExportEvent::Listed { scope, result }
        }
        SessionExportEffect::Revoke { export_id } => {
            SessionExportEvent::Revoked(client.revoke_session_export(&export_id).await.map(|_| ()))
        }
    }
}

pub(crate) fn spawn(client: &Client, tx: &mpsc::Sender<AppEvent>, effect: SessionExportEffect) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let event = resolve(&client, effect).await;
        let _ = tx.send(AppEvent::SessionExport(event)).await;
    });
}
