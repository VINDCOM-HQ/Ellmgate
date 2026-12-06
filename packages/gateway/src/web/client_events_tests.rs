use super::*;
use crate::web::error::INVALID_REQUEST;
use ellmgate_gateway_api::web::{WebAccessDetail, WebEgressDetail};

fn body(value: serde_json::Value) -> Vec<u8> {
    serde_json::to_vec(&value).unwrap()
}

#[test]
fn shell_egress_events_parse_and_normalise_the_host() {
    let events = parse_client_events(&body(serde_json::json!({
        "events": [
            { "kind": "shell_egress", "outcome": "blocked", "host": "Evil.Example.COM." },
            { "kind": "shell_egress", "outcome": "would_block", "host": "10.0.0.1" }
        ]
    })))
    .unwrap();
    assert_eq!(
        events,
        vec![
            ClientEvent {
                outcome: WebAccessOutcome::Blocked,
                host: Some(String::from("evil.example.com")),
                detail: None,
            },
            ClientEvent {
                outcome: WebAccessOutcome::WouldBlock,
                host: Some(String::from("10.0.0.1")),
                detail: None,
            },
        ]
    );
}

#[test]
fn a_reported_event_becomes_a_stamped_shell_egress_audit_event() {
    let reported = ClientEvent {
        outcome: WebAccessOutcome::Blocked,
        host: Some(String::from("example.com")),
        detail: None,
    };
    let audit = reported.to_event("user-1");
    assert_eq!(audit.kind, WebAccessEventKind::ShellEgress);
    assert_eq!(audit.outcome, WebAccessOutcome::Blocked);
    assert_eq!(audit.user_subject, "user-1");
    assert_eq!(audit.host.as_deref(), Some("example.com"));
    assert!(audit.query.is_none());
    assert!(chrono::DateTime::parse_from_rfc3339(&audit.occurred_at).is_ok());
}

#[test]
fn unknown_fields_are_rejected_at_both_levels() {
    for value in [
        serde_json::json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked", "host": "a.com" }], "tenantId": "x" }),
        serde_json::json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked", "host": "a.com", "userSubject": "someone-else" }] }),
    ] {
        let error = parse_client_events(&body(value)).unwrap_err();
        assert_eq!(error.code(), INVALID_REQUEST);
    }
}

#[test]
fn only_shell_egress_blocked_or_would_block_can_be_reported() {
    for value in [
        serde_json::json!({ "events": [{ "kind": "search", "outcome": "blocked", "host": "a.com" }] }),
        serde_json::json!({ "events": [{ "kind": "shell_egress", "outcome": "allowed", "host": "a.com" }] }),
        serde_json::json!({ "events": [{ "kind": "shell_egress", "outcome": "blocked" }] }),
    ] {
        assert!(parse_client_events(&body(value)).is_err());
    }
}

#[test]
fn between_one_and_twenty_events_are_accepted() {
    let one = serde_json::json!({ "kind": "shell_egress", "outcome": "blocked", "host": "a.com" });
    assert!(parse_client_events(&body(serde_json::json!({ "events": [] }))).is_err());
    let twenty: Vec<_> = (0..20).map(|_| one.clone()).collect();
    assert_eq!(
        parse_client_events(&body(serde_json::json!({ "events": twenty })))
            .unwrap()
            .len(),
        20
    );
    let twenty_one: Vec<_> = (0..21).map(|_| one.clone()).collect();
    assert!(parse_client_events(&body(serde_json::json!({ "events": twenty_one }))).is_err());
}

#[test]
fn url_shaped_hosts_refuse_the_whole_batch() {
    for host in [
        "https://example.com/path",
        "example.com/secret",
        "user@example.com",
        "exa mple.com",
        "",
        "a.com?x=1",
        "example.com:443",
        "[::1]:80",
        "evil\u{0}.example",
    ] {
        let value = serde_json::json!({ "events": [
            { "kind": "shell_egress", "outcome": "blocked", "host": "fine.example" },
            { "kind": "shell_egress", "outcome": "blocked", "host": host }
        ] });
        let error = parse_client_events(&body(value)).unwrap_err();
        assert_eq!(error.code(), INVALID_REQUEST, "{host} must be refused");
    }
}

#[test]
fn an_unusable_host_is_dropped_and_the_block_is_still_recorded() {
    let long_label = format!("{}.example", "a".repeat(64));
    let events = parse_client_events(&body(serde_json::json!({ "events": [
        { "kind": "shell_egress", "outcome": "blocked", "host": "a..b.example", "detail": "unrecognised_host" },
        { "kind": "shell_egress", "outcome": "would_block", "host": long_label },
        { "kind": "shell_egress", "outcome": "blocked", "host": "fine.example" }
    ] })))
    .unwrap();
    assert_eq!(events.len(), 3);
    assert_eq!(events[0].host, None);
    assert_eq!(events[1].host, None);
    assert_eq!(events[2].host.as_deref(), Some("fine.example"));
    let recorded = events[0].to_event("user-1");
    assert!(recorded.host.is_none());
    assert_eq!(recorded.outcome, WebAccessOutcome::Blocked);
    assert_eq!(recorded.kind, WebAccessEventKind::ShellEgress);
    assert_eq!(recorded.detail, Some(WebAccessDetail::UnrecognisedHost));
    assert!(recorded.client_reported);
}

#[test]
fn reported_events_are_labelled_as_client_reported() {
    let reported = ClientEvent {
        outcome: WebAccessOutcome::WouldBlock,
        host: Some(String::from("example.com")),
        detail: None,
    };
    let recorded = reported.to_event("user-1");
    assert!(recorded.client_reported);
    assert_eq!(recorded.detail, None);
    assert_eq!(recorded.category_id, None);
}

#[test]
fn oversized_bodies_are_refused_before_parsing() {
    let padding = "a".repeat(MAX_CLIENT_EVENTS_BODY_BYTES);
    let error = parse_client_events(padding.as_bytes()).unwrap_err();
    assert_eq!(error.code(), INVALID_REQUEST);
}

#[test]
fn a_reported_category_is_kept_in_its_own_field() {
    let events = parse_client_events(&body(serde_json::json!({ "events": [
        { "kind": "shell_egress", "outcome": "blocked", "host": "example.com", "detail": "category", "categoryId": "adult" },
        { "kind": "shell_egress", "outcome": "would_block", "host": "example.org" }
    ] })))
    .unwrap();
    let category = events[0].to_event("user-1");
    assert_eq!(category.detail, Some(WebAccessDetail::Category));
    assert_eq!(category.category_id.as_deref(), Some("adult"));
    assert!(category.client_reported);
    let bare = events[1].to_event("user-1");
    assert_eq!(bare.detail, None);
    assert!(bare.client_reported);
}

#[test]
fn only_declared_details_are_accepted_from_a_device() {
    for detail in WebEgressDetail::ALL {
        let category_id =
            (detail == WebEgressDetail::Category).then_some("professional-networking");
        let parsed = reported_detail(Some(detail), category_id)
            .unwrap()
            .expect("a detail is kept");
        assert_eq!(parsed.detail, WebAccessDetail::from(detail));
        assert_eq!(parsed.category_id.as_deref(), category_id);
    }
    assert_eq!(reported_detail(None, None).unwrap(), None);
    let long = "a".repeat(41);
    for (detail, category_id) in [
        (Some(WebEgressDetail::Category), None),
        (Some(WebEgressDetail::Category), Some("")),
        (Some(WebEgressDetail::Category), Some("Adult")),
        (Some(WebEgressDetail::Category), Some("adult; drop table")),
        (Some(WebEgressDetail::Category), Some("a_b")),
        (Some(WebEgressDetail::Category), Some(long.as_str())),
        (Some(WebEgressDetail::Policy), Some("adult")),
        (None, Some("adult")),
    ] {
        assert!(
            reported_detail(detail, category_id).is_err(),
            "{detail:?} {category_id:?} must be refused"
        );
    }
    for detail in ["free text", "category:adult", "dlp", "client_reported"] {
        assert!(
            parse_client_events(&body(serde_json::json!({ "events": [
                { "kind": "shell_egress", "outcome": "blocked", "host": "example.com", "detail": detail }
            ] })))
            .is_err(),
            "{detail} must be refused"
        );
    }
}
