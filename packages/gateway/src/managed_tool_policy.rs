use std::collections::HashMap;

use sha2::{Digest, Sha256};
use tracing::warn;

use ellmgate_engine_config::rule_resolution::RuleAction;
use ellmgate_engine_config::tool_argument_key::{self, RuleTarget};

use crate::admin::{ManagedAgentTool, ManagedToolPolicyRule};
use crate::persona_tool_rules::rule_target;

const EVERY_TARGET: &str = "*";
const MAX_SHOWN_RULE_CHARS: usize = 120;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PolicyGate {
    Proceed,
    Ask { session_approval: bool },
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct ManagedToolPolicy {
    rules: HashMap<String, Vec<ManagedToolPolicyRule>>,
}

fn normalised(rule: &ManagedToolPolicyRule) -> ManagedToolPolicyRule {
    ManagedToolPolicyRule {
        permission: rule.permission.clone(),
        pattern: rule.pattern.replace('\\', "/"),
        action: rule.action.clone(),
    }
}

impl ManagedToolPolicy {
    #[must_use]
    pub(crate) fn from_tools(tools: &[ManagedAgentTool]) -> Self {
        Self {
            rules: tools
                .iter()
                .map(|tool| {
                    (
                        tool.name.clone(),
                        tool.policy_rules.iter().map(normalised).collect(),
                    )
                })
                .collect(),
        }
    }

    fn governing_rule(
        &self,
        wire_name: &str,
        target: &RuleTarget,
    ) -> Option<&ManagedToolPolicyRule> {
        self.rules.get(wire_name)?.iter().rev().find(|rule| {
            tool_argument_key::text_pattern_matches(wire_name, &rule.permission)
                && target.matches_rule(&rule.pattern, RuleAction::parse(&rule.action))
        })
    }

    #[must_use]
    pub(crate) fn decision(&self, wire_name: &str, target: &RuleTarget) -> RuleAction {
        self.governing_rule(wire_name, target)
            .map_or(RuleAction::Allow, |rule| RuleAction::parse(&rule.action))
    }

    pub(crate) fn gate(&self, wire_name: &str, arguments: &str) -> anyhow::Result<PolicyGate> {
        let target = rule_target(wire_name, arguments);
        match self.decision(wire_name, &target) {
            RuleAction::Allow => Ok(PolicyGate::Proceed),
            RuleAction::Ask => Ok(PolicyGate::Ask {
                session_approval: false,
            }),
            RuleAction::AskAllowSession => Ok(PolicyGate::Ask {
                session_approval: true,
            }),
            RuleAction::Deny => Err(self.refusal(wire_name, &target)),
        }
    }

    fn refusal(&self, wire_name: &str, target: &RuleTarget) -> anyhow::Error {
        warn!(
            tool = %wire_name,
            "tool call refused: the organisation's policy does not allow this call"
        );
        let refused = self.governing_rule(wire_name, target).map_or_else(
            || {
                policy_refusal_message(&ManagedToolPolicyRule {
                    permission: wire_name.to_string(),
                    pattern: EVERY_TARGET.to_string(),
                    action: RuleAction::Deny.name().to_string(),
                })
            },
            policy_refusal_message,
        );
        anyhow::anyhow!("{refused}")
    }

    #[must_use]
    pub(crate) fn fingerprint(&self) -> String {
        let mut names: Vec<&String> = self.rules.keys().collect();
        names.sort();
        let mut hasher = Sha256::new();
        for name in names {
            hasher.update(name.as_bytes());
            hasher.update([0x1d]);
            for rule in self.rules.get(name).into_iter().flatten() {
                for part in [&rule.permission, &rule.pattern, &rule.action] {
                    hasher.update(part.as_bytes());
                    hasher.update([0x1f]);
                }
                hasher.update([0x1e]);
            }
        }
        hex::encode(hasher.finalize())
    }
}

fn shown_rule_text(text: &str) -> String {
    let single_line: String = text
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect();
    let trimmed = single_line.trim();
    if trimmed.chars().count() <= MAX_SHOWN_RULE_CHARS {
        return trimmed.to_string();
    }
    let cut: String = trimmed.chars().take(MAX_SHOWN_RULE_CHARS).collect();
    format!("{}...", cut.trim_end())
}

#[must_use]
pub(crate) fn policy_refusal_message(rule: &ManagedToolPolicyRule) -> String {
    let permission = shown_rule_text(&rule.permission);
    let pattern = shown_rule_text(&rule.pattern);
    let subject = if pattern.is_empty() || pattern == EVERY_TARGET {
        permission
    } else {
        format!("{permission} \"{pattern}\"")
    };
    format!("Blocked by your organisation's policy: {subject} is not allowed.")
}

#[cfg(test)]
#[path = "managed_tool_policy_tests.rs"]
mod tests;
