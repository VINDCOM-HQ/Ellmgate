use serde_json::Value;

use super::wildcard_match;

pub(super) fn intent_matches(rule: &Value, intent: &crate::shell_parser::Intent) -> bool {
    use crate::shell_parser::Intent;
    let Some(rule_intent) = rule.get("intent").and_then(Value::as_str) else {
        return false;
    };
    match intent {
        Intent::Delete {
            path,
            recursive,
            force,
        } => {
            if rule_intent != "delete" {
                return false;
            }
            if let Some(rule_recursive) = rule.get("recursive").and_then(Value::as_bool)
                && rule_recursive != *recursive
            {
                return false;
            }
            if let Some(rule_force) = rule.get("force").and_then(Value::as_bool)
                && rule_force != *force
            {
                return false;
            }
            match rule.get("pathPattern").and_then(Value::as_str) {
                None => true,
                Some(pattern) => wildcard_match(&path.replace('\\', "/"), pattern),
            }
        }
        Intent::Write { path } | Intent::Read { path } => {
            let kind = match intent {
                Intent::Write { .. } => "write",
                _ => "read",
            };
            if rule_intent != kind {
                return false;
            }
            match rule.get("pathPattern").and_then(Value::as_str) {
                None => true,
                Some(pattern) => wildcard_match(&path.replace('\\', "/"), pattern),
            }
        }
        Intent::Network { url, .. } => {
            if rule_intent != "network" {
                return false;
            }
            match rule.get("urlPattern").and_then(Value::as_str) {
                None => true,
                Some(pattern) => url.as_deref().is_some_and(|u| wildcard_match(u, pattern)),
            }
        }
        Intent::Env { name, .. } => {
            if rule_intent != "env" {
                return false;
            }
            match rule.get("envPattern").and_then(Value::as_str) {
                None => true,
                Some(pattern) => wildcard_match(name, pattern),
            }
        }
        Intent::Exec { .. } | Intent::Unknown { .. } => false,
    }
}
