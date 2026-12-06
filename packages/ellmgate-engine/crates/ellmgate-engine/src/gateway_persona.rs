use ellmgate_engine_config::{ClientApp, DefaultAgents};
use serde_json::Value;

pub(crate) const PERSONA_NAME_FIELD: &str = "personaName";

struct PersonaRows<'a> {
    managed_agents: Option<&'a Value>,
    defaults: &'a DefaultAgents,
    client: Option<ClientApp>,
}

impl PersonaRows<'_> {
    fn has_usable_row(&self, name: &str) -> bool {
        self.managed_agents
            .and_then(|agents| agents.get(name))
            .is_some_and(|row| row.get("hidden").and_then(Value::as_bool) != Some(true))
    }

    fn app_default(&self) -> Option<String> {
        let configured = self
            .client
            .and_then(|client| self.defaults.for_client(client));
        [configured, self.defaults.fallback.as_deref()]
            .into_iter()
            .flatten()
            .find(|name| self.has_usable_row(name))
            .map(str::to_string)
    }

    fn for_agent(&self, agent: Option<&str>) -> Option<String> {
        agent
            .map(str::trim)
            .filter(|name| !name.is_empty() && self.has_usable_row(name))
            .map(str::to_string)
            .or_else(|| self.app_default())
    }
}

fn with_managed_rows<T>(apply: impl FnOnce(&PersonaRows<'_>) -> T) -> T {
    let managed_agents = crate::config_get::managed_agent_override();
    let defaults = crate::agent_controls::managed_default_agents();
    apply(&PersonaRows {
        managed_agents: managed_agents.as_ref(),
        defaults: &defaults,
        client: crate::agent_controls::host_client(),
    })
}

pub(crate) fn for_agent(agent: &str) -> Option<String> {
    with_managed_rows(|rows| rows.for_agent(Some(agent)))
}

pub(crate) fn for_engine_agent() -> Option<String> {
    with_managed_rows(|rows| rows.for_agent(None))
}

#[cfg(test)]
#[path = "gateway_persona_tests.rs"]
mod tests;
