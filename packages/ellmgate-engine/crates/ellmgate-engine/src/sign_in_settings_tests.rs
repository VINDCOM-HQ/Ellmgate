use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;
use crate::config_signature::PublicKey;
use crate::enrollment::test_console::{
    DEPLOYMENT, Envelope, envelope_for, sign_envelope, signing_public_key,
};

const FIXTURE: &str =
    include_str!("../../../../platform-core/test/fixtures/auth/sign-in-settings.json");
const NONCE: &str = "sLGys7S1tre4ubq7vL2-vwAAAAAAAAAA";

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).expect("fixture")
}

fn console(url: &str) -> AdminConsole {
    AdminConsole::parse(url).expect("console")
}

fn anchor() -> TrustAnchor {
    let (kid, public_key) = signing_public_key();
    TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(PublicKey { kid, public_key })
    }
}

fn header_for(typ: &str, user_id: &str, nonce: &str, body: &str) -> String {
    sign_envelope(&envelope_for(
        &Envelope {
            typ,
            version: "sign-in-settings-v1",
            user_id,
            nonce: Some(nonce),
            audience: "unused",
            ttl: 300,
        },
        body,
    ))
}

fn signed(body: &str) -> String {
    header_for("sign_in_settings", "sign-in", NONCE, body)
}

fn verify_with(
    header: Option<&str>,
    body: &str,
    console_url: &str,
    allow_loopback_http: bool,
) -> Result<SignInSettings, Failure> {
    let anchor = anchor();
    let console = console(console_url);
    verify_document(&Verification {
        header,
        raw_body: body,
        anchor: &anchor,
        nonce: NONCE,
        console: &console,
        now_seconds: crate::clock::now_ms() / 1000,
        allow_loopback_http,
    })
}

fn document(index: usize, set: &str) -> Value {
    fixture()[set][index]["document"].clone()
}

#[test]
fn every_valid_shared_fixture_verifies_and_round_trips() {
    for case in fixture()["valid"].as_array().expect("valid") {
        let body = case["document"].to_string();
        let console_url = case["document"]["consoleUrl"].as_str().expect("console");
        let settings = verify_with(Some(&signed(&body)), &body, console_url, false)
            .unwrap_or_else(|failure| panic!("{}: {failure:?}", case["name"]));
        assert_eq!(
            serde_json::to_value(&settings).expect("settings"),
            case["document"],
            "{}",
            case["name"]
        );
    }
}

#[test]
fn every_invalid_shared_fixture_is_refused_even_when_signed() {
    for case in fixture()["invalid"].as_array().expect("invalid") {
        let body = case["document"].to_string();
        let console_url = case["document"]["consoleUrl"].as_str().expect("console");
        assert_eq!(
            verify_with(Some(&signed(&body)), &body, console_url, false).err(),
            Some(Failure::Unverified),
            "{}",
            case["name"]
        );
    }
}

#[test]
fn the_signature_must_be_the_pinned_key_answering_this_request() {
    let body = document(0, "valid").to_string();
    let url = "https://console.example.com";
    for header in [
        None,
        Some(header_for(
            "sign_in_settings",
            "sign-in",
            "another-nonce-value-0000",
            &body,
        )),
        Some(header_for("config", "sign-in", NONCE, &body)),
        Some(header_for("sign_in_settings", "someone", NONCE, &body)),
        Some(String::from("not.a-signature")),
    ] {
        assert_eq!(
            verify_with(header.as_deref(), &body, url, false).err(),
            Some(Failure::Unverified)
        );
    }
    let tampered = body.replace("ellmgate-desktop", "attacker-client");
    assert_eq!(
        verify_with(Some(&signed(&body)), &tampered, url, false).err(),
        Some(Failure::Unverified)
    );
}

#[test]
fn settings_for_another_console_are_refused() {
    let body = document(0, "valid").to_string();
    assert_eq!(
        verify_with(
            Some(&signed(&body)),
            &body,
            "https://other.example.com",
            false
        )
        .err(),
        Some(Failure::ConsoleMismatch)
    );
}

#[test]
fn plain_http_is_accepted_only_for_a_loopback_console_when_allowed() {
    let mut local = document(0, "valid");
    local["consoleUrl"] = json!("http://127.0.0.1:5173");
    local["issuer"] = json!("http://127.0.0.1:5173");
    let body = local.to_string();
    let header = signed(&body);
    assert_eq!(
        verify_with(Some(&header), &body, "http://127.0.0.1:5173", false).err(),
        Some(Failure::Unverified)
    );
    assert!(verify_with(Some(&header), &body, "http://127.0.0.1:5173", true).is_ok());
}

#[test]
fn refusals_map_to_house_errors() {
    for (failure, code, status) in [
        (Failure::NotEnrolled, "enrolled_device_required", 403),
        (Failure::ConsoleInvalid, "console_misconfigured", 502),
        (
            Failure::Unavailable { retry_after: None },
            "console_unavailable",
            503,
        ),
        (Failure::TooLarge, "console_response_too_large", 502),
        (Failure::Unverified, "sign_in_settings_unverified", 502),
        (Failure::ConsoleMismatch, "console_mismatch", 409),
        (Failure::TrustSetAside, "trust_store_set_aside", 403),
        (Failure::EnrolledElsewhere, "enrolled_console_mismatch", 409),
        (Failure::PolicyInvalid, "machine_policy_invalid", 409),
        (
            Failure::TrustUnavailable,
            "enrollment_state_unavailable",
            503,
        ),
    ] {
        let error = failure.error();
        assert_eq!(error.code().as_str(), code);
        assert_eq!(error.status().as_u16(), status);
    }
    let response = Failure::Unavailable {
        retry_after: Some(12),
    }
    .error()
    .into_response();
    assert_eq!(response.headers()["retry-after"], "12");
}

#[test]
fn only_an_authenticated_local_caller_without_an_origin_is_served() {
    let mut browser = HeaderMap::new();
    browser.insert("origin", HeaderValue::from_static("https://evil.example"));
    assert_eq!(
        refusal(TrustedLocalTransport(false), &HeaderMap::new()).map(|error| error.code()),
        Some(ErrorCode::LocalTransportRequired)
    );
    assert_eq!(
        refusal(TrustedLocalTransport(true), &browser).map(|error| error.code()),
        Some(ErrorCode::OriginForbidden)
    );
    assert!(refusal(TrustedLocalTransport(true), &HeaderMap::new()).is_none());
}

async fn serve_once(response: String) -> (String, tokio::task::JoinHandle<String>) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    let handle = tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return String::new();
        };
        let mut buffer = [0u8; 4096];
        let read = stream.read(&mut buffer).await.unwrap_or(0);
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
        String::from_utf8_lossy(&buffer[..read]).to_string()
    });
    (format!("http://{address}"), handle)
}

fn client() -> reqwest::Client {
    crate::enrollment::client::configured(reqwest::Client::builder())
        .build()
        .expect("client")
}

#[tokio::test]
async fn the_request_carries_the_nonce_and_returns_the_signed_body() {
    let body = r#"{"x":1}"#;
    let (base, server) = serve_once(format!(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nx-ellmgate-config-signature: sig\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ))
    .await;
    let outcome = fetch(&client(), &console(&base), NONCE, 0).await;
    let raw = server.await.expect("server").to_ascii_lowercase();
    assert_eq!(outcome, Ok((Some(String::from("sig")), String::from(body))));
    assert!(raw.starts_with("get /api/v1/device/sign-in-settings http/1.1"));
    assert!(raw.contains(&format!(
        "x-ellmgate-config-nonce: {}",
        NONCE.to_ascii_lowercase()
    )));
    assert!(!raw.contains("authorization:"));
}

#[tokio::test]
async fn a_redirect_is_not_followed_and_an_oversized_reply_is_refused() {
    let (base, server) = serve_once(String::from(
        "HTTP/1.1 302 Found\r\nLocation: https://evil.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
    ))
    .await;
    assert_eq!(
        fetch(&client(), &console(&base), NONCE, 0).await,
        Err(Failure::ConsoleInvalid)
    );
    let _ = server.await;
    let large = "x".repeat(MAX_DOCUMENT_BYTES + 1);
    let (base, server) = serve_once(format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{large}",
        large.len()
    ))
    .await;
    assert_eq!(
        fetch(&client(), &console(&base), NONCE, 0).await,
        Err(Failure::TooLarge)
    );
    let _ = server.await;
}

#[tokio::test]
async fn an_unavailable_console_passes_on_a_capped_retry_after() {
    let (base, server) = serve_once(String::from(
        "HTTP/1.1 503 Service Unavailable\r\nRetry-After: 999999\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
    ))
    .await;
    assert_eq!(
        fetch(&client(), &console(&base), NONCE, 0).await,
        Err(Failure::Unavailable {
            retry_after: Some(MAX_RETRY_AFTER_SECONDS)
        })
    );
    let _ = server.await;
}

struct FixedTrust {
    console: Option<&'static str>,
    enrolled_console: Option<&'static str>,
    resolution: fn() -> anyhow::Result<Resolution>,
}

impl TrustSource for FixedTrust {
    fn console(&self) -> Result<Option<AdminConsole>, InvalidAdminConsole> {
        self.console.map(AdminConsole::parse).transpose()
    }

    fn enrolled_console(&self) -> Option<String> {
        self.enrolled_console.map(str::to_string)
    }

    async fn resolve(&self, _: &AdminConsole) -> anyhow::Result<Resolution> {
        (self.resolution)()
    }
}

fn no_anchor(trust_set_aside: bool) -> Resolution {
    Resolution {
        anchor: None,
        expected_deployment: None,
        first_use_allowed: false,
        trust_set_aside,
    }
}

async fn served(source: &FixedTrust) -> (u16, String) {
    let response = serve(TrustedLocalTransport(true), &HeaderMap::new(), source).await;
    let code = response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    (response.status().as_u16(), code)
}

const CONFIGURED: &str = "http://127.0.0.1:5000";
const ENROLLED_ELSEWHERE: &str = "http://localhost:5000";

#[tokio::test]
async fn get_sign_in_settings_explains_a_set_aside_trust_store() {
    let source = FixedTrust {
        console: Some(CONFIGURED),
        enrolled_console: None,
        resolution: || Ok(no_anchor(true)),
    };
    assert_eq!(
        served(&source).await,
        (403, String::from("trust_store_set_aside"))
    );
}

#[tokio::test]
async fn get_sign_in_settings_explains_an_enrolment_with_another_console() {
    let source = FixedTrust {
        console: Some(CONFIGURED),
        enrolled_console: Some(ENROLLED_ELSEWHERE),
        resolution: || Ok(no_anchor(true)),
    };
    assert_eq!(
        served(&source).await,
        (409, String::from("enrolled_console_mismatch"))
    );
    let same = FixedTrust {
        enrolled_console: Some(CONFIGURED),
        resolution: || Ok(no_anchor(false)),
        ..source
    };
    assert_eq!(
        served(&same).await,
        (403, String::from("enrolled_device_required"))
    );
}

#[tokio::test]
async fn get_sign_in_settings_maps_trust_resolution_errors() {
    for (resolution, status, code) in [
        (
            (|| Err(anyhow::Error::new(crate::config_trust::PolicyUnusable)))
                as fn() -> anyhow::Result<Resolution>,
            409,
            "machine_policy_invalid",
        ),
        (
            || Err(crate::config_trust::bot_trust_unpinned_for_tests()),
            403,
            "enrolled_device_required",
        ),
        (
            || Err(anyhow::anyhow!("the trust store could not be read")),
            503,
            "enrollment_state_unavailable",
        ),
    ] {
        let source = FixedTrust {
            console: Some(CONFIGURED),
            enrolled_console: None,
            resolution,
        };
        assert_eq!(served(&source).await, (status, String::from(code)));
    }
}

#[tokio::test]
async fn get_sign_in_settings_without_a_console_is_not_enrolled() {
    let source = FixedTrust {
        console: None,
        enrolled_console: None,
        resolution: || Ok(no_anchor(true)),
    };
    assert_eq!(
        served(&source).await,
        (403, String::from("enrolled_device_required"))
    );
}

#[tokio::test]
async fn a_pinned_anchor_from_the_resolver_is_used_as_it_is() {
    let console = console(CONFIGURED);
    let pinned = anchor();
    let resolution = Resolution {
        anchor: Some(pinned.clone()),
        ..no_anchor(false)
    };
    assert_eq!(
        anchor_from(Ok(resolution), &console, Some(ENROLLED_ELSEWHERE)),
        Ok(pinned)
    );
    let empty = Resolution {
        anchor: Some(TrustAnchor {
            keys: Vec::new(),
            ..anchor()
        }),
        ..no_anchor(false)
    };
    assert_eq!(
        anchor_from(Ok(empty), &console, None),
        Err(Failure::NotEnrolled)
    );
}
