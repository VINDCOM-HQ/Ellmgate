use axum::Extension;
use axum::body::Bytes;
use axum::extract::rejection::{BytesRejection, QueryRejection};
use axum::extract::{Path, Query};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::enrollment::{
    EnrollmentConfirmed, EnrollmentPrepared, EnrollmentState, EnrollmentStatus,
    EnrollmentUnenrolled,
};
use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use super::client::http_client;
use super::console::{AdminConsole, managed_dir, resolve_admin_console};
use super::elevation::engine_is_elevated;
use super::local_state::DeviceKey;
use super::machine::{MachineError, SystemEnv, machine_enrollment, unenroll_machine};
use super::managed::run_blocking;
use super::policy::{PolicyInput, load_machine_policy};
use super::record::load_machine_record;
use super::replace::{
    Replaced, clear_previous, log_replaced, notify_replaced, previous_user_enrolment,
};
use super::reroot::EngineEffects;
use super::service::{
    PENDING, Pending, Refusal, ServiceError, Target, UserStatusInputs, commit, committed_status,
    discard, forget_user, notify_forgotten, prepare, recheck, take_cancelled, take_confirmed,
    target_console, user_status,
};
use crate::runtime_auth::TrustedLocalTransport;

#[cfg(test)]
pub(crate) const MAX_BODY_BYTES: usize = 8 * 1024;

#[derive(Deserialize)]
#[serde(transparent)]
struct Secret(String);

impl Secret {
    fn into_inner(mut self) -> String {
        std::mem::take(&mut self.0)
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StartRequest {
    link: Option<Secret>,
    #[serde(rename = "consoleUrl")]
    console_url: Option<String>,
    token: Option<Secret>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CompletionRequest {
    #[serde(rename = "deploymentFingerprint")]
    deployment_fingerprint: String,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Scope {
    #[default]
    User,
    Machine,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DeleteQuery {
    #[serde(default)]
    scope: Scope,
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn coded_response(status: u16, code: &str, message: &'static str) -> Response {
    let status = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    crate::api_errors::ApiError::coded(code, status, message).into_response()
}

fn ok<T: Serialize>(value: T) -> Response {
    no_store(crate::api_v1::body::data_body(value).into_response())
}

fn started(prepared: EnrollmentPrepared) -> Response {
    let flow = prepared.flow_id.clone();
    no_store(crate::api_v1::body::created(
        &["device-enrollment", "authorizations", flow.as_str()],
        prepared,
    ))
}

fn refuse(error: ServiceError) -> Response {
    let status = StatusCode::from_u16(error.status()).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    let refusal = crate::api_errors::ApiError::coded(error.code(), status, error.message());
    match error.retry_after() {
        Some(seconds) => refusal.with_retry_after(seconds),
        None => refusal,
    }
    .into_response()
}

fn refusal(
    transport: TrustedLocalTransport,
    headers: &HeaderMap,
    json_body: bool,
) -> Option<Response> {
    if !transport.0 {
        return Some(coded_response(
            403,
            "local_transport_required",
            "Enrolment changes require an authenticated local connection.",
        ));
    }
    if crate::origin_guard::has_origin(headers) {
        return Some(coded_response(
            403,
            "origin_forbidden",
            "Browser requests are not accepted.",
        ));
    }
    if json_body && !crate::origin_guard::is_json_content_type(headers) {
        return Some(coded_response(
            415,
            "unsupported_media_type",
            "Send a JSON body.",
        ));
    }
    None
}

fn configured_console() -> Result<Option<AdminConsole>, ServiceError> {
    resolve_admin_console().map_err(|_| ServiceError::ConsoleMisconfigured)
}

async fn blocking<T: Send + 'static>(
    operation: impl FnOnce() -> Result<T, ServiceError> + Send + 'static,
) -> Result<T, ServiceError> {
    run_blocking(operation)
        .await
        .unwrap_or(Err(ServiceError::Internal))
}

fn trust_store() -> Result<SecureStore, ServiceError> {
    crate::config_trust::trust_store().map_err(|_| ServiceError::Storage)
}

fn now_seconds() -> u64 {
    crate::clock::now_ms() / 1000
}

fn status_now(
    store: &SecureStore,
    console: Option<&AdminConsole>,
) -> Result<EnrollmentStatus, ServiceError> {
    let policy = console.map_or(PolicyInput::Absent, load_machine_policy);
    let machine_record =
        console.and_then(|console| load_machine_record(console, now_seconds()).verified());
    let enrolled_console = super::enrolled_console::user_enrolled_console();
    let status = user_status(
        store,
        UserStatusInputs {
            console,
            policy: &policy,
            machine_record,
            now_seconds: now_seconds(),
            enrolled_console: enrolled_console.as_deref(),
        },
    )?;
    let user_key = console
        .filter(|_| status.state == EnrollmentState::Enrolled)
        .and_then(|console| super::user_key::status(store, console));
    Ok(match user_key {
        Some(user_key) => EnrollmentStatus {
            user_key: Some(user_key),
            ..status
        },
        None => status,
    })
}

async fn configured_status() -> Result<EnrollmentStatus, ServiceError> {
    let store = trust_store()?;
    blocking(move || {
        let console = configured_console()?;
        status_now(&store, console.as_ref())
    })
    .await
}

fn withdraw(http: Option<reqwest::Client>, pending: Option<Pending>) {
    if let (Some(http), Some(pending)) = (http, pending) {
        tokio::spawn(async move { discard(&http, pending).await });
    }
}

fn withdraw_expired() {
    if let Some(expired) = PENDING.take_expired() {
        withdraw(http_client(), Some(expired));
    }
}

fn refused(refusal: Refusal) -> ServiceError {
    withdraw(http_client(), refusal.withdraw.map(|pending| *pending));
    refusal.error
}

pub(crate) async fn get_status(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
) -> Response {
    if let Some(response) = refusal(transport, &headers, false) {
        return response;
    }
    withdraw_expired();
    match configured_status().await {
        Ok(status) => ok(status),
        Err(error) => refuse(error),
    }
}

fn target_of(
    link: Option<Secret>,
    console_url: Option<String>,
    token: Option<Secret>,
) -> Result<Target, ServiceError> {
    match (link, console_url, token) {
        (Some(link), None, None) => Ok(Target::Link(link.into_inner())),
        (None, Some(console_url), Some(token)) => Ok(Target::Token {
            console_url,
            token: token.into_inner(),
        }),
        _ => Err(ServiceError::InvalidRequest),
    }
}

async fn run_prepare(target: Target) -> Result<EnrollmentPrepared, ServiceError> {
    let console = target_console(&target)?;
    let (configured, policy) = blocking(move || {
        let configured = configured_console()?;
        Ok((configured, load_machine_policy(&console)))
    })
    .await?;
    let http = http_client().ok_or(ServiceError::Internal)?;
    withdraw_expired();
    let prepared = prepare(
        &http,
        &PENDING,
        configured.as_ref(),
        move |_| policy,
        target,
    )
    .await?;
    withdraw(Some(http), prepared.replaced);
    Ok(prepared.reply)
}

fn commit_replacing(
    store: &SecureStore,
    pending: &Pending,
    remember: bool,
) -> Result<(bool, Option<Replaced>), ServiceError> {
    let pointer = super::enrolled_console::user_enrolled_console();
    let previous = previous_user_enrolment(store, pending.console(), pointer.as_deref());
    commit(store, pending, remember)?;
    let replaced = previous.and_then(|previous| {
        clear_previous(
            store,
            previous,
            pending.console(),
            pending.enrollment_id(),
            &EngineEffects,
        )
    });
    Ok((remember, replaced))
}

fn tell_replaced_console(replaced: Replaced) {
    let Some(http) = http_client() else {
        log_replaced("user", &replaced, false);
        return;
    };
    tokio::spawn(async move {
        let notified = notify_replaced(&http, &replaced).await;
        log_replaced("user", &replaced, notified);
    });
}

async fn run_confirm(
    pending_id: &str,
    fingerprint: &str,
) -> Result<EnrollmentConfirmed, ServiceError> {
    let pending = take_confirmed(&PENDING, pending_id, fingerprint).map_err(refused)?;
    let console = pending.console().clone();
    let store = trust_store()?;
    let committed = run_blocking(move || {
        let outcome = configured_console().and_then(|configured| {
            recheck(
                &pending,
                configured.as_ref(),
                &load_machine_policy(pending.console()),
            )?;
            let remember = configured.is_none();
            commit_replacing(&store, &pending, remember)
        });
        (outcome, pending)
    })
    .await;
    let (remember, replaced, pending) = match committed {
        Some((Ok((remember, replaced)), pending)) => (remember, replaced, pending),
        Some((Err(error), pending)) => {
            withdraw(http_client(), Some(pending));
            return Err(error);
        }
        None => return Err(ServiceError::Internal),
    };
    if let Err(error) = crate::config_trust::resolve_anchor(&console, managed_dir()).await {
        tracing::warn!(
            event = "enrollment",
            outcome = "resolution_deferred",
            reason = %error,
            "trust will be re-resolved from the new enrolment on the next request"
        );
    }
    if let Some(replaced) = replaced {
        tell_replaced_console(replaced);
    }
    let committed = committed_status(&pending, now_seconds());
    let read = match trust_store() {
        Ok(store) => blocking(move || status_now(&store, Some(&console))).await,
        Err(error) => Err(error),
    };
    let status = match (read, committed) {
        (Ok(status), _) | (Err(_), Some(status)) => status,
        (Err(error), None) => return Err(error),
    };
    Ok(EnrollmentConfirmed {
        enrollment: status,
        restart_required: remember,
    })
}

async fn run_cancel(flow_id: &str) -> Result<(), ServiceError> {
    let pending = take_cancelled(&PENDING, flow_id).map_err(refused)?;
    let http = http_client().ok_or(ServiceError::Internal)?;
    discard(&http, pending).await;
    Ok(())
}

fn unenrolled() -> EnrollmentStatus {
    EnrollmentStatus {
        state: EnrollmentState::Unenrolled,
        console_host: None,
        console_url: None,
        deployment_fingerprint: None,
        enrollment_id: None,
        enrolled_at: None,
        source: None,
        kid: None,
        recovery_kid: None,
        user_key: None,
    }
}

fn too_large() -> Response {
    coded_response(413, "payload_too_large", "The request body is too large.")
}

fn parsed_body<T: serde::de::DeserializeOwned>(body: Bytes) -> Result<T, ServiceError> {
    let parsed = serde_json::from_slice::<T>(&body);
    if let Ok(mut buffer) = body.try_into_mut() {
        buffer.as_mut().zeroize();
    }
    parsed.map_err(|_| ServiceError::InvalidRequest)
}

async fn start_from(request: StartRequest) -> Result<EnrollmentPrepared, ServiceError> {
    let target = target_of(request.link, request.console_url, request.token)?;
    run_prepare(target).await
}

fn administrator_refusal() -> Option<Response> {
    (!engine_is_elevated()).then(|| refuse(ServiceError::EnrollmentNeedsAdministrator))
}

pub(crate) async fn start(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    if let Some(response) = refusal(transport, &headers, true).or_else(administrator_refusal) {
        return response;
    }
    let Ok(body) = body else {
        return too_large();
    };
    let outcome = match parsed_body::<StartRequest>(body) {
        Ok(request) => start_from(request).await,
        Err(error) => Err(error),
    };
    match outcome {
        Ok(prepared) => started(prepared),
        Err(error) => refuse(error),
    }
}

pub(crate) async fn complete(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
    Path(flow_id): Path<String>,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    if let Some(response) = refusal(transport, &headers, true).or_else(administrator_refusal) {
        return response;
    }
    let Ok(body) = body else {
        return too_large();
    };
    let outcome = match parsed_body::<CompletionRequest>(body) {
        Ok(request) => run_confirm(&flow_id, &request.deployment_fingerprint).await,
        Err(error) => Err(error),
    };
    match outcome {
        Ok(confirmed) => ok(confirmed),
        Err(error) => refuse(error),
    }
}

pub(crate) async fn cancel(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
    Path(flow_id): Path<String>,
) -> Response {
    if let Some(response) = refusal(transport, &headers, false) {
        return response;
    }
    match run_cancel(&flow_id).await {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(error) => refuse(error),
    }
}

async fn forget_user_scope_now(
    configured: Option<&AdminConsole>,
) -> Result<Option<(AdminConsole, Option<DeviceKey>)>, ServiceError> {
    if let Some(console) = configured {
        super::user_key_session::relinquish_user_key_in_flight(console, false).await;
    }
    let store = trust_store()?;
    blocking(move || {
        let Some(console) = configured_console()? else {
            return Ok(None);
        };
        let device = forget_user(&store, &console, &EngineEffects)?;
        Ok(Some((console, device)))
    })
    .await
}

async fn unenroll_user_scope() -> Result<EnrollmentUnenrolled, ServiceError> {
    if !engine_is_elevated() {
        return Err(ServiceError::UnenrollForbidden);
    }
    let configured = blocking(configured_console).await?;
    let forgotten = match configured.as_ref() {
        Some(console) => {
            super::user_key_session::under_flight(console, forget_user_scope_now(Some(console)))
                .await?
        }
        None => forget_user_scope_now(None).await?,
    };
    let Some((console, device)) = forgotten else {
        return Ok(EnrollmentUnenrolled {
            enrollment: unenrolled(),
            console_notified: false,
        });
    };
    if let Err(error) = crate::config_trust::resolve_anchor(&console, managed_dir()).await {
        tracing::warn!(
            event = "enrollment",
            outcome = "resolution_deferred",
            reason = %error,
            "trust could not be re-resolved after unenrolment; it is resolved again on the next request"
        );
    }
    let http = http_client().ok_or(ServiceError::Internal)?;
    let notified = notify_forgotten(&http, &console, device).await;
    let status = configured_status().await?;
    Ok(EnrollmentUnenrolled {
        enrollment: status,
        console_notified: notified,
    })
}

async fn unenroll_machine_scope() -> Result<EnrollmentUnenrolled, ServiceError> {
    if !engine_is_elevated() {
        return Err(ServiceError::ElevationRequired);
    }
    let outcome = unenroll_machine(&SystemEnv)
        .await
        .map_err(|error| match error {
            MachineError::NotElevated => ServiceError::ElevationRequired,
            _ => ServiceError::Storage,
        })?;
    let status = blocking(|| Ok(machine_enrollment(&SystemEnv))).await?;
    Ok(EnrollmentUnenrolled {
        enrollment: status,
        console_notified: outcome.console_notified,
    })
}

pub(crate) async fn delete(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
    query: Result<Query<DeleteQuery>, QueryRejection>,
) -> Response {
    if let Some(response) = refusal(transport, &headers, false) {
        return response;
    }
    let Ok(Query(query)) = query else {
        return refuse(ServiceError::InvalidRequest);
    };
    let outcome = match query.scope {
        Scope::User => unenroll_user_scope().await,
        Scope::Machine => unenroll_machine_scope().await,
    };
    match outcome {
        Ok(unenrolled) => ok(unenrolled),
        Err(error) => refuse(error),
    }
}

#[cfg(test)]
#[path = "routes_tests.rs"]
mod tests;
