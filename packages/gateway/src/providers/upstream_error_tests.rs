use std::time::Duration;

use reqwest::StatusCode;

use super::{ErrorDialect, UpstreamError, UpstreamRejection, reported_failure};
use crate::providers::{ProviderError, UpstreamFault};

fn refused(dialect: ErrorDialect, status: StatusCode, body: &str) -> ProviderError {
    UpstreamRejection::new(status, None, UpstreamError::parse(dialect, body.as_bytes()))
        .into_provider_error("test")
}

#[test]
fn each_dialect_reads_its_own_error_shape() {
    let openai = UpstreamError::parse(
        ErrorDialect::OpenAi,
        br#"{"error":{"message":"m","type":"invalid_request_error","param":"messages","code":"invalid_value"}}"#,
    );
    assert_eq!(openai.code(), Some("invalid_value"));
    assert_eq!(openai.kind(), Some("invalid_request_error"));
    assert_eq!(openai.param(), Some("messages"));

    let numeric = UpstreamError::parse(
        ErrorDialect::OpenAi,
        br#"{"error":{"message":"m","code":429}}"#,
    );
    assert_eq!(numeric.code(), Some("429"));

    let anthropic = UpstreamError::parse(
        ErrorDialect::Anthropic,
        br#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
    );
    assert_eq!(anthropic.kind(), Some("overloaded_error"));
    assert_eq!(anthropic.code(), None);

    let google = UpstreamError::parse(
        ErrorDialect::Google,
        br#"{"error":{"code":400,"message":"m","status":"INVALID_ARGUMENT"}}"#,
    );
    assert_eq!(google.code(), Some("INVALID_ARGUMENT"));
    let streamed = UpstreamError::parse(
        ErrorDialect::Google,
        br#"[{"error":{"code":400,"message":"m","status":"FAILED_PRECONDITION"}}]"#,
    );
    assert_eq!(streamed.code(), Some("FAILED_PRECONDITION"));

    let cohere = UpstreamError::parse(ErrorDialect::Cohere, br#"{"id":"x","message":"m"}"#);
    assert_eq!(cohere, UpstreamError::from_service(None, Some("m")));
}

#[test]
fn a_body_that_is_not_the_dialects_shape_carries_nothing() {
    for (dialect, body) in [
        (ErrorDialect::OpenAi, "prompt is too long: 300000 tokens"),
        (
            ErrorDialect::OpenAi,
            r#"{"message":"maximum context length"}"#,
        ),
        (ErrorDialect::Anthropic, r#"{"error":"prompt is too long"}"#),
        (ErrorDialect::Google, "<html>bad gateway</html>"),
    ] {
        let error = UpstreamError::parse(dialect, body.as_bytes());
        assert_eq!(error, UpstreamError::default(), "{body}");
        assert!(!error.signals_context_overflow(), "{body}");
    }
}

#[test]
fn identifiers_that_read_like_text_are_not_kept() {
    let error = UpstreamError::parse(
        ErrorDialect::OpenAi,
        br#"{"error":{"message":"m","type":"user said: my secret","param":"a\nb","code":"ok_code"}}"#,
    );
    assert_eq!(error.code(), Some("ok_code"));
    assert_eq!(error.kind(), None);
    assert_eq!(error.param(), None);
}

#[test]
fn each_providers_overflow_400_is_classified_once_in_the_adapter() {
    for (dialect, body) in [
        (
            ErrorDialect::OpenAi,
            r#"{"error":{"message":"This model's maximum context length is 8192 tokens.","type":"invalid_request_error","param":"messages","code":"context_length_exceeded"}}"#,
        ),
        (
            ErrorDialect::OpenAi,
            r#"{"error":{"message":"Your input exceeds the context window of this model.","type":"invalid_request_error","param":"input","code":null}}"#,
        ),
        (
            ErrorDialect::Anthropic,
            r#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}"#,
        ),
        (
            ErrorDialect::Google,
            r#"{"error":{"code":400,"message":"The input token count (2000000) exceeds the maximum number of tokens allowed (1048576).","status":"INVALID_ARGUMENT"}}"#,
        ),
        (
            ErrorDialect::Google,
            r#"[{"error":{"code":400,"message":"The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).","status":"INVALID_ARGUMENT"}}]"#,
        ),
        (
            ErrorDialect::Cohere,
            r#"{"id":"x","message":"too many tokens: size limit exceeded"}"#,
        ),
    ] {
        assert!(
            matches!(
                refused(dialect, StatusCode::BAD_REQUEST, body),
                ProviderError::ContextWindowExceeded
            ),
            "{body}"
        );
    }
    let payload_too_large = r#"{"error":{"code":"context_length_exceeded","message":"x"}}"#;
    assert!(matches!(
        refused(
            ErrorDialect::OpenAi,
            StatusCode::PAYLOAD_TOO_LARGE,
            payload_too_large
        ),
        ProviderError::ContextWindowExceeded
    ));
}

#[test]
fn throttling_that_mentions_tokens_is_not_an_overflow() {
    for (code, message) in [
        (
            Some("ThrottlingException"),
            "Too many tokens, please wait before trying again.",
        ),
        (None, "Too many tokens per minute: rate exceeded"),
    ] {
        assert!(!UpstreamError::from_service(code, Some(message)).signals_context_overflow());
    }
    assert!(
        UpstreamError::from_service(
            Some("ValidationException"),
            Some("Too many tokens in the request for this model.")
        )
        .signals_context_overflow()
    );
    assert!(
        UpstreamError::from_service(
            Some("ValidationException"),
            Some("Input is too long for requested model.")
        )
        .signals_context_overflow()
    );
}

#[test]
fn other_refusals_map_to_fixed_provider_errors() {
    let body = r#"{"error":{"message":"Invalid 'temperature'","type":"invalid_request_error","code":"invalid_value"}}"#;
    assert!(matches!(
        refused(ErrorDialect::OpenAi, StatusCode::BAD_REQUEST, body),
        ProviderError::Rejected
    ));
    assert!(matches!(
        refused(ErrorDialect::OpenAi, StatusCode::BAD_REQUEST, ""),
        ProviderError::Rejected
    ));
    let overflow = r#"{"error":{"code":"context_length_exceeded","message":"x"}}"#;
    assert!(matches!(
        refused(
            ErrorDialect::OpenAi,
            StatusCode::INTERNAL_SERVER_ERROR,
            overflow
        ),
        ProviderError::Unavailable
    ));
    for status in [StatusCode::UNAUTHORIZED, StatusCode::FORBIDDEN] {
        assert!(matches!(
            refused(ErrorDialect::Anthropic, status, "{}"),
            ProviderError::Unauthorized
        ));
    }
    assert!(matches!(
        refused(ErrorDialect::Google, StatusCode::IM_A_TEAPOT, "{}"),
        ProviderError::Upstream(UpstreamFault::UnexpectedStatus(418))
    ));
}

#[test]
fn a_rate_limit_carries_the_wait_the_provider_asked_for() {
    let waited = UpstreamRejection::new(
        StatusCode::TOO_MANY_REQUESTS,
        Some(Duration::from_secs(6)),
        UpstreamError::default(),
    );
    assert!(matches!(
        waited.into_provider_error("test"),
        ProviderError::RateLimited(Some(wait)) if wait == Duration::from_secs(6)
    ));
    assert!(matches!(
        refused(ErrorDialect::OpenAi, StatusCode::TOO_MANY_REQUESTS, ""),
        ProviderError::RateLimited(None)
    ));
}

#[test]
fn a_mid_stream_failure_is_an_overflow_or_a_fixed_reported_failure() {
    let overflow = UpstreamError::parse(
        ErrorDialect::Anthropic,
        br#"{"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 9 tokens"}}"#,
    );
    assert!(matches!(
        reported_failure("test", &overflow),
        ProviderError::ContextWindowExceeded
    ));
    let other = UpstreamError::parse(
        ErrorDialect::Anthropic,
        br#"{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}"#,
    );
    let failure = reported_failure("test", &other);
    assert!(matches!(
        failure,
        ProviderError::Upstream(UpstreamFault::ReportedFailure)
    ));
    assert!(!failure.to_string().contains("Overloaded"));
}

#[test]
fn a_retry_hint_in_the_message_is_read_inside_the_adapter_and_capped() {
    let hinted = |message: &str| UpstreamError::from_service(None, Some(message));
    assert_eq!(
        hinted("Rate limit reached. Please try again in 1.5s.").suggested_retry(),
        Some(Duration::from_millis(1500))
    );
    assert_eq!(
        hinted("Please try again in 250ms.").suggested_retry(),
        Some(Duration::from_millis(250))
    );
    assert_eq!(
        hinted("Please try again in 99999999s.").suggested_retry(),
        Some(crate::retry_after::MAX_RETRY_AFTER)
    );
    assert_eq!(hinted("Please try again later.").suggested_retry(), None);
    assert_eq!(UpstreamError::default().suggested_retry(), None);
}

#[tokio::test]
async fn reading_a_refusal_takes_a_capped_body_and_the_capped_retry_after() {
    use axum::http::header::RETRY_AFTER;
    use axum::response::IntoResponse;
    let app = axum::Router::new()
        .route(
            "/limited",
            axum::routing::get(|| async {
                (
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    [(RETRY_AFTER, "86400")],
                    r#"{"error":{"code":"rate_limit_exceeded","message":"slow"}}"#,
                )
                    .into_response()
            }),
        )
        .route(
            "/huge",
            axum::routing::get(|| async {
                let padding = "x".repeat(super::MAX_ERROR_BODY_BYTES + 1);
                (
                    axum::http::StatusCode::BAD_REQUEST,
                    format!(
                        r#"{{"error":{{"code":"context_length_exceeded","message":"{padding}"}}}}"#
                    ),
                )
                    .into_response()
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let client = reqwest::Client::new();

    let limited = client
        .get(format!("http://{address}/limited"))
        .send()
        .await
        .expect("limited");
    let rejection = UpstreamRejection::read(ErrorDialect::OpenAi, limited).await;
    assert_eq!(rejection.code(), Some("rate_limit_exceeded"));
    assert!(matches!(
        rejection.into_provider_error("test"),
        ProviderError::RateLimited(Some(wait)) if wait == crate::retry_after::MAX_RETRY_AFTER
    ));

    let huge = client
        .get(format!("http://{address}/huge"))
        .send()
        .await
        .expect("huge");
    let rejection = UpstreamRejection::read(ErrorDialect::OpenAi, huge).await;
    assert_eq!(rejection.code(), None);
    assert!(matches!(
        rejection.into_provider_error("test"),
        ProviderError::Rejected
    ));
}
