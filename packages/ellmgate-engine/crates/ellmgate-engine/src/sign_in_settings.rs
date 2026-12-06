use axum::Extension;
use axum::http::{HeaderMap, HeaderValue, header};
use axum::response::{IntoResponse, Response};
use ellmgate_engine_api::enrollment::{
    SignInClientIds, SignInEdition, SignInProvider, SignInSettings, SignInTokenExchange,
};
use serde::Deserialize;

use crate::api_errors::{ApiError, ErrorCode};
use crate::config_signature::{NONCE_HEADER, SIGNATURE_HEADER, TrustAnchor, Typ, VerifyInput};
use crate::config_trust::Resolution;
use crate::enrollment::console::{
    AdminConsole, InvalidAdminConsole, managed_dir, resolve_admin_console,
};
use crate::runtime_auth::TrustedLocalTransport;

const CONSOLE_PATH: &str = "/api/v1/device/sign-in-settings";
const SIGNATURE_PRINCIPAL: &str = "sign-in";
const ID_TOKEN_TYPE: &str = "urn:ietf:params:oauth:token-type:id_token";
pub(crate) const MAX_DOCUMENT_BYTES: usize = 16 * 1024;
const MAX_URL_LEN: usize = 2048;
const MAX_VALUE_LEN: usize = 256;
const MAX_SCOPES: usize = 32;
const MAX_RETRY_AFTER_SECONDS: u64 = 3600;
const DEFAULT_RETRY_AFTER_SECONDS: u64 = 30;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum Failure {
    NotEnrolled,
    TrustSetAside,
    EnrolledElsewhere,
    PolicyInvalid,
    TrustUnavailable,
    ConsoleInvalid,
    Unavailable { retry_after: Option<u64> },
    TooLarge,
    Unverified,
    ConsoleMismatch,
}

impl Failure {
    pub(crate) fn error(self) -> ApiError {
        match self {
            Self::NotEnrolled => ApiError::new(ErrorCode::EnrolledDeviceRequired),
            Self::TrustSetAside => ApiError::new(ErrorCode::TrustStoreSetAside),
            Self::EnrolledElsewhere => ApiError::new(ErrorCode::EnrolledConsoleMismatch),
            Self::PolicyInvalid => ApiError::new(ErrorCode::MachinePolicyInvalid),
            Self::TrustUnavailable => ApiError::new(ErrorCode::EnrollmentStateUnavailable),
            Self::ConsoleInvalid => ApiError::new(ErrorCode::ConsoleMisconfigured),
            Self::Unavailable { retry_after } => ApiError::new(ErrorCode::ConsoleUnavailable)
                .with_retry_after(retry_after.unwrap_or(DEFAULT_RETRY_AFTER_SECONDS)),
            Self::TooLarge => ApiError::new(ErrorCode::ConsoleResponseTooLarge),
            Self::Unverified => ApiError::new(ErrorCode::SignInSettingsUnverified),
            Self::ConsoleMismatch => ApiError::new(ErrorCode::ConsoleMismatch),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConsoleClientIds {
    desktop: String,
    tui: String,
    vscode: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConsoleTokenExchange {
    token_endpoint: String,
    subject_token_type: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConsoleDocument {
    console_url: String,
    edition: SignInEdition,
    provider: SignInProvider,
    issuer: String,
    client_ids: ConsoleClientIds,
    scopes: Vec<String>,
    api_audience: String,
    token_exchange: Option<ConsoleTokenExchange>,
}

pub(crate) struct Verification<'a> {
    pub(crate) header: Option<&'a str>,
    pub(crate) raw_body: &'a str,
    pub(crate) anchor: &'a TrustAnchor,
    pub(crate) nonce: &'a str,
    pub(crate) console: &'a AdminConsole,
    pub(crate) now_seconds: u64,
    pub(crate) allow_loopback_http: bool,
}

fn is_loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(host)) => host == "localhost",
        Some(url::Host::Ipv4(address)) => address.is_loopback(),
        Some(url::Host::Ipv6(address)) => address.is_loopback(),
        None => false,
    }
}

fn clean_url(raw: &str, allow_loopback_http: bool) -> Option<url::Url> {
    if raw.is_empty() || raw.len() > MAX_URL_LEN {
        return None;
    }
    let url = url::Url::parse(raw).ok()?;
    let transport = url.scheme() == "https"
        || (allow_loopback_http && url.scheme() == "http" && is_loopback(&url));
    let clean = url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.host().is_some();
    (transport && clean).then_some(url)
}

fn bounded(value: &str) -> bool {
    !value.is_empty() && value.len() <= MAX_VALUE_LEN
}

fn valid_scope(scope: &str) -> bool {
    bounded(scope) && scope.bytes().all(|byte| byte.is_ascii_graphic())
}

fn token_exchange(
    exchange: Option<ConsoleTokenExchange>,
    console: &url::Url,
    allow_loopback_http: bool,
) -> Result<Option<SignInTokenExchange>, Failure> {
    let Some(exchange) = exchange else {
        return Ok(None);
    };
    let endpoint =
        clean_url(&exchange.token_endpoint, allow_loopback_http).ok_or(Failure::Unverified)?;
    if endpoint.origin() != console.origin() || exchange.subject_token_type != ID_TOKEN_TYPE {
        return Err(Failure::Unverified);
    }
    Ok(Some(SignInTokenExchange {
        token_endpoint: exchange.token_endpoint,
        subject_token_type: exchange.subject_token_type,
    }))
}

fn settings_of(
    document: ConsoleDocument,
    console: &AdminConsole,
    allow_loopback_http: bool,
) -> Result<SignInSettings, Failure> {
    let named = AdminConsole::parse(&document.console_url).map_err(|_| Failure::Unverified)?;
    if named.url() != console.url() {
        return Err(Failure::ConsoleMismatch);
    }
    let console_url = clean_url(console.url(), allow_loopback_http).ok_or(Failure::Unverified)?;
    let issuer = clean_url(&document.issuer, allow_loopback_http).ok_or(Failure::Unverified)?;
    if document.provider == SignInProvider::Local && issuer.origin() != console_url.origin() {
        return Err(Failure::Unverified);
    }
    let ids = &document.client_ids;
    let well_formed = [&ids.desktop, &ids.tui, &ids.vscode, &document.api_audience]
        .iter()
        .all(|value| bounded(value))
        && !document.scopes.is_empty()
        && document.scopes.len() <= MAX_SCOPES
        && document.scopes.iter().all(|scope| valid_scope(scope));
    if !well_formed {
        return Err(Failure::Unverified);
    }
    let token_exchange =
        token_exchange(document.token_exchange, &console_url, allow_loopback_http)?;
    Ok(SignInSettings {
        console_url: console.url().to_string(),
        edition: document.edition,
        provider: document.provider,
        issuer: document.issuer,
        client_ids: SignInClientIds {
            desktop: document.client_ids.desktop,
            tui: document.client_ids.tui,
            vscode: document.client_ids.vscode,
        },
        scopes: document.scopes,
        api_audience: document.api_audience,
        token_exchange,
    })
}

pub(crate) fn verify_document(input: &Verification<'_>) -> Result<SignInSettings, Failure> {
    crate::config_signature::verify(&VerifyInput {
        header: input.header,
        raw_body: input.raw_body,
        typ: Typ::SignInSettings,
        anchor: Some(input.anchor),
        first_use_key: None,
        expected_nonce: Some(input.nonce),
        expected_user_id: Some(SIGNATURE_PRINCIPAL),
        expected_deployment: input.anchor.deployment_id.as_deref(),
        now_seconds: input.now_seconds,
    })
    .map_err(|_| Failure::Unverified)?;
    let document: ConsoleDocument =
        serde_json::from_str(input.raw_body).map_err(|_| Failure::Unverified)?;
    settings_of(document, input.console, input.allow_loopback_http)
}

fn retry_after(headers: &reqwest::header::HeaderMap, now_seconds: u64) -> Option<u64> {
    headers
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| crate::enrollment::client::parse_retry_after(value, now_seconds))
        .map(|seconds| seconds.min(MAX_RETRY_AFTER_SECONDS))
}

async fn read_capped(mut response: reqwest::Response) -> Result<String, Failure> {
    if response
        .content_length()
        .is_some_and(|length| length > MAX_DOCUMENT_BYTES as u64)
    {
        return Err(Failure::TooLarge);
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| Failure::Unavailable { retry_after: None })?
    {
        if body.len() + chunk.len() > MAX_DOCUMENT_BYTES {
            return Err(Failure::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|_| Failure::Unverified)
}

pub(crate) async fn fetch(
    http: &reqwest::Client,
    console: &AdminConsole,
    nonce: &str,
    now_seconds: u64,
) -> Result<(Option<String>, String), Failure> {
    let request = http
        .get(format!("{}{CONSOLE_PATH}", console.url()))
        .header(reqwest::header::ACCEPT, "application/json")
        .header(NONCE_HEADER, nonce);
    let response = crate::house_headers::house(request)
        .send()
        .await
        .map_err(|_| Failure::Unavailable { retry_after: None })?;
    match response.status().as_u16() {
        200 => {}
        429 | 503 => {
            return Err(Failure::Unavailable {
                retry_after: retry_after(response.headers(), now_seconds),
            });
        }
        status if status >= 500 => return Err(Failure::Unavailable { retry_after: None }),
        _ => return Err(Failure::ConsoleInvalid),
    }
    let header = response
        .headers()
        .get(SIGNATURE_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    Ok((header, read_capped(response).await?))
}

pub(crate) fn refusal_without_anchor(
    trust_set_aside: bool,
    console: &AdminConsole,
    enrolled_console: Option<&str>,
) -> Failure {
    if crate::enrollment::service::enrolled_with_another_console(console, enrolled_console) {
        Failure::EnrolledElsewhere
    } else if trust_set_aside {
        Failure::TrustSetAside
    } else {
        Failure::NotEnrolled
    }
}

pub(crate) fn resolution_failure(error: &anyhow::Error) -> Failure {
    if crate::config_trust::is_policy_unusable(error) {
        Failure::PolicyInvalid
    } else if crate::config_trust::is_bot_trust_unpinned(error) {
        Failure::NotEnrolled
    } else {
        Failure::TrustUnavailable
    }
}

pub(crate) fn anchor_from(
    resolution: anyhow::Result<Resolution>,
    console: &AdminConsole,
    enrolled_console: Option<&str>,
) -> Result<TrustAnchor, Failure> {
    let resolution = resolution.map_err(|error| resolution_failure(&error))?;
    let trust_set_aside = resolution.trust_set_aside;
    resolution
        .anchor
        .filter(|anchor| !anchor.keys.is_empty())
        .ok_or_else(|| refusal_without_anchor(trust_set_aside, console, enrolled_console))
}

pub(crate) trait TrustSource {
    fn console(&self) -> Result<Option<AdminConsole>, InvalidAdminConsole>;
    fn enrolled_console(&self) -> Option<String>;
    async fn resolve(&self, console: &AdminConsole) -> anyhow::Result<Resolution>;
}

struct EngineTrust;

impl TrustSource for EngineTrust {
    fn console(&self) -> Result<Option<AdminConsole>, InvalidAdminConsole> {
        resolve_admin_console()
    }

    fn enrolled_console(&self) -> Option<String> {
        crate::enrollment::enrolled_console::user_enrolled_console()
    }

    async fn resolve(&self, console: &AdminConsole) -> anyhow::Result<Resolution> {
        crate::config_trust::resolve_anchor(console, managed_dir()).await
    }
}

pub(crate) async fn trusted_console(
    source: &impl TrustSource,
) -> Result<(AdminConsole, TrustAnchor), Failure> {
    let console = source
        .console()
        .map_err(|_| Failure::ConsoleInvalid)?
        .ok_or(Failure::NotEnrolled)?;
    let resolution = source.resolve(&console).await;
    let enrolled_console = source.enrolled_console();
    let anchor = anchor_from(resolution, &console, enrolled_console.as_deref())?;
    Ok((console, anchor))
}

async fn resolve(source: &impl TrustSource) -> Result<SignInSettings, Failure> {
    let (console, anchor) = trusted_console(source).await?;
    let nonce = crate::config_signature::new_nonce().ok_or(Failure::Unverified)?;
    let http = crate::enrollment::client::http_client()
        .ok_or(Failure::Unavailable { retry_after: None })?;
    let now_seconds = crate::clock::now_ms() / 1000;
    let (header, raw_body) = fetch(&http, &console, &nonce, now_seconds).await?;
    verify_document(&Verification {
        header: header.as_deref(),
        raw_body: &raw_body,
        anchor: &anchor,
        nonce: &nonce,
        console: &console,
        now_seconds,
        allow_loopback_http: cfg!(debug_assertions),
    })
}

pub(crate) fn refused(failure: Failure) -> Response {
    tracing::warn!(
        event = "sign_in_settings",
        outcome = "refused",
        code = failure.error().code().as_str(),
        "the admin console sign-in settings could not be served"
    );
    failure.error().into_response()
}

pub(crate) fn refusal(transport: TrustedLocalTransport, headers: &HeaderMap) -> Option<ApiError> {
    if !transport.0 {
        return Some(ApiError::new(ErrorCode::LocalTransportRequired));
    }
    crate::origin_guard::has_origin(headers).then(|| ApiError::new(ErrorCode::OriginForbidden))
}

pub(crate) async fn get(
    Extension(transport): Extension<TrustedLocalTransport>,
    headers: HeaderMap,
) -> Response {
    serve(transport, &headers, &EngineTrust).await
}

pub(crate) async fn serve(
    transport: TrustedLocalTransport,
    headers: &HeaderMap,
    source: &impl TrustSource,
) -> Response {
    if let Some(error) = refusal(transport, headers) {
        return error.into_response();
    }
    match resolve(source).await {
        Ok(settings) => {
            let mut response = crate::api_v1::body::data_body(settings).into_response();
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response
        }
        Err(failure) => refused(failure),
    }
}

#[cfg(test)]
#[path = "sign_in_settings_tests.rs"]
mod tests;
