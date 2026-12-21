pub(crate) mod availability;
pub(crate) mod builtin;
pub(crate) mod limits;
pub(crate) mod prompt;
pub(crate) mod rules;
pub(crate) mod targets;
pub(crate) mod tools;

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};

use ellmgate_engine_config::HarnessDefinition;
use serde_json::Value;

pub(crate) use tools::{ToolOrigins, tool_name};

pub(super) const CLOSED_TOOL_SET: [&str; 2] = ["invalid", "question"];
const PARSED_LIMIT: usize = 256;

type Parsed = HashMap<String, (Value, Arc<Harness>)>;

static PARSED: LazyLock<Mutex<Parsed>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Source {
    BuiltIn,
    Managed,
}

#[derive(Debug, PartialEq)]
pub(crate) struct Harness {
    pub(crate) definition: HarnessDefinition,
    pub(crate) source: Source,
}

impl Harness {
    pub(crate) fn built_in(definition: HarnessDefinition) -> Self {
        Self {
            definition,
            source: Source::BuiltIn,
        }
    }

    pub(crate) fn managed(definition: HarnessDefinition) -> Self {
        Self {
            definition,
            source: Source::Managed,
        }
    }

    pub(crate) fn closed() -> Self {
        Self::built_in(closed_definition())
    }
}

fn closed_definition() -> HarnessDefinition {
    HarnessDefinition {
        version: 1,
        working_rules: None,
        tool_set: Some(
            CLOSED_TOOL_SET
                .iter()
                .map(|name| name.to_string())
                .collect(),
        ),
        tool_guidance: None,
        delegation: None,
        skills: Some(Vec::new()),
        check_scripts: None,
        triggers: None,
        limits: None,
        improvement: None,
        lessons: None,
    }
}

pub(crate) fn builtin(name: &str) -> Option<Arc<Harness>> {
    builtin::agent(name).map(|agent| agent.harness.clone())
}

pub(crate) fn is_builtin(name: &str) -> bool {
    builtin::agent(name).is_some()
}

pub(crate) fn for_agent(agent: &str) -> Option<Arc<Harness>> {
    builtin(agent).or_else(|| managed(agent))
}

fn managed(agent: &str) -> Option<Arc<Harness>> {
    let agents = crate::config_get::managed_agent_override()?;
    managed_from(&agents, agent)
}

pub(crate) fn managed_from(agents: &Value, agent: &str) -> Option<Arc<Harness>> {
    let entry = agents.get(agent)?;
    if entry.get("managed").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let raw = entry.get("harness").filter(|raw| !raw.is_null())?;
    Some(parsed(agent, raw))
}

fn parsed(agent: &str, raw: &Value) -> Arc<Harness> {
    let mut cache = PARSED.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some((seen, harness)) = cache.get(agent)
        && seen == raw
    {
        return harness.clone();
    }
    let harness = Arc::new(parsed_or_closed(agent, raw));
    if cache.len() >= PARSED_LIMIT {
        cache.clear();
    }
    cache.insert(agent.to_string(), (raw.clone(), harness.clone()));
    harness
}

fn parsed_or_closed(agent: &str, raw: &Value) -> Harness {
    match serde_json::from_value::<HarnessDefinition>(raw.clone()) {
        Ok(definition) => Harness::managed(definition),
        Err(_) => {
            tracing::warn!(
                event = "harness.managed_unreadable",
                agent,
                "a managed persona's harness could not be read; the agent is offered only the question tool"
            );
            Harness {
                definition: closed_definition(),
                source: Source::Managed,
            }
        }
    }
}

#[cfg(test)]
#[path = "builtin_tests.rs"]
mod builtin_tests;

#[cfg(test)]
#[path = "lookup_tests.rs"]
mod lookup_tests;

#[cfg(test)]
#[path = "turn_tests.rs"]
mod turn_tests;
