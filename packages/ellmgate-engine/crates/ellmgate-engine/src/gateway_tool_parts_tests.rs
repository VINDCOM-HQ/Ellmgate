use ellmgate_gateway_api::turn_events::{
    SubagentDelta, SubagentDone, SubagentFailed, SubagentStarted, ToolEnded, ToolRunStatus,
    ToolStarted,
};

use super::*;

const SCOPE: PartScope<'static> = PartScope {
    session_id: "ses_gateway_tools",
    message_id: "msg_gateway_tools",
};

#[test]
fn a_gateway_tool_run_becomes_a_running_then_completed_tool_block() {
    let mut parts = GatewayToolParts::default();
    let started = parts
        .apply(
            &SCOPE,
            GatewayToolEvent::Started(ToolStarted {
                id: String::from("call_1"),
                tool_name: String::from("web_search"),
            }),
        )
        .expect("a start publishes a part");
    assert_eq!(started["type"], "tool");
    assert_eq!(started["tool"], "web_search");
    assert_eq!(started["callId"], "call_1");
    assert_eq!(started["state"]["status"], "running");
    assert!(is_gateway_run(&started));

    let ended = parts
        .apply(
            &SCOPE,
            GatewayToolEvent::Ended(ToolEnded {
                id: String::from("call_1"),
                tool_name: String::from("web_search"),
                status: ToolRunStatus::Done,
            }),
        )
        .expect("an end publishes the finished part");
    assert_eq!(ended["id"], started["id"]);
    assert_eq!(ended["state"]["status"], "completed");
    assert!(parts.abandon().is_empty());
}

#[test]
fn a_subagent_collects_its_streamed_output_and_reports_failure_text() {
    let mut parts = GatewayToolParts::default();
    parts.apply(
        &SCOPE,
        GatewayToolEvent::SubagentStarted(SubagentStarted {
            id: String::from("call_2"),
            subagent_type: String::from("general"),
            description: String::from("Find notes"),
            prompt: String::from("Locate the notes"),
        }),
    );
    for chunk in ["Found ", "three"] {
        assert!(
            parts
                .apply(
                    &SCOPE,
                    GatewayToolEvent::SubagentDelta(SubagentDelta {
                        id: String::from("call_2"),
                        content: String::from(chunk),
                    }),
                )
                .is_none()
        );
    }
    let done = parts
        .apply(
            &SCOPE,
            GatewayToolEvent::SubagentDone(SubagentDone {
                id: String::from("call_2"),
                status: ToolRunStatus::Done,
            }),
        )
        .expect("done publishes");
    assert_eq!(done["tool"], SUBAGENT_TOOL);
    assert_eq!(done["state"]["output"], "Found three");
    assert_eq!(done["state"]["input"]["description"], "Find notes");

    parts.apply(
        &SCOPE,
        GatewayToolEvent::SubagentStarted(SubagentStarted {
            id: String::from("call_3"),
            subagent_type: String::from("general"),
            description: String::from("d"),
            prompt: String::from("p"),
        }),
    );
    let failed = parts
        .apply(
            &SCOPE,
            GatewayToolEvent::SubagentFailed(SubagentFailed::of(
                "call_3",
                ellmgate_gateway_api::turn_events::SubagentFailureCode::SubagentFailed,
            )),
        )
        .expect("failure publishes");
    assert_eq!(failed["state"]["status"], "error");
    assert_eq!(failed["state"]["error"], "Sub-agent task failed");
}

#[test]
fn an_unfinished_gateway_tool_is_closed_as_failed_when_the_turn_ends() {
    let mut parts = GatewayToolParts::default();
    parts.apply(
        &SCOPE,
        GatewayToolEvent::Started(ToolStarted {
            id: String::from("call_4"),
            tool_name: String::from("fetch"),
        }),
    );
    let abandoned = parts.abandon();
    assert_eq!(abandoned.len(), 1);
    assert_eq!(abandoned[0]["state"]["status"], "error");
}

#[test]
fn an_end_for_an_unknown_call_publishes_nothing() {
    let mut parts = GatewayToolParts::default();
    assert!(
        parts
            .apply(
                &SCOPE,
                GatewayToolEvent::Ended(ToolEnded {
                    id: String::from("missing"),
                    tool_name: String::from("x"),
                    status: ToolRunStatus::Error,
                }),
            )
            .is_none()
    );
}
