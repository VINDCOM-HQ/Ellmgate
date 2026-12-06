use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};

use super::*;

enum TokenReply {
    Status(u16, &'static str),
    Hangup,
}

fn read_request(stream: &mut TcpStream) -> String {
    let mut buffer = [0u8; 8192];
    let read = stream.read(&mut buffer).unwrap_or(0);
    String::from_utf8_lossy(&buffer[..read]).to_string()
}

fn http(status: u16, body: &str) -> String {
    format!(
        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

fn local_idp(reply: TokenReply) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let served = base.clone();
    std::thread::spawn(move || {
        for _ in 0..2 {
            let Ok((mut stream, _)) = listener.accept() else {
                return;
            };
            let request = read_request(&mut stream);
            if request.starts_with("GET ") {
                let document = format!(
                    r#"{{"authorization_endpoint":"{served}/authorize","token_endpoint":"{served}/token"}}"#
                );
                let _ = stream.write_all(http(200, &document).as_bytes());
                continue;
            }
            match reply {
                TokenReply::Status(status, body) => {
                    let _ = stream.write_all(http(status, body).as_bytes());
                }
                TokenReply::Hangup => drop(stream),
            }
        }
    });
    format!("{base}/.well-known/openid-configuration")
}

fn run<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(future)
}

fn refresh(discovery_url: &str) -> Result<OidcTokens, TokenError> {
    run(refresh_tokens(&RefreshRequest {
        discovery_url,
        client_id: "client",
        scopes: &[String::from("openid")],
        refresh_token: "refresh-token",
        previous_id_token: Some("previous-id"),
    }))
}

#[test]
fn a_successful_refresh_keeps_the_previous_tokens_the_idp_did_not_rotate() {
    let discovery = local_idp(TokenReply::Status(
        200,
        r#"{"access_token":"fresh","token_type":"Bearer"}"#,
    ));
    let tokens = refresh(&discovery).expect("refreshed");
    assert_eq!(tokens.access_token, "fresh");
    assert_eq!(tokens.refresh_token.as_deref(), Some("refresh-token"));
    assert_eq!(tokens.id_token.as_deref(), Some("previous-id"));
}

#[test]
fn an_idp_answer_is_a_typed_rejection_without_the_body() {
    let discovery = local_idp(TokenReply::Status(
        400,
        r#"{"error":"invalid_grant","error_description":"secret detail"}"#,
    ));
    let Some(TokenError::Rejected(rejection)) = refresh(&discovery).err() else {
        panic!("expected a rejection");
    };
    assert_eq!(rejection.status, 400);
    assert_eq!(rejection.error, "invalid_grant");
    assert!(!format!("{rejection:?}").contains("secret detail"));
    let unavailable = local_idp(TokenReply::Status(503, "{}"));
    assert!(matches!(
        refresh(&unavailable).err(),
        Some(TokenError::Rejected(rejection)) if rejection.status == 503 && rejection.error == "unknown_error"
    ));
}

#[test]
fn a_refreshed_id_token_that_cannot_be_matched_to_the_sign_in_is_refused() {
    let discovery = local_idp(TokenReply::Status(
        200,
        r#"{"access_token":"fresh","token_type":"Bearer","id_token":"a.b.c"}"#,
    ));
    assert!(matches!(
        refresh(&discovery).err(),
        Some(TokenError::IdToken(_))
    ));
}

#[test]
fn a_connection_dropped_after_the_request_was_sent_is_indeterminate() {
    let discovery = local_idp(TokenReply::Hangup);
    assert_eq!(refresh(&discovery).err(), Some(TokenError::Indeterminate));
}

#[test]
fn an_unparseable_success_is_an_invalid_response() {
    let discovery = local_idp(TokenReply::Status(200, "not json"));
    assert_eq!(refresh(&discovery).err(), Some(TokenError::InvalidResponse));
}

#[test]
fn an_unreachable_idp_never_received_the_refresh_token() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    drop(listener);
    assert_eq!(
        refresh(&format!(
            "http://{address}/.well-known/openid-configuration"
        ))
        .err(),
        Some(TokenError::NotSent)
    );
}

#[test]
fn the_message_never_carries_the_identity_provider_body() {
    let rejection = crate::refusal::Rejection::from_reply(
        400,
        r#"{"error":"invalid_grant","error_description":"x"}"#,
    );
    assert_eq!(
        TokenError::Rejected(rejection).to_string(),
        "The identity provider refused the token request (400: invalid_grant)"
    );
    assert_eq!(
        TokenError::NotSent.to_string(),
        "Could not reach the identity provider"
    );
}

#[test]
fn only_a_request_that_was_never_sent_may_present_the_refresh_token_again() {
    assert!(TokenError::NotSent.may_resend_refresh_token());
    for error in [
        TokenError::Indeterminate,
        TokenError::InvalidResponse,
        TokenError::WrongTokenType,
        TokenError::IdToken(String::from("x")),
        TokenError::Rejected(crate::refusal::Rejection::from_reply(503, "{}")),
    ] {
        assert!(!error.may_resend_refresh_token(), "{error:?}");
    }
}

#[test]
fn the_refresh_policy_retries_only_an_unsent_request_and_names_a_refusal() {
    assert_eq!(
        next_after(&TokenError::NotSent, Source::Community),
        RefreshNext::RetryLater
    );
    assert_eq!(
        next_after(&TokenError::Indeterminate, Source::Community),
        RefreshNext::SignInAgain
    );
    let refused = TokenError::Rejected(crate::refusal::Rejection::from_reply(
        400,
        r#"{"error":"access_denied","reason":"account_refused"}"#,
    ));
    assert_eq!(
        next_after(&refused, Source::Community),
        RefreshNext::AccountRefused
    );
    assert_eq!(
        next_after(&refused, Source::Enterprise),
        RefreshNext::SignInAgain
    );
}
