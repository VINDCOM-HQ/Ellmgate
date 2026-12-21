use crate::harness::limits::RunLimits;
use crate::resources::Capacity;

use super::{MAX_QUEUED_SUBAGENTS, MAX_RUNNING_SUBAGENTS, MAX_SUBAGENT_DEPTH};

pub(crate) const MACHINE_KEY: &str = "machine";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct EffectiveLimits {
    pub depth: usize,
    pub running: usize,
    pub queued: usize,
    pub heavy_shell: usize,
}

fn capped(limit: Option<impl Into<usize>>, ceiling: usize) -> usize {
    limit.map_or(ceiling, |limit| limit.into().min(ceiling))
}

pub(crate) fn buffer_percent(limits: RunLimits) -> u8 {
    limits
        .resource_buffer_percent
        .unwrap_or(crate::resources::DEFAULT_BUFFER_PERCENT)
        .min(100)
}

fn absolute_depth(limits: RunLimits) -> usize {
    capped(limits.max_depth, MAX_SUBAGENT_DEPTH)
}

pub(crate) fn depth_within(delegator_depth: usize, policy: RunLimits, harness: RunLimits) -> usize {
    let absolute = absolute_depth(policy);
    harness.max_depth.map_or(absolute, |levels| {
        delegator_depth
            .saturating_add(usize::from(levels))
            .min(absolute)
    })
}

pub(crate) fn depth_for_agent(agent: &str, delegator_depth: usize) -> usize {
    depth_within(
        delegator_depth,
        crate::harness::limits::policy_limits(),
        crate::harness::limits::harness_limits(agent),
    )
}

pub(crate) fn delegator_running(limits: RunLimits) -> usize {
    capped(limits.max_running, MAX_RUNNING_SUBAGENTS).max(1)
}

pub(crate) fn tree_running(limits: RunLimits, policy: RunLimits, machine: Capacity) -> usize {
    let tree = RunLimits {
        max_running: policy.max_running,
        ..limits
    };
    effective(tree, machine).running
}

pub(crate) fn queued(limits: RunLimits) -> usize {
    capped(limits.max_queued, MAX_QUEUED_SUBAGENTS)
}

pub(crate) fn effective(limits: RunLimits, machine: Capacity) -> EffectiveLimits {
    let running = capped(limits.max_running, MAX_RUNNING_SUBAGENTS);
    let heavy_shell = capped(limits.max_heavy_shell, usize::from(machine.heavy_shell));
    EffectiveLimits {
        depth: absolute_depth(limits),
        running: running.min(usize::from(machine.subagents)).max(1),
        queued: queued(limits),
        heavy_shell: heavy_shell.max(1),
    }
}

pub(crate) fn with_default_buffer(limits: RunLimits) -> RunLimits {
    RunLimits {
        resource_buffer_percent: Some(buffer_percent(limits)),
        ..limits
    }
}

pub(crate) fn machine_wide() -> RunLimits {
    with_default_buffer(crate::harness::limits::policy_limits())
}

pub(crate) fn for_agent(agent: &str) -> RunLimits {
    machine_wide().narrowed(crate::harness::limits::harness_limits(agent))
}

pub(crate) fn tree_running_now(limits: RunLimits, key: &str) -> usize {
    let machine = crate::resources::capacity_now(key, buffer_percent(limits));
    tree_running(limits, crate::harness::limits::policy_limits(), machine)
}

pub(crate) fn heavy_shell_now() -> usize {
    let limits = machine_wide();
    let machine = crate::resources::capacity_now(MACHINE_KEY, buffer_percent(limits));
    effective(limits, machine).heavy_shell
}

#[cfg(test)]
#[path = "limits_tests.rs"]
mod tests;
