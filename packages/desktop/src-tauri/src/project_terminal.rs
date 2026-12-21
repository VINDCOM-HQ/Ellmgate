use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ellmgate_engine_api::terminal::{TERMINAL_CLOSE_POLICY, TerminalServerMessage};
use futures::{SinkExt, StreamExt};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, Webview};
use tokio::sync::{Semaphore, mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

use crate::ipc_error::{IpcError, IpcErrorCode};
use crate::project_terminal_transport::{INPUT_LIMIT, TerminalConnection, TerminalStream};

const TERMINALS_LIMIT: usize = 8;
const INPUT_QUEUE: usize = 32;
const WRITE_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(serde::Serialize, specta::Type)]
#[serde(tag = "type", rename_all = "snake_case")]
pub(crate) enum ProjectTerminalEvent {
    Data { bytes: Vec<u8> },
    Exit { code: i32 },
    Closed,
    Restricted,
}

struct LiveTerminal {
    input: mpsc::Sender<Vec<u8>>,
    connection: Arc<TerminalConnection>,
    _stop: oneshot::Sender<()>,
}

#[derive(Clone)]
pub(crate) struct ProjectTerminals {
    sessions: Arc<Mutex<HashMap<String, LiveTerminal>>>,
    slots: Arc<Semaphore>,
}

impl Default for ProjectTerminals {
    fn default() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            slots: Arc::new(Semaphore::new(TERMINALS_LIMIT)),
        }
    }
}

impl ProjectTerminals {
    fn connection(&self, id: &str) -> Result<Arc<TerminalConnection>, IpcError> {
        self.sessions
            .lock()
            .ok()
            .and_then(|sessions| {
                sessions
                    .get(id)
                    .map(|terminal| Arc::clone(&terminal.connection))
            })
            .ok_or_else(|| IpcErrorCode::TerminalUnavailable.into())
    }

    fn close(&self, id: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(id);
        }
    }
}

pub(crate) fn close_with_main(app: &AppHandle) {
    if let Some(terminals) = app.try_state::<ProjectTerminals>()
        && let Ok(mut sessions) = terminals.sessions.lock()
    {
        sessions.clear();
    }
}

fn require_main(window: &Webview) -> Result<(), IpcError> {
    if window.label() == crate::app_windows::MAIN_LABEL
        && window.window().label() == crate::app_windows::MAIN_LABEL
    {
        return Ok(());
    }
    Err(IpcErrorCode::TerminalUnavailable.into())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn open_project_terminal(
    window: Webview,
    state: State<'_, ProjectTerminals>,
    directory: String,
    output: Channel<ProjectTerminalEvent>,
    command: Option<crate::project_terminal_transport::TerminalCommand>,
) -> Result<String, IpcError> {
    require_main(&window)?;
    let permit = Arc::clone(&state.slots)
        .try_acquire_owned()
        .map_err(|_| IpcErrorCode::TerminalUnavailable)?;
    let app = window.app_handle();
    let ready = crate::enrollment::ready_engine(app).await?;
    let connection = Arc::new(TerminalConnection::new(&ready, &directory)?);
    let starts_command = command.is_some();
    let id = connection.create(command).await?;
    let socket = match connection.connect(app, &ready, &id).await {
        Ok(socket) => socket,
        Err(error) => {
            connection.remove(&id).await;
            return Err(error);
        }
    };

    let (input, frames) = mpsc::channel(INPUT_QUEUE);
    if starts_command && input.try_send(vec![b'\r']).is_err() {
        connection.remove(&id).await;
        return Err(IpcErrorCode::TerminalUnavailable.into());
    }
    let (stop, closed) = oneshot::channel();
    let inserted = state
        .sessions
        .lock()
        .map(|mut sessions| {
            sessions.insert(
                id.clone(),
                LiveTerminal {
                    input,
                    connection: Arc::clone(&connection),
                    _stop: stop,
                },
            );
        })
        .is_ok();
    if !inserted {
        connection.remove(&id).await;
        return Err(IpcErrorCode::TerminalUnavailable.into());
    }
    let owned = state.inner().clone();
    let task_id = id.clone();
    tokio::spawn(async move {
        run(socket, frames, closed, output).await;
        owned.close(&task_id);
        connection.remove(&task_id).await;
        drop(permit);
    });
    Ok(id)
}

#[tauri::command]
#[specta::specta]
pub(crate) fn write_project_terminal(
    window: Webview,
    state: State<'_, ProjectTerminals>,
    id: String,
    input: String,
) -> Result<(), IpcError> {
    require_main(&window)?;
    if input.len() > INPUT_LIMIT {
        return Err(IpcErrorCode::InvalidRequest.into());
    }
    if input.is_empty() {
        return Ok(());
    }
    let sessions = state
        .sessions
        .lock()
        .map_err(|_| IpcErrorCode::TerminalUnavailable)?;
    let terminal = sessions.get(&id).ok_or(IpcErrorCode::TerminalUnavailable)?;
    terminal
        .input
        .try_send(input.into_bytes())
        .map_err(|_| IpcErrorCode::TerminalUnavailable.into())
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn resize_project_terminal(
    window: Webview,
    state: State<'_, ProjectTerminals>,
    id: String,
    rows: u16,
    cols: u16,
) -> Result<(), IpcError> {
    require_main(&window)?;
    if !(1..=500).contains(&rows) || !(1..=500).contains(&cols) {
        return Err(IpcErrorCode::InvalidRequest.into());
    }
    state.connection(&id)?.resize(&id, rows, cols).await
}

#[tauri::command]
#[specta::specta]
pub(crate) fn close_project_terminal(
    window: Webview,
    state: State<'_, ProjectTerminals>,
    id: String,
) -> Result<(), IpcError> {
    require_main(&window)?;
    state.close(&id);
    Ok(())
}

async fn run(
    socket: TerminalStream,
    mut input: mpsc::Receiver<Vec<u8>>,
    mut closed: oneshot::Receiver<()>,
    output: Channel<ProjectTerminalEvent>,
) {
    let (mut writer, mut reader) = socket.split();
    loop {
        let event = tokio::select! {
            _ = &mut closed => break,
            frame = input.recv() => {
                let Some(frame) = frame else { break };
                if !matches!(
                    tokio::time::timeout(WRITE_TIMEOUT, writer.send(Message::Binary(frame.into()))).await,
                    Ok(Ok(()))
                ) {
                    break;
                }
                continue;
            }
            frame = reader.next() => match frame {
                Some(Ok(Message::Binary(bytes))) => ProjectTerminalEvent::Data { bytes: bytes.to_vec() },
                Some(Ok(Message::Text(message))) => match serde_json::from_str(message.as_str()) {
                    Ok(TerminalServerMessage::Exited { exit_code }) => ProjectTerminalEvent::Exit {
                        code: i32::try_from(exit_code).unwrap_or(i32::MAX),
                    },
                    Err(_) => break,
                },
                Some(Ok(Message::Close(Some(frame)))) if u16::from(frame.code) == TERMINAL_CLOSE_POLICY => {
                    let _ = output.send(ProjectTerminalEvent::Restricted);
                    return;
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => continue,
                _ => break,
            },
        };
        let exited = matches!(&event, ProjectTerminalEvent::Exit { .. });
        if output.send(event).is_err() {
            return;
        }
        if exited {
            return;
        }
    }
    let _ = output.send(ProjectTerminalEvent::Closed);
}
