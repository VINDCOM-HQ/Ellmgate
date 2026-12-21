use super::*;
use ellmgate_gateway_api::turn_events::BudgetWarned;

const HEADER: &str = "soft_limit_reached; scope=department; period=monthly; limit=cost; period_start=2026-11-01T00:00:00.000Z";

fn headers(value: &str) -> reqwest::header::HeaderMap {
    let mut map = reqwest::header::HeaderMap::new();
    map.insert(
        reqwest::header::HeaderName::from_static(BUDGET_WARNING_HEADER),
        reqwest::header::HeaderValue::from_str(value).expect("header value"),
    );
    map
}

fn department_monthly_cost() -> BudgetWarned {
    serde_json::from_str(
        r#"{"scope":"department","period":"monthly","limit":"cost","periodStart":"2026-11-01T00:00:00Z"}"#,
    )
    .expect("budget warning")
}

#[test]
fn the_gateway_header_is_read_as_a_budget_warning() {
    assert_eq!(
        budget_warning_from(&headers(HEADER)),
        Some(department_monthly_cost())
    );
}

#[test]
fn the_header_parameters_may_come_in_any_order_with_spare_spaces() {
    assert_eq!(
        budget_warning_from(&headers(
            "soft_limit_reached;period_start=2026-11-01T00:00:00Z ;limit=cost;  period=monthly; scope=department"
        )),
        Some(department_monthly_cost())
    );
}

#[test]
fn a_parameter_a_newer_gateway_adds_is_ignored() {
    assert_eq!(
        budget_warning_from(&headers(&format!("{HEADER}; reached_by=me"))),
        Some(department_monthly_cost())
    );
}

#[test]
fn an_absent_unknown_or_malformed_header_is_ignored() {
    assert_eq!(
        budget_warning_from(&reqwest::header::HeaderMap::new()),
        None
    );
    for value in [
        "",
        "hard_limit_reached; scope=tenant; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
        "soft_limit_reached; scope=project; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
        "soft_limit_reached; scope=tenant; period=weekly; limit=tokens; period_start=2026-11-01T00:00:00Z",
        "soft_limit_reached; scope=tenant; period=daily; limit=seats; period_start=2026-11-01T00:00:00Z",
        "soft_limit_reached; scope=tenant; period=daily; limit=tokens; period_start=soon",
        "soft_limit_reached; scope=tenant; period=daily; limit=tokens",
        "soft_limit_reached; scope=tenant; scope=user; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
        "soft_limit_reached; scope; period=daily; limit=tokens; period_start=2026-11-01T00:00:00Z",
    ] {
        assert_eq!(budget_warning_from(&headers(value)), None, "{value}");
    }
}

#[test]
fn a_budget_warning_frame_becomes_a_budget_event() {
    let frame = Frame {
        event: String::from("turn.budget.warned"),
        data: String::from(
            r#"{"scope":"department","period":"monthly","limit":"cost","periodStart":"2026-11-01T00:00:00Z"}"#,
        ),
    };
    assert_eq!(
        frame_to_event(&frame),
        GatewayEvent::BudgetWarned(department_monthly_cost())
    );
}

#[test]
fn a_notice_this_engine_cannot_read_is_skipped_and_never_fails_the_turn() {
    for (event, data) in [
        ("turn.quota.warned", r#"{"anything":true}"#),
        ("turn.budget.warned", r#"{"scope":"project"}"#),
        ("turn.budget.warned", "not json"),
    ] {
        assert_eq!(
            frame_to_event(&Frame {
                event: event.to_string(),
                data: data.to_string(),
            }),
            GatewayEvent::NoticeSkipped,
            "{event}"
        );
    }
}

#[test]
fn an_unknown_failure_or_other_event_still_fails_the_turn() {
    for (event, data) in [
        ("turn.budget.failed", "{}"),
        ("turn.quota.exceeded", "{}"),
        ("turn.failed", r#"{"message":"x"}"#),
        ("warned", "{}"),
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

async fn spawn_turn_response(response: String) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("addr");
    tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buf = [0u8; 8192];
            let _ = stream.read(&mut buf).await;
            let _ = stream.write_all(response.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    crate::gateway_device::fixture_url(addr)
}

fn streamed_reply(extra_header: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n{extra_header}content-length: {}\r\n\r\n{body}",
        body.len()
    )
}

async fn relayed(response: String) -> Vec<GatewayEvent> {
    let base_url = spawn_turn_response(response).await;
    let client = reqwest::Client::new();
    let (tx, mut rx) = mpsc::channel(16);
    stream_completion(
        &client,
        &base_url,
        "token",
        &super::tests::sample_turn(),
        tx,
    )
    .await
    .expect("relay");
    let mut events = Vec::new();
    while let Some(event) = rx.recv().await {
        events.push(event);
    }
    events
}

#[tokio::test]
async fn the_turn_reply_header_is_relayed_before_the_stream() {
    let events = relayed(streamed_reply(
        &format!("{BUDGET_WARNING_HEADER}: {HEADER}\r\n"),
        "event: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\n",
    ))
    .await;
    assert_eq!(
        events,
        vec![
            GatewayEvent::BudgetWarned(department_monthly_cost()),
            GatewayEvent::Done(String::from("stop")),
        ]
    );
}

#[tokio::test]
async fn a_streamed_notice_mid_turn_does_not_end_the_turn() {
    let events = relayed(streamed_reply(
        "",
        concat!(
            "event: turn.text.appended\ndata: {\"content\":\"a\"}\n\n",
            "event: turn.quota.warned\ndata: {\"future\":1}\n\n",
            "event: turn.budget.warned\ndata: {\"scope\":\"department\",\"period\":\"monthly\",\"limit\":\"cost\",\"periodStart\":\"2026-11-01T00:00:00Z\"}\n\n",
            "event: turn.text.appended\ndata: {\"content\":\"b\"}\n\n",
            "event: turn.finished\ndata: {\"finishReason\":\"stop\"}\n\n",
        ),
    ))
    .await;
    assert_eq!(
        events,
        vec![
            GatewayEvent::Delta(String::from("a")),
            GatewayEvent::NoticeSkipped,
            GatewayEvent::BudgetWarned(department_monthly_cost()),
            GatewayEvent::Delta(String::from("b")),
            GatewayEvent::Done(String::from("stop")),
        ]
    );
}
