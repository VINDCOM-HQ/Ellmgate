use std::collections::HashSet;

use serde_json::json;

use super::*;

fn definition(value: serde_json::Value) -> HarnessDefinition {
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{error}"))
}

#[test]
fn harness_limits_carry_steps_wall_time_depth_and_parallel() {
    let harness = definition(json!({
        "version": 1,
        "limits": { "maxSteps": 40, "wallTimeMinutes": 15, "maxRetries": 2 },
        "delegation": { "maxDepth": 1, "maxParallel": 3 }
    }));
    assert_eq!(
        of_harness(&harness),
        RunLimits {
            max_steps: Some(40),
            wall_time_secs: Some(900),
            max_depth: Some(1),
            max_running: Some(3),
            ..RunLimits::default()
        }
    );
}

#[test]
fn a_harness_without_limits_sets_none() {
    assert_eq!(
        of_harness(&definition(json!({ "version": 1 }))),
        RunLimits::default()
    );
}

#[test]
fn a_harness_step_limit_only_lowers_the_engine_ceiling() {
    let low = of_harness(&definition(
        json!({ "version": 1, "limits": { "maxSteps": 5 } }),
    ));
    let ceiling = crate::delegation::TurnLimits::default();
    assert_eq!(ceiling.with(low).max_steps, 5);
    let high = RunLimits {
        max_steps: Some(10_000),
        ..RunLimits::default()
    };
    assert_eq!(ceiling.with(high).max_steps, ceiling.max_steps);
}

#[test]
fn the_sub_agent_policy_becomes_run_limits() {
    let policy = json!({
        "maxDepth": 1,
        "maxRunning": 6,
        "maxQueued": 8,
        "maxHeavyShell": 2,
        "resourceBufferPercent": 30
    });
    assert_eq!(
        policy_from(Some(&policy)),
        RunLimits {
            max_depth: Some(1),
            max_running: Some(6),
            max_queued: Some(8),
            max_heavy_shell: Some(2),
            resource_buffer_percent: Some(30),
            ..RunLimits::default()
        }
    );
    assert_eq!(policy_from(None), RunLimits::default());
    assert_eq!(
        policy_from(Some(&json!({ "unknown": 1 }))),
        RunLimits::default()
    );
}

#[test]
fn read_only_delegation_reaches_only_the_delegation_policy() {
    let harness = definition(json!({
        "version": 1,
        "delegation": { "targets": ["explore"], "mode": "read_only", "requireScope": true }
    }));
    assert_eq!(
        delegation_of(&harness),
        DelegationPolicy {
            targets: Some(vec![String::from("explore")]),
            read_only: true,
            require_scope: true,
        }
    );
    let writer = definition(json!({ "version": 1, "delegation": { "mode": "write" } }));
    assert_eq!(delegation_of(&writer), DelegationPolicy::default());
}

fn limits(max_steps: Option<u32>, buffer: Option<u8>) -> RunLimits {
    RunLimits {
        max_steps,
        resource_buffer_percent: buffer,
        ..RunLimits::default()
    }
}

#[test]
fn narrowing_keeps_the_smaller_of_two_set_limits() {
    let policy = RunLimits {
        max_steps: Some(120),
        wall_time_secs: Some(600),
        max_depth: Some(2),
        max_running: Some(8),
        max_queued: Some(16),
        max_heavy_shell: Some(3),
        resource_buffer_percent: Some(25),
    };
    let harness = RunLimits {
        max_steps: Some(40),
        wall_time_secs: Some(900),
        max_depth: Some(1),
        max_running: Some(12),
        max_queued: Some(4),
        max_heavy_shell: Some(1),
        resource_buffer_percent: Some(10),
    };
    let expected = RunLimits {
        max_steps: Some(40),
        wall_time_secs: Some(600),
        max_depth: Some(1),
        max_running: Some(8),
        max_queued: Some(4),
        max_heavy_shell: Some(1),
        resource_buffer_percent: Some(25),
    };
    assert_eq!(policy.narrowed(harness), expected);
    assert_eq!(harness.narrowed(policy), expected);
}

#[test]
fn narrowing_takes_a_limit_set_on_only_one_side() {
    assert_eq!(
        limits(None, Some(30)).narrowed(limits(Some(50), None)),
        limits(Some(50), Some(30))
    );
    assert_eq!(
        limits(Some(50), None).narrowed(RunLimits::default()),
        limits(Some(50), None)
    );
}

#[test]
fn narrowing_never_shrinks_the_resource_buffer() {
    assert_eq!(
        limits(None, Some(25)).narrowed(limits(None, Some(5))),
        limits(None, Some(25))
    );
    assert_eq!(
        limits(None, Some(5)).narrowed(limits(None, Some(40))),
        limits(None, Some(40))
    );
}

#[test]
fn an_agent_without_a_harness_gets_no_limit_every_tool_and_no_prompt_text() {
    let _guard = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    assert_eq!(policy_limits(), RunLimits::default());
    assert_eq!(
        policy_limits().narrowed(harness_limits("custom-helper")),
        RunLimits::default()
    );
    assert_eq!(delegation("custom-helper"), DelegationPolicy::default());
    assert!(crate::harness::prompt::for_agent("custom-helper", &HashSet::new()).is_empty());
}

#[test]
fn a_built_in_harness_reaches_every_seam_function() {
    assert_eq!(
        harness_limits("explore"),
        RunLimits {
            max_steps: Some(60),
            wall_time_secs: Some(900),
            max_depth: Some(0),
            ..RunLimits::default()
        }
    );
    assert_eq!(harness_limits("build").max_steps, None);
    let plan = delegation("plan");
    assert!(plan.read_only);
    assert_eq!(
        plan.targets,
        Some(vec![String::from("explore"), String::from("general")])
    );
    assert!(!delegation("build").read_only);
    assert!(delegation("orchestrator").require_scope);
    let offered: HashSet<String> = [String::from("read")].into_iter().collect();
    let sections = crate::harness::prompt::for_agent("build", &offered);
    assert_eq!(sections.len(), 1);
    assert!(sections[0].contains("<agent_guidance>"));
}

#[test]
fn the_managed_sub_agent_policy_sets_the_policy_limits() {
    let _guard = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let scratch = ellmgate_safe_remove::ScratchDir::new("seam-subagent-policy")
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(
        scratch.path().join("ellmgate.json"),
        json!({ "subagentPolicy": { "maxDepth": 1, "maxRunning": 3 } }).to_string(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let _scope = crate::enrollment::console::ManagedDirScope::enter(scratch.path());
    assert_eq!(
        policy_limits(),
        RunLimits {
            max_depth: Some(1),
            max_running: Some(3),
            ..RunLimits::default()
        }
    );
}
