use super::*;

#[tokio::test]
async fn managed_plugin_dispatch_uses_current_runtime_bearer_and_observes_removal() {
    let _credential_guard = CredentialTestGuard::new();
    let _config_guard = ConfigTestGuard::new();
    struct ManagedFixture {
        root: std::path::PathBuf,
        server: tokio::task::JoinHandle<()>,
    }
    impl Drop for ManagedFixture {
        fn drop(&mut self) {
            self.server.abort();
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
    let received = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let captured = received.clone();
    let router = Router::new().route(
        "/api/v1/declarative-plugins/review-plugin/calls",
        axum::routing::post(
            move |headers: axum::http::HeaderMap, Json(body): Json<Value>| {
                let captured = captured.clone();
                async move {
                    assert!(
                        headers["idempotency-key"].to_str().unwrap().len() >= 16,
                        "every call carries an Idempotency-Key"
                    );
                    captured
                        .lock()
                        .unwrap()
                        .push((headers["authorization"].to_str().unwrap().to_string(), body));
                    Json(json!({"data":{"result":"served-by-gateway"}}))
                }
            },
        ),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    });
    let root = std::env::temp_dir().join(format!(
        "ellmgate-managed-plugin-dispatch-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&root).unwrap();
    let fixture = ManagedFixture { root, server };
    let mut config = json!({
        "gateway":{"enabled":true,"url":crate::gateway_device::fixture_url(address)},
        "declarativePlugins":[{"manifest":{
            "apiVersion":"ellmgate.plugin/v1","name":"review-plugin","description":"Fixture",
            "tools":[{"name":"echo","description":"Echo","input":{"text":{"type":"string","required":true}},"transform":{"output":"local-output-must-not-run"}}]
        },"secrets":{}}]
    });
    std::fs::write(fixture.root.join("ellmgate.json"), config.to_string()).unwrap();
    let _managed = crate::enrollment::console::ManagedDirScope::enter(&fixture.root);
    for token in ["runtime-first", "runtime-refreshed"] {
        *credential().write().unwrap() = Some(ActiveCredential {
            bearer: token.into(),
            expires_at_ms: crate::clock::now_ms() + 60_000,
        });
        let result = crate::declarative::plugins::dispatch(
            fixture.root.to_str().unwrap(),
            "review-plugin_echo",
            &json!({"text":"hello"}),
        )
        .await;
        assert_eq!(result.output, "served-by-gateway");
    }
    {
        let calls = received.lock().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0].0, "Bearer runtime-first");
        assert_eq!(calls[1].0, "Bearer runtime-refreshed");
        assert_eq!(calls[0].1["tool"], "review-plugin_echo");
        assert_eq!(calls[0].1["arguments"], r#"{"text":"hello"}"#);
    }
    config["declarativePlugins"] = json!([]);
    std::fs::write(fixture.root.join("ellmgate.json"), config.to_string()).unwrap();
    assert!(crate::declarative::plugins::definitions(fixture.root.to_str().unwrap()).is_empty());
    let removed = crate::declarative::plugins::dispatch(
        fixture.root.to_str().unwrap(),
        "review-plugin_echo",
        &json!({}),
    )
    .await;
    assert!(removed.output.starts_with("Unknown declarative tool:"));
    assert_eq!(received.lock().unwrap().len(), 2);
}
