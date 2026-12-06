use ellmgate_gateway::providers::ProviderError;
use ellmgate_gateway::providers::responses::ResponsesStreamState;
use ellmgate_gateway::providers::upstream_error::{
    ErrorDialect, UpstreamError, UpstreamRejection, reported_failure,
};
use reqwest::StatusCode;

use crate::capture::{capture, install};

fn refused(dialect: ErrorDialect, status: StatusCode, body: &str) -> ProviderError {
    UpstreamRejection::new(status, None, UpstreamError::parse(dialect, body.as_bytes()))
        .into_provider_error("test")
}

#[test]
fn a_stream_failure_logs_the_code_but_never_the_message_or_the_raw_event() {
    install();
    let logs = capture();
    let mut failed = ResponsesStreamState::default();
    let events = failed.handle(
        r#"{"type":"error","error":{"code":"server_error","message":"secret user text","param":"input"}}"#,
        "test",
    );
    assert!(matches!(events.as_slice(), [Err(_)]), "{events:?}");
    let mut state = ResponsesStreamState::default();
    let _ = state.handle(
        r#"{"type":"response.some_new_event","delta":"secret user text"}"#,
        "test",
    );
    let text = logs.text();
    assert!(text.contains("server_error"), "{text}");
    assert!(text.contains("input"), "{text}");
    assert!(!text.contains("secret user text"), "{text}");
}

#[test]
fn a_refusal_logs_status_code_type_and_param_but_never_the_message() {
    install();
    let logs = capture();
    let body = r#"{"error":{"message":"secret prompt text sk-live-123","type":"invalid_request_error","param":"messages","code":"invalid_value"}}"#;
    let _ = refused(ErrorDialect::OpenAi, StatusCode::BAD_REQUEST, body);
    let unstructured = "upstream proxy said: secret prompt text sk-live-123";
    let _ = refused(ErrorDialect::OpenAi, StatusCode::BAD_GATEWAY, unstructured);
    let streamed = UpstreamError::parse(
        ErrorDialect::Anthropic,
        br#"{"type":"error","error":{"type":"api_error","message":"secret prompt text sk-live-123"}}"#,
    );
    let _ = reported_failure("test", &streamed);
    let text = logs.text();
    assert!(text.contains("invalid_value"), "{text}");
    assert!(text.contains("invalid_request_error"), "{text}");
    assert!(text.contains("messages"), "{text}");
    assert!(text.contains("400"), "{text}");
    assert!(text.contains("502"), "{text}");
    assert!(text.contains("api_error"), "{text}");
    assert!(!text.contains("secret prompt text"), "{text}");
    assert!(!text.contains("sk-live-123"), "{text}");
}
