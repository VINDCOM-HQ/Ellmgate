use ellmgate_engine_config::HarnessDefinition;
use serde_json::{Map, Value};

pub(crate) const DELEGATION_PERMISSION: &str = "task";
pub(crate) const SKILL_PERMISSION: &str = "skill";
const EVERY: &str = "*";
const DENY: &str = "deny";
const ALLOW: &str = "allow";

fn allow_only(names: &[String]) -> Value {
    let allowed = names
        .iter()
        .filter(|name| name.as_str() != EVERY)
        .map(|name| (name.clone(), Value::from(ALLOW)));
    Value::Object(
        std::iter::once((EVERY.to_string(), Value::from(DENY)))
            .chain(allowed)
            .collect(),
    )
}

fn delegation_targets(definition: &HarnessDefinition, delivered: &[String]) -> Option<Vec<String>> {
    let delegation = definition.delegation.as_ref()?;
    if delegation.max_depth == Some(0) {
        return Some(Vec::new());
    }
    delegation
        .targets
        .as_deref()
        .map(|targets| super::targets::expanded(targets, delivered))
}

pub(crate) fn narrowing(
    definition: &HarnessDefinition,
    delivered: &[String],
) -> Map<String, Value> {
    let task = delegation_targets(definition, delivered)
        .map(|targets| (DELEGATION_PERMISSION.to_string(), allow_only(&targets)));
    let skill = definition
        .skills
        .as_deref()
        .map(|skills| (SKILL_PERMISSION.to_string(), allow_only(skills)));
    task.into_iter().chain(skill).collect()
}

pub(crate) fn narrowing_rules(definition: &HarnessDefinition, delivered: &[String]) -> Vec<Value> {
    crate::permission::from_config_value(&Value::Object(narrowing(definition, delivered)))
}

pub(crate) fn builtin_rules(agent: &str, delivered: &[String]) -> Vec<Value> {
    super::builtin(agent)
        .map(|harness| narrowing_rules(&harness.definition, delivered))
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "rules_tests.rs"]
mod tests;
