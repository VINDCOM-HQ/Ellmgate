use std::future::Future;
use std::sync::Mutex;
use std::time::Duration;

use ellmgate_engine_api::enrollment::{
    EnrollmentCompletionRequest, EnrollmentLinkStart, EnrollmentPrepared, EnrollmentStartRequest,
    EnrollmentTokenStart,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

pub use crate::enrollment_reply::EngineReply;
use crate::enrollment_reply::Expected;
use crate::ipc_error::{IpcError, IpcErrorCode};
use crate::remote_url::read_capped;

const ENROLLMENT_PATH: &str = "/api/v1/device-enrollment";
const AUTHORIZATIONS_PATH: &str = "/api/v1/device-enrollment/authorizations";
const CREDENTIAL_PATH: &str = "/api/v1/device-enrollment/credential";
const MAX_REPLY_BYTES: usize = 64 * 1024;
const MAX_LINK_LEN: usize = 4096;
const MAX_CONSOLE_URL_LEN: usize = 2048;
const MAX_TOKEN_LEN: usize = 256;
const MAX_HOST_LEN: usize = 260;
const HEX_ID_LEN: usize = 32;
const MAX_PENDING_ID_LEN: usize = 128;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
const ENGINE_USER: &str = "ellmgate";
const CONFIRM_TITLE: &str = "Confirm the deployment fingerprint";
const CONFIRM_ACCEPT: &str = "Fingerprints match, enrol";
const CONFIRM_REJECT: &str = "They do not match, cancel";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, specta::Type, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum UnenrollScope {
    User,
    Machine,
}

impl UnenrollScope {
    fn as_str(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Machine => "machine",
        }
    }
}

#[derive(Deserialize, specta::Type)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum EnrollmentRequest {
    Status,
    PrepareLink { link: String },
    PrepareToken { console_url: String, token: String },
    Confirm { pending_id: String },
    Cancel { pending_id: String },
    Unenroll { scope: UnenrollScope },
}

impl std::fmt::Debug for EnrollmentRequest {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Status => f.write_str("Status"),
            Self::PrepareLink { .. } => f.write_str("PrepareLink { link: <redacted> }"),
            Self::PrepareToken { console_url, .. } => f
                .debug_struct("PrepareToken")
                .field("consoleUrl", console_url)
                .field("token", &"<redacted>")
                .finish(),
            Self::Confirm { pending_id } => f
                .debug_struct("Confirm")
                .field("pendingId", pending_id)
                .finish(),
            Self::Cancel { pending_id } => f
                .debug_struct("Cancel")
                .field("pendingId", pending_id)
                .finish(),
            Self::Unenroll { scope } => f.debug_struct("Unenroll").field("scope", scope).finish(),
        }
    }
}

fn expected_of(request: &EnrollmentRequest) -> Expected {
    match request {
        EnrollmentRequest::Status => Expected::Status,
        EnrollmentRequest::PrepareLink { .. } | EnrollmentRequest::PrepareToken { .. } => {
            Expected::Prepared
        }
        EnrollmentRequest::Confirm { .. } => Expected::Confirmed,
        EnrollmentRequest::Cancel { .. } => Expected::Cancelled,
        EnrollmentRequest::Unenroll { .. } => Expected::Unenrolled,
    }
}

#[derive(Debug, PartialEq)]
pub(crate) enum Verb {
    Get,
    Post,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub(crate) enum PlannedBody {
    Start(EnrollmentStartRequest),
    Completion(EnrollmentCompletionRequest),
}

#[derive(Debug, PartialEq)]
pub(crate) struct Planned {
    pub(crate) verb: Verb,
    pub(crate) path: String,
    pub(crate) body: Option<PlannedBody>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PendingConfirmation {
    pub(crate) pending_id: String,
    pub(crate) console_host: String,
    pub(crate) fingerprint: String,
}

impl PendingConfirmation {
    pub(crate) fn grouped_fingerprint(&self) -> String {
        self.fingerprint
            .as_bytes()
            .chunks(4)
            .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
            .collect::<Vec<_>>()
            .join(" ")
    }

    pub(crate) fn prompt(&self) -> String {
        format!(
            "Admin console: {}\n\nDeployment fingerprint:\n{}\n\nCompare this fingerprint with the one your administrator gave you (Admin Console, Device enrolment, This deployment). Nothing is saved until you confirm.",
            self.console_host,
            self.grouped_fingerprint()
        )
    }
}

#[derive(Default)]
pub(crate) struct PendingSlot(Mutex<Option<PendingConfirmation>>);

impl PendingSlot {
    fn put(&self, pending: Option<PendingConfirmation>) {
        if let Ok(mut slot) = self.0.lock() {
            *slot = pending;
        }
    }

    fn take_matching(&self, pending_id: &str) -> Option<PendingConfirmation> {
        let mut slot = self.0.lock().ok()?;
        if slot.as_ref()?.pending_id != pending_id {
            return None;
        }
        slot.take()
    }

    fn matching(&self, pending_id: &str) -> Option<PendingConfirmation> {
        self.0
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .filter(|pending| pending.pending_id == pending_id)
    }

    #[cfg(test)]
    pub(crate) fn current(&self) -> Option<PendingConfirmation> {
        self.0.lock().ok().and_then(|slot| slot.clone())
    }
}

pub(crate) struct Endpoint {
    base: reqwest::Url,
    password: String,
}

fn bounded(value: &str, max: usize) -> Result<&str, IpcError> {
    if value.is_empty() || value.len() > max || value.chars().any(char::is_control) {
        return Err(IpcError::new(IpcErrorCode::InvalidRequest));
    }
    Ok(value)
}

fn is_hex_id(value: &str) -> bool {
    value.len() == HEX_ID_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_pending_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_PENDING_ID_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn checked_pending_id(value: &str) -> Result<&str, IpcError> {
    if is_pending_id(value) {
        Ok(value)
    } else {
        Err(IpcError::new(IpcErrorCode::InvalidRequest))
    }
}

fn is_console_host(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_HOST_LEN
        && value.bytes().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || b".-:[]".contains(&byte)
        })
}

fn start(body: EnrollmentStartRequest) -> Planned {
    Planned {
        verb: Verb::Post,
        path: String::from(AUTHORIZATIONS_PATH),
        body: Some(PlannedBody::Start(body)),
    }
}

pub(crate) fn plan(request: &EnrollmentRequest) -> Result<Planned, IpcError> {
    match request {
        EnrollmentRequest::Status => Ok(Planned {
            verb: Verb::Get,
            path: String::from(ENROLLMENT_PATH),
            body: None,
        }),
        EnrollmentRequest::PrepareLink { link } => {
            Ok(start(EnrollmentStartRequest::Link(EnrollmentLinkStart {
                link: bounded(link, MAX_LINK_LEN)?.to_string(),
            })))
        }
        EnrollmentRequest::PrepareToken { console_url, token } => {
            Ok(start(EnrollmentStartRequest::Token(EnrollmentTokenStart {
                console_url: bounded(console_url, MAX_CONSOLE_URL_LEN)?.to_string(),
                token: bounded(token, MAX_TOKEN_LEN)?.to_string(),
            })))
        }
        EnrollmentRequest::Confirm { .. } => Err(IpcError::new(IpcErrorCode::InvalidRequest)),
        EnrollmentRequest::Cancel { pending_id } => Ok(Planned {
            verb: Verb::Delete,
            path: format!("{AUTHORIZATIONS_PATH}/{}", checked_pending_id(pending_id)?),
            body: None,
        }),
        EnrollmentRequest::Unenroll { scope } => Ok(Planned {
            verb: Verb::Delete,
            path: format!("{CREDENTIAL_PATH}?scope={}", scope.as_str()),
            body: None,
        }),
    }
}

fn confirm_plan(pending: &PendingConfirmation) -> Planned {
    Planned {
        verb: Verb::Post,
        path: format!("{AUTHORIZATIONS_PATH}/{}/completion", pending.pending_id),
        body: Some(PlannedBody::Completion(EnrollmentCompletionRequest {
            deployment_fingerprint: pending.fingerprint.clone(),
        })),
    }
}

pub(crate) fn pending_from_prepared(prepared: &EnrollmentPrepared) -> Option<PendingConfirmation> {
    let console_host = prepared.enrollment.console_host.clone()?;
    let fingerprint = prepared.enrollment.deployment_fingerprint.clone()?;
    (is_pending_id(&prepared.flow_id) && is_hex_id(&fingerprint) && is_console_host(&console_host))
        .then(|| PendingConfirmation {
            pending_id: prepared.flow_id.clone(),
            console_host,
            fingerprint,
        })
}

impl Endpoint {
    pub(crate) fn request(
        &self,
        client: &reqwest::Client,
        method: reqwest::Method,
        path: &str,
    ) -> Result<reqwest::RequestBuilder, IpcError> {
        let target = self
            .base
            .join(path)
            .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?;
        Ok(
            crate::engine_handshake::house(client.request(method, target))
                .basic_auth(ENGINE_USER, Some(&self.password))
                .header(reqwest::header::ACCEPT, "application/json"),
        )
    }
}

pub(crate) fn engine_endpoint(url: &str, password: Option<&str>) -> Result<Endpoint, IpcError> {
    let Some(password) = password.filter(|password| !password.is_empty()) else {
        return Err(IpcError::new(IpcErrorCode::EngineNotLocal));
    };
    let base =
        reqwest::Url::parse(url).map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?;
    if base.scheme() != "http" || !crate::remote_url::is_loopback(&base) {
        return Err(IpcError::new(IpcErrorCode::EngineNotLocal));
    }
    Ok(Endpoint {
        base,
        password: password.to_string(),
    })
}

pub(crate) fn engine_client() -> Result<reqwest::Client, IpcError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(REQUEST_TIMEOUT)
        .no_proxy()
        .build()
        .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))
}

async fn send(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    planned: Planned,
    expected: Expected,
) -> Result<EngineReply, IpcError> {
    let target = endpoint
        .base
        .join(&planned.path)
        .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?;
    let builder = match planned.verb {
        Verb::Get => client.get(target),
        Verb::Post => client.post(target),
        Verb::Delete => client.delete(target),
    };
    let builder = builder.basic_auth(ENGINE_USER, Some(&endpoint.password));
    let builder = match planned.body {
        Some(body) => builder.json(&body),
        None => builder,
    };
    let response = crate::engine_handshake::house(builder)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?;
    let status = response.status().as_u16();
    let body = read_capped(response, MAX_REPLY_BYTES)
        .await
        .map_err(|error| {
            if error == "reply_too_large" {
                IpcError::new(IpcErrorCode::ReplyTooLarge)
            } else {
                IpcError::new(IpcErrorCode::EngineUnavailable)
            }
        })?;
    Ok(EngineReply::from_engine(expected, status, &body))
}

async fn confirm<F, Fut>(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    slot: &PendingSlot,
    pending_id: &str,
    approve: F,
) -> Result<EngineReply, IpcError>
where
    F: FnOnce(PendingConfirmation) -> Fut,
    Fut: Future<Output = bool>,
{
    checked_pending_id(pending_id)?;
    let Some(pending) = slot.take_matching(pending_id) else {
        return Ok(EngineReply::no_pending());
    };
    if !approve(pending.clone()).await {
        let cancel = plan(&EnrollmentRequest::Cancel {
            pending_id: pending.pending_id.clone(),
        })?;
        let _ = send(client, endpoint, cancel, Expected::Cancelled).await;
        return Ok(EngineReply::Declined);
    }
    send(
        client,
        endpoint,
        confirm_plan(&pending),
        Expected::Confirmed,
    )
    .await
}

pub(crate) async fn handle<F, Fut>(
    client: &reqwest::Client,
    endpoint: &Endpoint,
    slot: &PendingSlot,
    request: &EnrollmentRequest,
    approve: F,
) -> Result<EngineReply, IpcError>
where
    F: FnOnce(PendingConfirmation) -> Fut,
    Fut: Future<Output = bool>,
{
    let expected = expected_of(request);
    match request {
        EnrollmentRequest::Confirm { pending_id } => {
            confirm(client, endpoint, slot, pending_id, approve).await
        }
        EnrollmentRequest::Cancel { pending_id } => {
            let planned = plan(request)?;
            if slot.matching(pending_id).is_some() {
                slot.put(None);
            }
            send(client, endpoint, planned, expected).await
        }
        EnrollmentRequest::PrepareLink { .. } | EnrollmentRequest::PrepareToken { .. } => {
            let reply = send(client, endpoint, plan(request)?, expected).await?;
            slot.put(match &reply {
                EngineReply::Prepared { prepared } => pending_from_prepared(prepared),
                _ => None,
            });
            Ok(reply)
        }
        EnrollmentRequest::Status | EnrollmentRequest::Unenroll { .. } => {
            send(client, endpoint, plan(request)?, expected).await
        }
    }
}

pub(crate) async fn ready_endpoint(app: &AppHandle) -> Result<Endpoint, IpcError> {
    let status = app
        .try_state::<crate::startup::EngineSession>()
        .ok_or_else(|| IpcError::new(IpcErrorCode::EngineUnavailable))?
        .ready_signal();
    let ready = tokio::time::timeout(
        crate::engine_start::ready_timeout(cfg!(debug_assertions)),
        status,
    )
    .await
    .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?
    .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?
    .map_err(|reason| crate::engine_start::unavailable(&reason))?;
    engine_endpoint(&ready.url, ready.password.as_deref())
}

async fn native_approval(app: AppHandle, pending: PendingConfirmation) -> bool {
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = app.dialog().message(pending.prompt());
        let dialog = match app.get_webview_window(crate::app_windows::MAIN_LABEL) {
            Some(window) => dialog.parent(&window),
            None => dialog,
        };
        dialog
            .title(CONFIRM_TITLE)
            .kind(MessageDialogKind::Warning)
            .buttons(MessageDialogButtons::OkCancelCustom(
                CONFIRM_ACCEPT.to_string(),
                CONFIRM_REJECT.to_string(),
            ))
            .blocking_show()
    })
    .await
    .unwrap_or(false)
}

#[tauri::command]
#[specta::specta]
pub async fn engine_enrollment(
    app: AppHandle,
    request: EnrollmentRequest,
) -> Result<EngineReply, IpcError> {
    let endpoint = ready_endpoint(&app).await?;
    let client = engine_client()?;
    let slot = app
        .try_state::<PendingSlot>()
        .ok_or_else(|| IpcError::new(IpcErrorCode::EngineUnavailable))?;
    let dialog_app = app.clone();
    handle(&client, &endpoint, &slot, &request, move |pending| {
        native_approval(dialog_app, pending)
    })
    .await
}

#[cfg(test)]
#[path = "enrollment_tests.rs"]
mod tests;
