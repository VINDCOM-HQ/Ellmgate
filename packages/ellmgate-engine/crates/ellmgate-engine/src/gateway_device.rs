use std::sync::atomic::{AtomicU64, Ordering};

use reqwest::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};

use crate::enrollment::managed_user_key::{
    ENROLLED_DEVICE_REQUIRED, ENROLLED_DEVICE_REQUIRED_MESSAGE,
};

const ERROR_CODE_HEADER: &str = "x-ellmgate-error-code";
const DEVICE_ASSERTION_INVALID: &str = "device_assertion_invalid";
const DEVICE_REVOKED: &str = "device_revoked";
const DEVICE_CHECK_UNAVAILABLE: &str = "device_check_unavailable";
const HEARTBEAT_WAKE_INTERVAL_SECONDS: u64 = 30;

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

pub(crate) fn headers(method: &str, url: &str, access_token: &str) -> HeaderMap {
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
mod tests {
    use super::*;

    #[test]
    fn an_access_token_is_sent_under_bearer_with_its_device_proof_and_no_dpop_header() {
        let _lock = crate::enrollment::device_cert::cache_test_lock();
        let map = headers("POST", "https://gw.example.com/api/v1/chat", "token-1");
        assert_eq!(
            map.get(AUTHORIZATION).and_then(|value| value.to_str().ok()),
            Some("Bearer token-1")
        );
        assert!(map.get("dpop").is_none());
        let proof = map
            .get(crate::gateway_device_proof::DEVICE_PROOF_HEADER)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default();
        assert_eq!(proof.split('.').count(), 3, "{proof}");
    }

    const SHARED: &str = include_str!(
        "../../../../platform-core/test/fixtures/enrollment/gateway-device-refusals.json"
    );

    #[test]
    fn every_refusal_reads_the_code_and_shows_the_wording_the_gateway_sends() {
        let fixture: serde_json::Value = serde_json::from_str(SHARED).unwrap_or_default();
        let cases = fixture["refusals"].as_array().cloned().unwrap_or_default();
        assert_eq!(cases.len(), 4);
        for case in cases {
            let status = u16::try_from(case["status"].as_u64().unwrap_or_default()).unwrap_or(0);
            let code = case["code"].as_str().unwrap_or_default();
            let refusal = DeviceRefusal::from_code(status, code);
            assert_eq!(
                refusal.map(DeviceRefusal::message),
                case["message"].as_str(),
                "{code}"
            );
        }
    }

    #[tokio::test]
    async fn gateway_and_console_clients_never_follow_a_redirect() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicBool, Ordering};

        let followed = Arc::new(AtomicBool::new(false));
        let target = Arc::clone(&followed);
        let app = axum::Router::new()
            .route(
                "/api/v1/chat",
                axum::routing::post(|| async {
                    (
                        axum::http::StatusCode::TEMPORARY_REDIRECT,
                        [(axum::http::header::LOCATION, "/elsewhere")],
                    )
                }),
            )
            .route(
                "/elsewhere",
                axum::routing::post(move || {
                    target.store(true, Ordering::SeqCst);
                    async { "followed" }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind");
        let address = listener.local_addr().expect("address");
        tokio::spawn(async move { axum::serve(listener, app).await });
        let response = client(reqwest::Client::builder())
            .expect("client")
            .post(format!("http://{address}/api/v1/chat"))
            .send()
            .await
            .expect("response");
        assert_eq!(response.status(), reqwest::StatusCode::TEMPORARY_REDIRECT);
        assert!(!followed.load(Ordering::SeqCst));
    }

    #[test]
    fn no_device_certificate_means_only_the_bearer_authorization_and_device_proof() {
        let _lock = crate::enrollment::device_cert::cache_test_lock();
        crate::enrollment::device_cert::forget();
        let map = headers("POST", "https://gateway.example.com/api/v1/chat", "bearer");
        assert_eq!(map.len(), 2);
        assert!(map.contains_key(crate::gateway_device_proof::DEVICE_PROOF_HEADER));
        assert_eq!(
            map.get(AUTHORIZATION).and_then(|value| value.to_str().ok()),
            Some("Bearer bearer")
        );
    }

    fn coded(code: &str) -> HeaderMap {
        let mut map = HeaderMap::new();
        if let Ok(value) = HeaderValue::from_str(code) {
            map.insert(ERROR_CODE_HEADER, value);
        }
        map
    }

    #[test]
    fn device_refusals_are_read_from_the_gateway_code_with_its_status() {
        assert_eq!(
            refusal(401, &coded("device_assertion_invalid")),
            Some(DeviceRefusal::AssertionInvalid)
        );
        assert_eq!(
            refusal(403, &coded("device_revoked")),
            Some(DeviceRefusal::Revoked)
        );
        assert_eq!(
            refusal(403, &coded("enrolled_device_required")),
            Some(DeviceRefusal::EnrolledDeviceRequired)
        );
        assert_eq!(
            refusal(503, &coded("device_check_unavailable")),
            Some(DeviceRefusal::CheckUnavailable)
        );
        assert_eq!(refusal(403, &coded("device_assertion_invalid")), None);
        assert_eq!(refusal(401, &coded("token_expired")), None);
        assert_eq!(refusal(403, &HeaderMap::new()), None);
    }

    #[test]
    fn the_enrolled_device_message_matches_the_console_and_the_gateway() {
        assert_eq!(
            DeviceRefusal::EnrolledDeviceRequired.message(),
            "This organisation requires an enrolled device. Ask IT to enrol this device."
        );
    }

    #[test]
    fn heartbeat_wakes_from_gateway_refusals_are_throttled() {
        assert!(heartbeat_wake_due(0, 1_000));
        assert!(!heartbeat_wake_due(1_000, 1_029));
        assert!(heartbeat_wake_due(1_000, 1_030));
    }
}
