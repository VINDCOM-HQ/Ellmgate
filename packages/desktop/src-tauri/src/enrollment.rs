use std::future::Future;
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Manager};

pub use crate::enrollment_reply::EngineReply;
use crate::ipc_error::{IpcError, IpcErrorCode};
use crate::remote_url::read_capped;

const ENROLLMENT_PATH: &str = "/api/v1/device-enrollment";
const MAX_REPLY_BYTES: usize = 64 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(45);
const ENGINE_USER: &str = "ellmgate";

#[derive(Clone, Copy, Debug, Deserialize, specta::Type, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum EnrollmentRequest {
    Status,
    #[serde(other)]
    #[specta(skip)]
    Unsupported,
}

fn admit(request: EnrollmentRequest) -> Result<(), IpcError> {
    match request {
        EnrollmentRequest::Status => Ok(()),
        EnrollmentRequest::Unsupported => Err(IpcError::new(IpcErrorCode::InvalidRequest)),
    }
}

pub(crate) struct Endpoint {
    base: reqwest::Url,
    password: String,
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
    engine_endpoint_for(
        url,
        password,
        ellmgate_engine_api::launch::allow_development_http_listener(),
    )
}

fn engine_endpoint_for(
    url: &str,
    password: Option<&str>,
    allow_development_http: bool,
) -> Result<Endpoint, IpcError> {
    let Some(password) = password.filter(|password| !password.is_empty()) else {
        return Err(IpcError::new(IpcErrorCode::EngineNotLocal));
    };
    let base =
        reqwest::Url::parse(url).map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?;
    if !crate::remote_url::is_loopback(&base)
        || !base.username().is_empty()
        || base.password().is_some()
        || !(base.scheme() == "https" || (base.scheme() == "http" && allow_development_http))
    {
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

async fn read_status(
    client: &reqwest::Client,
    endpoint: &Endpoint,
) -> Result<EngineReply, IpcError> {
    let response = endpoint
        .request(client, reqwest::Method::GET, ENROLLMENT_PATH)?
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
    Ok(EngineReply::from_engine(status, &body))
}

pub(crate) async fn respond<F, Fut>(
    request: EnrollmentRequest,
    connect: F,
) -> Result<EngineReply, IpcError>
where
    F: FnOnce() -> Fut,
    Fut: Future<Output = Result<Endpoint, IpcError>>,
{
    admit(request)?;
    let endpoint = connect().await?;
    read_status(&engine_client()?, &endpoint).await
}

pub(crate) async fn ready_engine(
    app: &AppHandle,
) -> Result<crate::startup::ServerReadyData, IpcError> {
    let status = app
        .try_state::<crate::startup::EngineSession>()
        .ok_or_else(|| IpcError::new(IpcErrorCode::EngineUnavailable))?
        .ready_signal();
    tokio::time::timeout(
        crate::engine_start::ready_timeout(cfg!(debug_assertions)),
        status,
    )
    .await
    .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?
    .map_err(|_| IpcError::new(IpcErrorCode::EngineUnavailable))?
    .map_err(|reason| crate::engine_start::unavailable(&reason))
}

pub(crate) async fn ready_endpoint(app: &AppHandle) -> Result<Endpoint, IpcError> {
    let ready = ready_engine(app).await?;
    engine_endpoint(&ready.url, ready.password.as_deref())
}

#[tauri::command]
#[specta::specta]
pub async fn engine_enrollment(
    app: AppHandle,
    request: EnrollmentRequest,
) -> Result<EngineReply, IpcError> {
    respond(request, || ready_endpoint(&app)).await
}

#[cfg(test)]
#[path = "enrollment_tests.rs"]
mod tests;
