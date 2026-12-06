use super::*;
use gateway_core::advisor::{
    ADVISOR_BLOCKED, ADVISOR_BLOCKED_CODE, ADVISOR_BLOCKED_MESSAGE, ADVISOR_UNAVAILABLE,
};

const AGENTIC: &str = include_str!("streaming/agentic.rs");

fn dlp_block() -> GatewayError {
    GatewayError::Refused(gateway_core::service_refusal::ServiceRefusal::new(
        axum::http::StatusCode::UNPROCESSABLE_ENTITY,
        gateway_core::content_dlp::DLP_BLOCKED_CODE,
        "blocked by the data protection policy",
    ))
}

fn meta() -> compat::ResponsesSseMeta {
    compat::ResponsesSseMeta::new(
        Uuid::now_v7(),
        Uuid::now_v7(),
        String::from("gpt-5"),
        std::sync::Arc::default(),
    )
}

fn wire_of(events: &[Event]) -> String {
    events.iter().map(|event| format!("{event:?}")).collect()
}

#[test]
fn policy_refusals_keep_their_own_turn_failure_codes() {
    for (error, code) in [
        (dlp_block(), TurnFailureCode::DlpBlocked),
        (
            GatewayError::Refused(gateway_core::service_refusal::ServiceRefusal::new(
                axum::http::StatusCode::SERVICE_UNAVAILABLE,
                gateway_core::content_dlp::DLP_POLICY_UNAVAILABLE_CODE,
                "policy unavailable",
            )),
            TurnFailureCode::ConsoleUnavailable,
        ),
        (
            GatewayError::Refused(ADVISOR_BLOCKED),
            TurnFailureCode::AdvisorBlocked,
        ),
        (
            GatewayError::Refused(ADVISOR_UNAVAILABLE),
            TurnFailureCode::AdvisorUnavailable,
        ),
        (
            GatewayError::Forbidden(ForbiddenReason::ToolNotAllowed),
            TurnFailureCode::ToolNotAllowed,
        ),
    ] {
        assert_eq!(gateway_failure_code(&error), code, "{error:?}");
    }
}

#[test]
fn a_refusal_ends_every_stream_format_with_its_code_and_client_message() {
    let refusal = GatewayError::Refused(ADVISOR_BLOCKED);
    for wire in [WireMode::Native, WireMode::OpenAi, WireMode::Responses] {
        let events = refusal_sse_events(wire, Some(&meta()), &refusal);
        assert!(!events.is_empty(), "{wire:?}");
        let wire_text = wire_of(&events);
        assert!(
            wire_text.contains(ADVISOR_BLOCKED_CODE),
            "{wire:?}: {wire_text}"
        );
        assert!(
            wire_text.contains(ADVISOR_BLOCKED_MESSAGE),
            "{wire:?}: {wire_text}"
        );
        assert!(
            !wire_text.contains("provider error"),
            "{wire:?}: {wire_text}"
        );
        assert!(
            !wire_text.contains("turn.finished"),
            "{wire:?}: {wire_text}"
        );
        assert!(!wire_text.contains("[DONE]"), "{wire:?}: {wire_text}");
    }
    let native = wire_of(&refusal_sse_events(WireMode::Native, None, &refusal));
    assert!(native.contains("turn.failed"), "{native}");
    let responses = wire_of(&refusal_sse_events(
        WireMode::Responses,
        Some(&meta()),
        &refusal,
    ));
    assert!(responses.contains("response.failed"), "{responses}");
}

#[test]
fn a_quota_refusal_in_a_stream_reads_as_a_quota_limit_not_forbidden() {
    let refusal =
        GatewayError::Forbidden(ForbiddenReason::Quota(crate::quota::QuotaDenial::default()));
    for wire in [WireMode::Native, WireMode::OpenAi, WireMode::Responses] {
        let wire_text = wire_of(&refusal_sse_events(wire, Some(&meta()), &refusal));
        assert!(
            wire_text.contains(crate::quota::QUOTA_EXCEEDED_CODE),
            "{wire:?}: {wire_text}"
        );
        assert!(
            !wire_text.contains("\\\"forbidden\\\""),
            "{wire:?}: {wire_text}"
        );
    }
}

#[test]
fn a_withheld_reply_is_refused_with_its_own_data_protection_code() {
    assert_eq!(
        gateway_failure_code(&GatewayError::Refused(crate::content_dlp::REPLY_WITHHELD)),
        TurnFailureCode::DlpReplyWithheld
    );
    for wire in [WireMode::Native, WireMode::OpenAi, WireMode::Responses] {
        let wire_text = wire_of(&reply_withheld_sse_events(wire, Some(&meta())));
        assert!(
            wire_text.contains(gateway_core::content_dlp::DLP_REPLY_WITHHELD_CODE),
            "{wire:?}: {wire_text}"
        );
        assert!(
            wire_text.contains(crate::content_dlp::POLICY_WITHHELD_REPLY),
            "{wire:?}: {wire_text}"
        );
    }
}

#[test]
fn a_streamed_agentic_turn_surfaces_the_advisor_refusal_instead_of_finishing() {
    let body = AGENTIC
        .split("pub(super) async fn run_agentic_loop(")
        .nth(1)
        .and_then(|rest| {
            rest.split("\npub(crate) fn agentic_step_is_tool_turn")
                .next()
        })
        .expect("the agentic loop");
    assert!(body.contains("advisor_review.watch("), "{body}");
    let refusal = body
        .find("advisor_review.take_refusal()")
        .expect("the loop reads the advisor verdict");
    let withheld = body
        .find("AuditOutcome::PolicyDenied")
        .expect("the loop handles a withheld reply");
    assert!(
        refusal < withheld,
        "an advisor block is reported before a data protection withhold is considered"
    );
}
