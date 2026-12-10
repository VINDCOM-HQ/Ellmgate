use super::ManagedToolPolicy;
use crate::admin::{ManagedAgentTool, ManagedToolPolicyRule};
use serde_json::json;

fn rule(permission: &str, pattern: &str, action: &str) -> ManagedToolPolicyRule {
    ManagedToolPolicyRule {
        rule_id: None,
        permission: permission.to_string(),
        pattern: pattern.to_string(),
        action: action.to_string(),
    }
}

fn tool(name: &str, policy_rules: Vec<ManagedToolPolicyRule>) -> ManagedAgentTool {
    ManagedAgentTool {
        name: name.to_string(),
        description: format!("{name} tool"),
        parameters: json!({ "type": "object" }),
        policy_rules,
    }
}

#[test]
fn the_fingerprint_changes_with_the_rules_and_not_with_their_tool_order() {
    let first = ManagedToolPolicy::from_tools(&[
        tool("webfetch", vec![rule("webfetch", "*", "ask")]),
        tool("websearch", vec![rule("websearch", "*", "allow")]),
    ]);
    let reordered = ManagedToolPolicy::from_tools(&[
        tool("websearch", vec![rule("websearch", "*", "allow")]),
        tool("webfetch", vec![rule("webfetch", "*", "ask")]),
    ]);
    let changed = ManagedToolPolicy::from_tools(&[
        tool("webfetch", vec![rule("webfetch", "*", "ask_every_time")]),
        tool("websearch", vec![rule("websearch", "*", "allow")]),
    ]);
    assert_eq!(first.fingerprint(), reordered.fingerprint());
    assert_ne!(first.fingerprint(), changed.fingerprint());
}

#[test]
fn delivered_rules_keep_their_rule_ids_and_read_backslashes_as_slashes() {
    let mut with_id = rule("webfetch", "https://docs\\a/*", "allow");
    with_id.rule_id = Some(String::from("r-1"));
    let policy = ManagedToolPolicy::from_tools(&[tool("webfetch", vec![with_id])]);
    let rules = policy.rules_for("webfetch");
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].rule_id.as_deref(), Some("r-1"));
    assert_eq!(rules[0].pattern, "https://docs/a/*");
    assert!(policy.rules_for("websearch").is_empty());
}
