use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;
use std::time::Duration;

use serde_json::json;

use super::*;

fn serve_once(status: &str, body: String) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let (sender, receiver) = mpsc::channel();
    let status = status.to_string();
    std::thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let mut request = Vec::new();
        let mut buffer = [0u8; 8192];
        while let Ok(read) = stream.read(&mut buffer) {
            if read == 0 {
                break;
            }
            request.extend_from_slice(&buffer[..read]);
            if String::from_utf8_lossy(&request).contains("subject_token_type") {
                break;
            }
        }
        let reply = format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(reply.as_bytes());
        let _ = sender.send(String::from_utf8_lossy(&request).to_string());
    });
    (format!("{base}/api/oidc/token"), receiver)
}

fn google_tokens() -> OidcTokens {
    OidcTokens {
        access_token: String::from("opaque-google-access"),
        refresh_token: Some(String::from("google-refresh")),
        id_token: Some(String::from("google.id.token")),
        expires_at: 1,
    }
}

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(future)
}

#[test]
fn the_id_token_is_exchanged_for_a_console_access_token_and_the_rest_is_kept() {
    let (endpoint, request) = serve_once(
        "200 OK",
        json!({
            "access_token": "console.at.jwt",
            "issued_token_type": ACCESS_TOKEN_TYPE,
            "token_type": "Bearer",
            "expires_in": 900,
        })
        .to_string(),
    );
    let exchanged = run(exchange_for_api_token(
        &ExchangeRequest {
            token_endpoint: &endpoint,
            client_id: "agent-app",
        },
        google_tokens(),
    ))
    .expect("exchanged");
    assert_eq!(exchanged.access_token, "console.at.jwt");
    assert_eq!(exchanged.refresh_token.as_deref(), Some("google-refresh"));
    assert_eq!(exchanged.id_token.as_deref(), Some("google.id.token"));
    assert!(exchanged.expires_at >= current_epoch_secs() + 899);
    let sent = request
        .recv_timeout(Duration::from_secs(5))
        .expect("request");
    let form = sent.split("\r\n\r\n").nth(1).unwrap_or_default();
    for pair in [
        "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Atoken-exchange",
        "client_id=agent-app",
        "subject_token=google.id.token",
        "subject_token_type=urn%3Aietf%3Aparams%3Aoauth%3Atoken-type%3Aid_token",
        "requested_token_type=urn%3Aietf%3Aparams%3Aoauth%3Atoken-type%3Aaccess_token",
    ] {
        assert!(form.contains(pair), "{pair} in {form}");
    }
    assert!(!sent.to_ascii_lowercase().contains("authorization:"));
}

#[test]
fn a_reply_that_is_not_a_bearer_access_token_is_refused() {
    for body in [
        json!({ "access_token": "x", "issued_token_type": "urn:ietf:params:oauth:token-type:id_token", "token_type": "Bearer", "expires_in": 900 }),
        json!({ "access_token": "x", "issued_token_type": ACCESS_TOKEN_TYPE, "token_type": "DPoP-ish", "expires_in": 900 }),
        json!({ "access_token": "", "issued_token_type": ACCESS_TOKEN_TYPE, "token_type": "Bearer", "expires_in": 900 }),
        json!({ "access_token": "x", "issued_token_type": ACCESS_TOKEN_TYPE, "token_type": "Bearer" }),
    ] {
        let (endpoint, _request) = serve_once("200 OK", body.to_string());
        let outcome = run(exchange_for_api_token(
            &ExchangeRequest {
                token_endpoint: &endpoint,
                client_id: "agent-app",
            },
            google_tokens(),
        ));
        assert!(
            matches!(
                outcome,
                Err(TokenError::InvalidResponse | TokenError::WrongTokenType)
            ),
            "{body}"
        );
    }
}

#[test]
fn a_console_refusal_is_a_typed_rejection_and_tokens_without_an_id_token_are_not_sent() {
    let (endpoint, _request) = serve_once(
        "400 Bad Request",
        json!({ "error": "invalid_grant", "error_description": "secret detail" }).to_string(),
    );
    let refused = run(exchange_for_api_token(
        &ExchangeRequest {
            token_endpoint: &endpoint,
            client_id: "agent-app",
        },
        google_tokens(),
    ));
    assert!(
        matches!(&refused, Err(TokenError::Rejected(rejection)) if rejection.is_invalid_grant()),
        "expected an invalid_grant rejection"
    );
    let missing = run(exchange_for_api_token(
        &ExchangeRequest {
            token_endpoint: "https://console.example.com/api/oidc/token",
            client_id: "agent-app",
        },
        OidcTokens {
            id_token: None,
            ..google_tokens()
        },
    ));
    assert!(matches!(missing, Err(TokenError::InvalidResponse)));
}
