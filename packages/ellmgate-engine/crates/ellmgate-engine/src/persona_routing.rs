use ellmgate_engine_config::agents::RoutingRule;
pub(crate) use ellmgate_engine_config::routing::{RoutingInput, RunMode, route};
use serde_json::Value;

const ROUTED_STRATEGY: &str = "routed";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RoutingRequest {
    pub(crate) text: String,
    pub(crate) mode: RunMode,
}

impl RoutingRequest {
    pub(crate) fn from_parts(parts: &[Value], mode: RunMode) -> Self {
        Self {
            text: routing_text(parts),
            mode,
        }
    }

    pub(crate) fn input(&self) -> RoutingInput<'_> {
        RoutingInput {
            text: &self.text,
            mode: self.mode,
        }
    }
}

pub(crate) fn is_routed(agent: &Value) -> bool {
    agent.get("modelStrategy").and_then(Value::as_str) == Some(ROUTED_STRATEGY)
}

pub(crate) fn rules_of(agent: &Value) -> Vec<RoutingRule> {
    let Some(rules) = agent.get("routingRules").and_then(Value::as_array) else {
        return Vec::new();
    };
    let parsed = ellmgate_engine_config::routing::readable_rules(rules);
    if parsed.len() != rules.len() {
        tracing::warn!(
            event = "routing_rule_ignored",
            ignored = rules.len() - parsed.len(),
            "routing rules that could not be read were skipped and never match"
        );
    }
    parsed
}

fn is_counted_text(part: &Value) -> bool {
    part.get("type").and_then(Value::as_str) == Some("text")
        && part.get("ignored").and_then(Value::as_bool) != Some(true)
}

pub(crate) fn routing_text(parts: &[Value]) -> String {
    parts
        .iter()
        .filter(|part| is_counted_text(part))
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect()
}

#[cfg(test)]
#[path = "persona_routing_tests.rs"]
mod tests;
