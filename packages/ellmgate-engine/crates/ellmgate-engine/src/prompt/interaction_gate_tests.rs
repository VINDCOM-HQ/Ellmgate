use serde_json::{Value, json};

use super::{GateContext, interaction_refusal, is_interaction_tool};

fn rule(permission: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": "*", "action": action })
}

fn gate<'a>(session_id: &'a str, ruleset: &'a [Value]) -> GateContext<'a> {
    GateContext {
        directory: "/tmp/interaction-gate-tests",
        session_id,
        ruleset,
        agent_ruleset: ruleset,
    }
}

#[test]
fn question_and_mode_switch_tools_are_interaction_tools() {
    for name in [
        "question",
        "plan_enter",
        "plan_exit",
        "spec_enter",
        "spec_exit",
        "harness_enter",
        "harness_exit",
    ] {
        assert!(is_interaction_tool(name), "{name}");
    }
    assert!(!is_interaction_tool("bash"));
}

#[tokio::test]
async fn an_agent_that_denies_a_mode_switch_is_refused_and_a_later_allow_wins() {
    let denied = [rule("plan_enter", "deny")];
    assert!(
        interaction_refusal(&gate("interaction-deny", &denied), "plan_enter")
            .await
            .is_some()
    );
    let build = [rule("plan_enter", "deny"), rule("plan_enter", "allow")];
    assert!(
        interaction_refusal(&gate("interaction-allow", &build), "plan_enter")
            .await
            .is_none()
    );
}

#[tokio::test]
async fn a_question_is_never_refused_even_when_a_rule_denies_it() {
    let denied = [
        rule("question", "deny"),
        rule("*", "deny"),
        json!({ "permission": "question", "pattern": "*", "action": "deny", "managed": true }),
    ];
    assert!(
        interaction_refusal(&gate("interaction-question", &denied), "question")
            .await
            .is_none()
    );
}

#[tokio::test]
async fn a_tool_that_is_not_a_mode_switch_is_not_gated() {
    let denied = [rule("*", "deny")];
    assert!(
        interaction_refusal(&gate("interaction-unmatched", &denied), "bash")
            .await
            .is_none()
    );
}
