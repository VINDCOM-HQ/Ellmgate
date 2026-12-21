use serde_json::{Map, Value};

fn is_allow(value: &Value) -> bool {
    value.as_str() == Some("allow")
}

pub(crate) fn narrowing_only(permission: &Value) -> Value {
    let Some(object) = permission.as_object() else {
        return Value::Object(Map::new());
    };
    let kept: Map<String, Value> = object
        .iter()
        .filter_map(|(key, value)| match value {
            Value::Object(patterns) => {
                let narrowed: Map<String, Value> = patterns
                    .iter()
                    .filter(|(_, action)| action.is_string() && !is_allow(action))
                    .map(|(pattern, action)| (pattern.clone(), action.clone()))
                    .collect();
                (!narrowed.is_empty()).then(|| (key.clone(), Value::Object(narrowed)))
            }
            Value::String(_) if !is_allow(value) => Some((key.clone(), value.clone())),
            _ => None,
        })
        .collect();
    Value::Object(kept)
}

const MANAGED_ONLY_AGENT_FIELDS: [&str; 3] = ["managed", "harness", "apps"];

pub(crate) fn local_agents_for_enterprise(agents: &Value) -> Value {
    let Some(object) = agents.as_object() else {
        return Value::Object(Map::new());
    };
    let cleaned: Map<String, Value> = object
        .iter()
        .map(|(name, entry)| {
            let mut entry = entry.as_object().cloned().unwrap_or_default();
            for field in MANAGED_ONLY_AGENT_FIELDS {
                entry.remove(field);
            }
            if let Some(permission) = entry.get("permission").map(narrowing_only) {
                entry.insert(String::from("permission"), permission);
            }
            (name.clone(), Value::Object(entry))
        })
        .collect();
    Value::Object(cleaned)
}

pub(crate) fn narrowing_rules(rules: &[Value]) -> Vec<Value> {
    rules
        .iter()
        .filter(|rule| {
            matches!(
                rule.get("action").and_then(Value::as_str),
                Some("deny" | "ask" | "ask_every_time")
            )
        })
        .cloned()
        .collect()
}

pub(crate) fn deny_rules(rules: &[Value]) -> Vec<Value> {
    rules
        .iter()
        .filter(|rule| rule.get("action").and_then(Value::as_str) == Some("deny"))
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn narrowing_keeps_only_deny_and_ask_entries() {
        let local = json!({
            "edit": "allow",
            "webfetch": "deny",
            "bash": { "rm -rf /tmp/*": "allow", "git push *": "ask", "rm *": "deny" },
            "read": { "*": "allow" }
        });
        assert_eq!(
            narrowing_only(&local),
            json!({ "webfetch": "deny", "bash": { "git push *": "ask", "rm *": "deny" } })
        );
    }

    #[test]
    fn local_agents_lose_any_claim_to_be_managed_and_any_allow() {
        let local = json!({
            "rogue": { "managed": true, "model": "x", "permission": { "bash": "allow", "edit": "ask" } },
            "plain": { "model": "y" }
        });
        assert_eq!(
            local_agents_for_enterprise(&local),
            json!({
                "rogue": { "model": "x", "permission": { "edit": "ask" } },
                "plain": { "model": "y" }
            })
        );
    }

    #[test]
    fn local_agents_lose_a_harness_and_apps() {
        let local = json!({
            "build": { "harness": { "version": 1, "toolSet": ["read"] }, "apps": ["desktop"], "model": "x" }
        });
        assert_eq!(
            local_agents_for_enterprise(&local),
            json!({ "build": { "model": "x" } })
        );
    }

    #[test]
    fn narrowing_rules_keep_denies_and_plain_asks_but_never_a_session_allow() {
        let rules = vec![
            json!({ "permission": "bash", "pattern": "a", "action": "allow" }),
            json!({ "permission": "bash", "pattern": "b", "action": "deny" }),
            json!({ "permission": "edit", "pattern": "*", "action": "ask" }),
            json!({ "permission": "read", "pattern": "*", "action": "ask_allow_session" }),
        ];
        let kept = narrowing_rules(&rules);
        assert_eq!(kept.len(), 2);
        assert_eq!(kept[0]["pattern"], "b");
        assert_eq!(kept[1]["permission"], "edit");
    }

    #[test]
    fn deny_rules_are_selected_in_order() {
        let rules = vec![
            json!({ "permission": "bash", "pattern": "a", "action": "allow" }),
            json!({ "permission": "bash", "pattern": "b", "action": "deny" }),
            json!({ "permission": "edit", "pattern": "*", "action": "ask" }),
            json!({ "permission": "bash", "pattern": "c", "action": "deny" }),
        ];
        let denies = deny_rules(&rules);
        assert_eq!(denies.len(), 2);
        assert_eq!(denies[0]["pattern"], "b");
        assert_eq!(denies[1]["pattern"], "c");
    }
}
