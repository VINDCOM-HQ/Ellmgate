use std::sync::{Arc, Mutex};

use ellmgate_client::Client;
use ellmgate_tui_core::config::{AuthConfig, IdpType};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::{attach_permitted, engine_session_only, probe, reuse_allowed};
use crate::dialog::Overlay;
use crate::state::{AppEvent, AppState, Effect, EngineSignIn};

#[derive(Default)]
struct EngineState {
    signed_in: bool,
    trusted: bool,
    requests: Vec<String>,
}

struct FakeEngine {
    url: String,
    state: Arc<Mutex<EngineState>>,
}

fn lock(state: &Mutex<EngineState>) -> std::sync::MutexGuard<'_, EngineState> {
    state
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn status_body(signed_in: bool) -> String {
    serde_json::json!({ "data": {
        "signedIn": signed_in,
        "sessionAssurance": "engine_tracked",
        "policyVerified": true,
        "idleTimeoutMinutes": 15,
        "absoluteTimeoutHours": 8,
        "deploymentSessionAssurance": null
    } })
    .to_string()
}

impl FakeEngine {
    async fn start(signed_in: bool, trusted: bool) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let state = Arc::new(Mutex::new(EngineState {
            signed_in,
            trusted,
            requests: Vec::new(),
        }));
        let served = state.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buffer = vec![0u8; 8192];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let (status, body) = {
                    let mut engine = lock(&served);
                    engine.requests.push(request.clone());
                    if !engine.trusted {
                        (403, String::new())
                    } else if request.starts_with("GET /api/v1/sign-in ") {
                        (200, status_body(engine.signed_in))
                    } else {
                        (404, String::new())
                    }
                };
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });
        Self { url, state }
    }

    fn client(&self) -> Client {
        Client::new(self.url.clone()).with_basic_auth("ellmgate", "attach-secret")
    }

    fn sign_out(&self) {
        lock(&self.state).signed_in = false;
    }

    fn requests(&self) -> Vec<String> {
        lock(&self.state).requests.clone()
    }
}

fn enterprise() -> Box<AuthConfig> {
    Box::new(AuthConfig {
        admin_console_url: "https://console.example.com".into(),
        idp_type: IdpType::Oidc,
        client_id: "ellmgate-tui".into(),
        discovery_url: None,
        tenant_id: None,
        scopes: Vec::new(),
        redirect_uri: "http://127.0.0.1:19284/auth/callback".into(),
        token_exchange: None,
    })
}

fn attached_app(url: &str) -> AppState {
    let mut app = AppState::new();
    app.engine_reuse_allowed = reuse_allowed(Some(url), true);
    app.apply(AppEvent::BootAuth);
    app
}

fn assert_only_status_reads(requests: &[String]) {
    assert!(!requests.is_empty());
    for request in requests {
        let lower = request.to_ascii_lowercase();
        assert!(request.starts_with("GET /api/v1/sign-in "), "{request}");
        assert!(lower.contains("x-ellmgate-client: tui/"), "{request}");
        assert!(lower.contains("authorization: basic "), "{request}");
        assert!(!lower.contains("bearer"), "{request}");
    }
}

#[tokio::test]
async fn a_signed_in_attached_engine_is_reused_without_a_sign_in_prompt() {
    let engine = FakeEngine::start(true, true).await;
    let mut app = attached_app(&engine.url);
    assert!(app.engine_reuse_allowed);
    let effect = app.apply(AppEvent::AuthConfigResolved(Some(enterprise())));
    assert!(matches!(effect, Some(Effect::ProbeEngineSession)));
    let effect = app.apply(probe(&engine.client()).await);
    assert!(matches!(effect, Some(Effect::ProvisionConfig)));
    assert!(app.auth_state.is_authenticated());
    assert_eq!(app.engine_sign_in, EngineSignIn::Reused);
    assert!(app.overlay.is_none());
    assert_only_status_reads(&engine.requests());
}

#[tokio::test]
async fn a_reused_session_fails_closed_once_the_engine_is_signed_out() {
    let engine = FakeEngine::start(true, true).await;
    let mut app = attached_app(&engine.url);
    app.apply(AppEvent::AuthConfigResolved(Some(enterprise())));
    app.apply(probe(&engine.client()).await);
    engine.sign_out();
    assert!(matches!(
        app.apply(AppEvent::RefreshTick),
        Some(Effect::ProbeEngineSession)
    ));
    let effect = app.apply(probe(&engine.client()).await);
    assert!(matches!(
        effect,
        Some(Effect::ForgetStoredSignIn { then_login: true })
    ));
    assert!(app.auth_state.blocks_ui());
    assert!(matches!(app.overlay, Some(Overlay::Login(_))));
    assert!(app.session_expiry_view().is_some());
    assert_only_status_reads(&engine.requests());
}

#[tokio::test]
async fn an_attached_engine_without_a_sign_in_falls_back_to_the_normal_sign_in() {
    let engine = FakeEngine::start(false, true).await;
    let mut app = attached_app(&engine.url);
    app.apply(AppEvent::AuthConfigResolved(Some(enterprise())));
    let effect = app.apply(probe(&engine.client()).await);
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert_eq!(app.engine_sign_in, EngineSignIn::Own);
}

#[tokio::test]
async fn an_engine_that_refuses_the_status_read_is_never_reused() {
    let engine = FakeEngine::start(true, false).await;
    let mut app = attached_app(&engine.url);
    app.apply(AppEvent::AuthConfigResolved(Some(enterprise())));
    let effect = app.apply(probe(&engine.client()).await);
    assert!(matches!(effect, Some(Effect::StartEnterpriseLogin)));
    assert!(app.auth_state.blocks_ui());
}

#[tokio::test]
async fn an_unreachable_engine_is_never_reused() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    drop(listener);
    let client = Client::new(url).with_basic_auth("ellmgate", "attach-secret");
    assert!(matches!(
        probe(&client).await,
        AppEvent::EngineSessionProbed { signed_in: false }
    ));
}

#[test]
fn reuse_needs_an_explicit_attach_over_a_trusted_local_transport() {
    assert!(reuse_allowed(Some("http://127.0.0.1:4096"), true));
    assert!(reuse_allowed(Some("http://localhost:4096/"), true));
    assert!(reuse_allowed(Some("http://[::1]:4096"), true));
    assert_eq!(
        reuse_allowed(Some("unix:/run/user/1000/ellmgate/engine.sock"), false),
        cfg!(unix)
    );
    assert!(
        !reuse_allowed(None, true),
        "ELLMGATE_URL alone is not explicit"
    );
    assert!(!reuse_allowed(Some("http://127.0.0.1:4096"), false));
    assert!(!reuse_allowed(Some("http://engine.example.com:4096"), true));
    assert!(!reuse_allowed(Some("https://127.0.0.1:4096"), true));
    assert!(!reuse_allowed(
        Some("http://127.0.0.1@evil.example.com"),
        true
    ));
    assert!(!reuse_allowed(
        Some("http://127.0.0.1.evil.example.com"),
        true
    ));
    assert!(!reuse_allowed(Some("http://10.0.0.5:4096"), true));
}

#[test]
fn a_managed_build_refuses_an_attach_it_cannot_trust() {
    let refused = attach_permitted(true, true, false).expect_err("untrusted attach");
    let message = refused.to_string();
    assert!(message.contains("unix:"), "{message}");
    assert!(message.contains("loopback"), "{message}");
    assert!(attach_permitted(true, true, true).is_ok());
    assert!(attach_permitted(true, false, false).is_ok());
}

#[test]
fn a_debug_build_keeps_attaching_to_any_engine() {
    assert!(attach_permitted(false, true, false).is_ok());
}

#[test]
fn only_a_managed_attach_is_restricted_to_the_engine_session() {
    assert!(engine_session_only(true, true));
    assert!(!engine_session_only(true, false));
    assert!(!engine_session_only(false, true));
}

#[test]
fn the_release_policy_follows_the_build() {
    assert_eq!(super::release_build(), !cfg!(debug_assertions));
}
