use super::*;
use axum::http::StatusCode;
use serde_json::Value;

fn cache_store(name: &str, key: [u8; 32]) -> (std::path::PathBuf, SecureStore) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-runtime-identity-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let store = SecureStore::open_with_key(
        root.clone(),
        Binding::local(String::from("verified-identity-cache-v1")).unwrap(),
        key,
    )
    .unwrap();
    (root, store)
}

fn console(raw: &str) -> AdminConsole {
    AdminConsole::parse(raw).unwrap()
}

fn binding() -> crate::storage::StorageBinding {
    crate::storage::StorageBinding {
        tenant_id: String::from("deployment"),
        issuer: String::from("https://console.example"),
        subject: String::from("user"),
    }
}

fn jwt(exp: u64) -> String {
    use base64::Engine;
    let payload =
        base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(format!(r#"{{"exp":{exp}}}"#));
    format!("header.{payload}.signature")
}

#[test]
fn an_identity_cached_under_another_issuer_spelling_is_not_used_offline() {
    let (_, store) = cache_store("other-issuer", [8; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    let earlier = crate::storage::StorageBinding {
        issuer: String::from("HTTPS://Console.Example:443"),
        ..binding()
    };
    cache_verified_identity(&store, &token, &earlier, now).unwrap();
    assert_eq!(
        cached_identity(
            &store,
            &token,
            &console("HTTPS://Console.Example:443/"),
            Some("deployment"),
            now + 1000
        )
        .unwrap(),
        None
    );
}

#[test]
fn offline_cache_requires_exact_unexpired_recent_bearer() {
    let (_, store) = cache_store("match", [7; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    cache_verified_identity(&store, &token, &binding(), now).unwrap();
    assert!(
        cached_identity(
            &store,
            &token,
            &console("https://console.example"),
            Some("deployment"),
            now + 1000
        )
        .unwrap()
        .is_some()
    );
    assert!(
        cached_identity(
            &store,
            "different",
            &console("https://console.example"),
            Some("deployment"),
            now + 1000
        )
        .unwrap()
        .is_none()
    );
    assert!(
        cached_identity(
            &store,
            &token,
            &console("https://other.example"),
            Some("deployment"),
            now + 1000
        )
        .unwrap()
        .is_none()
    );
    assert!(
        cached_identity(
            &store,
            &token,
            &console("https://console.example"),
            Some("deployment"),
            now + 3_700_000
        )
        .unwrap()
        .is_none()
    );
    assert!(
        cached_identity(
            &store,
            &token,
            &console("https://console.example"),
            Some("deployment"),
            now + MAX_OFFLINE_AGE_MS + 1
        )
        .unwrap()
        .is_none()
    );
}

#[test]
fn offline_cache_tampering_fails_closed() {
    let (root, store) = cache_store("tamper", [8; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    cache_verified_identity(&store, &token, &binding(), now).unwrap();
    let wrong_key = SecureStore::open_with_key(
        root,
        Binding::local(String::from("verified-identity-cache-v1")).unwrap(),
        [9; 32],
    )
    .unwrap();
    assert!(
        cached_identity(
            &wrong_key,
            &token,
            &console("https://console.example"),
            Some("deployment"),
            now
        )
        .is_err()
    );
}

#[test]
fn explicit_identity_rejection_never_uses_matching_cache() {
    let (_, store) = cache_store("rejected", [10; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    cache_verified_identity(&store, &token, &binding(), now).unwrap();
    let result = offline_binding(
        Err(RuntimeIdentityError::Rejected(anyhow::anyhow!("denied"))),
        Some(&store),
        &token,
        &console("https://console.example"),
        Some("deployment"),
        now,
    );
    assert_eq!(result.unwrap_err(), IdentityFailure::Unauthorized);
}

#[test]
fn an_untrusted_console_is_reported_apart_from_a_rejected_credential() {
    let (_, store) = cache_store("untrusted", [12; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    cache_verified_identity(&store, &token, &binding(), now).unwrap();
    let result = offline_binding(
        Err(RuntimeIdentityError::UntrustedConsole(String::from(
            "Config was signed by a key that is not pinned on this device.",
        ))),
        Some(&store),
        &token,
        &console("https://console.example"),
        Some("deployment"),
        now,
    );
    assert_eq!(result.unwrap_err(), IdentityFailure::UntrustedConsole);
}

#[test]
fn a_device_enrolled_to_another_deployment_never_falls_back_to_the_cache() {
    let (_, store) = cache_store("mismatch", [13; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    cache_verified_identity(&store, &token, &binding(), now).unwrap();
    let result = offline_binding(
        Err(RuntimeIdentityError::DeploymentMismatch {
            console_host: String::from("console.example"),
        }),
        Some(&store),
        &token,
        &console("https://console.example"),
        Some("deployment"),
        now,
    );
    assert_eq!(
        result.unwrap_err(),
        IdentityFailure::DeploymentMismatch {
            console_host: String::from("console.example")
        }
    );
}

#[tokio::test]
async fn a_deployment_mismatch_answers_409_with_a_machine_readable_code() {
    let response = deployment_mismatch_response("console.example.com");
    assert_eq!(response.status(), StatusCode::CONFLICT);
    assert_eq!(
        response.headers()[axum::http::header::CACHE_CONTROL],
        "no-store"
    );
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["error"]["code"], "deployment_mismatch");
    assert_eq!(body["error"]["status"], 409);
    assert_eq!(
        body["error"]["message"],
        "This device is enrolled to a different Ellmgate deployment. Ask IT to re-enrol it."
    );
    assert_eq!(
        body["error"]["details"]["consoleHost"],
        "console.example.com"
    );
}

#[tokio::test]
async fn sign_in_refusals_carry_their_specific_code_in_the_header_and_envelope() {
    for (response, status, code) in [
        (
            deployment_mismatch_response("console.example.com"),
            StatusCode::CONFLICT,
            "deployment_mismatch",
        ),
        (
            super::super::device::enrolled_device_required_response(),
            StatusCode::FORBIDDEN,
            "enrolled_device_required",
        ),
        (
            crate::enrollment::managed::state_unavailable_response(),
            StatusCode::SERVICE_UNAVAILABLE,
            "enrollment_state_unavailable",
        ),
    ] {
        assert_eq!(response.status(), status);
        assert_eq!(
            response.headers()[crate::api_errors::ERROR_CODE_HEADER],
            code
        );
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        let envelope = ellmgate_engine_api::ErrorResponse::decode(&body).expect("house envelope");
        assert_eq!(envelope.code(), code);
    }
}

#[test]
fn the_offline_cache_serves_only_the_deployment_the_device_is_bound_to() {
    let (_, store) = cache_store("bound-deployment", [14; 32]);
    let now = 1_700_000_000_000;
    let token = jwt(now / 1000 + 3600);
    cache_verified_identity(&store, &token, &binding(), now).unwrap();
    let target = console("https://console.example");
    assert!(
        cached_identity(&store, &token, &target, Some("deployment"), now + 1000)
            .unwrap()
            .is_some()
    );
    assert_eq!(
        cached_identity(
            &store,
            &token,
            &target,
            Some("other-deployment"),
            now + 1000
        )
        .unwrap(),
        None
    );
    assert_eq!(
        cached_identity(&store, &token, &target, None, now + 1000).unwrap(),
        None
    );
    assert_eq!(
        offline_binding(
            Err(RuntimeIdentityError::Connectivity),
            Some(&store),
            &token,
            &target,
            Some("other-deployment"),
            now + 1000,
        )
        .unwrap_err(),
        IdentityFailure::Unavailable
    );
    assert_eq!(
        offline_binding(
            Err(RuntimeIdentityError::TrustUnavailable),
            Some(&store),
            &token,
            &target,
            Some("deployment"),
            now + 1000,
        )
        .unwrap_err(),
        IdentityFailure::Unavailable
    );
}
