use std::io;
use std::sync::{Arc, Mutex};

use chrono::{DateTime, TimeDelta, Utc};
use ellmgate_gateway_api::client_events::{ClientEventCode, ClientEventRoute};
use serde_json::{Value, json};
use tracing_subscriber::layer::SubscriberExt;
use uuid::Uuid;

use super::*;

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-11-24T10:00:00Z")
        .map(|at| at.with_timezone(&Utc))
        .unwrap_or_else(|error| panic!("fixed clock: {error}"))
}

fn event(overrides: Value) -> Value {
    let mut base = json!({
        "code": "fetch_failed",
        "route": "/",
        "clientVersion": "0.1.0",
        "occurredAt": "2026-11-24T09:59:00Z",
    });
    if let (Some(target), Some(source)) = (base.as_object_mut(), overrides.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

fn body(events: Vec<Value>) -> Vec<u8> {
    serde_json::to_vec(&json!({ "events": events }))
        .unwrap_or_else(|error| panic!("encode: {error}"))
}

fn community_parse(
    body: &[u8],
    now: DateTime<Utc>,
) -> Result<Vec<ClientEvent>, ClientEventsRejection> {
    parse_client_events(
        body,
        now,
        crate::extensions::community().client_event_routes,
    )
}

fn rejected_param(result: Result<Vec<ClientEvent>, ClientEventsRejection>) -> String {
    match result {
        Err(ClientEventsRejection::Invalid(info)) => info.param.unwrap_or_default(),
        Err(ClientEventsRejection::TooLarge) => String::from("<too large>"),
        Ok(_) => panic!("the body must be refused"),
    }
}

#[test]
fn a_well_formed_batch_is_accepted() {
    let events = community_parse(
        &body(vec![
            event(json!({})),
            event(json!({
                "code": "provider_refused",
                "requestId": "0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e",
                "errorCode": "provider_request_rejected",
            })),
        ]),
        now(),
    )
    .unwrap_or_else(|_| panic!("a well formed batch"));
    assert_eq!(events.len(), 2);
    assert_eq!(events[1].code, ClientEventCode::ProviderRefused);
    assert_eq!(events[0].route.as_str(), ClientEventRoute::HOME);
}

#[test]
fn an_unknown_field_refuses_the_batch() {
    let param = rejected_param(community_parse(
        &body(vec![event(json!({ "sessionId": "s1" }))]),
        now(),
    ));
    assert_eq!(param, "");
    let wrapped = serde_json::to_vec(&json!({ "events": [event(json!({}))], "tenant": "x" }))
        .unwrap_or_default();
    assert_eq!(rejected_param(community_parse(&wrapped, now())), "");
}

#[test]
fn no_free_text_field_is_accepted() {
    for field in [
        "message", "stack", "url", "email", "prompt", "fileName", "token",
    ] {
        let result = community_parse(
            &body(vec![event(json!({ field: "ada@corp.example said hi" }))]),
            now(),
        );
        assert_eq!(rejected_param(result), "", "{field}");
    }
}

#[test]
fn free_text_in_the_error_code_is_refused() {
    for code in [
        "Has Spaces",
        "UPPER",
        "digits_1",
        "line\nbreak",
        "",
        "a".repeat(65).as_str(),
    ] {
        let result = community_parse(&body(vec![event(json!({ "errorCode": code }))]), now());
        assert_eq!(rejected_param(result), "events.0.errorCode", "{code:?}");
    }
}

#[test]
fn a_request_id_that_is_not_a_uuid_is_refused() {
    let result = community_parse(&body(vec![event(json!({ "requestId": "req-1" }))]), now());
    assert_eq!(rejected_param(result), "");
}

#[test]
fn a_route_with_a_query_or_an_id_is_refused() {
    for route in [
        "/?session=1",
        "/login?email=ada@corp.example",
        "/shared/0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e",
        "/wiki/finance-roadmap",
        "/#token=abc",
    ] {
        let result = community_parse(&body(vec![event(json!({ "route": route }))]), now());
        assert_eq!(rejected_param(result), "", "{route}");
    }
}

#[test]
fn the_community_edition_accepts_every_community_route_and_other() {
    for route in ["/", "/login", "/auth/callback", "/shared/:id", "other"] {
        let events = community_parse(&body(vec![event(json!({ "route": route }))]), now())
            .unwrap_or_else(|_| panic!("{route} is a Community route"));
        assert_eq!(events[0].route.as_str(), route);
    }
}

#[test]
fn the_community_edition_refuses_an_edition_route_exactly_as_a_malformed_one() {
    for route in [
        "/wiki",
        "/wiki/:pageSlug",
        "/reports/:reportId",
        "/settings",
    ] {
        let result = community_parse(&body(vec![event(json!({ "route": route }))]), now());
        assert_eq!(rejected_param(result), "", "{route}");
    }
    let mixed = body(vec![
        event(json!({ "errorCode": "Not Valid" })),
        event(json!({ "route": "/wiki" })),
    ]);
    assert_eq!(rejected_param(community_parse(&mixed, now())), "");
    let over: Vec<Value> = (0..21)
        .map(|_| event(json!({ "route": "/wiki" })))
        .collect();
    assert_eq!(rejected_param(community_parse(&body(over), now())), "");
}

#[test]
fn an_uninstalled_process_allows_only_the_community_routes() {
    assert!(crate::extensions::current().client_event_routes.is_empty());
    let wiki = ClientEventRoute::parse("/wiki").unwrap_or_else(|_| panic!("a template"));
    assert!(!route_allowed(
        &wiki,
        crate::extensions::current().client_event_routes
    ));
    assert!(route_allowed(&ClientEventRoute::other(), &[]));
}

#[test]
fn an_edition_route_is_accepted_only_when_the_edition_registers_it() {
    let registered: &[&str] = &["/reports", "/reports/:reportId"];
    let events = parse_client_events(
        &body(vec![
            event(json!({ "route": "/reports" })),
            event(json!({ "route": "/reports/:reportId" })),
            event(json!({ "route": "/login" })),
        ]),
        now(),
        registered,
    )
    .unwrap_or_else(|_| panic!("registered routes"));
    assert_eq!(events.len(), 3);
    let unregistered = parse_client_events(
        &body(vec![event(json!({ "route": "/team-reports" }))]),
        now(),
        registered,
    );
    assert_eq!(rejected_param(unregistered), "");
    let raw = parse_client_events(
        &body(vec![event(json!({ "route": "/reports/finance-roadmap" }))]),
        now(),
        registered,
    );
    assert_eq!(rejected_param(raw), "");
}

#[test]
fn a_batch_must_hold_between_one_and_twenty_events() {
    assert_eq!(
        rejected_param(community_parse(&body(Vec::new()), now())),
        "events"
    );
    let full: Vec<Value> = (0..20).map(|_| event(json!({}))).collect();
    assert!(community_parse(&body(full), now()).is_ok());
    let over: Vec<Value> = (0..21).map(|_| event(json!({}))).collect();
    assert_eq!(
        rejected_param(community_parse(&body(over), now())),
        "events"
    );
}

#[test]
fn an_oversized_body_is_refused_before_it_is_parsed() {
    let padded = vec![b' '; MAX_CLIENT_EVENTS_BODY_BYTES + 1];
    assert!(matches!(
        community_parse(&padded, now()),
        Err(ClientEventsRejection::TooLarge)
    ));
}

#[test]
fn the_client_version_is_bounded() {
    for version in ["", "0.1.0 beta", "v<script>", "1".repeat(65).as_str()] {
        let result = community_parse(
            &body(vec![event(json!({ "clientVersion": version }))]),
            now(),
        );
        assert_eq!(
            rejected_param(result),
            "events.0.clientVersion",
            "{version:?}"
        );
    }
    assert!(valid_client_version("0.1.0-dev+abc.1"));
}

#[test]
fn the_occurrence_must_be_within_the_clock_skew_window() {
    let old = (now() - TimeDelta::hours(25)).to_rfc3339();
    let ahead = (now() + TimeDelta::minutes(6)).to_rfc3339();
    for at in [old, ahead] {
        let result = community_parse(&body(vec![event(json!({ "occurredAt": at }))]), now());
        assert_eq!(rejected_param(result), "events.0.occurredAt");
    }
    assert!(within_clock_skew(now() + TimeDelta::minutes(4), now()));
    assert!(within_clock_skew(now() - TimeDelta::hours(23), now()));
}

#[derive(Clone, Default)]
struct JsonBuffer(Arc<Mutex<Vec<u8>>>);

impl io::Write for JsonBuffer {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Ok(mut guard) = self.0.lock() {
            guard.extend_from_slice(buf);
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn logged_records(emit: impl FnOnce()) -> Vec<Value> {
    let buffer = JsonBuffer::default();
    let writer = buffer.clone();
    let layer = tracing_subscriber::fmt::layer()
        .json()
        .with_target(true)
        .with_writer(move || writer.clone());
    let subscriber = tracing_subscriber::registry().with(layer);
    tracing::subscriber::with_default(subscriber, emit);
    let text = buffer
        .0
        .lock()
        .map(|bytes| String::from_utf8_lossy(&bytes).to_string())
        .unwrap_or_default();
    text.lines()
        .filter_map(|line| serde_json::from_str(line).ok())
        .collect()
}

#[test]
fn an_accepted_event_is_one_structured_record_under_its_own_target() {
    let tenant = TenantId::new(Uuid::from_u128(1));
    let user = UserId::new(Uuid::from_u128(2));
    let events = community_parse(
        &body(vec![event(json!({
            "code": "sign_in_failed_client",
            "route": "/login",
            "errorCode": "invalid_input",
            "requestId": "0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e",
        }))]),
        now(),
    )
    .unwrap_or_else(|_| panic!("valid"));
    let records = logged_records(|| log_client_event(tenant, user, &events[0]));
    assert_eq!(records.len(), 1);
    let record = &records[0];
    assert_eq!(record["target"], "ellmgate_gateway::client_events");
    assert_eq!(record["level"], "WARN");
    let fields = &record["fields"];
    assert_eq!(fields["event"], "client_event");
    assert_eq!(fields["tenant"], tenant.to_string());
    assert_eq!(fields["user"], user.to_string());
    assert_eq!(fields["code"], "sign_in_failed_client");
    assert_eq!(fields["route"], "/login");
    assert_eq!(fields["error_code"], "invalid_input");
    assert_eq!(fields["request_id"], "0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e");
    assert_eq!(fields["client_version"], "0.1.0");
    assert_eq!(fields["occurred_at"], "2026-11-24T09:59:00+00:00");
    let names: Vec<&str> = fields
        .as_object()
        .map(|map| map.keys().map(String::as_str).collect())
        .unwrap_or_default();
    for name in names {
        assert!(
            [
                "message",
                "event",
                "tenant",
                "user",
                "code",
                "route",
                "request_id",
                "error_code",
                "client_version",
                "occurred_at",
            ]
            .contains(&name),
            "unexpected logged field {name}"
        );
    }
}

#[test]
fn an_event_without_optional_fields_logs_none_of_them() {
    let events =
        community_parse(&body(vec![event(json!({}))]), now()).unwrap_or_else(|_| panic!("valid"));
    let records = logged_records(|| {
        log_client_event(
            TenantId::new(Uuid::from_u128(1)),
            UserId::new(Uuid::from_u128(2)),
            &events[0],
        );
    });
    assert_eq!(records.len(), 1);
    assert!(records[0]["fields"].get("request_id").is_none());
    assert!(records[0]["fields"].get("error_code").is_none());
}

#[tokio::test]
async fn a_rejection_answers_in_the_house_refusal_shape() {
    let response = ClientEventsRejection::TooLarge.into_response();
    assert_eq!(response.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let response = invalid(String::from("events"), "x").into_response();
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let bytes = axum::body::to_bytes(response.into_body(), 16 * 1024)
        .await
        .unwrap_or_default();
    let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    assert_eq!(body["error"]["code"], "invalid_request");
}
