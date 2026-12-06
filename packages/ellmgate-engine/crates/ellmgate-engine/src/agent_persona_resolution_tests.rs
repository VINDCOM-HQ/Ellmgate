use super::*;
use crate::permission::{TargetKind, evaluate_rule_for};
use ellmgate_engine_config::tool_argument_key::{PARITY_FIXTURE, RuleTarget, rule_target};

const PERSONA: &str = "conformance-parity";

fn persona_ruleset(persona_permission: &Value) -> Vec<Value> {
    let built = json!([{
        "name": PERSONA,
        "permission": permission::from_config_value(persona_permission),
    }]);
    let agents = json!({ PERSONA: { "permission": persona_permission } });
    let resolved = append_authoritative_rules(
        built,
        ManagedPolicy {
            permission: None,
            rules: None,
            agents: Some(&agents),
            intents: None,
        },
        &json!({}),
        &json!({}),
    );
    resolved[0]["permission"]
        .as_array()
        .cloned()
        .unwrap_or_default()
}

fn engine_verdict(tool: &str, arguments: &Value, persona_permission: &Value) -> Option<String> {
    let ruleset = persona_ruleset(persona_permission);
    let (kind, target) = match rule_target(tool, arguments) {
        RuleTarget::ArgumentKey(key) => (TargetKind::ArgumentKey, key),
        RuleTarget::Text(text) => (TargetKind::Text, text),
    };
    evaluate_rule_for(kind, tool, &target, &[&ruleset])
        .and_then(|rule| rule.get("action").and_then(Value::as_str))
        .map(str::to_string)
}

#[test]
fn every_shared_parity_resolution_is_the_engine_verdict_for_a_managed_persona() {
    let fixture: Value = serde_json::from_str(PARITY_FIXTURE).expect("fixture");
    let cases = fixture["resolutions"].as_array().expect("resolutions");
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            engine_verdict(
                case["tool"].as_str().expect("tool"),
                &case["arguments"],
                &case["permission"],
            ),
            case["verdict"].as_str().map(str::to_string),
            "{}",
            case["description"]
        );
    }
}

#[test]
fn a_persona_later_allow_overrides_its_own_blanket_deny_on_the_engine() {
    let persona = json!({ "*": "deny", "lookup_find": "allow" });
    assert_eq!(
        engine_verdict("lookup_find", &json!({ "q": "x" }), &persona).as_deref(),
        Some("allow")
    );
    assert_eq!(
        engine_verdict("lookup_list", &json!({}), &persona).as_deref(),
        Some("deny")
    );
}

#[test]
fn a_path_argument_that_climbs_out_of_an_allowed_folder_falls_back_to_the_persona_ask() {
    let persona = json!({ "lookup_find": { "*": "ask", "lookup_find(path=docs/*)": "allow" } });
    for climbing in [
        "docs/../secret/key",
        "docs\\..\\secret\\key",
        "docs/%2e%2e/secret/key",
        "docs/sub/../../secret/key",
    ] {
        assert_eq!(
            engine_verdict("lookup_find", &json!({ "path": climbing }), &persona).as_deref(),
            Some("ask"),
            "{climbing}"
        );
    }
    assert_eq!(
        engine_verdict(
            "lookup_find",
            &json!({ "path": "docs/sub/../readme" }),
            &persona
        )
        .as_deref(),
        Some("allow")
    );
}

#[test]
fn a_path_argument_that_reaches_a_denied_folder_through_traversal_is_denied_on_the_engine() {
    let persona = json!({ "lookup_find": { "lookup_find(path=secret/*)": "deny" } });
    for reaching in [
        "docs/../secret/key",
        "docs\\..\\secret\\key",
        "docs/..%2fsecret%2fkey",
    ] {
        assert_eq!(
            engine_verdict("lookup_find", &json!({ "path": reaching }), &persona).as_deref(),
            Some("deny"),
            "{reaching}"
        );
    }
    assert_eq!(
        engine_verdict(
            "lookup_find",
            &json!({ "path": "docs/secret/key" }),
            &persona
        ),
        None
    );
}
