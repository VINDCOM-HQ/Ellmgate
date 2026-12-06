use ellmgate_client::Client;
use futures_util::StreamExt;
use tokio::sync::mpsc;

use crate::state::AppEvent;

pub(crate) fn run_session_shell(
    client: &Client,
    tx: &mpsc::Sender<AppEvent>,
    session_id: String,
    command: String,
    model: Option<(String, String)>,
    agent: Option<String>,
) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let model_ref = model.as_ref().map(|(p, m)| (p.as_str(), m.as_str()));
        let Some(agent) = agent else {
            let _ = tx
                .send(AppEvent::ShellSendFailed(session_id, command))
                .await;
            return;
        };
        if client
            .session_shell(&session_id, &command, model_ref, &agent)
            .await
            .is_err()
        {
            let _ = tx
                .send(AppEvent::ShellSendFailed(session_id, command))
                .await;
        }
    });
}

pub(crate) fn open_shell(client: &Client, tx: &mpsc::Sender<AppEvent>) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let Ok(pty) = client.create_pty().await else {
            let _ = tx.send(AppEvent::Toast(String::from("shell failed"))).await;
            return;
        };
        let Ok(connection) = client.connect_pty(&pty.id).await else {
            let _ = tx
                .send(AppEvent::Toast(String::from("shell connect failed")))
                .await;
            return;
        };
        let ellmgate_client::PtyConnection { input, mut output } = connection;
        if tx
            .send(AppEvent::ShellOpened(pty.id.clone(), input))
            .await
            .is_err()
        {
            return;
        }
        while let Some(chunk) = output.next().await {
            match chunk {
                ellmgate_client::PtyOutput::Data(data) => {
                    if tx.send(AppEvent::ShellOutput(data)).await.is_err() {
                        return;
                    }
                }
                ellmgate_client::PtyOutput::Exited(_) | ellmgate_client::PtyOutput::Closed => break,
            }
        }
        let _ = tx.send(AppEvent::ShellClosed).await;
    });
}

pub(crate) fn close_shell(client: &Client, tx: &mpsc::Sender<AppEvent>, pty_id: String) {
    let client = client.clone();
    let tx = tx.clone();
    tokio::spawn(async move {
        let _ = client.remove_pty(&pty_id).await;
        let _ = tx.send(AppEvent::ShellClosed).await;
    });
}
