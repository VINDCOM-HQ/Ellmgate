use super::UsageRecord;
use crate::ids::{TenantId, UserId};

fn parse_quota(value: serde_json::Value) -> Result<super::QuotaCheck, serde_json::Error> {
    serde_json::from_value(value)
}

fn denied(limit: serde_json::Value) -> super::QuotaCheck {
    parse_quota(serde_json::json!({
        "allowed": false,
        "remainingTokens": 0,
        "code": "quota_exceeded",
        "limit": limit
    }))
    .expect("quota check parses")
}

#[test]
fn quota_check_reads_the_nested_limit() {
    let check = denied(
        serde_json::json!({ "name": "Engineering", "kind": "cost", "blockedUntil": "2026-10-07T00:00:00.000Z" }),
    );
    let denial = check.denial();
    assert_eq!(denial.name.as_deref(), Some("Engineering"));
    assert_eq!(denial.kind, crate::quota::QuotaLimitKind::Cost);
    assert_eq!(
        denial.blocked_until.as_deref(),
        Some("2026-10-07T00:00:00Z")
    );
}

#[test]
fn quota_check_without_a_limit_denies_with_no_limit_detail() {
    let denial = denied(serde_json::Value::Null).denial();
    assert_eq!(denial, crate::quota::QuotaDenial::default());
}

#[test]
fn quota_check_reads_only_closed_codes_and_carries_no_text() {
    for (raw, code) in [
        ("quota_exceeded", super::QuotaRefusalCode::QuotaExceeded),
        (
            "account_suspended",
            super::QuotaRefusalCode::AccountSuspended,
        ),
        (
            "eval_budget_exhausted",
            super::QuotaRefusalCode::EvalBudgetExhausted,
        ),
    ] {
        let check = parse_quota(serde_json::json!({
            "allowed": false, "remainingTokens": 0, "code": raw, "limit": null
        }))
        .expect("closed code parses");
        assert_eq!(check.code, Some(code));
    }
    for body in [
        serde_json::json!({ "allowed": false, "remainingTokens": 0, "code": "Limit reached", "limit": null }),
        serde_json::json!({ "allowed": false, "remainingTokens": 0, "code": null, "limit": null, "reason": "Limit reached" }),
    ] {
        assert!(parse_quota(body.clone()).is_err(), "{body}");
    }
}

#[test]
fn quota_check_refuses_flat_or_snake_case_limit_fields() {
    for body in [
        serde_json::json!({ "allowed": false, "name": "Engineering" }),
        serde_json::json!({ "allowed": false, "blockedUntil": "2026-10-07T00:00:00Z" }),
        serde_json::json!({ "allowed": false, "limit_name": "Snake" }),
        serde_json::json!({ "allowed": false, "limit": { "blocked_until": "2026-10-08T00:00:00Z" } }),
        serde_json::json!({ "allowed": false, "limit": { "name": 42 } }),
    ] {
        assert!(parse_quota(body.clone()).is_err(), "{body}");
    }
}

#[test]
fn quota_check_refuses_an_unknown_limit_kind() {
    let body = serde_json::json!({
        "allowed": false, "remainingTokens": 0, "code": "quota_exceeded",
        "limit": { "name": null, "kind": "requests", "blockedUntil": null }
    });
    assert!(parse_quota(body).is_err());
}

#[test]
fn usage_record_serializes_duration_ms() {
    let record = UsageRecord {
        tenant_id: TenantId::new(uuid::Uuid::new_v4()),
        user_id: UserId::new(uuid::Uuid::new_v4()),
        model_id: "m".into(),
        provider_id: "p".into(),
        input_tokens: 1,
        output_tokens: 2,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_id: None,
        session_id: Some("s".into()),
        request_id: Some("r".into()),
        duration_ms: Some(1234),
        client_id: Some("ellmgate-agent".into()),
        client_type: Some("desktop".into()),
        usage_source: None,
        persona_name: None,
        occurred_at: chrono::Utc::now(),
        measurement_source: crate::admin::UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: Some("key-1".into()),
    };

    let value = serde_json::to_value(record).expect("serialize");
    assert_eq!(
        value.get("duration_ms").and_then(|v| v.as_u64()),
        Some(1234)
    );
    assert_eq!(
        value.get("clientId").and_then(|v| v.as_str()),
        Some("ellmgate-agent")
    );
    assert_eq!(
        value.get("clientType").and_then(|v| v.as_str()),
        Some("desktop")
    );
    assert!(value.get("idempotency_key").is_none());
    assert!(value.get("idempotencyKey").is_none());
}

fn bare_usage(request_id: Option<&str>) -> UsageRecord {
    UsageRecord {
        tenant_id: TenantId::new(uuid::Uuid::new_v4()),
        user_id: UserId::new(uuid::Uuid::new_v4()),
        model_id: "m".into(),
        provider_id: "p".into(),
        input_tokens: 1,
        output_tokens: 1,
        reasoning_tokens: 0,
        cache_read_tokens: 0,
        cache_write_tokens: 0,
        agent_id: None,
        session_id: None,
        request_id: request_id.map(str::to_string),
        duration_ms: None,
        client_id: None,
        client_type: None,
        usage_source: None,
        persona_name: None,
        occurred_at: chrono::Utc::now(),
        measurement_source: crate::admin::UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: None,
    }
}

#[test]
fn usage_record_always_sends_client_id_and_client_type_even_when_null() {
    let value = serde_json::to_value(bare_usage(Some("r"))).expect("serialize");
    let object = value.as_object().expect("object");
    assert!(object.contains_key("clientId"));
    assert!(object.contains_key("clientType"));
    assert!(value["clientId"].is_null());
    assert!(value["clientType"].is_null());
}

#[test]
fn usage_source_is_sent_only_for_a_service_principal() {
    let interactive = serde_json::to_value(bare_usage(Some("r"))).expect("serialize");
    assert!(interactive.get("usage_source").is_none());
    let evaluation = serde_json::to_value(UsageRecord {
        usage_source: Some(crate::auth_context::USAGE_SOURCE_EVALUATION.into()),
        ..bare_usage(Some("r"))
    })
    .expect("serialize");
    assert_eq!(evaluation["usage_source"], "evaluation");
}

#[test]
fn idempotency_key_is_never_the_shared_request_id() {
    let first = bare_usage(Some("trace-1")).with_idempotency_key();
    let second = bare_usage(Some("trace-1")).with_idempotency_key();
    assert_ne!(first.idempotency_key(), Some("trace-1"));
    assert_ne!(first.idempotency_key(), second.idempotency_key());
    assert_eq!(first.request_id.as_deref(), Some("trace-1"));
}

#[test]
fn idempotency_key_keeps_an_existing_key_across_delivery_retries() {
    let record = UsageRecord {
        occurred_at: chrono::Utc::now(),
        measurement_source: crate::admin::UsageMeasurement::Reported,
        reservation_id: None,
        idempotency_key: Some("attempt-key".into()),
        ..bare_usage(Some("trace-1"))
    }
    .with_idempotency_key();
    assert_eq!(record.idempotency_key(), Some("attempt-key"));
}

#[test]
fn idempotency_key_is_minted_once_when_missing_or_blank() {
    for missing in [None, Some("  ")] {
        let record = UsageRecord {
            occurred_at: chrono::Utc::now(),
            measurement_source: crate::admin::UsageMeasurement::Reported,
            reservation_id: None,
            idempotency_key: missing.map(str::to_string),
            ..bare_usage(Some("trace-1"))
        }
        .with_idempotency_key();
        let key = record.idempotency_key().expect("minted").to_string();
        assert!(uuid::Uuid::parse_str(&key).is_ok());
        assert_eq!(
            record.clone().with_idempotency_key().idempotency_key(),
            Some(key.as_str())
        );
    }
}

#[test]
fn audit_event_serializes_session_and_tool_metadata() {
    use super::AuditEvent;
    use super::AuditOutcome;

    let event = AuditEvent {
        user_id: UserId::new(uuid::Uuid::new_v4()),
        request_id: uuid::Uuid::new_v4(),
        model_id: "gpt-4o".into(),
        provider_id: "openai".into(),
        prompt_tokens: 10,
        completion_tokens: 5,
        outcome: AuditOutcome::Success,
        duration_ms: 100,
        actor_email: None,
        ip_address: None,
        user_agent: None,
        integration_key_id: None,
        auth_method: None,
        wire_user_hash: None,
        session_id: Some("e5555555-5555-4555-8555-555555555555".into()),
        llm_tool_call_count: 2,
        attachment_count: 0,
        attachment_bytes: 0,
        record_metrics: true,
    };

    let value = serde_json::to_value(event).expect("serialize");
    assert!(value.get("tenantId").is_none());
    assert!(value.get("session_id").is_none());
    assert_eq!(
        value.get("sessionId").and_then(|v| v.as_str()),
        Some("e5555555-5555-4555-8555-555555555555")
    );
    assert_eq!(
        value.get("llmToolCallCount").and_then(|v| v.as_u64()),
        Some(2)
    );
}

#[test]
fn audit_event_serializes_record_metrics_and_attachment_fields() {
    use super::AuditEvent;
    use super::AuditOutcome;

    let event = AuditEvent {
        user_id: UserId::new(uuid::Uuid::new_v4()),
        request_id: uuid::Uuid::new_v4(),
        model_id: "gpt-4o".into(),
        provider_id: "openai".into(),
        prompt_tokens: 1,
        completion_tokens: 1,
        outcome: AuditOutcome::PolicyDenied,
        duration_ms: 3,
        actor_email: None,
        ip_address: None,
        user_agent: None,
        integration_key_id: None,
        auth_method: None,
        wire_user_hash: None,
        session_id: None,
        llm_tool_call_count: 0,
        attachment_count: 4,
        attachment_bytes: 8_589_934_592,
        record_metrics: false,
    };

    let value = serde_json::to_value(event).expect("serialize");
    assert_eq!(
        value.get("recordMetrics").and_then(|v| v.as_bool()),
        Some(false)
    );
    assert_eq!(
        value.get("attachmentCount").and_then(|v| v.as_u64()),
        Some(4)
    );
    assert_eq!(
        value.get("attachmentBytes").and_then(|v| v.as_u64()),
        Some(8_589_934_592)
    );
    assert_eq!(
        value.get("outcome").and_then(|v| v.as_str()),
        Some("policy_denied")
    );
}

#[test]
fn license_status_reads_the_contract_shape_and_refuses_other_fields() {
    let current = serde_json::json!({
        "status": "active",
        "enforced": false,
        "licensed": true,
        "tier": "enterprise",
        "expiresAt": null,
        "entitlementToken": null,
        "auditTrail": null
    });
    let parsed: super::LicenseStatus =
        serde_json::from_value(current.clone()).expect("contract payload");
    assert_eq!(parsed.audit_trail, None);
    assert!(!parsed.enforced);
    assert!(parsed.chat_audit_licensed());
    let missing_enforced = serde_json::json!({
        "status": "active",
        "licensed": true,
        "tier": "enterprise"
    });
    assert!(serde_json::from_value::<super::LicenseStatus>(missing_enforced).is_err());
    let mut widened = current.clone();
    widened["grace"] = serde_json::json!(true);
    assert!(serde_json::from_value::<super::LicenseStatus>(widened).is_err());
    let mut snake = current;
    snake["audit_trail"] = serde_json::json!(true);
    assert!(serde_json::from_value::<super::LicenseStatus>(snake).is_err());
}

#[test]
fn a_trace_span_names_its_window_and_carries_closed_camel_case_attributes() {
    let at = chrono::DateTime::parse_from_rfc3339("2026-11-17T01:30:00.250Z")
        .expect("instant")
        .with_timezone(&chrono::Utc);
    let span = super::TraceSpanRecord {
        trace_id: "4bf92f3577b34da6a3ce929d0e0e4736".into(),
        span_id: "00f067aa0ba902b7".into(),
        parent_span_id: None,
        name: "chat.request".into(),
        kind: None,
        service_name: None,
        session_id: None,
        user_id: None,
        started_at: at,
        ended_at: Some(at),
        duration_ms: None,
        status: super::TraceSpanStatus::Ok,
        attributes: super::TraceSpanAttributes {
            request_id: uuid::Uuid::nil(),
            outcome: super::AuditOutcome::PolicyDenied,
            model: Some(super::TraceSpanModelAttributes {
                model_id: "gpt-5".into(),
                provider_id: "openai".into(),
                prompt_tokens: 12,
                completion_tokens: 3,
                measurement_source: super::MeasurementSource::Estimated,
                attachment_count: 1,
            }),
        },
    };
    let wire = serde_json::to_value(&span).expect("encode");
    assert_eq!(wire["startedAt"], "2026-11-17T01:30:00.250Z");
    assert_eq!(wire["endedAt"], "2026-11-17T01:30:00.250Z");
    assert!(wire.get("startTime").is_none());
    assert_eq!(wire["status"], "ok");
    assert_eq!(
        wire["attributes"],
        serde_json::json!({
            "requestId": "00000000-0000-0000-0000-000000000000",
            "outcome": "policy_denied",
            "modelId": "gpt-5",
            "providerId": "openai",
            "promptTokens": 12,
            "completionTokens": 3,
            "measurementSource": "estimated",
            "attachmentCount": 1
        })
    );
}

#[test]
fn a_rejected_web_access_entry_carries_issues_not_a_reason() {
    let reply: super::EntryAcceptance = serde_json::from_value(serde_json::json!({
        "accepted": 0,
        "rejected": [{ "index": 0, "issues": [{ "path": "host", "message": "Invalid host" }] }]
    }))
    .expect("issue shaped rejection parses");
    assert_eq!(reply.rejected[0].issues[0].path, "host");
    assert!(
        serde_json::from_value::<super::EntryAcceptance>(serde_json::json!({
            "accepted": 0,
            "rejected": [{ "index": 0, "reason": "host: Invalid host" }]
        }))
        .is_err()
    );
}
