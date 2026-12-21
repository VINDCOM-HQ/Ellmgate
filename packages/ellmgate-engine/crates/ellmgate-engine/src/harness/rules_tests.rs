use serde_json::json;

use super::*;

fn definition(value: Value) -> HarnessDefinition {
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{error}"))
}

fn decide(rules: &[Value], permission: &str, target: &str) -> String {
    crate::permission::evaluate(permission, target, &[rules])
}

#[test]
fn delegation_targets_narrow_the_task_permission() {
    let harness = definition(json!({
        "version": 1,
        "delegation": { "targets": ["explore", "code-review"] }
    }));
    assert_eq!(
        Value::Object(narrowing(&harness, &[])),
        json!({ "task": { "*": "deny", "explore": "allow", "code-review": "allow" } })
    );
    let rules = narrowing_rules(&harness, &[]);
    assert_eq!(decide(&rules, "task", "explore"), "allow");
    assert_eq!(decide(&rules, "task", "code-review"), "allow");
    assert_eq!(decide(&rules, "task", "general"), "deny");
}

#[test]
fn skills_narrow_the_skill_permission() {
    let harness = definition(json!({ "version": 1, "skills": ["security-review"] }));
    let rules = narrowing_rules(&harness, &[]);
    assert_eq!(decide(&rules, "skill", "security-review"), "allow");
    assert_eq!(decide(&rules, "skill", "deploy"), "deny");
}

#[test]
fn a_depth_of_zero_denies_every_delegation() {
    let harness = definition(json!({
        "version": 1,
        "delegation": { "targets": ["explore"], "maxDepth": 0 }
    }));
    let rules = narrowing_rules(&harness, &[]);
    assert_eq!(decide(&rules, "task", "explore"), "deny");
}

#[test]
fn a_wildcard_target_cannot_widen_the_narrowing() {
    let harness = definition(json!({ "version": 1, "skills": ["*", "docs"] }));
    assert_eq!(
        Value::Object(narrowing(&harness, &[])),
        json!({ "skill": { "*": "deny", "docs": "allow" } })
    );
}

#[test]
fn no_targets_and_no_skills_add_no_rule() {
    let harness = definition(json!({ "version": 1, "delegation": { "mode": "write" } }));
    assert!(narrowing(&harness, &[]).is_empty());
}

#[test]
fn every_built_in_carries_its_own_narrowing() {
    let build = builtin_rules("build", &[]);
    for target in ["explore", "general", "security-review", "documentation"] {
        assert_eq!(decide(&build, "task", target), "allow", "{target}");
    }
    assert_eq!(decide(&build, "task", "custom-helper"), "deny");
    let explore = builtin_rules("explore", &[]);
    assert_eq!(decide(&explore, "task", "general"), "deny");
    let reviewer = builtin_rules("security-review", &[]);
    assert_eq!(decide(&reviewer, "skill", "security-review"), "allow");
    assert_eq!(decide(&reviewer, "skill", "deploy"), "deny");
    assert!(builtin_rules("custom-helper", &[]).is_empty());
}

#[test]
fn the_custom_personas_target_allows_each_delivered_persona() {
    let harness = definition(json!({
        "version": 1,
        "delegation": { "targets": ["explore", crate::harness::targets::CUSTOM_PERSONAS_TARGET] }
    }));
    let delivered = [String::from("researcher")];
    assert_eq!(
        Value::Object(narrowing(&harness, &delivered)),
        json!({ "task": { "*": "deny", "explore": "allow", "researcher": "allow" } })
    );
    let rules = narrowing_rules(&harness, &[]);
    assert_eq!(decide(&rules, "task", "researcher"), "deny");
    assert_eq!(
        decide(
            &rules,
            "task",
            crate::harness::targets::CUSTOM_PERSONAS_TARGET
        ),
        "deny"
    );
}

#[test]
fn build_reaches_delivered_custom_personas_and_no_other_built_in_does() {
    let delivered = [String::from("researcher")];
    assert_eq!(
        decide(&builtin_rules("build", &delivered), "task", "researcher"),
        "allow"
    );
    for agent in ["plan", "orchestrator", "security-review", "explore"] {
        assert_eq!(
            decide(&builtin_rules(agent, &delivered), "task", "researcher"),
            "deny",
            "{agent}"
        );
    }
}
