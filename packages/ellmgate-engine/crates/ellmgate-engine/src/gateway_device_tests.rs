use super::*;

#[test]
fn plaintext_is_limited_to_literal_loopback_when_enabled() {
    for raw in ["http://127.0.0.1:8787", "http://[::1]:8787/"] {
        assert!(transport_url(raw, false).is_none(), "{raw}");
        assert!(transport_url(raw, true).is_some(), "{raw}");
    }
    for raw in [
        "http://localhost:8787",
        "http://127.1:8787",
        "http://127%2e0.0.1:8787",
        "http://0.0.0.0:8787",
        "http://[::]:8787",
        "http://gateway.example.com",
        "http://192.168.1.1",
        "ftp://127.0.0.1",
        "https:///gateway.example.com",
        "https://user:pass@gateway.example.com",
        "https://@gateway.example.com",
        "https://gateway.example.com/#",
    ] {
        assert!(transport_url(raw, true).is_none(), "{raw}");
    }
}

#[test]
fn a_gateway_base_url_preserves_its_path_and_refuses_query_or_fragment() {
    assert_eq!(
        base_url(" https://gateway.example.com/team/gateway/ ").expect("valid gateway base URL"),
        "https://gateway.example.com/team/gateway"
    );
    for suffix in ["?key=value", "?", "#anchor"] {
        assert!(base_url(&format!("https://gateway.example.com{suffix}")).is_err());
    }
}

#[test]
fn request_construction_checks_the_destination_before_attaching_credentials() {
    let client = reqwest::Client::new();
    for raw in [
        "http://gateway.example.com/api/v1/chat",
        "file:///tmp/gateway",
    ] {
        let err = request(&client, Method::POST, raw, "probe-token").expect_err("invalid target");
        assert_eq!(err.to_string(), INVALID_GATEWAY_URL);
    }

    let request = request(
        &client,
        Method::GET,
        "https://gateway.example.com/api/v1/mcp-inventory?persona=build",
        "probe-token",
    )
    .expect("valid destination")
    .build()
    .expect("valid request");
    assert_eq!(request.url().query(), Some("persona=build"));
    assert!(request.headers().contains_key("x-ellmgate-client"));
    assert!(request.headers().contains_key("x-request-id"));
    assert_eq!(
        request.headers().get(AUTHORIZATION).unwrap(),
        "Bearer probe-token"
    );
}

#[cfg(not(all(debug_assertions, ellmgate_local_http_build)))]
#[test]
fn a_release_build_refuses_an_unregistered_loopback_gateway() {
    assert!(base_url("http://127.0.0.1:9").is_err());
}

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

const SHARED: &str =
    include_str!("../../../../platform-core/test/fixtures/enrollment/gateway-device-refusals.json");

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
