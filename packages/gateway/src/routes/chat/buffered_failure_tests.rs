use axum::http::StatusCode;

use super::streaming::{ACCOUNTING_FAILURE_CODE, ACCOUNTING_FAILURE_MESSAGE};
use super::{BufferedChatOutcome, buffered_failure};
use crate::admin::AuditOutcome;

fn errored(detail: &str) -> BufferedChatOutcome {
    BufferedChatOutcome {
        assistant_message_id: None,
        reasoning: None,
        text: String::new(),
        tool_calls: Vec::new(),
        prompt_tokens: 12,
        completion_tokens: 4,
        cached_tokens: 0,
        reasoning_tokens: 0,
        outcome: AuditOutcome::Error,
        errored: true,
        error_detail: Some(detail.to_string()),
        provider_error: None,
        context_overflow: false,
        wire_model: "openai/gpt-4o".into(),
        finish_reason: "stop".into(),
        text_already_streamed: false,
        refusal_class: None,
        policy_hold: None,
    }
}

#[test]
fn an_accounting_failure_is_a_coded_outage_not_an_opaque_internal_error() {
    let refusal = buffered_failure(&errored(ACCOUNTING_FAILURE_MESSAGE));
    assert_eq!(refusal.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(refusal.house_code(), ACCOUNTING_FAILURE_CODE);
    assert_eq!(refusal.openai_error_code(), Some(ACCOUNTING_FAILURE_CODE));
    assert!(refusal.retry_after_seconds().is_some());
}

#[test]
fn an_unexplained_buffered_failure_stays_internal() {
    let failure = buffered_failure(&errored("provider timeout"));
    assert_eq!(failure.status(), StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(failure.house_code(), "internal_error");
}
