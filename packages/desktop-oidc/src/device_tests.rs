use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Duration;

const SHARED_CASES: &str =
    include_str!("../../platform-core/test/fixtures/auth/device-authorization-cases.json");

fn shared() -> serde_json::Value {
    serde_json::from_str(SHARED_CASES).expect("fixture")
}

fn raw_body(body: &serde_json::Value) -> String {
    body.as_str()
        .map(str::to_string)
        .unwrap_or_else(|| body.to_string())
}

#[test]
fn every_shared_authorization_case_has_the_expected_outcome() {
    let fixture = shared();
    for case in fixture["authorizations"].as_array().expect("cases") {
        let name = case["name"].as_str().unwrap_or_default();
        let parsed = parse_device_authorization(&raw_body(&case["body"]), false);
        let expected = &case["expected"];
        if expected == "malformed" {
            assert_eq!(parsed.err(), Some(malformed()), "{name}");
            continue;
        }
        let found = parsed.unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(
            serde_json::json!({
                "deviceCode": found.device_code,
                "userCode": found.user_code,
                "verificationUri": found.verification_uri,
                "verificationUriComplete": found.verification_uri_complete,
                "expiresIn": found.expires_in,
                "interval": found.interval,
            }),
            *expected,
            "{name}"
        );
    }
}

#[test]
fn every_shared_poll_case_has_the_expected_outcome() {
    let fixture = shared();
    for case in fixture["polls"].as_array().expect("cases") {
        let name = case["name"].as_str().unwrap_or_default();
        let status = case["status"].as_u64().unwrap_or_default() as u16;
        let outcome = match classify_poll(status, case["body"].as_str().unwrap_or_default()) {
            Ok(DevicePoll::Granted(_)) => String::from("granted"),
            Ok(DevicePoll::Pending) => String::from("pending"),
            Ok(DevicePoll::SlowDown) => String::from("slow_down"),
            Ok(DevicePoll::Expired) => String::from("expired"),
            Ok(DevicePoll::Denied) => String::from("denied"),
            Err(error) if error == malformed() => String::from("malformed"),
            Err(error) => error,
        };
        assert_eq!(Some(outcome.as_str()), case["expected"].as_str(), "{name}");
    }
}

const AUTHORIZATION: &str = r#"{"device_code":"dev-123","user_code":"WDJB-MJHT","verification_uri":"https://idp.example/device","verification_uri_complete":"https://idp.example/device?user_code=WDJB-MJHT","expires_in":900,"interval":7}"#;

fn serve_once(status: &str, body: &str) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let (sender, receiver) = mpsc::channel();
    std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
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
            let _ = stream.write_all(response.as_bytes());
            let _ = sender.send(String::from_utf8_lossy(&request).to_string());
        }
    });
    (format!("http://{address}/endpoint"), receiver)
}

fn block_on<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(future)
}

#[test]
fn reads_a_well_formed_device_authorization() -> Result<(), String> {
    let found = parse_device_authorization(AUTHORIZATION, false)?;
    assert_eq!(found.device_code, "dev-123");
    assert_eq!(found.user_code, "WDJB-MJHT");
    assert_eq!(found.verification_uri, "https://idp.example/device");
    assert_eq!(
        found.verification_uri_complete.as_deref(),
        Some("https://idp.example/device?user_code=WDJB-MJHT")
    );
    assert_eq!(found.expires_in, 900);
    assert_eq!(found.interval, 7);
    Ok(())
}

#[test]
fn accepts_the_verification_url_spelling_some_providers_use() -> Result<(), String> {
    let google = AUTHORIZATION.replace("\"verification_uri\"", "\"verification_url\"");
    let found = parse_device_authorization(&google, false)?;
    assert_eq!(found.verification_uri, "https://idp.example/device");
    Ok(())
}

#[test]
fn defaults_and_bounds_the_polling_interval_and_lifetime() -> Result<(), String> {
    let unstated = AUTHORIZATION.replace(r#","interval":7"#, "");
    assert_eq!(
        parse_device_authorization(&unstated, false)?.interval,
        DEFAULT_INTERVAL_SECS
    );
    let zero = AUTHORIZATION.replace(r#""interval":7"#, r#""interval":0"#);
    assert_eq!(parse_device_authorization(&zero, false)?.interval, 1);
    let huge = AUTHORIZATION.replace(r#""interval":7"#, r#""interval":86400"#);
    assert_eq!(
        parse_device_authorization(&huge, false)?.interval,
        MAX_INTERVAL_SECS
    );
    let long = AUTHORIZATION.replace(r#""expires_in":900"#, r#""expires_in":86400"#);
    assert_eq!(
        parse_device_authorization(&long, false)?.expires_in,
        MAX_EXPIRES_IN_SECS
    );
    let none = AUTHORIZATION.replace(r#""expires_in":900"#, r#""expires_in":0"#);
    assert!(parse_device_authorization(&none, false).is_err());
    let absent = AUTHORIZATION.replace(r#""expires_in":900,"#, "");
    assert!(parse_device_authorization(&absent, false).is_err());
    Ok(())
}

#[test]
fn refuses_a_verification_address_that_is_not_https() {
    let plain = AUTHORIZATION.replace(
        "\"verification_uri\":\"https://idp.example/device\"",
        "\"verification_uri\":\"http://idp.example/device\"",
    );
    assert!(parse_device_authorization(&plain, false).is_err());
    let script = AUTHORIZATION.replace(
        "\"verification_uri\":\"https://idp.example/device\"",
        "\"verification_uri\":\"javascript:alert(1)\"",
    );
    assert!(parse_device_authorization(&script, false).is_err());
    let oversized = AUTHORIZATION.replace(
        "https://idp.example/device\"",
        &format!("https://idp.example/{}\"", "a".repeat(MAX_URI_LENGTH)),
    );
    assert!(parse_device_authorization(&oversized, false).is_err());
}

#[test]
fn drops_a_complete_link_that_points_somewhere_else() -> Result<(), String> {
    let elsewhere = AUTHORIZATION.replace(
        "https://idp.example/device?user_code",
        "https://phish.example/device?user_code",
    );
    let found = parse_device_authorization(&elsewhere, false)?;
    assert_eq!(found.verification_uri_complete, None);
    assert_eq!(found.verification_uri, "https://idp.example/device");
    Ok(())
}

#[test]
fn refuses_a_user_code_that_could_smuggle_terminal_control_text() {
    let with_code = |code: &str| {
        serde_json::json!({
            "device_code": "dev-123",
            "user_code": code,
            "verification_uri": "https://idp.example/device",
            "expires_in": 900
        })
        .to_string()
    };
    for code in ["", "AB\u{1b}[2J", "AB\nCD", "ABCD<script>", &"A".repeat(65)] {
        assert!(
            parse_device_authorization(&with_code(code), false).is_err(),
            "accepted {code:?}"
        );
    }
    assert!(parse_device_authorization(&with_code("WDJB MJHT"), false).is_ok());
}

#[test]
fn refuses_a_reply_without_a_device_code() {
    let missing = AUTHORIZATION.replace(r#""device_code":"dev-123","#, "");
    assert!(parse_device_authorization(&missing, false).is_err());
    assert!(parse_device_authorization("<html>", false).is_err());
}

#[test]
fn classifies_every_polling_answer() {
    assert!(matches!(
        classify_poll(400, r#"{"error":"authorization_pending"}"#),
        Ok(DevicePoll::Pending)
    ));
    assert!(matches!(
        classify_poll(400, r#"{"error":"slow_down"}"#),
        Ok(DevicePoll::SlowDown)
    ));
    assert!(matches!(
        classify_poll(400, r#"{"error":"expired_token"}"#),
        Ok(DevicePoll::Expired)
    ));
    assert!(matches!(
        classify_poll(400, r#"{"error":"access_denied"}"#),
        Ok(DevicePoll::Denied)
    ));
    assert!(matches!(
        classify_poll(401, r#"{"error":"authorization_pending"}"#),
        Ok(DevicePoll::Pending)
    ));
}

#[test]
fn an_unknown_polling_error_names_only_a_safe_error_code() {
    assert_eq!(
        classify_poll(
            400,
            r#"{"error":"invalid_client","error_description":"secret"}"#
        )
        .err(),
        Some(String::from("Device sign-in failed: invalid_client"))
    );
    assert_eq!(
        classify_poll(400, "{\"error\":\"bad\\u001b[2J\"}").err(),
        Some(String::from("Device sign-in failed: unknown_error"))
    );
    assert_eq!(
        classify_poll(500, "<html>").err(),
        Some(String::from("Device sign-in failed (500)"))
    );
}

#[test]
fn a_granted_poll_carries_the_tokens() {
    let granted = classify_poll(
        200,
        r#"{"access_token":"a","token_type":"Bearer","id_token":"i","refresh_token":"r","expires_in":3600}"#,
    );
    match granted {
        Ok(DevicePoll::Granted(tokens)) => {
            assert_eq!(tokens.access_token, "a");
            assert_eq!(tokens.id_token.as_deref(), Some("i"));
            assert_eq!(tokens.refresh_token.as_deref(), Some("r"));
            assert!(tokens.expires_at > 3600);
        }
        _ => panic!("expected a grant"),
    }
    assert!(classify_poll(200, "{}").is_err());
}

#[test]
fn requests_a_device_code_for_this_client_and_scopes() -> Result<(), String> {
    let (endpoint, request) = serve_once("200 OK", AUTHORIZATION);
    let scopes = vec![String::from("openid"), String::from("offline_access")];
    let found = block_on(request_device_authorization(&endpoint, "tui", &scopes))?;
    assert_eq!(found.user_code, "WDJB-MJHT");
    let sent = request
        .recv_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    assert!(sent.starts_with("POST /endpoint"), "{sent}");
    assert!(sent.contains("client_id=tui"), "{sent}");
    assert!(sent.contains("scope=openid+offline_access"), "{sent}");
    Ok(())
}

#[test]
fn a_refused_device_authorization_is_reported() {
    let (endpoint, _request) = serve_once("400 Bad Request", r#"{"error":"unauthorized_client"}"#);
    let refused = block_on(request_device_authorization(&endpoint, "tui", &[]));
    assert_eq!(
        refused.err(),
        Some(String::from(
            "The identity provider refused device sign-in for this app: unauthorized_client"
        ))
    );
}

#[test]
fn polls_the_token_endpoint_with_the_device_code_grant() -> Result<(), String> {
    let (endpoint, request) = serve_once("400 Bad Request", r#"{"error":"slow_down"}"#);
    let answer = block_on(poll_device_token(&endpoint, "tui", "dev-123"))?;
    assert!(matches!(answer, DevicePoll::SlowDown));
    let sent = request
        .recv_timeout(Duration::from_secs(5))
        .map_err(|e| e.to_string())?;
    assert!(
        sent.contains("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code"),
        "{sent}"
    );
    assert!(sent.contains("device_code=dev-123"), "{sent}");
    assert!(sent.contains("client_id=tui"), "{sent}");
    Ok(())
}
