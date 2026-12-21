use super::*;

fn machine(subagents: u16, heavy_shell: u16) -> Capacity {
    Capacity {
        subagents,
        heavy_shell,
    }
}

fn plenty() -> Capacity {
    machine(64, 64)
}

#[test]
fn with_no_limits_set_the_engine_ceilings_apply() {
    let found = effective(RunLimits::default(), plenty());
    assert_eq!(found.depth, 2);
    assert_eq!(found.running, 8);
    assert_eq!(found.queued, 16);
    assert_eq!(found.heavy_shell, 64);
}

#[test]
fn set_limits_lower_the_ceilings() {
    let limits = RunLimits {
        max_depth: Some(1),
        max_running: Some(3),
        max_queued: Some(5),
        max_heavy_shell: Some(2),
        ..RunLimits::default()
    };
    let found = effective(limits, plenty());
    assert_eq!(
        found,
        EffectiveLimits {
            depth: 1,
            running: 3,
            queued: 5,
            heavy_shell: 2,
        }
    );
}

#[test]
fn limits_never_raise_the_engine_ceilings() {
    let limits = RunLimits {
        max_depth: Some(9),
        max_running: Some(500),
        max_queued: Some(900),
        ..RunLimits::default()
    };
    let found = effective(limits, plenty());
    assert_eq!(found.depth, MAX_SUBAGENT_DEPTH);
    assert_eq!(found.running, MAX_RUNNING_SUBAGENTS);
    assert_eq!(found.queued, MAX_QUEUED_SUBAGENTS);
}

#[test]
fn the_machine_lowers_running_and_heavy_shell_but_not_depth_or_queue() {
    let found = effective(RunLimits::default(), machine(2, 1));
    assert_eq!(found.running, 2);
    assert_eq!(found.heavy_shell, 1);
    assert_eq!(found.depth, 2);
    assert_eq!(found.queued, 16);
}

#[test]
fn running_and_heavy_shell_never_reach_zero() {
    let limits = RunLimits {
        max_running: Some(0),
        max_heavy_shell: Some(0),
        ..RunLimits::default()
    };
    let found = effective(limits, machine(0, 0));
    assert_eq!(found.running, 1);
    assert_eq!(found.heavy_shell, 1);
}

fn levels(max_depth: Option<u8>) -> RunLimits {
    RunLimits {
        max_depth,
        ..RunLimits::default()
    }
}

#[test]
fn the_queue_reads_the_limits_alone() {
    let limits = RunLimits {
        max_queued: Some(3),
        ..RunLimits::default()
    };
    assert_eq!(queued(limits), 3);
}

#[test]
fn a_harness_depth_counts_levels_below_its_delegator() {
    let policy = RunLimits::default();
    assert_eq!(depth_within(0, policy, levels(Some(1))), 1);
    assert_eq!(depth_within(1, policy, levels(Some(1))), 2);
    assert_eq!(depth_within(1, policy, levels(Some(0))), 1);
    assert_eq!(depth_within(0, policy, levels(Some(0))), 0);
}

#[test]
fn the_engine_ceiling_stays_absolute_over_a_relative_harness_depth() {
    let policy = RunLimits::default();
    assert_eq!(depth_within(1, policy, levels(Some(2))), MAX_SUBAGENT_DEPTH);
    assert_eq!(depth_within(2, policy, levels(Some(1))), MAX_SUBAGENT_DEPTH);
    assert_eq!(depth_within(1, policy, levels(None)), MAX_SUBAGENT_DEPTH);
}

#[test]
fn the_policy_depth_stays_absolute_from_the_root() {
    let policy = levels(Some(1));
    assert_eq!(depth_within(0, policy, levels(Some(2))), 1);
    assert_eq!(depth_within(1, policy, levels(Some(1))), 1);
    assert_eq!(depth_within(1, policy, levels(None)), 1);
    assert_eq!(depth_within(0, levels(Some(0)), levels(Some(2))), 0);
}

#[test]
fn a_policy_depth_above_the_ceiling_never_raises_it() {
    assert_eq!(
        depth_within(0, levels(Some(9)), levels(Some(9))),
        MAX_SUBAGENT_DEPTH
    );
}

#[test]
fn a_delegator_parallel_limit_is_its_own_harness_limit_under_the_ceiling() {
    assert_eq!(
        delegator_running(RunLimits::default()),
        MAX_RUNNING_SUBAGENTS
    );
    let limits = RunLimits {
        max_running: Some(2),
        ..RunLimits::default()
    };
    assert_eq!(delegator_running(limits), 2);
    let zero = RunLimits {
        max_running: Some(0),
        ..RunLimits::default()
    };
    assert_eq!(delegator_running(zero), 1);
    let over = RunLimits {
        max_running: Some(90),
        ..RunLimits::default()
    };
    assert_eq!(delegator_running(over), MAX_RUNNING_SUBAGENTS);
}

#[test]
fn the_tree_limit_ignores_a_delegator_harness_parallel_limit() {
    let harness_narrowed = RunLimits {
        max_running: Some(1),
        ..RunLimits::default()
    };
    assert_eq!(
        tree_running(harness_narrowed, RunLimits::default(), plenty()),
        8
    );
    let policy = RunLimits {
        max_running: Some(3),
        ..RunLimits::default()
    };
    assert_eq!(tree_running(harness_narrowed, policy, plenty()), 3);
    assert_eq!(tree_running(harness_narrowed, policy, machine(2, 1)), 2);
}

#[test]
fn the_buffer_defaults_to_a_quarter_and_a_bigger_one_wins() {
    assert_eq!(buffer_percent(RunLimits::default()), 25);
    let policy = RunLimits {
        resource_buffer_percent: Some(40),
        ..RunLimits::default()
    };
    let harness = RunLimits {
        resource_buffer_percent: Some(10),
        ..RunLimits::default()
    };
    assert_eq!(buffer_percent(policy.narrowed(harness)), 40);
    let over = RunLimits {
        resource_buffer_percent: Some(250),
        ..RunLimits::default()
    };
    assert_eq!(buffer_percent(over), 100);
}

#[test]
fn a_harness_cannot_shrink_the_default_buffer() {
    let harness = RunLimits {
        resource_buffer_percent: Some(5),
        ..RunLimits::default()
    };
    assert_eq!(
        buffer_percent(with_default_buffer(RunLimits::default()).narrowed(harness)),
        25
    );
    assert_eq!(buffer_percent(for_agent("build")), 25);
}
