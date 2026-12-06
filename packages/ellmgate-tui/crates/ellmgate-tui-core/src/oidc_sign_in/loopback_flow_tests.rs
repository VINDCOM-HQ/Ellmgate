use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpStream};
use std::time::Duration;

use crate::enterprise::LoginFreshness;
use desktop_oidc::id_token::{MISMATCHED, NOT_FOR_THIS_APP, STALE_SIGN_IN, TENANT_NOT_CONFIGURED};
use serde_json::{Value, json};
use tokio::net::TcpListener;

use super::*;
use crate::oidc_sign_in::device::tests::{FakePacer, config, recorder};
use crate::oidc_sign_in::fake_idp::{self, FakeIdp, Reply, Script};
use crate::oidc_sign_in::flow::Surroundings;

const LOCAL: Surroundings = Surroundings {
    ssh: false,
    display: true,
    browser_opener: true,
};

const TENANT: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";
const OTHER_TENANT: &str = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const ENTRA_TEMPLATE: &str = "https://login.microsoftonline.com/{tenantid}/v2.0";

type Claims = dyn Fn(&str) -> Value + Send + Sync;

async fn free_port() -> u16 {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))
        .await
        .expect("bind");
    listener
        .local_addr()
        .map(|address| address.port())
        .unwrap_or(0)
}

fn query(url: &str) -> Vec<(String, String)> {
    reqwest::Url::parse(url)
        .map(|url| url.query_pairs().into_owned().collect())
        .unwrap_or_default()
}

fn value(pairs: &[(String, String)], key: &str) -> String {
    pairs
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.clone())
        .unwrap_or_default()
}

fn deliver_callback(redirect_uri: &str, state: &str) {
    let Ok(target) = reqwest::Url::parse(redirect_uri) else {
        return;
    };
    let port = target.port().unwrap_or(0);
    let path = target.path().to_string();
    let state = state.to_string();
    std::thread::spawn(move || {
        if let Ok(mut stream) = TcpStream::connect((Ipv4Addr::LOCALHOST, port)) {
            let request =
                format!("GET {path}?code=code-1&state={state} HTTP/1.1\r\nHost: x\r\n\r\n");
            let _ = stream.write_all(request.as_bytes());
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let mut sink = Vec::new();
            let _ = stream.read_to_end(&mut sink);
        }
    });
}

fn completing_browser<'a>(
    idp: &'a FakeIdp,
    claims: &'a Claims,
    opened: &'a std::sync::Mutex<Vec<String>>,
) -> impl Fn(&str) -> bool + Send + Sync + 'a {
    move |url: &str| {
        opened
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(url.to_string());
        let pairs = query(url);
        let mut token = claims(&idp.base);
        token["nonce"] = json!(value(&pairs, "nonce"));
        idp.replace_script(
            Reply::pending(),
            VecDeque::from([fake_idp::granted(&token)]),
        );
        deliver_callback(&value(&pairs, "redirect_uri"), &value(&pairs, "state"));
        true
    }
}

struct Attempt<'a> {
    claims: &'a Claims,
    freshness: LoginFreshness,
    tenant: Option<&'a str>,
    advertised_issuer: Option<&'a str>,
    redirect_host: &'a str,
}

impl<'a> Attempt<'a> {
    fn standard(claims: &'a Claims) -> Self {
        Self {
            claims,
            freshness: LoginFreshness::Standard,
            tenant: None,
            advertised_issuer: None,
            redirect_host: "127.0.0.1",
        }
    }
}

async fn loopback_sign_in(attempt: Attempt<'_>) -> (Result<UserTokens, String>, Vec<String>) {
    let idp = FakeIdp::start(Script {
        device_endpoint: false,
        device: Reply::pending(),
        token: VecDeque::new(),
    })
    .await;
    if let Some(issuer) = attempt.advertised_issuer {
        idp.advertise_issuer(issuer);
    }
    let port = free_port().await;
    let mut settings = config(&idp.base);
    settings.redirect_uri = format!("http://{}:{port}/auth/callback", attempt.redirect_host);
    settings.tenant_id = attempt.tenant.map(str::to_string);
    let opened = std::sync::Mutex::new(Vec::new());
    let browser = completing_browser(&idp, attempt.claims, &opened);
    let pacer = FakePacer::new();
    let (callback, _) = recorder();
    let environment = LoginEnvironment {
        setting: Some(String::from("loopback")),
        surroundings: LOCAL,
        ports: &[port],
        pacer: &pacer,
        open_browser: &browser,
    };
    let outcome = tokio::time::timeout(
        Duration::from_secs(5),
        login_with(&settings, attempt.freshness, callback, environment),
    )
    .await
    .unwrap_or_else(|_| Err(String::from("timed out")));
    let urls = opened
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    (outcome, urls)
}

fn good(base: &str) -> Value {
    fake_idp::good_claims(base)
}

fn entra(tenant: &'static str) -> impl Fn(&str) -> Value + Send + Sync {
    move |_| {
        let mut claims = good("");
        claims["iss"] = json!(format!("https://login.microsoftonline.com/{tenant}/v2.0"));
        claims["tid"] = json!(tenant);
        claims
    }
}

#[tokio::test]
async fn a_loopback_token_for_this_app_from_the_discovered_issuer_signs_in() {
    let (outcome, _) = loopback_sign_in(Attempt::standard(&good)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
}

#[tokio::test]
async fn a_loopback_token_from_another_issuer_is_refused() {
    let claims = |base: &str| {
        let mut claims = good(base);
        claims["iss"] = json!("https://evil.example");
        claims
    };
    let (outcome, _) = loopback_sign_in(Attempt::standard(&claims)).await;
    assert_eq!(outcome.err(), Some(String::from(NOT_FOR_THIS_APP)));
}

#[tokio::test]
async fn a_loopback_token_for_another_audience_is_refused() {
    let claims = |base: &str| {
        let mut claims = good(base);
        claims["aud"] = json!("someone-else");
        claims
    };
    let (outcome, _) = loopback_sign_in(Attempt::standard(&claims)).await;
    assert_eq!(outcome.err(), Some(String::from(NOT_FOR_THIS_APP)));
}

#[tokio::test]
async fn an_expired_loopback_token_is_refused() {
    let claims = |base: &str| {
        let mut claims = good(base);
        claims["exp"] = json!(fake_idp::now_secs() - 3600);
        claims
    };
    let (outcome, _) = loopback_sign_in(Attempt::standard(&claims)).await;
    assert_eq!(outcome.err(), Some(String::from(MISMATCHED)));
}

#[tokio::test]
async fn a_forced_loopback_sign_in_refuses_a_reused_identity_provider_session() {
    let claims = |base: &str| {
        let mut claims = good(base);
        claims["auth_time"] = json!(fake_idp::now_secs() - 7200);
        claims
    };
    let fresh = Attempt {
        freshness: LoginFreshness::Fresh,
        ..Attempt::standard(&claims)
    };
    let (outcome, _) = loopback_sign_in(fresh).await;
    assert_eq!(outcome.err(), Some(String::from(STALE_SIGN_IN)));
    let (standard, _) = loopback_sign_in(Attempt::standard(&claims)).await;
    assert!(standard.is_ok(), "{standard:?}");
}

#[tokio::test]
async fn an_entra_template_accepts_a_token_from_the_configured_tenant() {
    let claims = entra(TENANT);
    let attempt = Attempt {
        tenant: Some(TENANT),
        advertised_issuer: Some(ENTRA_TEMPLATE),
        ..Attempt::standard(&claims)
    };
    let (outcome, _) = loopback_sign_in(attempt).await;
    assert!(outcome.is_ok(), "{outcome:?}");
}

#[tokio::test]
async fn an_entra_template_refuses_a_token_from_another_tenant() {
    let claims = entra(OTHER_TENANT);
    let attempt = Attempt {
        tenant: Some(TENANT),
        advertised_issuer: Some(ENTRA_TEMPLATE),
        ..Attempt::standard(&claims)
    };
    let (outcome, _) = loopback_sign_in(attempt).await;
    assert_eq!(outcome.err(), Some(String::from(NOT_FOR_THIS_APP)));
}

#[tokio::test]
async fn an_entra_template_without_a_configured_tenant_is_refused() {
    let claims = entra(TENANT);
    let attempt = Attempt {
        advertised_issuer: Some(ENTRA_TEMPLATE),
        ..Attempt::standard(&claims)
    };
    let (outcome, _) = loopback_sign_in(attempt).await;
    assert_eq!(outcome.err(), Some(String::from(TENANT_NOT_CONFIGURED)));
}

#[tokio::test]
async fn a_localhost_redirect_is_sent_to_the_identity_provider_as_127_0_0_1() {
    let attempt = Attempt {
        redirect_host: "localhost",
        ..Attempt::standard(&good)
    };
    let (outcome, urls) = loopback_sign_in(attempt).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    let redirect = value(&query(&urls[0]), "redirect_uri");
    assert!(
        redirect.starts_with("http://127.0.0.1:") && redirect.ends_with("/auth/callback"),
        "{redirect}"
    );
}
