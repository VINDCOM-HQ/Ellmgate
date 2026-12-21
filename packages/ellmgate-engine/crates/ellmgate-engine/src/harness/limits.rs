use ellmgate_engine_config::{DelegationMode, HarnessDefinition, SubagentPolicy};
use serde_json::Value;

pub(crate) const SUBAGENT_POLICY_KEY: &str = "subagentPolicy";
const SECONDS_PER_MINUTE: u32 = 60;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct RunLimits {
    pub max_steps: Option<u32>,
    pub wall_time_secs: Option<u32>,
    pub max_depth: Option<u8>,
    pub max_running: Option<u16>,
    pub max_queued: Option<u16>,
    pub max_heavy_shell: Option<u16>,
    pub resource_buffer_percent: Option<u8>,
}

fn smaller<T: Ord>(left: Option<T>, right: Option<T>) -> Option<T> {
    match (left, right) {
        (Some(left), Some(right)) => Some(left.min(right)),
        (left, right) => left.or(right),
    }
}

fn larger<T: Ord>(left: Option<T>, right: Option<T>) -> Option<T> {
    match (left, right) {
        (Some(left), Some(right)) => Some(left.max(right)),
        (left, right) => left.or(right),
    }
}

impl RunLimits {
    pub(crate) fn narrowed(self, other: Self) -> Self {
        Self {
            max_steps: smaller(self.max_steps, other.max_steps),
            wall_time_secs: smaller(self.wall_time_secs, other.wall_time_secs),
            max_depth: smaller(self.max_depth, other.max_depth),
            max_running: smaller(self.max_running, other.max_running),
            max_queued: smaller(self.max_queued, other.max_queued),
            max_heavy_shell: smaller(self.max_heavy_shell, other.max_heavy_shell),
            resource_buffer_percent: larger(
                self.resource_buffer_percent,
                other.resource_buffer_percent,
            ),
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct DelegationPolicy {
    pub targets: Option<Vec<String>>,
    pub read_only: bool,
    pub require_scope: bool,
}

fn narrow_u8(value: Option<u32>) -> Option<u8> {
    value.map(|value| u8::try_from(value).unwrap_or(u8::MAX))
}

fn narrow_u16(value: Option<u32>) -> Option<u16> {
    value.map(|value| u16::try_from(value).unwrap_or(u16::MAX))
}

pub(crate) fn of_harness(definition: &HarnessDefinition) -> RunLimits {
    let limits = definition.limits.as_ref();
    let delegation = definition.delegation.as_ref();
    RunLimits {
        max_steps: limits.and_then(|limits| limits.max_steps),
        wall_time_secs: limits
            .and_then(|limits| limits.wall_time_minutes)
            .map(|minutes| minutes.saturating_mul(SECONDS_PER_MINUTE)),
        max_depth: narrow_u8(delegation.and_then(|delegation| delegation.max_depth)),
        max_running: narrow_u16(delegation.and_then(|delegation| delegation.max_parallel)),
        ..RunLimits::default()
    }
}

pub(crate) fn of_policy(policy: &SubagentPolicy) -> RunLimits {
    RunLimits {
        max_depth: narrow_u8(policy.max_depth),
        max_running: narrow_u16(policy.max_running),
        max_queued: narrow_u16(policy.max_queued),
        max_heavy_shell: narrow_u16(policy.max_heavy_shell),
        resource_buffer_percent: narrow_u8(policy.resource_buffer_percent),
        ..RunLimits::default()
    }
}

pub(crate) fn policy_from(value: Option<&Value>) -> RunLimits {
    value
        .and_then(|value| serde_json::from_value::<SubagentPolicy>(value.clone()).ok())
        .map(|policy| of_policy(&policy))
        .unwrap_or_default()
}

pub(crate) fn delegation_of(definition: &HarnessDefinition) -> DelegationPolicy {
    definition
        .delegation
        .as_ref()
        .map(|delegation| DelegationPolicy {
            targets: delegation.targets.clone(),
            read_only: delegation.mode == DelegationMode::ReadOnly,
            require_scope: delegation.require_scope,
        })
        .unwrap_or_default()
}

pub(crate) fn policy_limits() -> RunLimits {
    policy_from(crate::config_get::managed_agent_control(SUBAGENT_POLICY_KEY).as_ref())
}

pub(crate) fn harness_limits(agent: &str) -> RunLimits {
    super::for_agent(agent)
        .map(|harness| of_harness(&harness.definition))
        .unwrap_or_default()
}

pub(crate) fn delegation(agent: &str) -> DelegationPolicy {
    super::for_agent(agent)
        .map(|harness| delegation_of(&harness.definition))
        .unwrap_or_default()
}

#[cfg(test)]
#[path = "limits_tests.rs"]
mod tests;
