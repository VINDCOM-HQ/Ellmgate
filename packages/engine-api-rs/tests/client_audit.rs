use ellmgate_engine_api::client_audit::{
    ClientAuditCategory, ClientAuditEvent, ClientAuditEventBatch, ClientAuditKind,
    ClientAuditReason, MAX_CLIENT_AUDIT_EVENTS,
};
use serde_json::json;

#[test]
fn every_kind_names_its_catalogue_id_category_and_action() {
    let expected = [
        (
            ClientAuditKind::LoginSuccess,
            1000,
            ClientAuditCategory::Auth,
            "login_success",
        ),
        (
            ClientAuditKind::LoginFailure,
            1001,
            ClientAuditCategory::Auth,
            "login_failure",
        ),
        (
            ClientAuditKind::TokenRefresh,
            1002,
            ClientAuditCategory::Auth,
            "token_refresh",
        ),
        (
            ClientAuditKind::TokenRefreshFailure,
            1003,
            ClientAuditCategory::Auth,
            "token_refresh_failure",
        ),
        (
            ClientAuditKind::Logout,
            1004,
            ClientAuditCategory::Auth,
            "logout",
        ),
        (
            ClientAuditKind::UpnHostnameMismatch,
            1005,
            ClientAuditCategory::Auth,
            "upn_hostname_mismatch",
        ),
        (
            ClientAuditKind::IntegrityFailure,
            3004,
            ClientAuditCategory::Config,
            "integrity_failure",
        ),
        (
            ClientAuditKind::PolicyViolation,
            9007,
            ClientAuditCategory::Security,
            "policy_violation",
        ),
    ];
    assert_eq!(expected.len(), ClientAuditKind::ALL.len());
    for (kind, id, category, action) in expected {
        assert_eq!(kind.event_id(), id);
        assert_eq!(kind.category(), category);
        assert_eq!(kind.action(), action);
        assert_eq!(serde_json::to_value(kind).ok(), Some(json!(action)));
    }
}

#[test]
fn reasons_are_short_lower_snake_case_codes() {
    for valid in [
        "token_rejected",
        "a",
        "sandbox_state_hmac_mismatch",
        "step2",
    ] {
        assert!(ClientAuditReason::parse(valid).is_ok(), "{valid}");
    }
    let too_long = "a".repeat(65);
    for invalid in [
        "",
        "Token",
        "2fa",
        "user@example.test",
        "host.example.test",
        "with space",
        "dash-code",
        too_long.as_str(),
    ] {
        assert!(ClientAuditReason::parse(invalid).is_err(), "{invalid}");
    }
}

#[test]
fn an_event_refuses_unknown_fields_and_unknown_kinds() {
    let valid = json!({ "kind": "login_failure", "occurredAt": "2026-12-05T01:02:03.000Z", "reason": "sign_in_rejected" });
    assert!(serde_json::from_value::<ClientAuditEvent>(valid).is_ok());
    let extra = json!({ "kind": "logout", "occurredAt": "2026-12-05T01:02:03.000Z", "email": "user@example.test" });
    assert!(serde_json::from_value::<ClientAuditEvent>(extra).is_err());
    let unknown = json!({ "kind": "tool_call_allowed", "occurredAt": "2026-12-05T01:02:03.000Z" });
    assert!(serde_json::from_value::<ClientAuditEvent>(unknown).is_err());
    let free_text = json!({ "kind": "logout", "occurredAt": "2026-12-05T01:02:03.000Z", "reason": "Signed out by Jo" });
    assert!(serde_json::from_value::<ClientAuditEvent>(free_text).is_err());
}

#[test]
fn a_batch_holds_one_to_twenty_events() {
    let event = ClientAuditEvent {
        kind: ClientAuditKind::Logout,
        occurred_at: ellmgate_engine_api::Timestamp::from_millis(1_794_879_000_000),
        reason: None,
    };
    let empty = ClientAuditEventBatch { events: Vec::new() };
    assert!(!empty.within_limits());
    let full = ClientAuditEventBatch {
        events: vec![event.clone(); MAX_CLIENT_AUDIT_EVENTS],
    };
    assert!(full.within_limits());
    let over = ClientAuditEventBatch {
        events: vec![event; MAX_CLIENT_AUDIT_EVENTS + 1],
    };
    assert!(!over.within_limits());
}
