use serde_json::{Value, json};

use super::{interaction_denied, is_interaction_tool};

fn rule(permission: &str, action: &str) -> Value {
    json!({ "permission": permission, "pattern": "*", "action": action })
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

#[test]
fn an_agent_that_denies_the_tool_is_refused_and_a_later_allow_wins() {
    let denied = [rule("question", "deny"), rule("plan_enter", "deny")];
    assert!(interaction_denied("question", &denied).is_some());
    assert!(interaction_denied("plan_enter", &denied).is_some());

    let build = [
        rule("question", "deny"),
        rule("plan_enter", "deny"),
        rule("question", "allow"),
        rule("plan_enter", "allow"),
    ];
    assert!(interaction_denied("question", &build).is_none());
    assert!(interaction_denied("plan_enter", &build).is_none());
}

#[test]
fn an_unmatched_tool_is_not_refused_by_the_gate() {
    assert!(interaction_denied("spec_exit", &[]).is_none());
}
