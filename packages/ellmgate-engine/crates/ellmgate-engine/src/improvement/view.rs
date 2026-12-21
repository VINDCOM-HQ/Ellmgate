use ellmgate_engine_config::{HarnessDefinition, ImprovementMode, ImprovementPolicy};
use serde_json::Value;

pub(crate) const IMPROVEMENT_POLICY_KEY: &str = "improvementPolicy";

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct View {
    pub targeted: bool,
    pub mode: ImprovementMode,
    pub candidates: u32,
    pub ceiling_usd: Option<f64>,
    pub lessons: bool,
    pub max_kept: u32,
    pub harness_version: u64,
    pub max_steps: Option<u32>,
    pub skills: Vec<String>,
    pub tool_set: Option<Vec<String>>,
}

fn parsed(value: Option<&Value>) -> Option<ImprovementPolicy> {
    value
        .filter(|value| !value.is_null())
        .and_then(|value| serde_json::from_value(value.clone()).ok())
}

#[cfg(test)]
pub(crate) fn policy_of(config: &Value) -> Option<ImprovementPolicy> {
    parsed(config.get(IMPROVEMENT_POLICY_KEY))
}

pub(crate) fn policy() -> Option<ImprovementPolicy> {
    parsed(crate::config_get::managed_agent_control(IMPROVEMENT_POLICY_KEY).as_ref())
}

pub(crate) fn view_of(
    harness: Option<&HarnessDefinition>,
    policy: Option<&ImprovementPolicy>,
    agent: &str,
) -> View {
    let improvement = harness.and_then(|definition| definition.improvement);
    let lessons = harness.and_then(|definition| definition.lessons);
    let targeted = policy.is_some_and(|policy| policy.agents.includes(agent));
    View {
        targeted,
        mode: improvement.map(|found| found.mode).unwrap_or_default(),
        candidates: improvement.map_or(0, |found| found.candidates),
        ceiling_usd: improvement.and_then(|found| found.spend_ceiling_usd),
        lessons: targeted
            && policy.is_some_and(|policy| policy.lessons)
            && lessons.is_some_and(|found| found.enabled && found.max_kept > 0),
        max_kept: lessons.map_or(0, |found| found.max_kept),
        harness_version: harness.map_or(0, |definition| definition.version),
        max_steps: harness
            .and_then(|definition| definition.limits.as_ref())
            .and_then(|limits| limits.max_steps),
        skills: harness
            .and_then(|definition| definition.skills.clone())
            .unwrap_or_default(),
        tool_set: harness.and_then(|definition| definition.tool_set.clone()),
    }
}

pub(crate) fn for_agent(agent: &str) -> View {
    let harness = crate::harness::for_agent(agent);
    view_of(
        harness.as_ref().map(|found| &found.definition),
        policy().as_ref(),
        agent,
    )
}

#[cfg(test)]
#[path = "view_tests.rs"]
mod tests;
