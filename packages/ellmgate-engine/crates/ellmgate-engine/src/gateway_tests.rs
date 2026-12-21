use super::*;

struct SseParser(ellmgate_sse::Parser);

impl SseParser {
    fn new() -> Self {
        Self(turn_stream_parser())
    }

    fn push(&mut self, chunk: &[u8]) -> Vec<Frame> {
        self.0
            .push(chunk)
            .expect("the turn stream parses")
            .into_iter()
            .map(Frame::from)
            .collect()
    }
}

#[test]
fn cr_and_crlf_framed_turn_events_parse() {
    let mut parser = SseParser::new();
    let frames = parser.push(
        b"id: 1\revent: turn.text.appended\rdata: {\"content\":\"a\"}\r\rid: 2\r\nevent: turn.text.appended\r\ndata: {\"content\":\"b\"}\r\n\r\n",
    );
    assert_eq!(frame_to_event(&frames[0]), GatewayEvent::Delta("a".into()));
    assert_eq!(frame_to_event(&frames[1]), GatewayEvent::Delta("b".into()));
}

pub(super) const SAMPLE_SESSION: &str = "0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d";

pub(super) fn sample_turn() -> TurnCall {
    turn_request(&serde_json::json!({
        "sessionId": SAMPLE_SESSION,
        "model": "model-a",
        "messages": [{ "role": "user", "content": "hi" }],
    }))
    .expect("the sample turn matches the gateway contract")
}

#[test]
fn parses_delta_frame() {
    let mut parser = SseParser::new();
    let frames = parser.push(b"event: turn.text.appended\ndata: {\"content\":\"hi\"}\n\n");
    assert_eq!(frames.len(), 1);
    assert_eq!(frame_to_event(&frames[0]), GatewayEvent::Delta("hi".into()));
}

#[test]
fn splits_frames_across_chunk_boundaries() {
    let mut parser = SseParser::new();
    assert!(
        parser
            .push(b"event: turn.text.appended\ndata: {\"content\":")
            .is_empty()
    );
    let frames = parser.push(b"\"world\"}\n\n");
    assert_eq!(frames.len(), 1);
    assert_eq!(
        frame_to_event(&frames[0]),
        GatewayEvent::Delta("world".into())
    );
}

#[test]
fn tool_call_and_done() {
    let mut parser = SseParser::new();
    let frames = parser.push(
        b"event: turn.tool_call.requested\ndata: {\"id\":\"t1\",\"name\":\"bash\",\"arguments\":\"{}\"}\n\nevent: turn.finished\ndata: {\"finishReason\":\"tool_calls\"}\n\n",
    );
    assert_eq!(frames.len(), 2);
    assert_eq!(
        frame_to_event(&frames[0]),
        GatewayEvent::ToolCall {
            id: "t1".into(),
            name: "bash".into(),
            arguments: "{}".into()
        }
    );
    assert_eq!(
        frame_to_event(&frames[1]),
        GatewayEvent::Done("tool_calls".into())
    );
}

#[test]
fn multi_line_data_joined_with_newline() {
    let mut parser = SseParser::new();
    let frames = parser.push(b"event: turn.reasoning.appended\ndata: line1\ndata: line2\n\n");
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].data, "line1\nline2");
}

#[test]
fn comment_lines_skipped_and_no_data_dropped() {
    let mut parser = SseParser::new();
    let frames = parser.push(
        b": keep-alive\n\nevent: turn.usage.reported\ndata: {\"promptTokens\":1,\"completionTokens\":2}\n\n",
    );
    assert_eq!(frames.len(), 1);
    assert_eq!(frames[0].event, "turn.usage.reported");
}

async fn spawn_raw_http_response(response: &'static str) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf).await;
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    crate::gateway_device::fixture_url(addr)
}

#[tokio::test]
async fn every_chat_request_tells_the_gateway_the_engine_compacts_itself() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (seen_tx, seen_rx) = tokio::sync::oneshot::channel::<String>();
    tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = vec![0u8; 8192];
            let read = stream.read(&mut buf).await.unwrap_or(0);
            let _ = seen_tx.send(String::from_utf8_lossy(&buf[..read]).to_string());
            let _ = stream
                .write_all(b"HTTP/1.1 204 No Content\r\ncontent-length: 0\r\n\r\n")
                .await;
            let _ = stream.shutdown().await;
        }
    });
    let client = reqwest::Client::new();
    let (tx, _rx) = mpsc::channel(8);
    stream_completion(
        &client,
        &crate::gateway_device::fixture_url(addr),
        "token",
        &sample_turn(),
        tx,
    )
    .await
    .unwrap();
    let request = seen_rx.await.unwrap().to_ascii_lowercase();
    assert!(
        request.starts_with(&format!("post /api/v1/sessions/{SAMPLE_SESSION}/turns ")),
        "{request}"
    );
    assert!(!request.contains("sessionid"), "{request}");
    assert!(
        !request.contains("x-ellmgate-client-compaction"),
        "{request}"
    );
    assert!(request.contains(r#""compaction":"client""#), "{request}");
    assert!(
        !request.contains("\r\nx-ellmgate-client-type:"),
        "{request}"
    );
    assert!(
        request.contains(&format!(
            "\r\nx-ellmgate-client: {}\r\n",
            crate::house_headers::client_header().to_ascii_lowercase()
        )),
        "{request}"
    );
    let request_id = request
        .split("\r\n")
        .find_map(|line| line.strip_prefix("x-request-id: "))
        .unwrap_or_default();
    assert!(
        ellmgate_engine_api::request_id::is_uuid_v7(request_id),
        "{request}"
    );
    let traceparent = request
        .split("\r\n")
        .find_map(|line| line.strip_prefix("traceparent: "))
        .unwrap_or_default();
    let parts: Vec<&str> = traceparent.split('-').collect();
    assert_eq!(parts.len(), 4, "{request}");
    assert_eq!(parts[0], "00");
    assert_eq!(parts[1].len(), 32);
    assert_eq!(parts[2].len(), 16);
    assert_eq!(parts[3], "01");
    assert!(
        parts[1..3]
            .iter()
            .all(|part| part.bytes().all(|byte| byte.is_ascii_hexdigit()))
    );
}

#[test]
fn each_traceparent_is_fresh_and_well_formed() {
    let (first, first_trace) = new_traceparent().unwrap();
    let (second, _) = new_traceparent().unwrap();
    assert_ne!(first, second);
    assert_eq!(first.len(), 55);
    assert!(first.starts_with(&format!("00-{first_trace}-")));
    assert_eq!(first_trace, first_trace.to_ascii_lowercase());
}

#[tokio::test]
async fn a_401_status_emits_unauthorized_not_a_generic_error() {
    let base_url = spawn_raw_http_response(
        "HTTP/1.1 401 Unauthorized\r\ncontent-length: 13\r\n\r\nnot for you!!",
    )
    .await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "stale-token", &sample_turn(), tx)
        .await
        .unwrap();
    assert_eq!(
        rx.recv().await,
        Some(GatewayEvent::Unauthorized(AuthRejection::Unspecified))
    );
}

#[tokio::test]
async fn a_400_context_length_exceeded_body_becomes_the_overflow_message() {
    let body = r#"{"error":{"code":"context_length_exceeded","message":"The conversation is too long for this model","status":400}}"#;
    let raw = format!(
        "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let base_url = spawn_raw_http_response(Box::leak(raw.into_boxed_str())).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    assert_eq!(
        rx.recv().await,
        Some(GatewayEvent::Error(
            crate::gateway::GatewayFailure::overflow()
        ))
    );
}

#[tokio::test]
async fn a_400_context_length_exceeded_header_becomes_the_overflow_message() {
    let base_url = spawn_raw_http_response(
        "HTTP/1.1 400 Bad Request\r\nx-ellmgate-error-code: context_length_exceeded\r\ncontent-length: 2\r\n\r\n{}",
    )
    .await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    assert_eq!(
        rx.recv().await,
        Some(GatewayEvent::Error(
            crate::gateway::GatewayFailure::overflow()
        ))
    );
}

#[tokio::test]
async fn a_403_quota_exceeded_becomes_a_structured_quota_error() {
    let body = r#"{"error":{"code":"quota_exceeded","message":"Usage limit reached","status":403,"details":{"limit":{"name":"Team cap","kind":"cost","blockedUntil":"2026-09-01T00:00:00Z"}}}}"#;
    let raw = format!(
        "HTTP/1.1 403 Forbidden\r\nx-ellmgate-error-code: quota_exceeded\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let base_url = spawn_raw_http_response(Box::leak(raw.into_boxed_str())).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    let Some(GatewayEvent::UsageDenied(error)) = rx.recv().await else {
        panic!("expected a quota error");
    };
    assert_eq!(
        crate::quota_error::message_of(&error),
        crate::quota_error::QUOTA_EXCEEDED_MESSAGE
    );
    assert_eq!(
        error["data"]["limit"]["name"],
        serde_json::json!("Team cap")
    );
    assert_eq!(
        error["data"]["limit"]["blockedUntil"],
        serde_json::json!("2026-09-01T00:00:00Z")
    );
}

#[tokio::test]
async fn a_429_quota_refusal_is_recognised_by_its_code_and_carries_retry_after() {
    let body = r#"{"error":{"code":"quota_exceeded","message":"x","status":429,"details":{"limit":{"name":"Team cap","kind":"tokens","blockedUntil":null}}}}"#;
    let raw = format!(
        "HTTP/1.1 429 Too Many Requests\r\nx-ellmgate-error-code: quota_exceeded\r\nretry-after: 120\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let base_url = spawn_raw_http_response(Box::leak(raw.into_boxed_str())).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    let Some(GatewayEvent::UsageDenied(error)) = rx.recv().await else {
        panic!("expected a quota error");
    };
    assert_eq!(error["name"], crate::quota_error::ERROR_NAME);
    assert_eq!(error["data"]["retryAfterSeconds"], 120);
    assert_eq!(error["data"]["limit"]["name"], "Team cap");
}

#[test]
fn a_quota_exceeded_stream_frame_becomes_a_structured_quota_error() {
    let mut parser = SseParser::new();
    let frames = parser.push(
        b"event: turn.failed\ndata: {\"code\":\"quota_exceeded\",\"message\":\"x\",\"limit\":{\"name\":null,\"kind\":\"tokens\",\"blockedUntil\":null}}\n\n",
    );
    let GatewayEvent::UsageDenied(error) = frame_to_event(&frames[0]) else {
        panic!("expected a quota error");
    };
    assert_eq!(error["name"], crate::quota_error::ERROR_NAME);
    assert_eq!(error["data"]["limit"]["kind"], "tokens");
}

#[test]
fn an_account_suspended_stream_frame_becomes_a_structured_suspension_error() {
    let mut parser = SseParser::new();
    let frames = parser.push(
        b"event: turn.failed\ndata: {\"code\":\"account_suspended\",\"message\":\"Your account has been suspended by your organisation.\"}\n\n",
    );
    let GatewayEvent::UsageDenied(error) = frame_to_event(&frames[0]) else {
        panic!("expected a suspension error");
    };
    assert_eq!(error["name"], crate::quota_error::SUSPENDED_ERROR_NAME);
    assert_eq!(
        crate::quota_error::message_of(&error),
        crate::quota_error::SUSPENDED_MESSAGE
    );
}

#[tokio::test]
async fn a_403_account_suspended_becomes_a_structured_suspension_error() {
    let body = r#"{"error":{"code":"account_suspended","message":"Gateway wording that never reaches the user","status":403}}"#;
    let raw = format!(
        "HTTP/1.1 403 Forbidden\r\nx-ellmgate-error-code: account_suspended\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let base_url = spawn_raw_http_response(Box::leak(raw.into_boxed_str())).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    let Some(GatewayEvent::UsageDenied(error)) = rx.recv().await else {
        panic!("expected a suspension error");
    };
    assert_eq!(error["name"], crate::quota_error::SUSPENDED_ERROR_NAME);
    assert_eq!(
        crate::quota_error::message_of(&error),
        crate::quota_error::SUSPENDED_MESSAGE
    );
}

async fn first_failure(raw: String) -> Option<GatewayEvent> {
    let base_url = spawn_raw_http_response(Box::leak(raw.into_boxed_str())).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    rx.recv().await
}

#[tokio::test]
async fn a_quota_code_only_in_a_non_house_body_is_not_a_quota_refusal() {
    let body = r#"{"code":"quota_exceeded","limit":{"name":"Team cap","kind":"cost","blockedUntil":null}}"#;
    let raw = format!(
        "HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    assert_eq!(
        first_failure(raw).await,
        Some(GatewayEvent::Refused(
            crate::gateway_failure::request_failed(reqwest::StatusCode::FORBIDDEN)
        ))
    );
}

#[tokio::test]
async fn a_context_length_phrase_in_a_body_without_the_code_is_a_generic_failure() {
    let body = "upstream said context_length_exceeded somewhere in its text";
    let raw = format!(
        "HTTP/1.1 400 Bad Request\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    assert_eq!(
        first_failure(raw).await,
        Some(GatewayEvent::Refused(
            crate::gateway_failure::request_failed(reqwest::StatusCode::BAD_REQUEST)
        ))
    );
}

#[tokio::test]
async fn a_quota_refusal_with_open_details_keeps_the_fixed_wording() {
    let body = r#"{"error":{"code":"quota_exceeded","message":"Usage limit reached","status":403,"details":{"limit":{"name":"Team cap","kind":"tokens","blockedUntil":null,"note":"x"}}}}"#;
    let raw = format!(
        "HTTP/1.1 403 Forbidden\r\nx-ellmgate-error-code: quota_exceeded\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    );
    let Some(GatewayEvent::UsageDenied(error)) = first_failure(raw).await else {
        panic!("expected a quota error");
    };
    assert_eq!(
        crate::quota_error::message_of(&error),
        crate::quota_error::QUOTA_EXCEEDED_MESSAGE
    );
}

#[tokio::test]
async fn a_plain_400_is_a_fixed_failure_with_the_status_in_details() {
    let base_url =
        spawn_raw_http_response("HTTP/1.1 400 Bad Request\r\ncontent-length: 2\r\n\r\n{}").await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    assert_eq!(
        rx.recv().await,
        Some(GatewayEvent::Refused(
            crate::gateway_failure::request_failed(reqwest::StatusCode::BAD_REQUEST)
        ))
    );
}

#[test]
fn a_streamed_context_length_error_frame_becomes_the_overflow_message() {
    let frame = Frame {
        event: String::from("turn.failed"),
        data: String::from(r#"{"code":"context_length_exceeded","message":"raw provider text"}"#),
    };
    assert_eq!(
        frame_to_event(&frame),
        GatewayEvent::Error(crate::gateway::GatewayFailure::overflow())
    );
    let other = Frame {
        event: String::from("turn.failed"),
        data: String::from(r#"{"code":"upstream_failed","message":"boom"}"#),
    };
    assert_eq!(
        frame_to_event(&other),
        GatewayEvent::Error(crate::gateway::GatewayFailure::new(
            ellmgate_engine_api::turn_error::TurnErrorCode::UpstreamError,
            ellmgate_gateway_api::turn_events::TurnFailureCode::UpstreamFailed.message()
        ))
    );
    let uncoded = Frame {
        event: String::from("turn.failed"),
        data: String::from(r#"{"message":"boom"}"#),
    };
    assert!(
        !matches!(frame_to_event(&uncoded), GatewayEvent::Error(failure) if failure.message == "boom")
    );
}

#[tokio::test]
async fn a_non_401_failure_status_never_forwards_the_raw_response_body_to_the_client_facing_event()
{
    let base_url = spawn_raw_http_response(
        "HTTP/1.1 500 Internal Server Error\r\ncontent-length: 29\r\n\r\nSECRET_INTERNAL_STACK_TRACE!!",
    )
    .await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(8);
    stream_completion(&client, &base_url, "token", &sample_turn(), tx)
        .await
        .unwrap();
    match rx.recv().await {
        Some(GatewayEvent::Refused(error)) => {
            let rendered = error.to_string();
            assert!(
                !rendered.contains("SECRET_INTERNAL_STACK_TRACE"),
                "the raw gateway response body must never reach the client-visible error: {rendered:?}"
            );
            assert_eq!(
                error,
                crate::gateway_failure::request_failed(reqwest::StatusCode::INTERNAL_SERVER_ERROR)
            );
        }
        other => panic!("expected a fixed gateway failure, got {other:?}"),
    }
}

fn fixture_dir() -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../gateway-api-rs/contract/fixtures")
}

#[test]
fn every_gateway_turn_event_fixture_maps_to_an_engine_event() {
    let mut seen = std::collections::BTreeSet::new();
    for entry in std::fs::read_dir(fixture_dir()).expect("gateway contract fixtures") {
        let path = entry.expect("fixture entry").path();
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or_default()
            .to_string();
        if !name.starts_with("TurnEvent.") {
            continue;
        }
        let value: Value =
            serde_json::from_str(&std::fs::read_to_string(&path).expect("read")).expect("json");
        let frame = Frame {
            event: value["event"].as_str().expect("event").to_string(),
            data: value["data"].to_string(),
        };
        let event = frame_to_event(&frame);
        assert_ne!(
            event,
            GatewayEvent::Error(crate::gateway::GatewayFailure::protocol()),
            "{name} was not understood"
        );
        seen.insert(frame.event);
    }
    let names: std::collections::BTreeSet<String> = TurnEvent::NAMES
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    assert_eq!(seen, names);
}

#[test]
fn gateway_side_tool_and_retry_frames_are_handled_not_dropped() {
    let frame = |event: &str, data: &str| Frame {
        event: event.to_string(),
        data: data.to_string(),
    };
    assert!(matches!(
        frame_to_event(&frame(
            "turn.tool.started",
            r#"{"id":"c1","toolName":"web_search"}"#
        )),
        GatewayEvent::GatewayTool(GatewayToolEvent::Started(_))
    ));
    assert!(matches!(
        frame_to_event(&frame(
            "subagent.text.appended",
            r#"{"id":"c1","content":"x"}"#
        )),
        GatewayEvent::GatewayTool(GatewayToolEvent::SubagentDelta(_))
    ));
    assert_eq!(
        frame_to_event(&frame("turn.provider.retried", r#"{"stage":"waiting"}"#)),
        GatewayEvent::ProviderRetry(ProviderRetryStage::Waiting)
    );
    assert_eq!(
        frame_to_event(&frame("session.context.compacted", r#"{"message":"m"}"#)),
        GatewayEvent::ContextCompacted
    );
    assert_eq!(
        frame_to_event(&frame(
            "turn.usage.reported",
            r#"{"promptTokens":3,"completionTokens":4,"cacheReadTokens":1}"#
        )),
        GatewayEvent::Usage(TurnUsage {
            prompt_tokens: 3,
            completion_tokens: 4,
            reasoning_tokens: None,
            cache_read_tokens: Some(1),
            cache_write_tokens: None,
        })
    );
}

#[test]
fn an_unknown_or_malformed_frame_is_a_protocol_error() {
    for (event, data) in [
        ("message", "{}"),
        ("turn.text.appended", r#"{"text":"hi"}"#),
        ("delta", r#"{"content":"hi"}"#),
        ("done", "not json"),
    ] {
        assert_eq!(
            frame_to_event(&Frame {
                event: event.to_string(),
                data: data.to_string(),
            }),
            GatewayEvent::Error(crate::gateway::GatewayFailure::protocol()),
            "{event}"
        );
    }
}

#[test]
fn an_engine_body_outside_the_turn_contract_is_refused_before_it_is_sent() {
    let body = serde_json::json!({
        "sessionId": SAMPLE_SESSION,
        "model": "model-a",
        "messages": [],
        "stream": true,
    });
    assert!(turn_request(&body).is_err());
    let snake = serde_json::json!({
        "sessionId": SAMPLE_SESSION,
        "model": "model-a",
        "messages": [],
        "provider_id": "openai",
    });
    assert!(turn_request(&snake).is_err());
    let unsessioned = serde_json::json!({ "model": "model-a", "messages": [] });
    assert!(turn_request(&unsessioned).is_err());
}

#[test]
fn the_turn_body_carries_camel_case_fields_and_no_session() {
    let call = turn_request(&serde_json::json!({
        "sessionId": SAMPLE_SESSION,
        "model": "model-a",
        "providerId": "openai",
        "personaName": "build",
        "messages": [
            { "role": "assistant", "toolCalls": [{ "id": "c", "type": "function", "function": { "name": "ls", "arguments": "{}" } }] },
            { "role": "tool", "toolCallId": "c", "content": "x" }
        ],
        "toolChoice": "auto",
        "reasoningEffort": "low",
        "topP": 0.5,
    }))
    .expect("camelCase engine body");
    assert_eq!(call.session_id.to_string(), SAMPLE_SESSION);
    let wire = serde_json::to_value(&call.request).expect("encode");
    assert!(wire.get("sessionId").is_none());
    assert_eq!(wire["providerId"], "openai");
    assert_eq!(wire["topP"], 0.5);
}

#[tokio::test]
async fn stream_turn_reports_a_contract_violation_without_calling_the_gateway() {
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(4);
    stream_turn(
        &client,
        "http://127.0.0.1:9",
        "token",
        &serde_json::json!({ "model": "x" }),
        tx,
    )
    .await
    .unwrap();
    assert_eq!(
        rx.recv().await,
        Some(GatewayEvent::Error(
            crate::gateway::GatewayFailure::protocol()
        ))
    );
}

#[test]
fn gateway_policy_refusals_map_to_engine_codes_the_clients_know() {
    for (gateway, engine) in [
        (TurnFailureCode::DlpBlocked, TurnErrorCode::DlpBlocked),
        (
            TurnFailureCode::ToolNotAllowed,
            TurnErrorCode::ToolNotAllowed,
        ),
        (
            TurnFailureCode::AdvisorBlocked,
            TurnErrorCode::AdvisorBlocked,
        ),
        (
            TurnFailureCode::AdvisorUnavailable,
            TurnErrorCode::AdvisorUnavailable,
        ),
    ] {
        assert_eq!(engine_code(gateway), engine, "{gateway:?}");
    }
}

#[tokio::test]
async fn a_gateway_policy_refusal_status_keeps_its_own_code_and_fixed_message() {
    for (wire, gateway, engine) in [
        (
            "dlp_blocked",
            TurnFailureCode::DlpBlocked,
            TurnErrorCode::DlpBlocked,
        ),
        (
            "advisor_blocked",
            TurnFailureCode::AdvisorBlocked,
            TurnErrorCode::AdvisorBlocked,
        ),
        (
            "advisor_unavailable",
            TurnFailureCode::AdvisorUnavailable,
            TurnErrorCode::AdvisorUnavailable,
        ),
        (
            "tool_not_allowed",
            TurnFailureCode::ToolNotAllowed,
            TurnErrorCode::ToolNotAllowed,
        ),
    ] {
        let body = format!(
            r#"{{"error":{{"code":"{wire}","message":"raw gateway text the engine never forwards","status":400}}}}"#
        );
        let raw = format!(
            "HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(
            first_failure(raw).await,
            Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
                engine,
                gateway.message()
            ))),
            "{wire}"
        );
    }
}

#[tokio::test]
async fn a_gateway_attachment_refusal_reaches_the_client_as_attachment_refused_with_its_reason() {
    for (wire, status, message) in [
        (
            "attachments_disabled",
            "403 Forbidden",
            crate::gateway_failure::ATTACHMENTS_DISABLED_MESSAGE,
        ),
        (
            "attachment_limit_exceeded",
            "413 Payload Too Large",
            crate::gateway_failure::ATTACHMENT_LIMIT_MESSAGE,
        ),
        (
            "attachment_type_not_allowed",
            "422 Unprocessable Entity",
            crate::gateway_failure::ATTACHMENT_TYPE_MESSAGE,
        ),
        (
            "model_image_input_unsupported",
            "422 Unprocessable Entity",
            crate::gateway_failure::MODEL_IMAGE_INPUT_MESSAGE,
        ),
        (
            "model_pdf_input_unsupported",
            "422 Unprocessable Entity",
            crate::gateway_failure::MODEL_PDF_INPUT_MESSAGE,
        ),
        (
            "attachment_infected",
            "422 Unprocessable Entity",
            crate::gateway_failure::ATTACHMENT_INFECTED_MESSAGE,
        ),
        (
            "attachment_scanner_unavailable",
            "503 Service Unavailable",
            crate::gateway_failure::ATTACHMENT_SCANNER_MESSAGE,
        ),
        (
            "attachment_scanner_failed",
            "502 Bad Gateway",
            crate::gateway_failure::ATTACHMENT_SCANNER_MESSAGE,
        ),
    ] {
        let body = format!(
            r#"{{"error":{{"code":"{wire}","message":"raw gateway text the engine never forwards","status":400}}}}"#
        );
        let raw = format!(
            "HTTP/1.1 {status}\r\ncontent-type: application/json\r\nx-ellmgate-error-code: {wire}\r\ncontent-length: {}\r\n\r\n{body}",
            body.len()
        );
        assert_eq!(
            first_failure(raw).await,
            Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
                TurnErrorCode::AttachmentRefused,
                message
            ))),
            "{wire}"
        );
    }
}

#[tokio::test]
async fn an_unlicensed_refusal_keeps_the_licence_code_instead_of_upstream_error() {
    for header in [true, false] {
        assert_eq!(
            first_failure(forbidden_refusal("license_required", header)).await,
            Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
                TurnErrorCode::LicenseRequired,
                TurnFailureCode::LicenseRequired.message()
            ))),
            "header {header}"
        );
    }
}

fn forbidden_refusal(wire: &str, header: bool) -> String {
    let body = format!(
        r#"{{"error":{{"code":"{wire}","message":"raw gateway text the engine never forwards","status":403}}}}"#
    );
    let code_header = if header {
        format!("x-ellmgate-error-code: {wire}\r\n")
    } else {
        String::new()
    };
    format!(
        "HTTP/1.1 403 Forbidden\r\ncontent-type: application/json\r\n{code_header}content-length: {}\r\n\r\n{body}",
        body.len()
    )
}

#[tokio::test]
async fn a_disabled_user_refusal_keeps_the_user_disabled_code_and_fixed_message() {
    for header in [true, false] {
        assert_eq!(
            first_failure(forbidden_refusal("user_disabled", header)).await,
            Some(GatewayEvent::Error(crate::gateway::GatewayFailure::new(
                TurnErrorCode::UserDisabled,
                crate::gateway_failure::USER_DISABLED_MESSAGE
            ))),
            "header {header}"
        );
    }
}

#[tokio::test]
async fn a_suspended_account_refusal_stays_an_account_suspended_denial() {
    let Some(GatewayEvent::UsageDenied(payload)) =
        first_failure(forbidden_refusal("account_suspended", true)).await
    else {
        panic!("an account suspension is a usage denial");
    };
    let error = crate::api_v1::turn_error::from_internal(&payload);
    assert_eq!(error.code, TurnErrorCode::AccountSuspended);
    assert_eq!(error.retryable, Some(false));
}

#[test]
fn a_gateway_approval_request_fails_the_engine_turn_closed_instead_of_waiting() {
    let requested = Frame {
        event: "turn.approval.requested".to_string(),
        data: serde_json::json!({
            "id": "0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f",
            "toolName": "lookup_find",
            "serverName": "lookup",
            "argumentsSummary": "{}",
            "sessionApproval": false,
            "expiresAt": "2026-11-30T12:02:00Z"
        })
        .to_string(),
    };
    match frame_to_event(&requested) {
        GatewayEvent::Error(failure) => {
            assert_eq!(
                failure.code,
                ellmgate_engine_api::turn_error::TurnErrorCode::ToolDenied
            );
            assert!(failure.message.contains("needs approval"));
        }
        other => panic!("expected a closed failure, got {other:?}"),
    }
    let resolved = Frame {
        event: "turn.approval.resolved".to_string(),
        data: r#"{"id":"0b0c7e5e-3f4a-4c4e-9d0e-7a1b2c3d4e5f","outcome":"denied"}"#.to_string(),
    };
    assert_eq!(frame_to_event(&resolved), GatewayEvent::NoticeSkipped);
}
