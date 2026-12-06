use super::*;
use secrecy::SecretString;

const CONSOLE_TOKEN: &str = "console-to-gateway-token-0123456789abcdef";
const GATEWAY_TOKEN: &str = "gateway-to-console-token-0123456789abcdef";

fn token(s: &str) -> ConsoleToGatewayToken {
    ConsoleToGatewayToken(SecretString::from(s.to_string()))
}

fn bearer(value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(
        axum::http::header::AUTHORIZATION,
        value.parse().expect("header"),
    );
    headers
}

#[test]
fn service_token_accepts_the_console_bearer() {
    let headers = bearer(&format!("Bearer {CONSOLE_TOKEN}"));
    assert!(require_service_token(&headers, &token(CONSOLE_TOKEN)).is_ok());
}

#[test]
fn service_token_rejects_a_mismatched_bearer() {
    let headers = bearer("Bearer wrong");
    let err = require_service_token(&headers, &token(CONSOLE_TOKEN)).unwrap_err();
    assert!(matches!(err, GatewayError::Unauthenticated));
}

#[test]
fn service_token_rejects_the_gateway_to_console_token() {
    let headers = bearer(&format!("Bearer {GATEWAY_TOKEN}"));
    let err = require_service_token(&headers, &token(CONSOLE_TOKEN)).unwrap_err();
    assert!(matches!(err, GatewayError::Unauthenticated));
}

#[test]
fn service_token_rejects_a_missing_header_or_another_scheme() {
    for headers in [
        HeaderMap::new(),
        bearer(&format!("Basic {CONSOLE_TOKEN}")),
        bearer("Bearer "),
    ] {
        let err = require_service_token(&headers, &token(CONSOLE_TOKEN)).unwrap_err();
        assert!(matches!(err, GatewayError::Unauthenticated));
    }
}

#[test]
fn the_retired_custom_service_header_is_not_accepted() {
    let mut headers = HeaderMap::new();
    headers.insert(
        concat!("x-gateway-", "service-token"),
        CONSOLE_TOKEN.parse().expect("header"),
    );
    let err = require_service_token(&headers, &token(CONSOLE_TOKEN)).unwrap_err();
    assert!(matches!(err, GatewayError::Unauthenticated));
}
