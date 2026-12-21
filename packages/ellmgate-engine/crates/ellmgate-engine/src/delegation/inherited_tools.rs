use super::*;
use crate::harness::ToolOrigins;

pub(super) fn delegating_agents_of(found: &Lineage) -> Arc<[String]> {
    found
        .ancestors
        .iter()
        .flat_map(|ancestor| ancestor.agents.iter().cloned())
        .collect()
}

fn delegators(session_id: &str) -> Arc<[String]> {
    scopes()
        .get(session_id)
        .map(|scope| scope.delegators.clone())
        .unwrap_or_else(|| Arc::from(Vec::new()))
}

type Delegators = Vec<(String, Option<Arc<crate::harness::Harness>>)>;

fn resolved(agents: &[String]) -> Delegators {
    agents
        .iter()
        .map(|agent| (agent.clone(), crate::harness::for_agent(agent)))
        .collect()
}

fn withholding(delegators: &Delegators, tool: &str, origins: &ToolOrigins) -> Option<String> {
    delegators
        .iter()
        .find(|(_, harness)| {
            !crate::harness::tools::passed_down_by(harness.as_deref(), tool, origins)
        })
        .map(|(agent, _)| agent.clone())
}

pub(crate) fn withheld_by(directory: &str, session_id: &str, tool: &str) -> Option<String> {
    let agents = delegators(session_id);
    if agents.is_empty() {
        return None;
    }
    withholding(
        &resolved(&agents),
        tool,
        &crate::turn_tools::current_origins(directory),
    )
}

pub(crate) fn offered_to(directory: &str, session_id: &str, tool_defs: Vec<Value>) -> Vec<Value> {
    let agents = delegators(session_id);
    if agents.is_empty() {
        return tool_defs;
    }
    let origins = crate::turn_tools::current_origins(directory);
    let delegators = resolved(&agents);
    tool_defs
        .into_iter()
        .filter(|definition| {
            withholding(&delegators, crate::harness::tool_name(definition), &origins).is_none()
        })
        .collect()
}

pub(crate) fn withheld_message(tool: &str, delegator: &str) -> String {
    format!(
        "The tool {tool} is not offered to this sub-agent because the {delegator} agent that started it does not offer it, so it was not run. Use only the tools this turn lists."
    )
}
