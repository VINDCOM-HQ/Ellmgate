use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

use super::*;
use crate::gateway_failure::{
    AuthRejection, GATEWAY_CONNECTION_LOST_MESSAGE, GATEWAY_NO_RESPONSE_MESSAGE,
    GATEWAY_STALLED_MESSAGE, GATEWAY_TRUNCATED_MESSAGE, PROVIDER_TIMEOUT_MESSAGE, StreamLimits,
};

const TEST_LIMITS: StreamLimits = StreamLimits {
    response: Duration::from_millis(300),
    idle: Duration::from_millis(300),
};

async fn serve_once<F, Fut>(respond: F) -> String
where
    F: FnOnce(tokio::net::TcpStream) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = ()> + Send,
{
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf).await;
            respond(stream).await;
        }
    });
    crate::gateway_device::fixture_url(addr)
}

async fn reply(response: &'static str) -> String {
    serve_once(move |mut stream| async move {
        let _ = stream.write_all(response.as_bytes()).await;
        let _ = stream.shutdown().await;
    })
    .await
}

async fn first_event_within(base_url: &str, limits: StreamLimits) -> Option<GatewayEvent> {
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion_within(
        &client,
        base_url,
        "token",
        &super::tests::sample_turn(),
        tx,
        limits,
    )
    .await
    .unwrap();
    rx.recv().await
}

async fn first_event(base_url: &str) -> Option<GatewayEvent> {
    first_event_within(base_url, TEST_LIMITS).await
}

#[tokio::test]
async fn a_401_naming_an_untrusted_sign_in_is_reported_as_untrusted() {
    let base_url = reply(
        "HTTP/1.1 401 Unauthorized\r\nx-ellmgate-error-code: token_untrusted\r\ncontent-length: 0\r\n\r\n",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Unauthorized(AuthRejection::Untrusted))
    );
}

#[tokio::test]
async fn a_401_with_an_expired_code_in_the_body_is_reported_as_expired() {
    let base_url = reply(
        "HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 75\r\n\r\n{\"error\":{\"code\":\"token_expired\",\"message\":\"unauthenticated\",\"status\":401}}",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Unauthorized(AuthRejection::Expired))
    );
}

#[tokio::test]
async fn a_gateway_provider_timeout_becomes_the_plain_language_timeout_message() {
    let base_url = reply(
        "HTTP/1.1 504 Gateway Timeout\r\nx-ellmgate-error-code: provider_timeout\r\ncontent-length: 0\r\n\r\n",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::ProviderTimeout,
            PROVIDER_TIMEOUT_MESSAGE
        )))
    );
}

#[tokio::test]
async fn a_provider_timeout_error_frame_becomes_the_plain_language_timeout_message() {
    let base_url = reply(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\nevent: turn.failed\ndata: {\"message\":\"x\",\"code\":\"provider_timeout\"}\n\n",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::ProviderTimeout,
            PROVIDER_TIMEOUT_MESSAGE
        )))
    );
}

#[tokio::test]
async fn a_gateway_that_never_answers_is_reported_instead_of_hanging() {
    let base_url = serve_once(|stream| async move {
        tokio::time::sleep(Duration::from_secs(30)).await;
        drop(stream);
    })
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::GatewayNoResponse,
            GATEWAY_NO_RESPONSE_MESSAGE
        )))
    );
}

#[tokio::test]
async fn keep_alive_comments_alone_do_not_hide_a_stalled_response() {
    let base_url = serve_once(|mut stream| async move {
        let _ = stream
            .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n")
            .await;
        for _ in 0..60 {
            if stream.write_all(b":\n\n").await.is_err() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::GatewayStalled,
            GATEWAY_STALLED_MESSAGE
        )))
    );
}

#[tokio::test]
async fn an_unreachable_gateway_is_reported_rather_than_silently_dropped() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    drop(listener);
    let patient = StreamLimits {
        response: Duration::from_secs(20),
        idle: Duration::from_secs(20),
    };
    assert_eq!(
        first_event_within(&crate::gateway_device::fixture_url(addr), patient).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::GatewayUnreachable,
            GATEWAY_CONNECTION_LOST_MESSAGE
        )))
    );
}

#[tokio::test]
async fn a_healthy_stream_is_unaffected_by_the_limits() {
    let base_url = reply(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\nevent: turn.text.appended\ndata: {\"content\":\"hi\"}\n\nevent: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\n",
    )
    .await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion_within(
        &client,
        &base_url,
        "token",
        &super::tests::sample_turn(),
        tx,
        TEST_LIMITS,
    )
    .await
    .unwrap();
    assert_eq!(rx.recv().await, Some(GatewayEvent::Delta("hi".to_string())));
    assert_eq!(
        rx.recv().await,
        Some(GatewayEvent::Done("stop".to_string()))
    );
    assert_eq!(rx.recv().await, None);
}

async fn all_events(base_url: &str) -> Vec<GatewayEvent> {
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(16);
    stream_completion_within(
        &client,
        base_url,
        "token",
        &super::tests::sample_turn(),
        tx,
        TEST_LIMITS,
    )
    .await
    .unwrap();
    let mut seen = Vec::new();
    while let Some(event) = rx.recv().await {
        seen.push(event);
    }
    seen
}

#[tokio::test]
async fn a_stream_that_ends_without_its_terminal_event_is_reported_as_truncated() {
    let base_url = reply(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\nevent: turn.text.appended\ndata: {\"content\":\"hi\"}\n\n",
    )
    .await;
    assert_eq!(
        all_events(&base_url).await,
        vec![
            GatewayEvent::Delta("hi".to_string()),
            GatewayEvent::Error(crate::gateway::GatewayFailure::new(
                ellmgate_engine_api::turn_error::TurnErrorCode::GatewayTruncated,
                GATEWAY_TRUNCATED_MESSAGE
            ))
        ]
    );
}

#[tokio::test]
async fn an_unterminated_final_frame_is_discarded_not_dispatched() {
    let base_url = reply(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\nevent: turn.finished\ndata: {\"finishReason\":\"stop\"}",
    )
    .await;
    assert_eq!(
        all_events(&base_url).await,
        vec![GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::GatewayTruncated,
            GATEWAY_TRUNCATED_MESSAGE
        ))]
    );
}

#[tokio::test]
async fn usage_after_the_finished_event_still_counts_as_a_complete_turn() {
    let base_url = reply(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\nretry: 5000\n\nid: 1\nevent: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\nid: 2\nevent: turn.usage.reported\ndata: {\"promptTokens\":1,\"completionTokens\":2}\n\n",
    )
    .await;
    let events = all_events(&base_url).await;
    assert_eq!(events.len(), 2);
    assert_eq!(events[0], GatewayEvent::Done("stop".to_string()));
    assert!(matches!(events[1], GatewayEvent::Usage(_)));
}

#[tokio::test]
async fn a_success_reply_that_is_not_an_event_stream_is_a_protocol_error() {
    let base_url = reply(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"finishReason\":\"stop\"}",
    )
    .await;
    assert_eq!(
        all_events(&base_url).await,
        vec![GatewayEvent::Error(
            crate::gateway::GatewayFailure::protocol()
        )]
    );
}

#[tokio::test]
async fn a_gateway_model_refusal_becomes_a_coded_model_not_available_session_error() {
    let base_url = reply(
        "HTTP/1.1 400 Bad Request\r\nx-ellmgate-error-code: model_not_available\r\ncontent-type: application/json\r\ncontent-length: 87\r\n\r\n{\"error\":{\"code\":\"model_not_available\",\"message\":\"x\",\"param\":\"model\",\"type\":\"invalid\"}}",
    )
    .await;
    let Some(GatewayEvent::Refused(error)) = first_event(&base_url).await else {
        panic!("expected a structured model refusal");
    };
    assert_eq!(error["name"], "ModelNotAvailableError");
    assert_eq!(error["data"]["code"], "model_not_available");
    assert_eq!(
        error["data"]["message"],
        crate::turn_gate::MODEL_NOT_AVAILABLE_MESSAGE
    );
}

#[tokio::test]
async fn a_body_only_model_refusal_is_recognised_without_the_header() {
    let base_url = reply(
        "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: 67\r\n\r\n{\"error\":{\"code\":\"model_not_available\",\"message\":\"x\",\"status\":400}}",
    )
    .await;
    assert!(matches!(
        first_event(&base_url).await,
        Some(GatewayEvent::Refused(_))
    ));
}

#[tokio::test]
async fn an_enrolled_device_refusal_shows_the_fixed_message_instead_of_a_sign_in_prompt() {
    let base_url = reply(
        "HTTP/1.1 403 Forbidden\r\nx-ellmgate-error-code: enrolled_device_required\r\ncontent-length: 0\r\n\r\n",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::DeviceRefused,
            crate::enrollment::managed_user_key::ENROLLED_DEVICE_REQUIRED_MESSAGE
        )))
    );
}

#[tokio::test]
async fn an_invalid_device_assertion_is_not_reported_as_an_expired_sign_in() {
    let base_url = reply(
        "HTTP/1.1 401 Unauthorized\r\nx-ellmgate-error-code: device_assertion_invalid\r\ncontent-length: 0\r\n\r\n",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::DeviceRefused,
            crate::gateway_device::DeviceRefusal::AssertionInvalid.message()
        )))
    );
}

#[tokio::test]
async fn a_revoked_device_is_reported_as_removed_access() {
    let base_url = reply(
        "HTTP/1.1 403 Forbidden\r\nx-ellmgate-error-code: device_revoked\r\ncontent-length: 0\r\n\r\n",
    )
    .await;
    assert_eq!(
        first_event(&base_url).await,
        Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::DeviceRefused,
            "Access from this device was removed."
        )))
    );
}
