use ellmgate_engine_api::settings::{LicenseBlockedReason, ProvisioningResult};

use super::*;
use crate::provision::ProvisionFailure;

#[test]
fn runs_immediately_when_outside_the_window() {
    assert!(matches!(
        decide_debounce(10_000, 0, false),
        DebounceAction::RunNow
    ));
    assert!(matches!(
        decide_debounce(10_000, 4_000, false),
        DebounceAction::RunNow
    ));
}

#[test]
fn schedules_a_trailing_run_inside_the_window() {
    match decide_debounce(10_000, 8_000, false) {
        DebounceAction::ScheduleTrailing(delay_ms) => assert_eq!(delay_ms, 3_000),
        _ => panic!("expected a scheduled trailing run"),
    }
}

#[test]
fn absorbs_events_while_a_trailing_run_is_already_pending() {
    assert!(matches!(
        decide_debounce(10_000, 9_500, true),
        DebounceAction::Absorbed
    ));
}

#[test]
fn polls_when_no_refresh_ran_for_a_full_interval() {
    assert!(poll_due(POLL_INTERVAL_MS, 0, false));
    assert!(poll_due(200_000, 100_000, false));
}

#[test]
fn a_recent_push_refresh_postpones_the_poll() {
    assert!(!poll_due(100_000, 70_000, false));
}

#[test]
fn a_pending_trailing_push_refresh_suppresses_the_poll() {
    assert!(!poll_due(200_000, 0, true));
}

#[test]
fn a_successful_write_counts_as_fresh_even_when_license_blocked() {
    assert!(wrote_fresh_config(&Ok(ProvisioningResult {
        license_blocked_reason: Some(LicenseBlockedReason::LicenseNotActivated),
        approved_model_count: 0,
        enabled_provider_count: 0,
        cached: false,
    })));
}

#[test]
fn the_event_stream_request_targets_the_device_route_with_the_bearer() {
    let client = reqwest::Client::new();
    let request = events_request(
        &client,
        events_url("https://console.example.test").unwrap(),
        "token-1",
        None,
        None,
    )
    .build()
    .expect("request builds");
    assert_eq!(
        request.url().as_str(),
        "https://console.example.test/api/v1/device/events"
    );
    assert_eq!(request.method(), reqwest::Method::GET);
    assert_eq!(
        request.headers().get("authorization").map(|v| v.as_bytes()),
        Some(b"Bearer token-1".as_slice())
    );
    assert_eq!(
        request.headers().get("accept").map(|v| v.as_bytes()),
        Some(b"text/event-stream".as_slice())
    );
}

#[test]
fn the_event_stream_requires_https_or_a_registered_local_fixture() {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let fixture = crate::gateway_device::fixture_url(listener.local_addr().unwrap());
    assert!(events_url(&fixture).is_some());
    assert!(events_url("http://console.example.test").is_none());
    assert!(events_url("http://localhost:5000").is_none());
    assert!(events_url("https://console.example.test?unexpected=query").is_none());
    assert_eq!(
        events_url("https://console.example.test/platform%20root")
            .unwrap()
            .as_str(),
        "https://console.example.test/platform%20root/api/v1/device/events"
    );
}

#[test]
fn a_network_failure_does_not_count_as_fresh() {
    assert!(!wrote_fresh_config(&Err(ProvisionFailure {
        message: String::from("Could not reach the admin console."),
        reason: String::from("unreachable"),
    })));
}

#[test]
fn a_cached_fallback_does_not_count_as_fresh_since_nothing_new_was_written() {
    assert!(!wrote_fresh_config(&Ok(ProvisioningResult {
        license_blocked_reason: None,
        approved_model_count: 0,
        enabled_provider_count: 0,
        cached: true,
    })));
}

fn sse_event(event: &str, data: &str) -> ellmgate_sse::Event {
    ellmgate_sse::Event {
        event: event.to_string(),
        data: data.to_string(),
        id: String::from("7"),
    }
}

#[test]
fn a_valid_config_changed_event_refreshes() {
    let event = sse_event(
        "config.changed",
        r#"{"source":"policies","changedAt":"2023-11-14T22:13:20.000Z"}"#,
    );
    assert!(matches!(signal_for(&event), StreamSignal::Refresh));
}

#[test]
fn a_malformed_config_changed_event_is_ignored() {
    let event = sse_event(
        "config.changed",
        r#"{"source":"not a source","changedAt":"2023-11-14T22:13:20.000Z"}"#,
    );
    assert!(matches!(signal_for(&event), StreamSignal::Ignore));
}

#[test]
fn an_epoch_millisecond_change_time_is_ignored() {
    let event = sse_event(
        "config.changed",
        r#"{"source":"policies","changedAt":1700000000000}"#,
    );
    assert!(matches!(signal_for(&event), StreamSignal::Ignore));
}

#[test]
fn a_resync_request_refreshes_and_a_stream_error_closes() {
    assert!(matches!(
        signal_for(&sse_event("stream.resync_required", "{}")),
        StreamSignal::Refresh
    ));
    assert!(matches!(
        signal_for(&sse_event(
            "stream.error",
            r#"{"code":"events_unavailable"}"#
        )),
        StreamSignal::Close
    ));
    assert!(matches!(
        signal_for(&sse_event("config_changed", "{}")),
        StreamSignal::Ignore
    ));
}

#[test]
fn a_reconnect_sends_the_last_event_id() {
    let client = reqwest::Client::new();
    let request = events_request(
        &client,
        events_url("https://console.example.test").unwrap(),
        "token-1",
        None,
        Some("41"),
    )
    .build()
    .expect("request builds");
    assert_eq!(
        request.headers().get("last-event-id").map(|v| v.as_bytes()),
        Some(b"41".as_slice())
    );
    let fresh = events_request(
        &client,
        events_url("https://console.example.test").unwrap(),
        "token-1",
        None,
        None,
    )
    .build()
    .expect("request builds");
    assert!(fresh.headers().get("last-event-id").is_none());
}

#[tokio::test]
async fn a_reply_that_is_not_an_event_stream_is_not_consumed() {
    let raw = axum::http::Response::builder()
        .header("content-type", "application/json")
        .body(String::from("{}"))
        .expect("response");
    let outcome = read_signals(reqwest::Response::from(raw), |_| {}).await;
    assert!(outcome.is_none());
}

#[tokio::test]
async fn signals_are_read_in_order_and_the_last_event_id_is_kept() {
    let body = "retry: 5000\n\n: keepalive\n\nid: 3\nevent: config.changed\ndata: {\"source\":\"memory\",\"changedAt\":\"1970-01-01T00:00:00.005Z\"}\n\nid: 4\nevent: stream.error\ndata: {}\n\nid: 5\nevent: config.changed\ndata: {\"source\":\"memory\",\"changedAt\":\"1970-01-01T00:00:00.006Z\"}\n\n";
    let raw = axum::http::Response::builder()
        .header("content-type", "text/event-stream")
        .body(String::from(body))
        .expect("response");
    let mut refreshes = 0;
    let last = read_signals(reqwest::Response::from(raw), |_| refreshes += 1).await;
    assert_eq!(refreshes, 1);
    assert_eq!(last.as_deref(), Some("4"));
}
