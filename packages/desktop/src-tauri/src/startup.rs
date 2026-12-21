use std::sync::{Mutex, PoisonError};

use futures::{FutureExt, future::Shared};
use tauri::{AppHandle, Manager, State};
#[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_shell::process::CommandChild;
use tokio::sync::oneshot;

use crate::app_windows;
use crate::engine_endpoint::Readiness;
use crate::engine_output::EngineOutput;
use crate::engine_route::{self, EngineRoute};

#[derive(Clone, serde::Serialize, specta::Type, Debug)]
pub(crate) struct ServerReadyData {
    pub url: String,
    pub password: Option<String>,
}

type EngineOutcome = Result<ServerReadyData, String>;
pub(crate) type ReadySignal = Shared<oneshot::Receiver<EngineOutcome>>;

pub(crate) struct EngineSession {
    child: Mutex<Option<CommandChild>>,
    ready: ReadySignal,
}

impl EngineSession {
    pub(crate) fn new(ready: ReadySignal) -> Self {
        Self {
            child: Mutex::new(None),
            ready,
        }
    }

    pub(crate) fn ready_signal(&self) -> ReadySignal {
        self.ready.clone()
    }

    fn hold(&self, child: CommandChild) {
        *self.child.lock().unwrap_or_else(PoisonError::into_inner) = Some(child);
    }

    fn release(&self) -> Option<CommandChild> {
        self.child
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }
}

pub(crate) fn stop_engine(app: &AppHandle) {
    let child = app
        .try_state::<EngineSession>()
        .and_then(|session| session.release());
    if let Some(child) = child
        && let Err(failure) = child.kill()
    {
        tracing::warn!("[engine] could not stop the engine: {failure}");
    }
}

#[tauri::command]
#[specta::specta]
pub fn shut_down_engine(app: AppHandle) {
    stop_engine(&app);
}

#[tauri::command]
#[specta::specta]
pub async fn await_initialization(
    state: State<'_, EngineSession>,
) -> Result<ServerReadyData, crate::ipc_error::IpcError> {
    state
        .ready_signal()
        .await
        .map_err(|_| crate::engine_start::unavailable(""))?
        .map_err(|reason| crate::engine_start::unavailable(&reason))
}

fn engine_transcript(app: &AppHandle) -> String {
    app.try_state::<EngineOutput>()
        .map(|output| output.transcript())
        .unwrap_or_default()
}

async fn confirm_launch(
    app: AppHandle,
    child: CommandChild,
    readiness: Readiness,
    password: String,
) -> EngineOutcome {
    let deadline = crate::engine_start::spawn_deadline(cfg!(debug_assertions));
    match tokio::time::timeout(deadline, readiness).await {
        Ok(Ok(Ok(url))) => {
            if let Some(session) = app.try_state::<EngineSession>() {
                session.hold(child);
            }
            Ok(ServerReadyData {
                url,
                password: Some(password),
            })
        }
        Ok(Ok(Err(refusal))) => {
            let _ = child.kill();
            Err(refusal)
        }
        _ => {
            let _ = child.kill();
            Err(crate::engine_start::timed_out(
                deadline,
                &engine_transcript(&app),
            ))
        }
    }
}

async fn bring_up_engine(app: AppHandle, report: oneshot::Sender<EngineOutcome>) {
    match engine_route::choose_route(&app).await {
        EngineRoute::Attached(url) => {
            let _ = report.send(Ok(ServerReadyData {
                url,
                password: None,
            }));
        }
        EngineRoute::Unavailable(reason) => {
            let _ = report.send(Err(reason));
        }
        EngineRoute::Launched {
            child,
            readiness,
            password,
        } => {
            tokio::spawn(async move {
                let outcome = confirm_launch(app, child, readiness, password).await;
                let _ = report.send(outcome);
            });
        }
    }
}

#[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
fn register_deep_links(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    if crate::packaged_scheme_handler::installed_package_handles_schemes(app) {
        tracing::debug!("[startup] deep links are registered by the installed package");
        return;
    }
    if let Err(failure) = app.deep_link().register_all() {
        tracing::warn!("[startup] deep links were not registered: {failure}");
    }
}

fn register_startup_state(app: &AppHandle) {
    #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
    register_deep_links(app);

    app.manage(EngineOutput::default());

    #[cfg(windows)]
    app.manage(crate::process_reaper::ProcessReaper::install());
}

fn show_main_window(app: &AppHandle) {
    if let Err(failure) = app_windows::open_main_window(app) {
        tracing::error!("[window] the main window could not be opened: {failure}");
    }
}

pub(crate) async fn initialize(app: AppHandle) {
    register_startup_state(&app);

    let (report, ready) = oneshot::channel();
    app.manage(EngineSession::new(ready.shared()));

    show_main_window(&app);
    bring_up_engine(app, report).await;
}
