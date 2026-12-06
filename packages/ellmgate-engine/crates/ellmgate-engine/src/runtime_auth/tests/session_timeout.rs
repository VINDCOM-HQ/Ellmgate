use super::*;

fn authenticated(at_ms: u64) -> crate::session_timeout::HandOff {
    crate::session_timeout::HandOff {
        authenticated_at_ms: Some(at_ms),
        fresh_token: false,
    }
}

#[tokio::test]
async fn an_expired_session_answers_session_expired_on_guarded_routes_and_drops_the_credential() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let root = std::env::temp_dir().join(format!(
        "ellmgate-runtime-session-timeout-{}-{}",
        std::process::id(),
        crate::clock::now_ms()
    ));
    let storage = crate::storage::Storage::enterprise_at(root.join("enterprise"));
    storage.bind_identity(binding()).unwrap();
    let console = AdminConsole::parse("https://session-expiry.example.com").unwrap();
    let signed_in_at = crate::clock::now_ms() - 25 * 60 * 60 * 1000;
    assert!(matches!(
        crate::session_timeout::admit(
            &console,
            &binding(),
            &authenticated(signed_in_at),
            false,
            signed_in_at
        )
        .await,
        crate::session_timeout::Admission::Accepted
    ));
    *credential().write().unwrap() = Some(ActiveCredential {
        bearer: String::from("bearer"),
        expires_at_ms: crate::clock::now_ms() + 60_000,
    });
    let response = guarded_app(state(storage.clone()))
        .oneshot(
            Request::get("/api/v1/sessions")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let body = axum::body::to_bytes(response.into_body(), 4096)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["error"]["code"], "session_expired");
    assert_eq!(body["error"]["details"]["reason"], "absolute");
    assert_eq!(bearer(), None);
    assert!(storage.ensure_access().is_err());
    let _ = std::fs::remove_dir_all(&root);
}
