use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use crate::config::{AuthConfig, IdpType};
use crate::enterprise::{LoginFreshness, SignInPromptCallback};

use super::*;
use crate::oidc_sign_in::flow::DeviceReason;

fn plain_http_config(base: &str) -> AuthConfig {
    AuthConfig {
        admin_console_url: "https://console.example".to_string(),
        idp_type: IdpType::Oidc,
        client_id: "ellmgate-agent".to_string(),
        discovery_url: Some(base.to_string()),
        tenant_id: None,
        scopes: vec!["openid".to_string()],
        redirect_uri: "http://localhost:19284/auth/callback".to_string(),
        token_exchange: None,
    }
}

#[tokio::test]
async fn a_release_build_refuses_a_plain_http_identity_provider_even_on_loopback() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let connections = Arc::new(AtomicUsize::new(0));
    let counted = connections.clone();
    let server = tokio::spawn(async move {
        while listener.accept().await.is_ok() {
            counted.fetch_add(1, Ordering::SeqCst);
        }
    });
    let prompts = Arc::new(AtomicUsize::new(0));
    let shown = prompts.clone();
    let callback: SignInPromptCallback = Arc::new(move |_| {
        shown.fetch_add(1, Ordering::SeqCst);
    });
    let result = device_login(
        &plain_http_config(&base),
        LoginFreshness::Standard,
        DeviceReason::Ssh,
        &callback,
        &SystemPacer,
    )
    .await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    server.abort();
    assert_eq!(result.err().as_deref(), Some("insecure_url"));
    assert_eq!(connections.load(Ordering::SeqCst), 0);
    assert_eq!(prompts.load(Ordering::SeqCst), 0);
}
