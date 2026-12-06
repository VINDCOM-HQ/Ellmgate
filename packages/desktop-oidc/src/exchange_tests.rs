use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::Duration;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use super::*;
use crate::id_token::{
    ISSUER_UNKNOWN, MISMATCHED, NOT_FOR_THIS_APP, STALE_SIGN_IN, SignInChecks,
    TENANT_NOT_CONFIGURED,
};

const CLIENT: &str = "agent";
const NONCE: &str = "n0nce";
const TENANT: &str = "9188040d-6c67-4c5b-b112-36a304b66dad";

struct LocalIdp {
    base: String,
}

fn reply(body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn read_head(stream: &mut std::net::TcpStream) -> String {
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let mut request = Vec::new();
    let mut buffer = [0u8; 4096];
    while let Ok(read) = stream.read(&mut buffer) {
        if read == 0 {
            break;
        }
        request.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&request).to_string();
        if let Some((head, rest)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .and_then(|value| value.trim().parse::<usize>().ok())
                })
                .unwrap_or(0);
            if rest.len() >= length {
                break;
            }
        }
    }
    String::from_utf8_lossy(&request).to_string()
}

impl LocalIdp {
    fn start(issuer: Option<&str>, claims: impl Fn(&str) -> Value + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let base = format!("http://{}", listener.local_addr().expect("address"));
        let issuer = issuer.map(|value| value.replace("{base}", &base));
        let served = base.clone();
        std::thread::spawn(move || {
            for _ in 0..2 {
                let Ok((mut stream, _)) = listener.accept() else {
                    return;
                };
                let request = read_head(&mut stream);
                let body = if request.starts_with("GET ") {
                    let mut document = json!({
                        "authorization_endpoint": format!("{served}/authorize"),
                        "token_endpoint": format!("{served}/token"),
                    });
                    if let Some(issuer) = &issuer {
                        document["issuer"] = Value::String(issuer.clone());
                    }
                    document.to_string()
                } else {
                    let token = format!(
                        "{}.{}.sig",
                        URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256"}"#),
                        URL_SAFE_NO_PAD.encode(claims(&served).to_string())
                    );
                    json!({
                        "access_token": "access",
                        "refresh_token": "refresh",
                        "id_token": token,
                        "expires_in": 3600,
                        "token_type": "Bearer",
                    })
                    .to_string()
                };
                let _ = stream.write_all(reply(&body).as_bytes());
            }
        });
        Self { base }
    }
}

fn good(issuer: &str) -> Value {
    json!({
        "iss": issuer,
        "aud": CLIENT,
        "nonce": NONCE,
        "sub": "user",
        "exp": current_epoch_secs() + 600,
        "auth_time": current_epoch_secs(),
    })
}

fn with(issuer: &str, key: &str, value: Value) -> Value {
    let mut claims = good(issuer);
    claims[key] = value;
    claims
}

fn exchange(idp: &LocalIdp, checks: SignInChecks<'_>) -> Result<OidcTokens, String> {
    let params = AuthorizationParams {
        client_id: CLIENT,
        redirect_uri: "http://127.0.0.1:19284/auth/callback",
        scopes: &[],
        verifier: "verifier",
        state: "state",
        nonce: NONCE,
        sign_in: SignIn::Standard { prompt: None },
    };
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(exchange_code(&idp.base, &params, "code", checks))
        .map_err(|error| error.to_string())
}

#[test]
fn a_token_for_this_app_from_the_discovered_issuer_is_accepted() -> Result<(), String> {
    let idp = LocalIdp::start(Some("{base}"), good);
    let tokens = exchange(&idp, SignInChecks::default())?;
    assert_eq!(tokens.access_token, "access");
    Ok(())
}

#[test]
fn a_token_from_another_issuer_is_refused() {
    let idp = LocalIdp::start(Some("{base}"), |_| good("https://evil.example"));
    assert_eq!(
        exchange(&idp, SignInChecks::default()).err(),
        Some(String::from(NOT_FOR_THIS_APP))
    );
}

#[test]
fn a_token_for_another_audience_is_refused() {
    let idp = LocalIdp::start(Some("{base}"), |base| with(base, "aud", json!("other")));
    assert_eq!(
        exchange(&idp, SignInChecks::default()).err(),
        Some(String::from(NOT_FOR_THIS_APP))
    );
}

#[test]
fn an_expired_token_is_refused() {
    let idp = LocalIdp::start(Some("{base}"), |base| {
        with(base, "exp", json!(current_epoch_secs() - 3600))
    });
    assert_eq!(
        exchange(&idp, SignInChecks::default()).err(),
        Some(String::from(MISMATCHED))
    );
}

#[test]
fn the_nonce_is_still_checked() {
    let idp = LocalIdp::start(Some("{base}"), |base| with(base, "nonce", json!("other")));
    assert_eq!(
        exchange(&idp, SignInChecks::default()).err(),
        Some(String::from(MISMATCHED))
    );
}

#[test]
fn a_reused_sign_in_is_refused_when_a_fresh_one_was_required() {
    let idp = LocalIdp::start(Some("{base}"), |base| {
        with(base, "auth_time", json!(current_epoch_secs() - 7200))
    });
    let checks = SignInChecks {
        tenant: None,
        authenticated_after_secs: Some(current_epoch_secs() - 30),
    };
    assert_eq!(
        exchange(&idp, checks).err(),
        Some(String::from(STALE_SIGN_IN))
    );
}

#[test]
fn a_discovery_document_without_an_issuer_is_refused() {
    let idp = LocalIdp::start(None, good);
    assert_eq!(
        exchange(&idp, SignInChecks::default()).err(),
        Some(String::from(ISSUER_UNKNOWN))
    );
}

fn entra(tenant: &'static str) -> impl Fn(&str) -> Value + Send + 'static {
    move |_| {
        let mut claims = good(&format!("https://login.microsoftonline.com/{tenant}/v2.0"));
        claims["tid"] = json!(tenant);
        claims
    }
}

const ENTRA_TEMPLATE: &str = "https://login.microsoftonline.com/{tenantid}/v2.0";

#[test]
fn an_entra_template_accepts_the_configured_tenant() -> Result<(), String> {
    let idp = LocalIdp::start(Some(ENTRA_TEMPLATE), entra(TENANT));
    let checks = SignInChecks {
        tenant: Some(TENANT),
        authenticated_after_secs: None,
    };
    exchange(&idp, checks).map(|_| ())
}

#[test]
fn an_entra_template_refuses_another_tenant() {
    let idp = LocalIdp::start(
        Some(ENTRA_TEMPLATE),
        entra("72f988bf-86f1-41af-91ab-2d7cd011db47"),
    );
    let checks = SignInChecks {
        tenant: Some(TENANT),
        authenticated_after_secs: None,
    };
    assert_eq!(
        exchange(&idp, checks).err(),
        Some(String::from(NOT_FOR_THIS_APP))
    );
}

#[test]
fn an_entra_template_without_a_configured_tenant_is_refused() {
    let idp = LocalIdp::start(Some(ENTRA_TEMPLATE), entra(TENANT));
    assert_eq!(
        exchange(&idp, SignInChecks::default()).err(),
        Some(String::from(TENANT_NOT_CONFIGURED))
    );
}
