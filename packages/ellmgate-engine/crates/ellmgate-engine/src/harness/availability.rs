use std::collections::BTreeMap;

use ellmgate_engine_config::ClientApp;
use serde_json::Value;

pub(crate) const AGENT_AVAILABILITY_KEY: &str = "agentAvailability";
pub(crate) const PERSONA_APPS_FIELD: &str = "apps";
pub(crate) const REFUSAL_PERMISSION: &str = "agent_availability";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Availability {
    built_ins: BTreeMap<String, Vec<ClientApp>>,
    personas: BTreeMap<String, Vec<ClientApp>>,
}

fn apps_of(value: &Value) -> Option<Vec<ClientApp>> {
    serde_json::from_value(value.clone()).ok()
}

fn persona_apps(agents: Option<&Value>) -> BTreeMap<String, Vec<ClientApp>> {
    agents
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter(|(_, entry)| entry.get("managed").and_then(Value::as_bool) == Some(true))
        .filter_map(|(name, entry)| {
            let apps = entry.get(PERSONA_APPS_FIELD).and_then(apps_of)?;
            Some((name.clone(), apps))
        })
        .collect()
}

impl Availability {
    pub(crate) fn from_managed(agents: Option<&Value>, built_ins: Option<&Value>) -> Self {
        Self {
            built_ins: built_ins
                .and_then(|value| serde_json::from_value(value.clone()).ok())
                .unwrap_or_default(),
            personas: persona_apps(agents),
        }
    }

    pub(crate) fn managed() -> Self {
        Self::from_managed(
            crate::config_get::managed_agent_override().as_ref(),
            crate::config_get::managed_agent_control(AGENT_AVAILABILITY_KEY).as_ref(),
        )
    }

    fn apps_for(&self, agent: &Value) -> Option<&[ClientApp]> {
        let name = agent.get("name").and_then(Value::as_str)?;
        let native = agent.get("native").and_then(Value::as_bool) == Some(true);
        let hidden = agent.get("hidden").and_then(Value::as_bool) == Some(true);
        match (native, hidden) {
            (true, true) => None,
            (true, false) => self.built_ins.get(name).map(Vec::as_slice),
            (false, _) => self.personas.get(name).map(Vec::as_slice),
        }
    }

    pub(crate) fn offers(&self, agent: &Value, client: Option<ClientApp>) -> bool {
        self.apps_for(agent)
            .is_none_or(|apps| client.is_some_and(|client| apps.contains(&client)))
    }

    pub(crate) fn offered(&self, agents: Vec<Value>, client: Option<ClientApp>) -> Vec<Value> {
        agents
            .into_iter()
            .filter(|agent| self.offers(agent, client))
            .collect()
    }
}

pub(crate) fn refusal_message(agent: &str) -> String {
    let shown: String = agent.chars().take(128).collect();
    format!(
        "The agent {shown} is not available in this app. Your organisation offers it only in other apps; choose another agent."
    )
}

#[cfg(test)]
#[path = "availability_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "gate_tests.rs"]
mod gate_tests;
