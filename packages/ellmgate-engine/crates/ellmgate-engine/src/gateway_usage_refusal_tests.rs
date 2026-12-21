use super::*;
use crate::gateway_failure::{BUDGET_EXCEEDED_MESSAGE, RATE_LIMITED_MESSAGE};

const BUDGET_EXCEEDED_CLIENT_TEXT: &str = "Your organisation's budget for this period has been used up. Ask your administrator to raise it.";
const RATE_LIMITED_CLIENT_TEXT: &str =
    "Your organisation's rate limit was reached. Wait a minute, then try again.";

fn limit_refusals() -> [(&'static str, TurnErrorCode, &'static str); 2] {
    [
        (
            "budget_exceeded",
            TurnErrorCode::BudgetExceeded,
            BUDGET_EXCEEDED_CLIENT_TEXT,
        ),
        (
            "rate_limited",
            TurnErrorCode::RateLimited,
            RATE_LIMITED_CLIENT_TEXT,
        ),
    ]
}

async fn spawn_reply(raw: String) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind a local reply server");
    let addr = listener.local_addr().expect("local address");
    tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf).await;
            let _ = stream.write_all(raw.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    crate::gateway_device::fixture_url(addr)
}

async fn first_event(raw: String) -> Option<GatewayEvent> {
    let base_url = spawn_reply(raw).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(
        &client,
        &base_url,
        "token",
        &super::tests::sample_turn(),
        tx,
    )
    .await
    .expect("the turn call completes");
    rx.recv().await
}

fn refusal_reply(wire: &str, header: bool) -> String {
    let body = format!(
        r#"{{"error":{{"code":"{wire}","message":"raw gateway text the engine never forwards","status":429}}}}"#
    );
    let code_header = if header {
        format!("x-ellmgate-error-code: {wire}\r\n")
    } else {
        String::new()
    };
    format!(
        "HTTP/1.1 429 Too Many Requests\r\n{code_header}retry-after: 60\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}

fn engine_turn_error(event: GatewayEvent) -> ellmgate_engine_api::message::TurnError {
    let internal = match event {
        GatewayEvent::Error(failure) => {
            crate::api_v1::turn_error::coded_failure(failure.code, &failure.message)
        }
        GatewayEvent::UsageDenied(error) | GatewayEvent::Refused(error) => error,
        other => panic!("expected a refusal, got {other:?}"),
    };
    crate::api_v1::turn_error::from_internal(&internal)
}

#[test]
fn the_engine_uses_the_clients_wording_for_limit_refusals() {
    assert_eq!(BUDGET_EXCEEDED_MESSAGE, BUDGET_EXCEEDED_CLIENT_TEXT);
    assert_eq!(RATE_LIMITED_MESSAGE, RATE_LIMITED_CLIENT_TEXT);
    for text in [BUDGET_EXCEEDED_MESSAGE, RATE_LIMITED_MESSAGE] {
        assert!(text.contains("organisation"), "{text}");
        assert!(
            !text.contains('\u{2013}') && !text.contains('\u{2014}'),
            "{text}"
        );
    }
}

#[tokio::test]
async fn a_429_limit_refusal_before_the_stream_keeps_its_own_code_and_is_never_retried() {
    for (wire, code, text) in limit_refusals() {
        for header in [true, false] {
            let event = first_event(refusal_reply(wire, header)).await;
            assert_eq!(
                event,
                Some(GatewayEvent::Error(GatewayFailure::new(code, text))),
                "{wire} header={header}"
            );
            let error = engine_turn_error(event.unwrap_or(GatewayEvent::NoticeSkipped));
            assert_eq!(error.code, code, "{wire}");
            assert_ne!(error.code, TurnErrorCode::UpstreamError, "{wire}");
            assert_eq!(error.message, text, "{wire}");
            assert_eq!(error.retryable, Some(false), "{wire}");
        }
    }
}

#[test]
fn a_limit_refusal_inside_the_stream_keeps_its_own_code_and_is_never_retried() {
    for (wire, code, text) in limit_refusals() {
        let frame = Frame {
            event: String::from("turn.failed"),
            data: format!(r#"{{"code":"{wire}","message":"raw gateway text"}}"#),
        };
        let event = frame_to_event(&frame);
        assert_eq!(
            event,
            GatewayEvent::Error(GatewayFailure::new(code, text)),
            "{wire}"
        );
        let error = engine_turn_error(event);
        assert_eq!(error.code, code, "{wire}");
        assert_eq!(error.message, text, "{wire}");
        assert_eq!(error.retryable, Some(false), "{wire}");
    }
}

#[tokio::test]
async fn a_429_quota_refusal_reaches_clients_as_quota_exceeded_and_is_never_retried() {
    let body = r#"{"error":{"code":"quota_exceeded","message":"Usage limit reached","status":429,"details":{"limit":{"name":"Daily","kind":"tokens","blockedUntil":null}}}}"#;
    let raw = format!(
        "HTTP/1.1 429 Too Many Requests\r\nx-ellmgate-error-code: quota_exceeded\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let error = engine_turn_error(
        first_event(raw)
            .await
            .unwrap_or(GatewayEvent::NoticeSkipped),
    );
    assert_eq!(error.code, TurnErrorCode::QuotaExceeded);
    assert_eq!(error.retryable, Some(false));
}

#[test]
fn a_quota_refusal_inside_the_stream_reaches_clients_as_quota_exceeded() {
    let frame = Frame {
        event: String::from("turn.failed"),
        data: String::from(
            r#"{"code":"quota_exceeded","message":"x","limit":{"name":null,"kind":"cost","blockedUntil":null}}"#,
        ),
    };
    let error = engine_turn_error(frame_to_event(&frame));
    assert_eq!(error.code, TurnErrorCode::QuotaExceeded);
    assert_eq!(error.retryable, Some(false));
}
