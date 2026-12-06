use axum::http::{HeaderMap, HeaderValue};
use serde_json::json;
use uuid::Uuid;

use super::*;

fn chat_body() -> serde_json::Value {
    json!({ "model": "openai/gpt-4o", "messages": [{ "role": "user", "content": "hi" }] })
}

fn responses_body() -> serde_json::Value {
    json!({ "model": "openai/gpt-4o", "input": "hi" })
}

fn headers_with(name: &'static str, value: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    headers.insert(name, HeaderValue::from_str(value).expect("header value"));
    headers
}

fn chat_session(headers: &HeaderMap) -> Result<Uuid> {
    parse_chat_body(WireMode::OpenAi, headers, chat_body()).map(|(body, _, _)| body.session_id)
}

fn responses_session(headers: &HeaderMap) -> Result<Uuid> {
    parse_responses_body(headers, responses_body()).map(|(body, _)| body.session_id)
}

#[test]
fn a_shared_request_id_never_joins_two_calls_into_one_session() {
    let request_id = Uuid::now_v7().to_string();
    let headers = headers_with("x-request-id", &request_id);
    for parse in [chat_session, responses_session] {
        let first = parse(&headers).expect("first call");
        let second = parse(&headers).expect("second call");
        assert_ne!(first, second);
        assert_ne!(first.to_string(), request_id);
    }
}

#[test]
fn the_unprefixed_session_header_is_not_read() {
    let session = Uuid::now_v7();
    let headers = headers_with("x-session-id", &session.to_string());
    for parse in [chat_session, responses_session] {
        assert_ne!(parse(&headers).expect("parse"), session);
    }
}

#[test]
fn the_ellmgate_session_header_opts_the_call_into_a_session() {
    let session = Uuid::now_v7();
    let headers = headers_with(SESSION_ID_HEADER, &session.to_string());
    for parse in [chat_session, responses_session] {
        assert_eq!(parse(&headers).expect("parse"), session);
    }
}

#[test]
fn a_malformed_ellmgate_session_header_is_refused_with_its_param() {
    let headers = headers_with(SESSION_ID_HEADER, "not-a-uuid");
    for parse in [chat_session, responses_session] {
        let error = parse(&headers).expect_err("malformed header must be refused");
        assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(error.openai_error_param(), Some(SESSION_ID_HEADER));
        assert_eq!(error.openai_error_type(), "invalid_request_error");
    }
}
