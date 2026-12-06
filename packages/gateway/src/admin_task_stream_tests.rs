use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use axum::Router;
use axum::body::Body;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use bytes::Bytes;
use tokio::sync::{Notify, mpsc};

use crate::error::{GatewayError, Result};
use crate::http_body_limit::probe::spawn_oversized_body_probe;

use super::{
    AGENT_TOOL_FORBIDDEN_MESSAGE, AGENT_TOOL_NOT_FOUND_MESSAGE, AGENT_TOOL_REFUSED_MESSAGE,
    MAX_AGENT_TOOL_ERROR_BODY_BYTES, MAX_TASK_STREAM_OUTPUT_BYTES,
    MAX_TASK_STREAM_PENDING_FRAME_BYTES, TASK_FAILED_EVENT, TASK_FINISHED_EVENT,
    TASK_OUTPUT_APPENDED_EVENT, TaskStream, agent_tool_rejection, drain_task_stream,
    read_task_events,
};

const PROBE_TOTAL_BYTES: usize = 128 * 1024 * 1024;
const MAX_TOLERATED_FRAME_SERVED_BYTES: usize = 32 * 1024 * 1024;
const MAX_TOLERATED_ERROR_BODY_SERVED_BYTES: usize = 8 * 1024 * 1024;
const DELTA_ARRIVAL_TIMEOUT: Duration = Duration::from_secs(5);

fn channel() -> (
    mpsc::UnboundedSender<String>,
    mpsc::UnboundedReceiver<String>,
) {
    mpsc::unbounded_channel()
}

fn collected(rx: &mut mpsc::UnboundedReceiver<String>) -> Vec<String> {
    let mut seen = Vec::new();
    while let Ok(item) = rx.try_recv() {
        seen.push(item);
    }
    seen
}

fn internal_message(error: &GatewayError) -> String {
    match error {
        GatewayError::Internal(inner) => inner.to_string(),
        other => panic!("expected an internal error, got {other:?}"),
    }
}

fn assert_limit_refusal(error: &GatewayError, subject: &str, limit: usize) {
    let message = internal_message(error);
    assert!(
        message.contains(subject) && message.contains(&limit.to_string()),
        "expected a {subject} refusal naming the {limit} byte limit, got {message}"
    );
}

fn delta_frame(content: &str) -> String {
    format!(
        "id: 1\nevent: {TASK_OUTPUT_APPENDED_EVENT}\ndata: {}\n\n",
        serde_json::json!({ "content": content })
    )
}

fn done_frame(output: &str) -> String {
    format!(
        "id: 2\nevent: {TASK_FINISHED_EVENT}\ndata: {}\n\n",
        serde_json::json!({ "output": output })
    )
}

#[tokio::test]
async fn a_stream_that_never_delimits_a_frame_is_abandoned_mid_stream() {
    let probe = spawn_oversized_body_probe(&["/task-stream"], PROBE_TOTAL_BYTES).await;
    let response = reqwest::Client::new()
        .get(probe.url("/task-stream"))
        .send()
        .await
        .expect("the probe answers");
    let (delta_tx, _delta_rx) = channel();

    let error = read_task_events(response, &delta_tx)
        .await
        .expect_err("a stream that never closes a frame must be refused");
    assert_limit_refusal(&error, "frame", MAX_TASK_STREAM_PENDING_FRAME_BYTES);
    assert!(
        !internal_message(&error).contains("aaaa"),
        "the refusal must not carry the upstream body"
    );

    let served = probe.bytes_served_after_settling().await;
    assert!(
        served < MAX_TOLERATED_FRAME_SERVED_BYTES,
        "the reader must abandon an undelimited stream near the frame cap, but the endpoint \
         served {served} of {PROBE_TOTAL_BYTES} bytes"
    );
}

fn feed(chunks: &[&str]) -> (Result<String>, Vec<String>) {
    let (delta_tx, mut delta_rx) = channel();
    let mut stream = TaskStream::new();
    for chunk in chunks {
        if let Err(error) = stream.push(chunk.as_bytes(), &delta_tx) {
            return (Err(error), collected(&mut delta_rx));
        }
    }
    (stream.finish(), collected(&mut delta_rx))
}

fn sse_response(body: String) -> reqwest::Response {
    let mut raw = axum::http::Response::new(body);
    raw.headers_mut().insert(
        axum::http::header::CONTENT_TYPE,
        axum::http::HeaderValue::from_static("text/event-stream"),
    );
    reqwest::Response::from(raw)
}

#[test]
fn a_pending_line_past_the_cap_is_refused() {
    let pending = "x".repeat(MAX_TASK_STREAM_PENDING_FRAME_BYTES + 1);
    let (outcome, _) = feed(&[&pending]);
    let error = outcome.expect_err("an undelimited pending line past the cap must be refused");
    assert_limit_refusal(&error, "frame", MAX_TASK_STREAM_PENDING_FRAME_BYTES);
}

#[test]
fn completed_frames_past_the_cap_in_total_are_drained_not_refused() {
    let frame = delta_frame(&"c".repeat(1024 * 1024));
    let frames = MAX_TASK_STREAM_PENDING_FRAME_BYTES.div_ceil(frame.len()) + 1;
    let body = frame.repeat(frames) + &done_frame("ok");
    assert!(body.len() > MAX_TASK_STREAM_PENDING_FRAME_BYTES);
    let (outcome, deltas) = feed(&[&body]);
    assert_eq!(outcome.expect("completed frames drain"), "ok");
    assert_eq!(deltas.len(), frames);
}

#[test]
fn many_small_frames_in_one_chunk_are_delivered_in_order() {
    let body: String = (0..1000).map(|i| delta_frame(&format!("d{i}"))).collect();
    let (outcome, deltas) = feed(&[&body, &done_frame("all")]);
    assert_eq!(outcome.expect("the stream finishes"), "all");
    assert_eq!(deltas.len(), 1000);
    assert_eq!(deltas.first().map(String::as_str), Some("d0"));
    assert_eq!(deltas.last().map(String::as_str), Some("d999"));
}

#[test]
fn crlf_and_split_frames_parse_like_lf_frames() {
    let crlf = delta_frame("a").replace('\n', "\r\n") + &done_frame("a").replace('\n', "\r\n");
    let (head, tail) = crlf.split_at(7);
    let (outcome, deltas) = feed(&[head, tail]);
    assert_eq!(outcome.expect("CRLF frames parse"), "a");
    assert_eq!(deltas, vec!["a"]);
}

#[test]
fn an_output_past_the_cap_is_refused_rather_than_truncated() {
    let oversized = "o".repeat(MAX_TASK_STREAM_OUTPUT_BYTES + 1);
    let (outcome, _) = feed(&[&done_frame(&oversized)]);
    let error = outcome.expect_err("a result past the cap must be refused");
    assert_limit_refusal(&error, "output", MAX_TASK_STREAM_OUTPUT_BYTES);
    assert!(!internal_message(&error).contains("oooo"));
}

#[test]
fn an_output_at_the_cap_is_returned_whole() {
    let legitimate = "o".repeat(MAX_TASK_STREAM_OUTPUT_BYTES);
    let (outcome, _) = feed(&[&done_frame(&legitimate)]);
    assert_eq!(
        outcome.expect("a result at the cap is legitimate"),
        legitimate
    );
}

#[test]
fn a_stream_that_ends_without_its_terminal_event_is_an_error() {
    let (outcome, deltas) = feed(&[&delta_frame("half")]);
    let error = outcome.expect_err("a truncated stream is not a result");
    assert!(internal_message(&error).contains("ended without"));
    assert_eq!(deltas, vec!["half"]);
}

#[test]
fn an_unterminated_final_frame_is_discarded() {
    let unterminated = done_frame("late");
    let (outcome, _) = feed(&[unterminated.trim_end()]);
    assert!(
        outcome.is_err(),
        "an unterminated finished frame never counts"
    );
}

#[test]
fn keepalive_comments_and_unknown_events_are_ignored() {
    let body = format!(
        ": keepalive\n\nretry: 5000\n\nid: 1\nevent: task.other\ndata: {{}}\n\n{}",
        done_frame("x")
    );
    let (outcome, _) = feed(&[&body]);
    assert_eq!(outcome.expect("noise is ignored"), "x");
}

#[test]
fn malformed_event_data_is_refused() {
    let body = format!("event: {TASK_FINISHED_EVENT}\ndata: not json\n\n");
    let (outcome, _) = feed(&[&body]);
    assert!(outcome.is_err());
}

#[tokio::test]
async fn a_well_formed_stream_yields_every_delta_and_the_final_output() {
    let body = format!(
        "{}{}{}",
        delta_frame("first "),
        delta_frame("second"),
        done_frame("first second")
    );
    let (delta_tx, mut delta_rx) = channel();

    let output = drain_task_stream(sse_response(body), &delta_tx)
        .await
        .expect("a well-formed stream completes");
    assert_eq!(output, "first second");
    assert_eq!(collected(&mut delta_rx), vec!["first ", "second"]);
}

#[tokio::test]
async fn a_failed_event_is_surfaced_without_the_stream_output() {
    let body = format!(
        "id: 1\nevent: {TASK_FAILED_EVENT}\ndata: {{\"message\":\"Sub-agent task failed\"}}\n\n"
    );
    let (delta_tx, _delta_rx) = channel();

    let error = drain_task_stream(sse_response(body), &delta_tx)
        .await
        .expect_err("a failed event fails the call");
    assert_eq!(internal_message(&error), "Sub-agent task failed");
}

#[tokio::test]
async fn a_failed_event_never_relays_the_text_it_carries() {
    let body = format!(
        "id: 1
event: {TASK_FAILED_EVENT}
data: {{\"message\":\"upstream detail 42\"}}

"
    );
    let (delta_tx, _delta_rx) = channel();

    let error = drain_task_stream(sse_response(body), &delta_tx)
        .await
        .expect_err("a failed event fails the call");
    assert_eq!(internal_message(&error), "Sub-agent task failed");
}

#[tokio::test]
async fn a_reply_that_is_not_an_event_stream_is_refused() {
    let response = reqwest::Response::from(axum::http::Response::new(done_frame("x")));
    let (delta_tx, _delta_rx) = channel();

    let error = drain_task_stream(response, &delta_tx)
        .await
        .expect_err("a reply without the event stream type is refused");
    assert!(internal_message(&error).contains("text/event-stream"));
}

#[derive(Clone)]
struct GatedStreamState {
    release: Arc<Notify>,
}

async fn serve_gated_task_stream(State(state): State<GatedStreamState>) -> Response {
    let stream = futures::stream::unfold(0usize, move |step| {
        let release = state.release.clone();
        async move {
            match step {
                0 => Some((
                    Ok::<Bytes, std::io::Error>(Bytes::from(delta_frame("live "))),
                    1,
                )),
                1 => {
                    release.notified().await;
                    Some((
                        Ok::<Bytes, std::io::Error>(Bytes::from(done_frame("live delta"))),
                        2,
                    ))
                }
                _ => None,
            }
        }
    });

    (
        [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
        Body::from_stream(stream),
    )
        .into_response()
}

#[tokio::test]
async fn deltas_reach_the_receiver_before_the_stream_ends() {
    let release = Arc::new(Notify::new());
    let router = Router::new()
        .route("/task-stream", get(serve_gated_task_stream))
        .with_state(GatedStreamState {
            release: release.clone(),
        });
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([127, 0, 0, 1], 0)))
        .await
        .expect("gated listener binds");
    let addr = listener.local_addr().expect("gated listener address");
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });

    let response = reqwest::Client::new()
        .get(format!("http://{addr}/task-stream"))
        .send()
        .await
        .expect("the gated stream answers");
    let (delta_tx, mut delta_rx) = channel();
    let reader = tokio::spawn(async move { drain_task_stream(response, &delta_tx).await });

    let first = tokio::time::timeout(DELTA_ARRIVAL_TIMEOUT, delta_rx.recv())
        .await
        .expect("a delta must be delivered while the stream is still open")
        .expect("the delta channel stays open");
    assert_eq!(first, "live ");

    release.notify_one();
    let output = reader
        .await
        .expect("the reader task joins")
        .expect("the gated stream completes");
    assert_eq!(output, "live delta");
}

const ROUTE: &str = "gateway.users.agentTools.taskStream";

fn house_refusal(status: axum::http::StatusCode, code: &str, message: &str) -> reqwest::Response {
    let body = serde_json::json!({
        "error": { "code": code, "message": message, "status": status.as_u16() }
    })
    .to_string();
    let mut raw = axum::http::Response::new(body);
    *raw.status_mut() = status;
    raw.headers_mut().insert(
        "content-type",
        axum::http::HeaderValue::from_static("application/json"),
    );
    reqwest::Response::from(raw)
}

#[tokio::test]
async fn an_oversized_rejection_body_is_abandoned_and_never_reaches_the_error() {
    let probe = spawn_oversized_body_probe(&["/reject"], PROBE_TOTAL_BYTES).await;
    let response = reqwest::Client::new()
        .get(probe.url("/reject"))
        .send()
        .await
        .expect("the probe answers");

    let error = agent_tool_rejection(response, ROUTE).await;
    assert!(
        matches!(error, GatewayError::AdminConsoleUnavailable),
        "a body that is not a house refusal reads as the console being unavailable, got {error:?}"
    );

    let served = probe.bytes_served_after_settling().await;
    assert!(
        served < MAX_TOLERATED_ERROR_BODY_SERVED_BYTES,
        "the rejection body must be abandoned near its {MAX_AGENT_TOOL_ERROR_BODY_BYTES} byte          cap, but the endpoint served {served} of {PROBE_TOTAL_BYTES} bytes"
    );
}

#[tokio::test]
async fn a_house_refusal_maps_its_code_to_fixed_text_and_never_relays_the_message() {
    let forbidden = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::FORBIDDEN,
            "forbidden",
            "tool not permitted for persona secret-detail",
        ),
        ROUTE,
    )
    .await;
    assert_eq!(internal_message(&forbidden), AGENT_TOOL_FORBIDDEN_MESSAGE);

    let missing = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::NOT_FOUND,
            "not_found",
            "tool not found",
        ),
        ROUTE,
    )
    .await;
    assert_eq!(internal_message(&missing), AGENT_TOOL_NOT_FOUND_MESSAGE);

    let other = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::CONFLICT,
            "session_busy",
            "busy detail",
        ),
        ROUTE,
    )
    .await;
    assert_eq!(internal_message(&other), AGENT_TOOL_REFUSED_MESSAGE);
}

#[tokio::test]
async fn a_server_error_or_plain_text_refusal_reads_as_the_console_being_unavailable() {
    let server_error = agent_tool_rejection(
        house_refusal(
            axum::http::StatusCode::BAD_GATEWAY,
            "upstream_error",
            "upstream detail",
        ),
        ROUTE,
    )
    .await;
    assert!(matches!(
        server_error,
        GatewayError::AdminConsoleUnavailable
    ));

    let mut raw = axum::http::Response::new(String::from("persona not permitted"));
    *raw.status_mut() = axum::http::StatusCode::FORBIDDEN;
    let plain = agent_tool_rejection(reqwest::Response::from(raw), ROUTE).await;
    assert!(matches!(plain, GatewayError::AdminConsoleUnavailable));
}
