use super::*;

use std::sync::{Arc, Mutex};

use axum::extract::Path;
use axum::http::HeaderMap;
use axum::routing::delete;

type Deregistration = (Option<String>, String);

#[derive(Clone, Default)]
struct Deregistrations(Arc<Mutex<Vec<Deregistration>>>);

impl Deregistrations {
    fn taken(&self) -> Vec<Deregistration> {
        self.0.lock().map(|seen| seen.clone()).unwrap_or_default()
    }
}

async fn fake_console(status: StatusCode) -> (String, Deregistrations) {
    let seen = Deregistrations::default();
    let recorder = seen.clone();
    let app = Router::new().route(
        "/api/v1/device/registrations/:hostname",
        delete(move |headers: HeaderMap, Path(hostname): Path<String>| {
            let recorder = recorder.clone();
            async move {
                let authorization = headers
                    .get(axum::http::header::AUTHORIZATION)
                    .and_then(|value| value.to_str().ok())
                    .map(String::from);
                recorder.0.lock().unwrap().push((authorization, hostname));
                status
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    (format!("http://{address}"), seen)
}

fn signed_in(storage: &crate::storage::Storage) {
    storage.bind_identity(binding()).unwrap();
    *credential().write().unwrap() = Some(ActiveCredential {
        bearer: String::from("active-token"),
        expires_at_ms: crate::clock::now_ms() + 60_000,
    });
}

async fn sign_out_with(
    storage: &crate::storage::Storage,
    trusted: bool,
    end_reason: Option<crate::enrollment::user_key_session::EndReason>,
) -> Response {
    sign_out(
        State(state(storage.clone())),
        axum::Extension(TrustedLocalTransport(trusted)),
        crate::api_v1::extract::V1Query(SignOutQuery { end_reason }),
    )
    .await
}

#[test]
fn a_sign_out_names_only_an_optional_end_reason() {
    let parsed = |query: &str| {
        let uri: axum::http::Uri = format!("http://engine/api/v1/sign-in{query}")
            .parse()
            .unwrap();
        axum::extract::Query::<SignOutQuery>::try_from_uri(&uri).is_ok()
    };
    assert!(parsed(""));
    assert!(parsed("?endReason=idp_refused"));
    assert!(!parsed("?bearer=x"));
    assert!(!parsed("?endReason=expired"));
}

#[test]
fn a_sign_in_hand_off_always_carries_a_bearer() {
    assert!(serde_json::from_str::<SessionCredential>(r#"{"bearer":null}"#).is_err());
    assert!(serde_json::from_str::<SessionCredential>("{}").is_err());
    assert!(
        serde_json::from_str::<SessionCredential>(r#"{"bearer":"a.b.c","endReason":"signed_out"}"#)
            .is_err()
    );
}

#[tokio::test]
async fn sign_out_requires_the_trusted_local_transport_and_keeps_the_session() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let managed = ManagedEnrollment::with("sign-out-untrusted", "{}");
    let storage = crate::storage::Storage::enterprise_at(managed.root.join("enterprise"));
    signed_in(&storage);
    let response = sign_out_with(&storage, false, None).await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(bearer().as_deref(), Some("active-token"));
}

#[tokio::test]
async fn sign_out_deregisters_with_the_console_before_dropping_the_token() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let (console_url, seen) = fake_console(StatusCode::NO_CONTENT).await;
    let managed = ManagedEnrollment::with(
        "sign-out-deregisters",
        &json!({ "adminConsoleUrl": console_url }).to_string(),
    );
    let storage = crate::storage::Storage::enterprise_at(managed.root.join("enterprise"));
    signed_in(&storage);
    let response = sign_out_with(&storage, true, None).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(bearer(), None);
    assert!(storage.ensure_access().is_err());
    let calls = seen.taken();
    assert_eq!(calls.len(), 1);
    let (authorization, hostname) = &calls[0];
    assert_eq!(authorization.as_deref(), Some("Bearer active-token"));
    assert_eq!(hostname, &crate::host_identity::resolve_hostname());
}

#[tokio::test]
async fn sign_out_still_ends_the_session_when_the_console_refuses() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let (console_url, seen) = fake_console(StatusCode::UNAUTHORIZED).await;
    let managed = ManagedEnrollment::with(
        "sign-out-refused",
        &json!({ "adminConsoleUrl": console_url }).to_string(),
    );
    let storage = crate::storage::Storage::enterprise_at(managed.root.join("enterprise"));
    signed_in(&storage);
    let response = sign_out_with(
        &storage,
        true,
        Some(crate::enrollment::user_key_session::EndReason::SignedOut),
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert_eq!(seen.taken().len(), 1);
    assert_eq!(bearer(), None);
}

#[tokio::test]
async fn sign_out_without_a_token_ends_locally_and_calls_no_console() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let (console_url, seen) = fake_console(StatusCode::OK).await;
    let managed = ManagedEnrollment::with(
        "sign-out-no-token",
        &json!({ "adminConsoleUrl": console_url }).to_string(),
    );
    let storage = crate::storage::Storage::enterprise_at(managed.root.join("enterprise"));
    let response = sign_out_with(&storage, true, None).await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    assert!(seen.taken().is_empty());
    assert_eq!(bearer(), None);
}

#[test]
fn the_deregistration_targets_the_console_device_route() {
    let console = AdminConsole::parse("https://console.example.com/admin").unwrap();
    assert_eq!(
        deregistration_url(&console, "host-a").as_deref(),
        Some("https://console.example.com/admin/api/v1/device/registrations/host-a")
    );
    assert_eq!(
        deregistration_url(&console, "Pat's Mac/1 #2").as_deref(),
        Some(
            "https://console.example.com/admin/api/v1/device/registrations/Pat's%20Mac%2F1%20%232"
        )
    );
}
