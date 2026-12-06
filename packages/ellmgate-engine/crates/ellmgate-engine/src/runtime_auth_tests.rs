use super::*;
use crate::deployment_binding::RuntimeIdentityError;
use crate::enrollment::console::AdminConsole;
pub(super) use axum::http::StatusCode;
use ellmgate_local_storage::{Binding, SecureStore};
use serde_json::{Value, json};

struct ConfigTestGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl ConfigTestGuard {
    fn new() -> Self {
        Self {
            _lock: crate::config_get::managed_config_test_lock()
                .lock()
                .unwrap_or_else(|error| error.into_inner()),
        }
    }
}

struct CredentialTestGuard {
    previous: Option<ActiveCredential>,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl CredentialTestGuard {
    fn new() -> Self {
        let lock = super::credential_test_lock();
        let previous = credential().write().unwrap().take();
        Self {
            previous,
            _lock: lock,
        }
    }
}

impl Drop for CredentialTestGuard {
    fn drop(&mut self) {
        *credential().write().unwrap() = self.previous.take();
    }
}
use axum::Router;
use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use tower::ServiceExt;

#[path = "runtime_auth/tests/plugin_dispatch.rs"]
mod plugin_dispatch;

#[test]
fn rejects_empty_oversized_and_header_injection_credentials() {
    for value in ["", "abc\r\nInjected: header", "abc def", " abc", "abc\0"] {
        assert!(!valid_bearer(value));
    }
    assert!(!valid_bearer(&"a".repeat(32769)));
    assert!(valid_bearer("eyJ.eyJ.signature_-"));
}

#[test]
fn credential_input_rejects_unknown_fields() {
    assert!(
        serde_json::from_str::<SessionCredential>(r#"{"bearer":"token","tenant_id":"foreign"}"#)
            .is_err()
    );
    let with_client = serde_json::from_str::<SessionCredential>(
        r#"{"bearer":"token","agentType":"vscode","agentVersion":"1.2.3"}"#,
    )
    .unwrap();
    assert_eq!(with_client.agent_type.as_deref(), Some("vscode"));
    assert_eq!(with_client.agent_version.as_deref(), Some("1.2.3"));
}

#[test]
fn the_sign_in_time_comes_from_the_client_reported_id_token_time_never_the_bearer() {
    let with_time = serde_json::from_str::<SessionCredential>(
        r#"{"bearer":"token","authenticatedAt":"2026-11-17T01:30:00Z"}"#,
    )
    .unwrap();
    assert_eq!(
        with_time
            .authenticated_at
            .map(ellmgate_engine_api::Timestamp::as_millis),
        Some(1_794_879_000_000)
    );
    assert!(
        serde_json::from_str::<SessionCredential>(
            r#"{"bearer":"token","authenticatedAt":1794879000}"#
        )
        .is_err()
    );
    let claims_only = serde_json::from_str::<SessionCredential>(
        r#"{"bearer":"header.eyJhdXRoX3RpbWUiOjE3OTQ4NzkwMDB9.signature"}"#,
    )
    .unwrap();
    assert_eq!(claims_only.authenticated_at, None);
}

fn cache_store(name: &str, key: [u8; 32]) -> (std::path::PathBuf, SecureStore) {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-runtime-auth-{name}-{}",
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
fn dropping_the_credential_ends_runtime_access_without_touching_storage() {
    let _guard = CredentialTestGuard::new();
    *credential().write().unwrap() = Some(ActiveCredential {
        bearer: String::from("deployment-a"),
        expires_at_ms: crate::clock::now_ms() + 60_000,
    });
    let before = generation();
    drop_credential();
    assert_eq!(bearer(), None);
    assert!(generation() > before);
}

#[test]
fn connectivity_failure_preserves_existing_active_credential() {
    let _guard = CredentialTestGuard::new();
    let (_, store) = cache_store("connectivity", [11; 32]);
    *credential().write().unwrap() = Some(ActiveCredential {
        bearer: String::from("already-active"),
        expires_at_ms: crate::clock::now_ms() + 60_000,
    });
    let result = offline_binding(
        Err(RuntimeIdentityError::Connectivity),
        Some(&store),
        "uncached-token",
        &console("https://console.example"),
        Some("deployment"),
        crate::clock::now_ms(),
    );
    assert_eq!(result.unwrap_err(), IdentityFailure::Unavailable);
    assert_eq!(bearer().as_deref(), Some("already-active"));
}

#[test]
fn a_refused_protected_route_names_whether_sign_in_or_storage_failed() {
    assert_eq!(refusal_reason(false, false), Some("no_active_sign_in"));
    assert_eq!(refusal_reason(false, true), Some("no_active_sign_in"));
    assert_eq!(refusal_reason(true, false), Some("storage_unavailable"));
    assert_eq!(refusal_reason(true, true), None);
}

fn state(storage: crate::storage::Storage) -> AppState {
    AppState {
        client: reqwest::Client::new(),
        storage,
    }
}

fn guarded_app(state: AppState) -> Router {
    Router::new()
        .route("/api/v1/sessions", get(|| async { StatusCode::OK }))
        .route("/api/v1/events", get(|| async { StatusCode::OK }))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            guard_storage,
        ))
        .with_state(state)
}

#[tokio::test]
async fn route_guard_and_update_fail_closed() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let root = std::env::temp_dir().join(format!("ellmgate-runtime-routes-{}", std::process::id()));
    let local = state(crate::storage::Storage::at(root.join("local")));
    let response = guarded_app(local)
        .oneshot(
            Request::get("/api/v1/sessions")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let enterprise_storage = crate::storage::Storage::enterprise_at(root.join("enterprise"));
    let enterprise = state(enterprise_storage.clone());
    let response = guarded_app(enterprise.clone())
        .oneshot(
            Request::get("/api/v1/sessions")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let response = update(
        State(enterprise.clone()),
        axum::Extension(TrustedLocalTransport(false)),
        Json(SessionCredential {
            bearer: String::from("token"),
            agent_type: None,
            agent_version: None,
            interactive: false,
            authenticated_at: None,
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);

    let response = update(
        State(enterprise.clone()),
        axum::Extension(TrustedLocalTransport(true)),
        Json(SessionCredential {
            bearer: String::from("bad token"),
            agent_type: None,
            agent_version: None,
            interactive: false,
            authenticated_at: None,
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);

    let response = update(
        State(enterprise.clone()),
        axum::Extension(TrustedLocalTransport(true)),
        Json(SessionCredential {
            bearer: String::from("token"),
            agent_type: Some(String::from("integration")),
            agent_version: None,
            interactive: false,
            authenticated_at: None,
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);

    enterprise_storage.bind_identity(binding()).unwrap();
    *credential().write().unwrap() = Some(ActiveCredential {
        bearer: String::from("active"),
        expires_at_ms: crate::clock::now_ms() + 60_000,
    });
    let response = guarded_app(enterprise.clone())
        .oneshot(Request::get("/api/v1/events").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let response = sign_out(
        State(enterprise.clone()),
        axum::Extension(TrustedLocalTransport(true)),
        crate::api_v1::extract::V1Query(SignOutQuery {
            end_reason: Some(crate::enrollment::user_key_session::EndReason::SignedOut),
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let response = guarded_app(enterprise)
        .oneshot(Request::get("/api/v1/events").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

struct ManagedEnrollment {
    root: std::path::PathBuf,
    _managed: crate::enrollment::console::ManagedDirScope,
}

impl ManagedEnrollment {
    fn with(label: &str, contents: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-runtime-console-{label}-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        let managed = root.join("managed");
        std::fs::create_dir_all(&managed).unwrap();
        std::fs::write(
            managed.join(crate::enrollment::console::ENROLLMENT_CONFIG_FILE),
            contents,
        )
        .unwrap();
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed);
        Self {
            root,
            _managed: managed_scope,
        }
    }
}

impl Drop for ManagedEnrollment {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

async fn update_with_unusable_console(label: &str, contents: &str) {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let managed = ManagedEnrollment::with(label, contents);
    let storage = crate::storage::Storage::enterprise_at(managed.root.join("enterprise"));
    storage.bind_identity(binding()).unwrap();
    *credential().write().unwrap() = Some(ActiveCredential {
        bearer: String::from("active"),
        expires_at_ms: crate::clock::now_ms() + 60_000,
    });
    let response = update(
        State(state(storage.clone())),
        axum::Extension(TrustedLocalTransport(true)),
        Json(SessionCredential {
            bearer: jwt(crate::clock::now_ms() / 1000 + 3600),
            agent_type: None,
            agent_version: None,
            interactive: false,
            authenticated_at: None,
        }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::BAD_GATEWAY, "{label}");
    assert_eq!(
        response.headers()[crate::api_errors::ERROR_CODE_HEADER],
        "console_misconfigured",
        "{label}"
    );
    assert_eq!(bearer(), None, "{label}");
    assert!(storage.ensure_access().is_err(), "{label}");
}

#[path = "runtime_auth/tests/revoked.rs"]
mod revoked;

#[path = "runtime_auth/tests/session_timeout.rs"]
mod session_timeout;

#[path = "runtime_auth/tests/sign_out.rs"]
mod sign_out_tests;

#[tokio::test]
async fn a_session_update_with_an_invalid_console_url_fails_closed() {
    update_with_unusable_console(
        "invalid-url",
        r#"{"adminConsoleUrl":"https://admin@console.example"}"#,
    )
    .await;
}

#[tokio::test]
async fn a_session_update_with_a_malformed_enrollment_config_fails_closed() {
    update_with_unusable_console("malformed", "{not json").await;
    update_with_unusable_console("no-url", r#"{"configSigningPublicKey":null}"#).await;
}

#[test]
fn an_identity_bound_store_without_a_binding_refuses_instead_of_using_a_local_principal() {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-principal-required-{}-{}",
        std::process::id(),
        crate::clock::now_ms()
    ));
    let storage = crate::storage::Storage::enterprise_at(root.clone());
    assert_eq!(
        gateway_principal(&storage),
        Err(crate::turn_gate::Refusal::SignInRequired)
    );
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn the_sign_in_refusal_is_a_401_not_signed_in() {
    use axum::response::IntoResponse;
    let response = crate::turn_gate::Refusal::SignInRequired.into_response();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        response
            .headers()
            .get(crate::api_errors::ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("not_signed_in")
    );
}

#[test]
fn a_session_change_over_an_untrusted_transport_is_refused_with_its_own_code() {
    let response = local_session_refusal(TrustedLocalTransport(false));
    let response = response.unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        response
            .headers()
            .get(crate::api_errors::ERROR_CODE_HEADER)
            .and_then(|value| value.to_str().ok()),
        Some("local_transport_required")
    );
    assert!(local_session_refusal(TrustedLocalTransport(true)).is_none());
}
