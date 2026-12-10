use ellmgate_engine_config::{PermissionAction, PolicyRule};
use serde_json::{Map, Value};

pub(super) fn action_name(action: PermissionAction) -> &'static str {
    match action {
        PermissionAction::Allow => "allow",
        PermissionAction::Deny => "deny",
        PermissionAction::Ask => "ask",
        PermissionAction::AskAllowSession => "ask_allow_session",
        PermissionAction::AskEveryTime => "ask_every_time",
    }
}

pub(super) fn transform_permission(rules: &[PolicyRule]) -> Map<String, Value> {
    let mut permission: Map<String, Value> = Map::new();
    for rule in rules.iter().filter(|rule| rule.intent.is_none()) {
        let perm = rule.permission.as_str();
        let pattern = rule.pattern.as_str();
        let action = Value::String(action_name(rule.action).to_string());
        let is_object = matches!(permission.get(perm), Some(Value::Object(_)));
        if is_object {
            if let Some(Value::Object(map)) = permission.get_mut(perm) {
                map.insert(pattern.to_string(), action);
            }
        } else if pattern == "*" {
            permission.insert(perm.to_string(), action);
        } else {
            let mut map = Map::new();
            if let Some(existing) = permission.get(perm).cloned() {
                map.insert(String::from("*"), existing);
            }
            map.insert(pattern.to_string(), action);
            permission.insert(perm.to_string(), Value::Object(map));
        }
    }
    permission
}

fn position(index: usize) -> Value {
    Value::from(u64::try_from(index).unwrap_or(u64::MAX))
}

fn annotate(mapped: &mut Map<String, Value>, rule: &PolicyRule) {
    if let Some(id) = &rule.rule_id {
        mapped.insert("ruleId".into(), Value::String(id.as_str().to_string()));
    }
    if let Some(on_block) = rule
        .on_block
        .and_then(|on_block| serde_json::to_value(on_block).ok())
    {
        mapped.insert("onBlock".into(), on_block);
    }
}

pub(super) fn transform_permission_rules(rules: &[PolicyRule]) -> Vec<Value> {
    rules
        .iter()
        .enumerate()
        .filter(|(_, rule)| rule.intent.is_none())
        .map(|(index, rule)| {
            let mut mapped = Map::new();
            mapped.insert("position".into(), position(index));
            mapped.insert("permission".into(), Value::String(rule.permission.clone()));
            mapped.insert("pattern".into(), Value::String(rule.pattern.clone()));
            mapped.insert(
                "action".into(),
                Value::String(action_name(rule.action).to_string()),
            );
            annotate(&mut mapped, rule);
            Value::Object(mapped)
        })
        .collect()
}

pub(super) fn transform_permission_intents(rules: &[PolicyRule]) -> Vec<Value> {
    rules
        .iter()
        .enumerate()
        .filter_map(|(index, rule)| {
            let intent = rule.intent?;
            let mut mapped = Map::new();
            mapped.insert("position".into(), position(index));
            mapped.insert("permission".into(), Value::String(rule.permission.clone()));
            mapped.insert(
                "intent".into(),
                serde_json::to_value(intent).unwrap_or(Value::Null),
            );
            for (key, value) in [
                ("pathPattern", &rule.path_pattern),
                ("urlPattern", &rule.url_pattern),
                ("envPattern", &rule.env_pattern),
            ] {
                if let Some(value) = value {
                    mapped.insert(key.into(), Value::String(value.clone()));
                }
            }
            for (key, value) in [("recursive", rule.recursive), ("force", rule.force)] {
                if let Some(value) = value {
                    mapped.insert(key.into(), Value::Bool(value));
                }
            }
            mapped.insert(
                "action".into(),
                Value::String(action_name(rule.action).to_string()),
            );
            annotate(&mut mapped, rule);
            Some(Value::Object(mapped))
        })
        .collect()
}

pub(super) fn action_severity(action: &str) -> u8 {
    match action {
        "deny" => 5,
        "ask_every_time" => 4,
        "ask" => 3,
        "ask_allow_session" => 2,
        "allow" => 1,
        _ => 0,
    }
}

pub(super) fn most_restrictive_action(first: &str, second: &str) -> String {
    if action_severity(first) >= action_severity(second) {
        first.to_string()
    } else {
        second.to_string()
    }
}

pub(super) fn to_pattern_map(value: &Value) -> Map<String, Value> {
    match value {
        Value::String(action) => {
            let mut map = Map::new();
            map.insert("*".into(), Value::String(action.clone()));
            map
        }
        Value::Object(map) => map.clone(),
        _ => Map::new(),
    }
}

fn tightens(action: &str) -> bool {
    action != "allow"
}

pub(super) fn merge_patterns(policy: &Value, persona: &Value) -> Value {
    let policy_patterns = to_pattern_map(policy);
    let persona_patterns = to_pattern_map(persona);
    let mut keys: Vec<String> = policy_patterns.keys().cloned().collect();
    for key in persona_patterns.keys() {
        if !policy_patterns.contains_key(key) {
            keys.push(key.clone());
        }
    }
    let mut merged = Map::new();
    for key in keys {
        let policy_action = policy_patterns.get(&key).and_then(Value::as_str);
        let persona_action = persona_patterns.get(&key).and_then(Value::as_str);
        let value = match (policy_action, persona_action) {
            (Some(first), Some(second)) => most_restrictive_action(first, second),
            (Some(first), None) if tightens(first) => first.to_string(),
            (Some(_), None) => continue,
            (None, Some(second)) => second.to_string(),
            (None, None) => continue,
        };
        merged.insert(key, Value::String(value));
    }
    Value::Object(merged)
}

pub(super) fn merge_with_policy_floor(policy: &Map<String, Value>, persona: &Value) -> Value {
    let persona_map = persona.as_object().cloned().unwrap_or_default();
    let mut keys: Vec<String> = policy.keys().cloned().collect();
    for key in persona_map.keys() {
        if !policy.contains_key(key) {
            keys.push(key.clone());
        }
    }
    let mut result = Map::new();
    for key in keys {
        let policy_value = policy.get(&key);
        let persona_value = persona_map.get(&key);
        match (policy_value, persona_value) {
            (None, Some(value)) => {
                result.insert(key, value.clone());
            }
            (Some(value), None) => {
                result.insert(key, value.clone());
            }
            (Some(Value::String(first)), Some(Value::String(second))) => {
                result.insert(key, Value::String(most_restrictive_action(first, second)));
            }
            (Some(policy_value), Some(persona_value)) => {
                result.insert(key, merge_patterns(policy_value, persona_value));
            }
            (None, None) => {}
        }
    }
    Value::Object(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rules(config: &Value) -> Vec<PolicyRule> {
        serde_json::from_value(config["toolPermissions"].clone()).unwrap()
    }

    #[test]
    fn transform_permission_excludes_intent_rules_from_the_literal_pattern_map() {
        let config = json!({
            "toolPermissions": [
                { "permission": "shell", "pattern": "*", "action": "allow" },
                { "permission": "bash", "pattern": "*", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }
            ]
        });
        let permission = transform_permission(&rules(&config));
        assert_eq!(permission.get("shell"), Some(&json!("allow")));
        assert_eq!(
            permission.get("bash"),
            None,
            "an intent-only rule must not appear in the literal-pattern permission map at all: {permission:?}"
        );
    }

    #[test]
    fn transform_permission_keeps_a_wildcard_rule_when_a_narrower_rule_follows() {
        let config = json!({
            "toolPermissions": [
                { "permission": "edit", "pattern": "*", "action": "allow" },
                { "permission": "edit", "pattern": "*.env", "action": "ask" }
            ]
        });
        let permission = transform_permission(&rules(&config));
        assert_eq!(
            permission.get("edit"),
            Some(&json!({ "*": "allow", "*.env": "ask" })),
            "an admin's wildcard allow must survive a later, more specific rule for the \
             same permission, not be silently discarded: {permission:?}"
        );
    }

    #[test]
    fn transform_permission_merges_a_wildcard_rule_that_follows_a_narrower_rule() {
        let config = json!({
            "toolPermissions": [
                { "permission": "edit", "pattern": "*.env", "action": "ask" },
                { "permission": "edit", "pattern": "*", "action": "allow" }
            ]
        });
        let permission = transform_permission(&rules(&config));
        assert_eq!(
            permission.get("edit"),
            Some(&json!({ "*.env": "ask", "*": "allow" }))
        );
    }

    #[test]
    fn transform_permission_intents_extracts_intent_rules_with_their_pattern_matcher() {
        let config = json!({
            "toolPermissions": [
                { "permission": "shell", "pattern": "*", "action": "allow" },
                { "permission": "bash", "pattern": "*", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" },
                { "permission": "bash", "pattern": "*", "intent": "network", "urlPattern": "https://internal/*", "action": "allow" }
            ]
        });
        let intents = transform_permission_intents(&rules(&config));
        assert_eq!(
            intents,
            vec![
                json!({ "position": 1, "permission": "bash", "intent": "delete", "pathPattern": "secrets/**", "action": "deny" }),
                json!({ "position": 2, "permission": "bash", "intent": "network", "urlPattern": "https://internal/*", "action": "allow" }),
            ]
        );
    }

    #[test]
    fn transform_permission_intents_preserves_recursive_and_force_flags() {
        let config = json!({
            "toolPermissions": [
                { "permission": "bash", "pattern": "*", "intent": "delete", "pathPattern": "build/**", "recursive": true, "force": false, "action": "deny" }
            ]
        });
        let intents = transform_permission_intents(&rules(&config));
        assert_eq!(
            intents,
            vec![json!({ "position": 0,                 "permission": "bash",
                "intent": "delete",
                "pathPattern": "build/**",
                "recursive": true,
                "force": false,
                "action": "deny"
            })]
        );
    }

    fn evaluated(config: &Value, tool: &str, target: &str) -> String {
        let permission = Value::Object(transform_permission(&rules(config)));
        let ruleset = crate::permission::from_config_value(&permission);
        crate::permission::evaluate(tool, target, &[&ruleset])
    }

    #[test]
    fn rules_the_console_resolved_for_equal_priority_policies_keep_the_strictest_action() {
        for (stricter, looser) in [("deny", "ask"), ("deny", "allow"), ("ask", "allow")] {
            let same_key = json!({
                "toolPermissions": [
                    { "permission": "bash", "pattern": "*", "action": stricter },
                    { "permission": "bash", "pattern": "*", "action": stricter }
                ]
            });
            assert_eq!(evaluated(&same_key, "bash", "ls"), stricter);
            let overlapping = json!({
                "toolPermissions": [
                    { "permission": "*", "pattern": "*", "action": looser },
                    { "permission": "bash", "pattern": "*", "action": stricter }
                ]
            });
            assert_eq!(evaluated(&overlapping, "bash", "ls"), stricter);
            assert_eq!(evaluated(&overlapping, "read", "notes.md"), looser);
        }
    }

    #[test]
    fn the_policy_floor_drops_a_policy_allow_pattern_inside_a_tool_the_persona_names() {
        let policy = json!({
            "bash": { "echo conformance-floor-ran": "allow", "rm *": "deny" },
            "read": "allow",
            "edit": "ask"
        });
        let persona = json!({ "bash": { "*": "allow", "echo*conformance-floor-ran*": "deny" } });
        let merged = merge_with_policy_floor(policy.as_object().expect("policy map"), &persona);
        assert_eq!(
            merged,
            json!({
                "bash": { "rm *": "deny", "*": "allow", "echo*conformance-floor-ran*": "deny" },
                "read": "allow",
                "edit": "ask"
            })
        );
    }

    #[test]
    fn the_policy_floor_still_raises_a_shared_rule_to_the_stricter_action() {
        let policy = json!({ "bash": { "*": "ask" }, "webfetch": "deny" });
        let persona = json!({ "bash": "allow", "webfetch": "allow" });
        let merged = merge_with_policy_floor(policy.as_object().expect("policy map"), &persona);
        assert_eq!(merged["bash"], json!({ "*": "ask" }));
        assert_eq!(merged["webfetch"], json!("deny"));
    }

    #[test]
    fn every_policy_parity_case_is_the_engine_decision_on_the_delivered_order() {
        let fixture: Value =
            serde_json::from_str(ellmgate_engine_config::rule_resolution::POLICY_PARITY_FIXTURE)
                .expect("fixture");
        let cases = fixture["cases"].as_array().expect("cases");
        assert!(!cases.is_empty());
        for case in cases {
            let config = json!({ "toolPermissions": case["rules"] });
            let ordered = Value::Array(transform_permission_rules(&rules(&config)));
            let ruleset = crate::permission::from_ordered_rules(&ordered);
            assert_eq!(
                crate::permission::evaluate(
                    case["tool"].as_str().expect("tool"),
                    case["target"].as_str().expect("target"),
                    &[&ruleset]
                ),
                case["engine"].as_str().expect("engine"),
                "{}",
                case["description"]
            );
        }
    }

    #[test]
    fn a_later_priority_still_overrides_a_resolved_tie() {
        let config = json!({
            "toolPermissions": [
                { "permission": "bash", "pattern": "*", "action": "deny" },
                { "permission": "bash", "pattern": "*", "action": "deny" },
                { "permission": "bash", "pattern": "*", "action": "allow" }
            ]
        });
        assert_eq!(evaluated(&config, "bash", "ls"), "allow");
    }

    #[test]
    fn an_ask_allow_session_rule_keeps_its_action_and_ranks_between_ask_and_allow() {
        let config = json!({
            "toolPermissions": [
                { "permission": "edit", "pattern": "*", "action": "ask_allow_session" }
            ]
        });
        assert_eq!(
            transform_permission(&rules(&config)).get("edit"),
            Some(&json!("ask_allow_session"))
        );
        assert_eq!(
            most_restrictive_action("ask_allow_session", "allow"),
            "ask_allow_session"
        );
        assert_eq!(most_restrictive_action("ask_allow_session", "ask"), "ask");
        assert_eq!(most_restrictive_action("deny", "ask"), "deny");
    }
}
