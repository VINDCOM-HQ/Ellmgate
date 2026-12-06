use super::*;

#[tokio::test]
async fn a_revoked_enrolment_refuses_sign_in_and_drops_the_credential() {
    let _guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    let managed = ManagedEnrollment::with(
        "revoked",
        r#"{"adminConsoleUrl":"https://console.example.com"}"#,
    );
    let console = AdminConsole::parse("https://console.example.com").unwrap();
    let store = crate::config_trust::trust_store().unwrap();
    crate::enrollment::managed::seed_revoked_for_tests(&store, &console).unwrap();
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
    crate::enrollment::managed::clear_seeded_for_tests(&store, &console).unwrap();
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        response
            .headers()
            .get(axum::http::header::CACHE_CONTROL)
            .and_then(|value| value.to_str().ok()),
        Some("no-store")
    );
    let body = axum::body::to_bytes(response.into_body(), 16 * 1024)
        .await
        .unwrap();
    let body: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(body["error"]["code"], "enrollment_revoked");
    assert_eq!(body["error"]["status"], 403);
    assert_eq!(
        body["error"]["details"],
        json!({ "consoleHost": "console.example.com" })
    );
    assert_eq!(bearer(), None);
    assert!(storage.ensure_access().is_err());
}
