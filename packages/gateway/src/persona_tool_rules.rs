use std::cmp::Ordering;

use serde_json::Value;
use sha2::{Digest, Sha256};

use ellmgate_engine_config::rule_resolution::{self, MatchedRule, RuleAction};
use ellmgate_engine_config::tool_argument_key::{self, RuleTarget};

use crate::admin::{PermissionRule, PersonaPermissions};

const EVERY_TARGET: &str = "*";

#[derive(Debug, Clone, PartialEq, Eq)]
struct ToolRule {
    permission: String,
    pattern: String,
    action: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolVerdict {
    Allow,
    Deny,
    Ask { session_approval: bool },
}

impl From<RuleAction> for ToolVerdict {
    fn from(action: RuleAction) -> Self {
        match action {
            RuleAction::Allow => Self::Allow,
            RuleAction::Ask | RuleAction::AskAllowSession => Self::Ask {
                session_approval: true,
            },
            RuleAction::AskEveryTime => Self::Ask {
                session_approval: false,
            },
            RuleAction::Deny => Self::Deny,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PersonaToolRules {
    rules: Vec<ToolRule>,
}

fn stored_order(left: &str, right: &str) -> Ordering {
    left.len()
        .cmp(&right.len())
        .then_with(|| left.as_bytes().cmp(right.as_bytes()))
}

fn in_stored_order<'a, V>(entries: impl Iterator<Item = (&'a String, V)>) -> Vec<(&'a String, V)> {
    let mut ordered: Vec<(&'a String, V)> = entries.collect();
    ordered.sort_by(|(left, _), (right, _)| stored_order(left, right));
    ordered
}

fn normalised(pattern: &str) -> String {
    pattern.replace('\\', "/")
}

fn rules_for(permission: &str, rule: &PermissionRule) -> Vec<ToolRule> {
    match rule {
        PermissionRule::Action(action) => vec![ToolRule {
            permission: permission.to_string(),
            pattern: EVERY_TARGET.to_string(),
            action: action.clone(),
        }],
        PermissionRule::Patterns(patterns) => in_stored_order(patterns.iter())
            .into_iter()
            .map(|(pattern, action)| ToolRule {
                permission: permission.to_string(),
                pattern: normalised(pattern),
                action: action.clone(),
            })
            .collect(),
    }
}

fn parsed_arguments(arguments: &str) -> Value {
    serde_json::from_str(arguments).unwrap_or(Value::Null)
}

#[must_use]
pub fn arg_shape_key(tool: &str, args: &Value) -> String {
    tool_argument_key::argument_key(tool, args)
}

#[must_use]
pub fn rule_target(wire_name: &str, arguments: &str) -> RuleTarget {
    match tool_argument_key::rule_target(wire_name, &parsed_arguments(arguments)) {
        RuleTarget::ArgumentKey(key) => RuleTarget::ArgumentKey(normalised(&key)),
        RuleTarget::Text(text) => RuleTarget::Text(normalised(&text)),
    }
}

impl PersonaToolRules {
    #[must_use]
    pub fn from_permissions(permission: &PersonaPermissions) -> Self {
        Self {
            rules: in_stored_order(permission.iter())
                .into_iter()
                .flat_map(|(key, rule)| rules_for(key, rule))
                .collect(),
        }
    }

    #[must_use]
    pub fn verdict(&self, wire_name: &str, arguments: &str) -> ToolVerdict {
        let target = rule_target(wire_name, arguments);
        let matching = self.rules.iter().filter_map(|rule| {
            let action = RuleAction::parse(&rule.action);
            (tool_argument_key::text_pattern_matches(wire_name, &rule.permission)
                && tool_argument_key::tool_rule_matches(wire_name, &target, &rule.pattern, action))
            .then_some(MatchedRule {
                permission: &rule.permission,
                pattern: &rule.pattern,
                action,
            })
        });
        rule_resolution::resolve(matching).map_or(ToolVerdict::Allow, ToolVerdict::from)
    }

    #[must_use]
    pub fn denies(&self, wire_name: &str, arguments: &str) -> bool {
        self.verdict(wire_name, arguments) == ToolVerdict::Deny
    }

    #[must_use]
    pub fn fingerprint(&self) -> String {
        let mut hasher = Sha256::new();
        for rule in &self.rules {
            for part in [&rule.permission, &rule.pattern, &rule.action] {
                hasher.update(part.as_bytes());
                hasher.update([0x1f]);
            }
            hasher.update([0x1e]);
        }
        hex::encode(hasher.finalize())
    }
}

#[cfg(test)]
#[path = "persona_tool_rules_tests.rs"]
mod tests;
