use serde_json::{Value, json};

use super::*;

fn task(pattern: &str, action: &str) -> Value {
    json!({ "permission": "task", "pattern": pattern, "action": action })
}

fn blanket_task_deny(restrictions: &Value) -> bool {
    restrictions
        .as_array()
        .into_iter()
        .flatten()
        .any(|rule| *rule == task("*", "deny"))
}

#[test]
fn a_target_list_lets_a_sub_agent_delegate() {
    assert!(may_delegate(&[task("*", "deny"), task("explore", "allow")]));
}

#[test]
fn an_ask_for_one_target_lets_a_sub_agent_delegate() {
    assert!(may_delegate(&[task("*", "deny"), task("general", "ask")]));
}

#[test]
fn a_blanket_deny_keeps_a_sub_agent_from_delegating() {
    assert!(!may_delegate(&[task("*", "deny")]));
}

#[test]
fn a_target_whose_allow_is_overridden_by_a_later_deny_does_not_count() {
    assert!(!may_delegate(&[
        task("explore", "allow"),
        task("*", "deny")
    ]));
}

#[test]
fn no_task_rule_leaves_delegation_to_the_ask() {
    assert!(may_delegate(&[]));
}

#[test]
fn the_specialists_keep_their_explore_sweeps_as_children() {
    for specialist in [
        "security-review",
        "code-review",
        "test-writer",
        "documentation",
    ] {
        let rules = crate::harness::rules::builtin_rules(specialist, &[]);
        assert!(may_delegate(&rules), "{specialist}");
        assert!(
            !blanket_task_deny(&child_restrictions(&rules, false)),
            "{specialist}"
        );
    }
}

#[test]
fn explore_still_cannot_delegate_as_a_child() {
    let rules = crate::harness::rules::builtin_rules("explore", &[]);
    assert!(!may_delegate(&rules));
    assert!(blanket_task_deny(&child_restrictions(&rules, true)));
}
