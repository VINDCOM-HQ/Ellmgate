use super::*;

#[test]
fn summary_request_carries_the_given_gateway_session_id() {
    let target = SummaryTarget {
        gateway_session_id: "compaction-id",
        persona_name: None,
    };
    let request = summary_request(&target, &[], "", "model-a");
    assert_eq!(
        request.get("sessionId").and_then(Value::as_str),
        Some("compaction-id")
    );
    assert!(request.get("providerId").is_none());
    assert!(request.get("personaName").is_none());
}

#[test]
fn summary_request_names_the_app_default_persona_when_there_is_one() {
    let target = SummaryTarget {
        gateway_session_id: "compaction-id",
        persona_name: Some("reviewer"),
    };
    let request = summary_request(&target, &[], "anthropic", "model-a");
    assert_eq!(
        request.get("personaName").and_then(Value::as_str),
        Some("reviewer")
    );
    assert_eq!(
        request.get("providerId").and_then(Value::as_str),
        Some("anthropic")
    );
}

#[test]
fn summary_turn_never_lands_in_the_conversation_gateway_transcript() {
    let owner = id_mint::GatewayPrincipal {
        tenant: String::from("tenant-a"),
        subject: String::from("user-1"),
    };
    let compaction = id_mint::gateway_compaction_session_id(&owner, "ses_abc123");
    let target = SummaryTarget {
        gateway_session_id: &compaction,
        persona_name: None,
    };
    let request = summary_request(&target, &[], "", "model-a");
    assert_ne!(
        request.get("sessionId").and_then(Value::as_str),
        Some(id_mint::gateway_session_id(&owner, "ses_abc123").as_str())
    );
}

fn outcome(error: Option<&str>, session_error: Option<Value>) -> model_stream::StreamOutcome {
    model_stream::StreamOutcome {
        tool_calls: Vec::new(),
        finish_reason: String::from("error"),
        error: error.map(str::to_string),
        error_code: None,
        session_error,
        usage: None,
        rate_limit: None,
        aborted: false,
        unauthorized: None,
    }
}

#[test]
fn a_quota_denial_keeps_its_structured_error_and_skips_the_fallback_model() {
    let limit = ellmgate_gateway_api::turn_events::QuotaLimit {
        name: Some(String::from("Team cap")),
        kind: ellmgate_gateway_api::turn_events::QuotaLimitKind::Tokens,
        blocked_until: None,
    };
    let denial = crate::quota_error::quota_session_error(Some(&limit), None);
    let denied = outcome(Some("Usage limit reached."), Some(denial.clone()));
    assert!(!retry_on_fallback(&denied, &[]));
    assert_eq!(compaction_error(&denied), Some(denial));
}

#[test]
fn a_suspension_skips_the_fallback_model() {
    let suspended = crate::quota_error::suspended_session_error();
    let denied = outcome(Some("suspended"), Some(suspended.clone()));
    assert!(!retry_on_fallback(&denied, &[]));
    assert_eq!(compaction_error(&denied), Some(suspended));
}

#[test]
fn an_ordinary_failure_still_retries_on_the_fallback_model() {
    let failed = outcome(Some("gateway request failed (502)"), None);
    assert!(retry_on_fallback(&failed, &[]));
    assert_eq!(
        compaction_error(&failed).and_then(|error| error.get("name").cloned()),
        Some(json!("TurnFailed"))
    );
}

#[test]
fn a_budget_or_rate_limit_refusal_is_never_retried_on_the_fallback_model() {
    for code in [
        ellmgate_engine_api::turn_error::TurnErrorCode::BudgetExceeded,
        ellmgate_engine_api::turn_error::TurnErrorCode::RateLimited,
        ellmgate_engine_api::turn_error::TurnErrorCode::QuotaExceeded,
    ] {
        let mut refused = outcome(Some("refused by a limit"), None);
        refused.error_code = Some(code);
        assert!(!retry_on_fallback(&refused, &[]), "{code:?}");
    }
}

#[test]
fn a_policy_refusal_is_never_retried_on_the_fallback_model() {
    for code in [
        ellmgate_engine_api::turn_error::TurnErrorCode::DlpBlocked,
        ellmgate_engine_api::turn_error::TurnErrorCode::AdvisorBlocked,
        ellmgate_engine_api::turn_error::TurnErrorCode::AdvisorUnavailable,
        ellmgate_engine_api::turn_error::TurnErrorCode::ToolNotAllowed,
    ] {
        let mut refused = outcome(Some("refused by policy"), None);
        refused.error_code = Some(code);
        assert!(!retry_on_fallback(&refused, &[]), "{code:?}");
    }
}
