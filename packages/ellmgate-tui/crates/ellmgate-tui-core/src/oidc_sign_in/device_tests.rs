use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use crate::config::{AuthConfig, IdpType};
use crate::enterprise::{LoginFreshness, SignInPrompt, SignInPromptCallback};

use super::*;
use crate::oidc_sign_in::fake_idp::{self, CLIENT_ID, FakeIdp, Reply, Script};
use crate::oidc_sign_in::flow::DeviceReason;

pub(crate) struct FakePacer {
    now_ms: AtomicU64,
    pauses: Mutex<Vec<Duration>>,
}

impl FakePacer {
    pub(crate) fn new() -> Self {
        Self {
            now_ms: AtomicU64::new(fake_idp::now_secs() * 1000),
            pauses: Mutex::new(Vec::new()),
        }
    }

    pub(crate) fn pauses_secs(&self) -> Vec<u64> {
        self.pauses
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(Duration::as_secs)
            .collect()
    }
}

#[async_trait::async_trait]
impl Pacer for FakePacer {
    fn now_ms(&self) -> u64 {
        self.now_ms.load(Ordering::SeqCst)
    }

    async fn pause(&self, duration: Duration) {
        self.pauses
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(duration);
        self.now_ms
            .fetch_add(duration.as_millis() as u64, Ordering::SeqCst);
    }
}

pub(crate) fn config(base: &str) -> AuthConfig {
    AuthConfig {
        admin_console_url: "https://console.example".to_string(),
        idp_type: IdpType::Oidc,
        client_id: CLIENT_ID.to_string(),
        discovery_url: Some(base.to_string()),
        tenant_id: None,
        scopes: vec!["openid".to_string(), "offline_access".to_string()],
        redirect_uri: "http://localhost:19284/auth/callback".to_string(),
        token_exchange: None,
    }
}

pub(crate) fn recorder() -> (SignInPromptCallback, Arc<Mutex<Vec<SignInPrompt>>>) {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let sink = seen.clone();
    let callback: SignInPromptCallback = Arc::new(move |prompt| {
        sink.lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(prompt);
    });
    (callback, seen)
}

async fn idp_with(
    device: impl FnOnce(&str) -> Reply,
    token: impl FnOnce(&str) -> Vec<Reply>,
) -> FakeIdp {
    let idp = FakeIdp::start(Script {
        device_endpoint: true,
        device: Reply::pending(),
        token: VecDeque::new(),
    })
    .await;
    idp.replace_script(device(&idp.base), token(&idp.base).into());
    idp
}

async fn run(
    idp: &FakeIdp,
    freshness: LoginFreshness,
    pacer: &FakePacer,
) -> Result<UserTokens, String> {
    let (callback, _) = recorder();
    device_login(
        &config(&idp.base),
        freshness,
        DeviceReason::Ssh,
        &callback,
        pacer,
    )
    .await
}

#[tokio::test]
async fn signs_in_once_the_user_approves_the_code() -> Result<(), String> {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |base| {
            vec![
                Reply::pending(),
                Reply::pending(),
                fake_idp::granted(&fake_idp::good_claims(base)),
            ]
        },
    )
    .await;
    let pacer = FakePacer::new();
    let started = pacer.now_ms();
    let (callback, seen) = recorder();
    let tokens = device_login(
        &config(&idp.base),
        LoginFreshness::Standard,
        DeviceReason::Ssh,
        &callback,
        &pacer,
    )
    .await?;
    assert_eq!(tokens.access_token, "fake-access-1");
    assert_eq!(tokens.refresh_token.as_deref(), Some("fake-refresh-1"));
    assert!(tokens.id_token.is_some());
    assert_eq!(pacer.pauses_secs(), vec![5, 5, 5]);
    let prompts = seen.lock().unwrap_or_else(PoisonError::into_inner).clone();
    let [SignInPrompt::DeviceCode(prompt)] = prompts.as_slice() else {
        return Err(format!("expected one device prompt, got {prompts:?}"));
    };
    assert_eq!(prompt.user_code, "WDJB-MJHT");
    assert_eq!(prompt.verification_uri, format!("{}/activate", idp.base));
    assert_eq!(
        prompt.verification_uri_complete.as_deref(),
        Some(format!("{}/activate?user_code=WDJB-MJHT", idp.base).as_str())
    );
    assert_eq!(prompt.idp_host, "127.0.0.1");
    assert_eq!(prompt.expires_at_ms, started + 900_000);
    assert_eq!(prompt.reason, DeviceReason::Ssh.explanation());
    Ok(())
}

#[tokio::test]
async fn sends_the_client_scopes_and_device_code_grant() -> Result<(), String> {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |base| vec![fake_idp::granted(&fake_idp::good_claims(base))],
    )
    .await;
    run(&idp, LoginFreshness::Standard, &FakePacer::new()).await?;
    let device = idp.requests("/device");
    assert_eq!(device.len(), 1);
    assert_eq!(device[0].method, "POST");
    assert!(
        device[0].body.contains(&format!("client_id={CLIENT_ID}")),
        "{}",
        device[0].body
    );
    assert!(
        device[0].body.contains("scope=openid+offline_access"),
        "{}",
        device[0].body
    );
    let token = idp.requests("/token");
    assert_eq!(token.len(), 1);
    assert!(
        token[0].body.contains("device_code=dev-code-1"),
        "{}",
        token[0].body
    );
    assert!(
        token[0].body.contains("grant-type%3Adevice_code"),
        "{}",
        token[0].body
    );
    Ok(())
}

#[tokio::test]
async fn slow_down_adds_five_seconds_to_every_later_poll() -> Result<(), String> {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |base| {
            vec![
                Reply::error("slow_down"),
                Reply::pending(),
                Reply::error("slow_down"),
                fake_idp::granted(&fake_idp::good_claims(base)),
            ]
        },
    )
    .await;
    let pacer = FakePacer::new();
    run(&idp, LoginFreshness::Standard, &pacer).await?;
    assert_eq!(pacer.pauses_secs(), vec![5, 10, 10, 15]);
    Ok(())
}

#[tokio::test]
async fn the_interval_never_grows_past_the_ceiling() -> Result<(), String> {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 1800, 58),
        |base| {
            vec![
                Reply::error("slow_down"),
                fake_idp::granted(&fake_idp::good_claims(base)),
            ]
        },
    )
    .await;
    let pacer = FakePacer::new();
    run(&idp, LoginFreshness::Standard, &pacer).await?;
    assert_eq!(pacer.pauses_secs(), vec![58, 60]);
    Ok(())
}

#[tokio::test]
async fn an_expired_token_answer_ends_the_sign_in() {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |_| vec![Reply::pending(), Reply::error("expired_token")],
    )
    .await;
    let result = run(&idp, LoginFreshness::Standard, &FakePacer::new()).await;
    assert_eq!(result.err(), Some(String::from(CODE_EXPIRED)));
}

#[tokio::test]
async fn the_code_lifetime_is_enforced_even_if_the_provider_keeps_saying_pending() {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 12, 5),
        |_| Vec::new(),
    )
    .await;
    let pacer = FakePacer::new();
    let result = run(&idp, LoginFreshness::Standard, &pacer).await;
    assert_eq!(result.err(), Some(String::from(CODE_EXPIRED)));
    assert_eq!(pacer.pauses_secs(), vec![5, 5, 5]);
    assert_eq!(idp.requests("/token").len(), 2);
}

#[tokio::test]
async fn a_denied_request_ends_the_sign_in() {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |_| vec![Reply::pending(), Reply::error("access_denied")],
    )
    .await;
    let result = run(&idp, LoginFreshness::Standard, &FakePacer::new()).await;
    assert_eq!(result.err(), Some(String::from(SIGN_IN_DENIED)));
}

#[tokio::test]
async fn an_unexpected_polling_error_ends_the_sign_in() {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |_| vec![Reply::error("invalid_grant")],
    )
    .await;
    let result = run(&idp, LoginFreshness::Standard, &FakePacer::new()).await;
    assert_eq!(
        result.err(),
        Some(String::from("Device sign-in failed: invalid_grant"))
    );
}

#[tokio::test]
async fn a_provider_without_device_sign_in_is_reported_clearly() {
    let idp = FakeIdp::start(Script {
        device_endpoint: false,
        device: Reply::pending(),
        token: VecDeque::new(),
    })
    .await;
    let result = run(&idp, LoginFreshness::Standard, &FakePacer::new()).await;
    assert_eq!(result.err(), Some(String::from(DEVICE_UNSUPPORTED)));
    assert!(idp.requests("/device").is_empty());
}

#[tokio::test]
async fn a_refused_device_authorization_is_reported() {
    let idp = idp_with(|_| Reply::error("unauthorized_client"), |_| Vec::new()).await;
    let result = run(&idp, LoginFreshness::Standard, &FakePacer::new()).await;
    assert_eq!(
        result.err(),
        Some(String::from(
            "The identity provider refused device sign-in for this app: unauthorized_client"
        ))
    );
    assert!(idp.requests("/token").is_empty());
}

async fn granted_with(
    claims: impl FnOnce(&str) -> serde_json::Value,
    freshness: LoginFreshness,
) -> Result<UserTokens, String> {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |base| vec![fake_idp::granted(&claims(base))],
    )
    .await;
    run(&idp, freshness, &FakePacer::new()).await
}

#[tokio::test]
async fn a_token_for_another_audience_is_refused() {
    let result = granted_with(
        |base| {
            let mut claims = fake_idp::good_claims(base);
            claims["aud"] = serde_json::json!("someone-else");
            claims
        },
        LoginFreshness::Standard,
    )
    .await;
    assert!(result.is_err());
}

#[tokio::test]
async fn a_token_from_another_issuer_is_refused() {
    let result = granted_with(
        |base| {
            let mut claims = fake_idp::good_claims(base);
            claims["iss"] = serde_json::json!("https://evil.example");
            claims
        },
        LoginFreshness::Standard,
    )
    .await;
    assert!(result.is_err());
}

#[tokio::test]
async fn an_expired_id_token_is_refused() {
    let result = granted_with(
        |base| {
            let mut claims = fake_idp::good_claims(base);
            claims["exp"] = serde_json::json!(fake_idp::now_secs() - 3600);
            claims
        },
        LoginFreshness::Standard,
    )
    .await;
    assert!(result.is_err());
}

#[tokio::test]
async fn a_grant_without_an_id_token_is_refused() {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        |_| {
            vec![Reply::json(
                200,
                r#"{"access_token":"a","expires_in":3600}"#,
            )]
        },
    )
    .await;
    let result = run(&idp, LoginFreshness::Standard, &FakePacer::new()).await;
    assert!(result.is_err());
}

#[tokio::test]
async fn a_fresh_sign_in_refuses_a_reused_identity_provider_session() {
    let stale = |base: &str| {
        let mut claims = fake_idp::good_claims(base);
        claims["auth_time"] = serde_json::json!(fake_idp::now_secs() - 7200);
        claims
    };
    let fresh = granted_with(stale, LoginFreshness::Fresh).await;
    assert_eq!(
        fresh.err(),
        Some(String::from(desktop_oidc::id_token::STALE_SIGN_IN))
    );
    let standard = granted_with(stale, LoginFreshness::Standard).await;
    assert!(standard.is_ok());
}

async fn entra_grant(issued_for: &'static str, tenant: Option<&str>) -> Result<UserTokens, String> {
    let idp = idp_with(
        |base| fake_idp::device_authorization(base, 900, 5),
        move |base| {
            let mut claims = fake_idp::good_claims(base);
            claims["iss"] = serde_json::json!(format!(
                "https://login.microsoftonline.com/{issued_for}/v2.0"
            ));
            claims["tid"] = serde_json::json!(issued_for);
            vec![fake_idp::granted(&claims)]
        },
    )
    .await;
    idp.advertise_issuer("https://login.microsoftonline.com/{tenantid}/v2.0");
    let mut settings = config(&idp.base);
    settings.tenant_id = tenant.map(str::to_string);
    let (callback, _) = recorder();
    device_login(
        &settings,
        LoginFreshness::Standard,
        DeviceReason::Ssh,
        &callback,
        &FakePacer::new(),
    )
    .await
}

const ENTRA_TENANT: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";

#[tokio::test]
async fn a_device_grant_under_an_entra_template_accepts_only_the_configured_tenant() {
    assert!(entra_grant(ENTRA_TENANT, Some(ENTRA_TENANT)).await.is_ok());
    assert_eq!(
        entra_grant("72f988bf-86f1-41af-91ab-2d7cd011db47", Some(ENTRA_TENANT))
            .await
            .err(),
        Some(String::from(desktop_oidc::id_token::NOT_FOR_THIS_APP))
    );
    assert_eq!(
        entra_grant(ENTRA_TENANT, None).await.err(),
        Some(String::from(desktop_oidc::id_token::TENANT_NOT_CONFIGURED))
    );
}
