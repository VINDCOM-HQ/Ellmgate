use axum::body::Body;
use axum::http::Request;
use axum::routing::get;
use axum::{Router, middleware};
use tower::ServiceExt;
use uuid::Uuid;

use super::{BUDGET_WARNING_HEADER, attach, header_value, record};
use crate::admin::BudgetWarning;

fn warning(scope: &str, limit: &str) -> BudgetWarning {
    BudgetWarning {
        policy_id: Uuid::new_v4(),
        scope_type: scope.into(),
        period_type: "daily".into(),
        period_start: "2026-11-28T00:00:00.000Z".into(),
        limit_kind: limit.into(),
    }
}

async fn header_after(handler_warnings: Vec<BudgetWarning>) -> Option<String> {
    let app = Router::new()
        .route(
            "/v1/probe",
            get(move || {
                let warnings = handler_warnings.clone();
                async move {
                    for item in warnings {
                        record(&item);
                    }
                    "ok"
                }
            }),
        )
        .layer(middleware::from_fn(attach));
    let response = app
        .oneshot(
            Request::builder()
                .uri("/v1/probe")
                .body(Body::empty())
                .expect("probe request"),
        )
        .await
        .expect("router answers");
    response
        .headers()
        .get(BUDGET_WARNING_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

#[test]
fn the_header_names_the_scope_period_limit_and_period_start() {
    let value = header_value(&warning("user", "tokens")).expect("a valid warning has a header");
    assert_eq!(
        value.to_str().expect("ascii"),
        "soft_limit_reached; scope=user; period=daily; limit=tokens; period_start=2026-11-28T00:00:00.000Z"
    );
}

#[test]
fn a_warning_with_unexpected_characters_has_no_header() {
    assert!(header_value(&warning("user\r\nx-evil: 1", "tokens")).is_none());
    assert!(header_value(&warning("user", "to kens")).is_none());
    let mut odd = warning("user", "tokens");
    odd.period_start = "2026-11-28;x".into();
    assert!(header_value(&odd).is_none());
}

#[tokio::test]
async fn a_warning_recorded_while_handling_a_request_reaches_the_response() {
    let value = header_after(vec![warning("tenant", "requests")]).await;
    assert_eq!(
        value.as_deref(),
        Some(
            "soft_limit_reached; scope=tenant; period=daily; limit=requests; period_start=2026-11-28T00:00:00.000Z"
        )
    );
}

#[tokio::test]
async fn the_first_warning_of_a_request_wins() {
    let value = header_after(vec![warning("user", "tokens"), warning("tenant", "cost")]).await;
    assert!(value.is_some_and(|text| text.contains("scope=user")));
}

#[tokio::test]
async fn a_request_without_a_warning_carries_no_header() {
    assert_eq!(header_after(Vec::new()).await, None);
}

#[test]
fn recording_outside_a_request_is_harmless() {
    record(&warning("user", "tokens"));
}

#[test]
fn the_header_is_exposed_to_browsers_and_attached_to_every_gateway_route() {
    let server = include_str!("server.rs");
    let cors = server
        .split("expose_headers(")
        .nth(1)
        .and_then(|rest| rest.split("])").next())
        .expect("the cors expose-headers list");
    assert!(cors.contains("BUDGET_WARNING_HEADER"));
    assert!(server.contains("crate::budget_warning::attach"));
}

#[test]
fn every_budget_reservation_records_its_warning() {
    let source = include_str!("integration_budget.rs");
    assert!(source.contains("crate::budget_warning::record(&warning)"));
}

#[test]
fn a_warning_becomes_the_native_turn_notice() {
    let warned = super::turn_notice(&warning("integration_key", "cost")).expect("a closed notice");
    assert_eq!(
        serde_json::to_value(&warned).expect("json"),
        serde_json::json!({
            "scope": "integration_key",
            "period": "daily",
            "limit": "cost",
            "periodStart": "2026-11-28T00:00:00Z",
        })
    );
}

#[test]
fn a_warning_outside_the_closed_notice_fields_has_no_turn_notice() {
    assert!(super::turn_notice(&warning("project", "tokens")).is_none());
    assert!(super::turn_notice(&warning("user", "seats")).is_none());
    let mut weekly = warning("user", "tokens");
    weekly.period_type = "weekly".into();
    assert!(super::turn_notice(&weekly).is_none());
    let mut undated = warning("user", "tokens");
    undated.period_start = "soon".into();
    assert!(super::turn_notice(&undated).is_none());
}

#[tokio::test]
async fn a_warning_recorded_inside_a_live_stream_reaches_its_notice_sink() {
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink_seen = std::sync::Arc::clone(&seen);
    let notify: super::StreamNotice = std::sync::Arc::new(move |warned| {
        sink_seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(warned);
    });
    super::with_stream_notices(notify, async {
        record(&warning("department", "tokens"));
    })
    .await;
    let seen = seen
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .clone();
    assert_eq!(seen.len(), 1);
    assert_eq!(
        seen[0].scope,
        ellmgate_gateway_api::turn_events::BudgetScope::Department
    );
}

#[tokio::test]
async fn a_live_stream_and_its_reply_header_never_both_carry_one_warning() {
    let notified = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let counter = std::sync::Arc::clone(&notified);
    let app = Router::new()
        .route(
            "/v1/probe",
            get(move || {
                let counter = std::sync::Arc::clone(&counter);
                async move {
                    let notify: super::StreamNotice = std::sync::Arc::new(move |_| {
                        counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    });
                    tokio::spawn(super::with_stream_notices(notify, async {
                        record(&warning("tenant", "cost"));
                    }))
                    .await
                    .ok();
                    "ok"
                }
            }),
        )
        .layer(middleware::from_fn(attach));
    let response = app
        .oneshot(
            Request::builder()
                .uri("/v1/probe")
                .body(Body::empty())
                .expect("probe request"),
        )
        .await
        .expect("router answers");
    assert!(response.headers().get(BUDGET_WARNING_HEADER).is_none());
    assert_eq!(notified.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[test]
fn the_native_agent_loop_streams_its_budget_notices() {
    let agentic = include_str!("routes/chat/streaming/agentic.rs");
    let response = agentic
        .split("pub(crate) async fn run_agentic_response(")
        .nth(1)
        .expect("run_agentic_response");
    assert!(response.contains("crate::budget_warning::with_stream_notices("));
    assert!(response.contains("native_budget_notices("));
}
