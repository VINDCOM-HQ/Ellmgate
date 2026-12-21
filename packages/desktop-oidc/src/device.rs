use serde::Deserialize;

use crate::remote::{
    MAX_REMOTE_BYTES, read_capped, remote_client, secure_remote_url, secure_remote_url_for,
};
use crate::{OidcTokens, TOKEN_TIMEOUT, parse_token_reply};

pub const DEVICE_CODE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
pub const DEFAULT_INTERVAL_SECS: u64 = 5;
pub const MAX_INTERVAL_SECS: u64 = 60;
pub const MAX_EXPIRES_IN_SECS: u64 = 30 * 60;
pub const MAX_URI_LENGTH: usize = 2048;
const MAX_USER_CODE_LENGTH: usize = 64;
const MAX_ERROR_CODE_LENGTH: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DeviceAuthorization {
    pub device_code: String,
    pub user_code: String,
    pub verification_uri: String,
    pub verification_uri_complete: Option<String>,
    pub expires_in: u64,
    pub interval: u64,
}

pub enum DevicePoll {
    Granted(OidcTokens),
    Pending,
    SlowDown,
    Expired,
    Denied,
}

#[derive(Deserialize)]
struct AuthorizationDocument {
    device_code: String,
    user_code: String,
    #[serde(alias = "verification_url")]
    verification_uri: String,
    #[serde(default, alias = "verification_url_complete")]
    verification_uri_complete: Option<String>,
    expires_in: u64,
    #[serde(default)]
    interval: Option<u64>,
}

#[derive(Deserialize)]
struct ErrorDocument {
    error: String,
}

fn malformed() -> String {
    String::from("The identity provider's device sign-in reply is not valid")
}

fn valid_user_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= MAX_USER_CODE_LENGTH
        && code
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == ' ')
}

fn verification_address(raw: &str, allow_loopback_http: bool) -> Result<reqwest::Url, String> {
    if raw.len() > MAX_URI_LENGTH {
        return Err(malformed());
    }
    secure_remote_url_for(raw, allow_loopback_http).map_err(|_| malformed())
}

fn complete_address(
    raw: Option<&str>,
    base: &reqwest::Url,
    allow_loopback_http: bool,
) -> Option<String> {
    let address = verification_address(raw?, allow_loopback_http).ok()?;
    (address.origin() == base.origin()).then(|| address.to_string())
}

pub fn parse_device_authorization(
    body: &str,
    allow_loopback_http: bool,
) -> Result<DeviceAuthorization, String> {
    let document: AuthorizationDocument = serde_json::from_str(body).map_err(|_| malformed())?;
    if document.device_code.is_empty()
        || !valid_user_code(&document.user_code)
        || document.expires_in == 0
    {
        return Err(malformed());
    }
    let base = verification_address(&document.verification_uri, allow_loopback_http)?;
    let complete = complete_address(
        document.verification_uri_complete.as_deref(),
        &base,
        allow_loopback_http,
    );
    Ok(DeviceAuthorization {
        device_code: document.device_code,
        user_code: document.user_code,
        verification_uri: base.to_string(),
        verification_uri_complete: complete,
        expires_in: document.expires_in.min(MAX_EXPIRES_IN_SECS),
        interval: document
            .interval
            .unwrap_or(DEFAULT_INTERVAL_SECS)
            .clamp(1, MAX_INTERVAL_SECS),
    })
}

fn safe_error_code(body: &str) -> Option<String> {
    let document: ErrorDocument = serde_json::from_str(body).ok()?;
    let code = document.error;
    let safe = !code.is_empty()
        && code.len() <= MAX_ERROR_CODE_LENGTH
        && code.chars().all(|ch| ch.is_ascii_lowercase() || ch == '_');
    Some(if safe {
        code
    } else {
        String::from("unknown_error")
    })
}

pub fn classify_poll(status: u16, body: &str) -> Result<DevicePoll, String> {
    if (200..300).contains(&status) {
        let granted = parse_token_reply(body).map_err(|_| malformed())?;
        return Ok(DevicePoll::Granted(granted.into_tokens()));
    }
    let Some(code) = safe_error_code(body) else {
        return Err(format!("Device sign-in failed ({status})"));
    };
    match code.as_str() {
        "authorization_pending" => Ok(DevicePoll::Pending),
        "slow_down" => Ok(DevicePoll::SlowDown),
        "expired_token" => Ok(DevicePoll::Expired),
        "access_denied" => Ok(DevicePoll::Denied),
        _ => Err(format!("Device sign-in failed: {code}")),
    }
}

async fn post_form(endpoint: &str, form: &[(&str, &str)]) -> Result<(u16, String), String> {
    let response = remote_client(TOKEN_TIMEOUT)?
        .post(secure_remote_url(endpoint)?)
        .header(reqwest::header::ACCEPT, "application/json")
        .form(form)
        .send()
        .await
        .map_err(|_| String::from("Could not reach the identity provider"))?;
    let status = response.status().as_u16();
    let body = read_capped(response, MAX_REMOTE_BYTES).await?;
    Ok((status, body))
}

pub async fn request_device_authorization(
    endpoint: &str,
    client_id: &str,
    scopes: &[String],
) -> Result<DeviceAuthorization, String> {
    let scope = scopes.join(" ");
    let (status, body) = post_form(
        endpoint,
        &[("client_id", client_id), ("scope", scope.as_str())],
    )
    .await?;
    if !(200..300).contains(&status) {
        let code = safe_error_code(&body).unwrap_or_else(|| status.to_string());
        return Err(format!(
            "The identity provider refused device sign-in for this app: {code}"
        ));
    }
    parse_device_authorization(&body, crate::remote::development_transport())
}

pub async fn poll_device_token(
    token_endpoint: &str,
    client_id: &str,
    device_code: &str,
) -> Result<DevicePoll, String> {
    let form = [
        ("grant_type", DEVICE_CODE_GRANT),
        ("device_code", device_code),
        ("client_id", client_id),
    ];
    let (status, body) = post_form(token_endpoint, &form).await?;
    classify_poll(status, &body)
}

#[cfg(test)]
#[path = "device_tests.rs"]
mod tests;
