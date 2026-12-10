use ellmgate_client::Client;
use tokio::sync::mpsc;

use crate::state::AppEvent;

pub(crate) fn refresh_session(client: &Client, tx: &mpsc::Sender<AppEvent>, session_id: String) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        match client.get_session(&session_id).await {
            Ok(session) => {
                let _ = tx.send(AppEvent::SessionRefreshed(session)).await;
            }
            Err(error) => {
                tracing::debug!(session_id = %session_id, "session refresh failed: {error}");
            }
        }
    });
}

pub(crate) fn acknowledge_policy_hold(
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    session_id: String,
    retry: bool,
) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let event = match client.acknowledge_policy_hold(&session_id).await {
            Ok(()) => AppEvent::PolicyHoldAcknowledged { session_id, retry },
            Err(error) => {
                tracing::warn!(session_id = %session_id, "policy hold acknowledgement failed: {error}");
                AppEvent::PolicyHoldAcknowledgeFailed(session_id)
            }
        };
        let _ = tx.send(event).await;
    });
}

pub(crate) fn load_background_processes(
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    session_id: String,
) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let event = match client.background_processes(&session_id).await {
            Ok(processes) => AppEvent::BackgroundProcesses {
                session_id,
                processes,
            },
            Err(error) => {
                tracing::warn!(session_id = %session_id, "background process list failed: {error}");
                AppEvent::BackgroundProcessesFailed(session_id)
            }
        };
        let _ = tx.send(event).await;
    });
}

pub(crate) fn stop_background_process(
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    session_id: String,
    process_id: String,
) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let event = match client
            .stop_background_process(&session_id, &process_id)
            .await
        {
            Ok(()) => AppEvent::BackgroundProcessStopped { session_id },
            Err(error) => {
                tracing::warn!(session_id = %session_id, "background process stop failed: {error}");
                AppEvent::BackgroundProcessStopFailed {
                    session_id,
                    gone: ellmgate_client::is_gone(&error),
                }
            }
        };
        let _ = tx.send(event).await;
    });
}
