use ellmgate_engine_config::ClientApp;
use serde_json::{Value, json};

pub(crate) use ellmgate_engine_config::CUSTOM_PERSONAS_TARGET;

fn is_built_in(name: &str) -> bool {
    super::is_builtin(name) || ellmgate_engine_config::BUILT_IN_AGENTS.contains(&name)
}

pub(crate) fn is_custom_persona(name: &str, entry: &Value) -> bool {
    entry.get("managed").and_then(Value::as_bool) == Some(true) && !is_built_in(name)
}

pub(crate) fn delivered_in(agents: Option<&Value>) -> Vec<String> {
    delivered_for(agents, crate::agent_controls::host_client())
}

pub(crate) fn delivered_for(agents: Option<&Value>, client: Option<ClientApp>) -> Vec<String> {
    let availability = super::availability::Availability::from_managed(agents, None);
    agents
        .and_then(Value::as_object)
        .map(|entries| {
            entries
                .iter()
                .filter(|(name, entry)| is_custom_persona(name, entry))
                .filter(|(name, _)| availability.offers(&json!({ "name": name }), client))
                .map(|(name, _)| name.clone())
                .collect()
        })
        .unwrap_or_default()
}

pub(crate) fn delivered_names<'a>(names: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    names
        .into_iter()
        .filter(|name| !is_built_in(name))
        .map(str::to_string)
        .collect()
}

pub(crate) fn expanded(targets: &[String], delivered: &[String]) -> Vec<String> {
    targets
        .iter()
        .flat_map(|target| {
            if target == CUSTOM_PERSONAS_TARGET {
                delivered.to_vec()
            } else {
                vec![target.clone()]
            }
        })
        .collect()
}

pub(crate) fn lists(targets: &[String], name: &str, agent_value: &Value) -> bool {
    targets.iter().any(|target| target == name)
        || (targets
            .iter()
            .any(|target| target == CUSTOM_PERSONAS_TARGET)
            && is_custom_persona(name, agent_value))
}

#[cfg(test)]
#[path = "targets_tests.rs"]
mod tests;
