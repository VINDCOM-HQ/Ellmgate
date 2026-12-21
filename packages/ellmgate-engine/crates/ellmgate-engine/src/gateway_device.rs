use std::sync::atomic::{AtomicU64, Ordering};

use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use reqwest::{Method, RequestBuilder, Url};

use crate::enrollment::managed_user_key::{
    ENROLLED_DEVICE_REQUIRED, ENROLLED_DEVICE_REQUIRED_MESSAGE,
};

const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";
const DEVICE_ASSERTION_INVALID: &str = "device_assertion_invalid";
const DEVICE_REVOKED: &str = "device_revoked";
const DEVICE_CHECK_UNAVAILABLE: &str = "device_check_unavailable";
const HEARTBEAT_WAKE_INTERVAL_SECONDS: u64 = 30;
pub(crate) const INVALID_GATEWAY_URL: &str = "The gateway URL must be a valid HTTPS address. Ask your administrator to check the gateway settings.";

static LAST_HEARTBEAT_WAKE: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum DeviceRefusal {
    AssertionInvalid,
    Revoked,
    EnrolledDeviceRequired,
    CheckUnavailable,
}

impl DeviceRefusal {
    fn from_code(status: u16, code: &str) -> Option<Self> {
        match (status, code) {
            (401, DEVICE_ASSERTION_INVALID) => Some(Self::AssertionInvalid),
            (403, DEVICE_REVOKED) => Some(Self::Revoked),
            (403, ENROLLED_DEVICE_REQUIRED) => Some(Self::EnrolledDeviceRequired),
            (503, DEVICE_CHECK_UNAVAILABLE) => Some(Self::CheckUnavailable),
            _ => None,
        }
    }

    pub(crate) fn message(self) -> &'static str {
        match self {
            Self::AssertionInvalid => "The gateway could not verify this device. Try again.",
            Self::Revoked => "Access from this device was removed.",
            Self::EnrolledDeviceRequired => ENROLLED_DEVICE_REQUIRED_MESSAGE,
            Self::CheckUnavailable => {
                "The device check is temporarily unavailable. Try again shortly."
            }
        }
    }
}

pub fn client(builder: reqwest::ClientBuilder) -> reqwest::Result<reqwest::Client> {
    builder.redirect(reqwest::redirect::Policy::none()).build()
}

fn is_literal_loopback(authority: &str) -> bool {
    let host = match authority.strip_prefix('[') {
        Some(bracketed) => bracketed.split_once(']').map(|(host, _)| host),
        None => authority.split(':').next(),
    };
    host.and_then(|value| value.parse::<std::net::IpAddr>().ok())
        .is_some_and(|host| host.is_loopback())
}

fn transport_url(raw: &str, allow_loopback_http: bool) -> Option<Url> {
    if raw.contains('\\') || raw.chars().any(|ch| ch.is_whitespace() || ch.is_control()) {
        return None;
    }
    let (_, destination) = raw.split_once("://")?;
    let authority = destination.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    url.host()?;
    let allowed = match url.scheme() {
        "https" => true,
        "http" => allow_loopback_http && is_literal_loopback(authority),
        _ => false,
    };
    (allowed && url.fragment().is_none()).then_some(url)
}

pub(crate) fn allowed_transport_url(raw: &str) -> Option<Url> {
    #[cfg(all(debug_assertions, ellmgate_local_http_build))]
    let allow_loopback_http = ellmgate_engine_api::launch::development_transport()
        && crate::config::development_env("ELLMGATE_ALLOW_LOCAL_HTTP").as_deref() == Some("true");
    #[cfg(not(all(debug_assertions, ellmgate_local_http_build)))]
    let allow_loopback_http = false;
    #[cfg(test)]
    let allow_loopback_http = allow_loopback_http || test_loopback::allows(raw);
    transport_url(raw, allow_loopback_http)
}

pub(crate) fn base_url(raw: &str) -> anyhow::Result<String> {
    let url = allowed_transport_url(raw.trim())
        .filter(|url| url.query().is_none())
        .ok_or_else(|| anyhow::anyhow!(INVALID_GATEWAY_URL))?;
    Ok(url.as_str().trim_end_matches('/').to_owned())
}

pub(crate) fn request(
    client: &reqwest::Client,
    method: Method,
    raw_url: &str,
    access_token: &str,
) -> anyhow::Result<RequestBuilder> {
    let url = allowed_transport_url(raw_url).ok_or_else(|| anyhow::anyhow!(INVALID_GATEWAY_URL))?;
    let headers = headers(method.as_str(), url.as_str(), access_token);
    Ok(crate::house_headers::house(client.request(method, url)).headers(headers))
}

#[cfg(test)]
pub(crate) use test_loopback::fixture_url;

#[cfg(test)]
mod test_loopback {
    use std::collections::HashSet;
    use std::net::{IpAddr, SocketAddr};
    use std::sync::{LazyLock, Mutex};

    static FIXTURES: LazyLock<Mutex<HashSet<SocketAddr>>> = LazyLock::new(Mutex::default);

    pub(crate) fn fixture_url(address: SocketAddr) -> String {
        assert!(address.ip().is_loopback());
        FIXTURES.lock().unwrap().insert(address);
        format!("http://{address}")
    }

    pub(super) fn allows(raw: &str) -> bool {
        let Some(url) = super::transport_url(raw, true) else {
            return false;
        };
        let address = match url.host() {
            Some(url::Host::Ipv4(address)) => IpAddr::V4(address),
            Some(url::Host::Ipv6(address)) => IpAddr::V6(address),
            _ => return false,
        };
        url.port_or_known_default().is_some_and(|port| {
            FIXTURES
                .lock()
                .unwrap()
                .contains(&SocketAddr::new(address, port))
        })
    }
}

fn headers(method: &str, url: &str, access_token: &str) -> HeaderMap {
    let hooks = crate::bot_seam::hooks();
    if hooks.active() {
        return hooks.gateway_auth_headers(method, url, access_token);
    }
    let mut map = HeaderMap::new();
    if let Ok(value) = HeaderValue::from_str(&format!("Bearer {access_token}")) {
        map.insert(AUTHORIZATION, value);
    }
    if let Some(value) = crate::gateway_device_proof::proof(method, url, access_token)
        .and_then(|proof| HeaderValue::from_str(&proof).ok())
    {
        map.insert(
            HeaderName::from_static(crate::gateway_device_proof::DEVICE_PROOF_HEADER),
            value,
        );
    }
    let now_seconds = crate::clock::now_ms() / 1000;
    let Some(pairs) =
        crate::enrollment::device_cert::assertion_headers(method, url, access_token, now_seconds)
    else {
        return map;
    };
    for (name, value) in pairs {
        if let Ok(value) = HeaderValue::from_str(&value) {
            map.insert(HeaderName::from_static(name), value);
        }
    }
    map
}

pub(crate) fn refusal(status: u16, headers: &HeaderMap) -> Option<DeviceRefusal> {
    let code = headers.get(ERROR_CODE_HEADER)?.to_str().ok()?.trim();
    DeviceRefusal::from_code(status, code)
}

fn heartbeat_wake_due(last: u64, now_seconds: u64) -> bool {
    last == 0 || now_seconds.saturating_sub(last) >= HEARTBEAT_WAKE_INTERVAL_SECONDS
}

fn wake_heartbeat() {
    let now_seconds = crate::clock::now_ms() / 1000;
    let last = LAST_HEARTBEAT_WAKE.load(Ordering::SeqCst);
    if heartbeat_wake_due(last, now_seconds)
        && LAST_HEARTBEAT_WAKE
            .compare_exchange(last, now_seconds, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
    {
        crate::heartbeat::wake();
    }
}

pub(crate) fn on_refusal(refusal: DeviceRefusal) {
    tracing::warn!(
        event = "gateway_device",
        refusal = ?refusal,
        "the gateway refused this device"
    );
    match refusal {
        DeviceRefusal::AssertionInvalid => {
            crate::enrollment::device_cert::forget_certificate();
            wake_heartbeat();
        }
        DeviceRefusal::Revoked => wake_heartbeat(),
        DeviceRefusal::EnrolledDeviceRequired | DeviceRefusal::CheckUnavailable => {}
    }
}

pub(crate) fn observe(status: u16, headers: &HeaderMap) -> Option<DeviceRefusal> {
    let found = refusal(status, headers)?;
    on_refusal(found);
    Some(found)
}

#[cfg(test)]
#[path = "gateway_device_tests.rs"]
mod tests;
