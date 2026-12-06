use super::*;
use serde_json::json;

#[test]
fn forbids_blanket_always_for_bash_capability_categories() {
    assert!(forbids_blanket_always("bash:file_delete", false));
    assert!(forbids_blanket_always("bash:privilege_escalation", false));
}

#[test]
fn forbids_blanket_always_for_mcp_requests() {
    assert!(forbids_blanket_always("some_mcp_tool", true));
}

#[test]
fn forbids_blanket_always_for_high_impact_builtins() {
    assert!(forbids_blanket_always("webfetch", false));
}

#[test]
fn allows_blanket_always_for_ordinary_permissions() {
    assert!(!forbids_blanket_always("edit", false));
    assert!(!forbids_blanket_always("read", false));
    assert!(!forbids_blanket_always("bash", false));
}

#[test]
fn intents_from_config_value_maps_every_field_into_a_rule_shaped_entry() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    assert_eq!(
        ruleset,
        vec![json!({
            "permission": "bash",
            "pattern": "*",
            "intent": "delete",
            "pathPattern": "secrets/**",
            "action": "deny"
        })]
    );
}

#[test]
fn intents_from_config_value_preserves_recursive_and_force_flags() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "build/**", "recursive": true, "force": false, "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    assert_eq!(
        ruleset,
        vec![json!({
            "permission": "bash",
            "pattern": "*",
            "intent": "delete",
            "pathPattern": "build/**",
            "recursive": true,
            "force": false,
            "action": "deny"
        })]
    );
}

#[test]
fn intents_from_config_value_drops_a_rule_missing_a_required_field() {
    let raw = json!([{ "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }]);
    assert_eq!(intents_from_config_value(&raw), Vec::<Value>::new());
}

#[test]
fn an_admin_authored_intent_rule_actually_denies_the_matching_shell_intent_end_to_end() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    let intent = crate::shell_parser::Intent::Delete {
        path: String::from("secrets/api-key.env"),
        recursive: false,
        force: true,
    };
    let matched = evaluate_intent("bash", &intent, &[&ruleset]);
    assert_eq!(matched.get("action").and_then(Value::as_str), Some("deny"));
}

#[test]
fn a_recursive_scoped_delete_rule_denies_rm_rf_but_not_the_same_path_rm_f() {
    let ruleset = vec![
        json!({ "permission": "bash", "intent": "delete", "pathPattern": "**", "recursive": true, "action": "deny" }),
    ];
    let recursive = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: true,
        force: true,
    };
    let non_recursive = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: false,
        force: true,
    };
    assert_eq!(
        evaluate_intent("bash", &recursive, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("deny")
    );
    assert_eq!(
        evaluate_intent("bash", &non_recursive, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("ask")
    );
}

#[test]
fn a_force_scoped_delete_rule_denies_rm_f_regardless_of_recursive() {
    let ruleset = vec![
        json!({ "permission": "bash", "intent": "delete", "pathPattern": "**", "force": true, "action": "deny" }),
    ];
    let recursive_and_force = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: true,
        force: true,
    };
    let force_only = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: false,
        force: true,
    };
    let neither = crate::shell_parser::Intent::Delete {
        path: String::from("build/output"),
        recursive: false,
        force: false,
    };
    assert_eq!(
        evaluate_intent("bash", &recursive_and_force, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("deny")
    );
    assert_eq!(
        evaluate_intent("bash", &force_only, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("deny")
    );
    assert_eq!(
        evaluate_intent("bash", &neither, &[&ruleset])
            .get("action")
            .and_then(Value::as_str),
        Some("ask")
    );
}

#[test]
fn a_delete_rule_with_no_recursive_or_force_set_matches_any_combination_of_flags() {
    let ruleset = vec![
        json!({ "permission": "bash", "intent": "delete", "pathPattern": "build/**", "action": "deny" }),
    ];
    for (recursive, force) in [(true, true), (false, true), (false, false)] {
        let intent = crate::shell_parser::Intent::Delete {
            path: String::from("build/output"),
            recursive,
            force,
        };
        assert_eq!(
            evaluate_intent("bash", &intent, &[&ruleset])
                .get("action")
                .and_then(Value::as_str),
            Some("deny"),
            "recursive={recursive} force={force} should still match a flag-agnostic rule"
        );
    }
}

#[test]
fn an_admin_authored_intent_rule_does_not_deny_a_non_matching_path() {
    let raw = json!([
        { "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
    ]);
    let ruleset = intents_from_config_value(&raw);
    let intent = crate::shell_parser::Intent::Delete {
        path: String::from("build/output.tmp"),
        recursive: false,
        force: true,
    };
    let matched = evaluate_intent("bash", &intent, &[&ruleset]);
    assert_eq!(matched.get("action").and_then(Value::as_str), Some("ask"));
}
