use std::collections::BTreeSet;
use std::sync::Arc;

use anyhow::{Result, bail};
use axum::body::HttpBody;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};

pub(crate) const ALLOWED_ORIGINS_ENV: &str = "ELLMGATE_ALLOWED_ORIGINS";

const WEBVIEW_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
];

const SEC_FETCH_SITE: &str = "sec-fetch-site";

#[derive(Clone, Debug, Default)]
pub(crate) struct AllowedOrigins {
    origins: BTreeSet<String>,
}

impl AllowedOrigins {
    pub(crate) fn for_engine(port: Option<u16>, configured: Option<&str>) -> Result<Self> {
        let own = port
            .map(|port| {
                vec![
                    format!("http://127.0.0.1:{port}"),
                    format!("http://localhost:{port}"),
                ]
            })
            .unwrap_or_default();
        let fixed = own
            .iter()
            .map(String::as_str)
            .chain(WEBVIEW_ORIGINS.iter().copied())
            .map(canonical_origin)
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| anyhow::anyhow!("the engine's own origins could not be parsed"))?;
        let extra = parse_configured(configured.unwrap_or_default())?;
        Ok(Self {
            origins: fixed.into_iter().chain(extra).collect(),
        })
    }

    pub(crate) fn from_environment(port: Option<u16>) -> Result<Self> {
        let configured = std::env::var(ALLOWED_ORIGINS_ENV).ok();
        Self::for_engine(port, configured.as_deref())
    }

    pub(crate) fn allows(&self, origin: &str) -> bool {
        canonical_origin(origin).is_some_and(|canonical| self.origins.contains(&canonical))
    }

    pub(crate) fn shared(self) -> Arc<Self> {
        Arc::new(self)
    }
}

fn parse_configured(raw: &str) -> Result<Vec<String>> {
    raw.split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(|entry| match canonical_origin(entry) {
            Some(origin) => Ok(origin),
            None => bail!(
                "{ALLOWED_ORIGINS_ENV} contains an invalid origin: use exact scheme://host[:port] values separated by commas"
            ),
        })
        .collect()
}

fn valid_scheme(scheme: &str) -> bool {
    let mut bytes = scheme.bytes();
    bytes
        .next()
        .is_some_and(|first| first.is_ascii_alphabetic())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'.'))
}

fn valid_host(host: &str) -> bool {
    !host.is_empty()
        && host.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'[' | b']' | b':')
        })
}

pub(crate) fn canonical_origin(value: &str) -> Option<String> {
    let value = value.trim();
    if value.contains('*') || value.chars().any(char::is_whitespace) {
        return None;
    }
    let (scheme, rest) = value.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if !valid_scheme(&scheme) || rest.is_empty() || rest.contains(['/', '?', '#', '@', '\\']) {
        return None;
    }
    let parsed = url::Url::parse(&format!("{scheme}://{rest}")).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if !valid_host(&host) {
        return None;
    }
    Some(match parsed.port() {
        Some(port) => format!("{scheme}://{host}:{port}"),
        None => format!("{scheme}://{host}"),
    })
}

pub(crate) fn has_origin(headers: &HeaderMap) -> bool {
    headers.contains_key(header::ORIGIN)
}

pub(crate) fn is_json_content_type(headers: &HeaderMap) -> bool {
    headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|value| value.trim().eq_ignore_ascii_case("application/json"))
}

pub(crate) fn carries_body(headers: &HeaderMap) -> bool {
    if headers.contains_key(header::TRANSFER_ENCODING) {
        return true;
    }
    headers
        .get(header::CONTENT_LENGTH)
        .map(|value| {
            value
                .to_str()
                .ok()
                .and_then(|text| text.trim().parse::<u64>().ok())
                .is_none_or(|length| length > 0)
        })
        .unwrap_or(false)
}

#[derive(Debug, Eq, PartialEq)]
pub(crate) enum Refusal {
    Origin,
    FetchSite,
    MediaType,
}

fn allowed_origin(headers: &HeaderMap, allowed: &AllowedOrigins) -> Option<bool> {
    headers
        .get(header::ORIGIN)
        .map(|value| value.to_str().is_ok_and(|origin| allowed.allows(origin)))
}

fn fetch_site_refused(headers: &HeaderMap, origin_allowed: Option<bool>) -> bool {
    let Some(site) = headers.get(SEC_FETCH_SITE) else {
        return false;
    };
    let site = site
        .to_str()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    match site.as_str() {
        "none" | "same-origin" => false,
        _ => origin_allowed != Some(true),
    }
}

#[cfg(test)]
pub(crate) fn check(headers: &HeaderMap, allowed: &AllowedOrigins) -> Option<Refusal> {
    check_request(headers, false, allowed)
}

fn check_request(
    headers: &HeaderMap,
    body_present: bool,
    allowed: &AllowedOrigins,
) -> Option<Refusal> {
    let origin_allowed = allowed_origin(headers, allowed);
    if origin_allowed == Some(false) {
        return Some(Refusal::Origin);
    }
    if fetch_site_refused(headers, origin_allowed) {
        return Some(Refusal::FetchSite);
    }
    if (body_present || carries_body(headers)) && !is_json_content_type(headers) {
        return Some(Refusal::MediaType);
    }
    None
}

fn refusal_response(refusal: &Refusal) -> Response {
    let (status, code, message) = match refusal {
        Refusal::Origin => (
            StatusCode::FORBIDDEN,
            "origin_forbidden",
            "Requests from this origin are not accepted.",
        ),
        Refusal::FetchSite => (
            StatusCode::FORBIDDEN,
            "origin_forbidden",
            "Cross-site requests are not accepted.",
        ),
        Refusal::MediaType => (
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "Send a JSON body with Content-Type application/json.",
        ),
    };
    crate::api_errors::ApiError::coded(code, status, message).into_response()
}

pub(crate) async fn guard(
    State(allowed): State<Arc<AllowedOrigins>>,
    request: Request,
    next: Next,
) -> Response {
    let body_present = !HttpBody::is_end_stream(request.body());
    match check_request(request.headers(), body_present, &allowed) {
        Some(refusal) => {
            tracing::debug!(
                event = "origin_guard",
                outcome = "refused",
                reason = ?refusal,
                path = request.uri().path(),
                "a browser request was refused"
            );
            refusal_response(&refusal)
        }
        None => next.run(request).await,
    }
}

#[cfg(test)]
#[path = "origin_guard_tests.rs"]
mod tests;
