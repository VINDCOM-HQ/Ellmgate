use std::collections::HashMap;

use sha2::{Digest, Sha256};

use crate::admin::{ManagedAgentTool, ManagedToolPolicyRule};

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
        rule_id: rule.rule_id.clone(),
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

    #[cfg(test)]
    #[must_use]
    pub(crate) fn rules_for(&self, wire_name: &str) -> &[ManagedToolPolicyRule] {
        self.rules.get(wire_name).map_or(&[], Vec::as_slice)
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

#[cfg(test)]
#[path = "managed_tool_policy_tests.rs"]
mod tests;
