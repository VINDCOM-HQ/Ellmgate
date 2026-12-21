use std::time::{Duration, Instant};

use crate::harness::limits::RunLimits;

use super::*;

fn run(max_steps: Option<u32>, wall_time_secs: Option<u32>) -> RunLimits {
    RunLimits {
        max_steps,
        wall_time_secs,
        ..RunLimits::default()
    }
}

#[test]
fn run_limits_with_nothing_set_leave_the_turn_limits_unchanged() {
    assert_eq!(
        TurnLimits::default().with(RunLimits::default()),
        TurnLimits::default()
    );
    assert_eq!(TurnLimits::default().deadline, None);
}

#[test]
fn a_step_limit_only_lowers_the_engine_ceiling() {
    let lowered = TurnLimits::default().with(run(Some(5), None));
    assert_eq!(lowered.max_steps, 5);
    assert!(!lowered.exhausted(5));
    assert!(lowered.exhausted(6));
    let above = TurnLimits::default().with(run(Some(500), None));
    assert_eq!(above.max_steps, MAX_AGENT_STEPS);
}

#[test]
fn a_wall_time_sets_a_deadline_the_turn_has_not_reached_yet() {
    let before = Instant::now();
    let limits = TurnLimits::default().with(run(None, Some(3600)));
    let deadline = limits.deadline.unwrap_or(before);
    assert!(deadline >= before + Duration::from_secs(3600));
    assert!(!limits.exhausted(1));
}

#[test]
fn a_passed_deadline_exhausts_the_turn_before_the_step_limit() {
    let limits = TurnLimits {
        deadline: Some(Instant::now()),
        ..TurnLimits::default()
    };
    assert!(limits.exhausted(1));
}

#[test]
fn a_later_wall_time_never_extends_an_earlier_deadline() {
    let soon = Instant::now() + Duration::from_secs(60);
    let limits = TurnLimits {
        deadline: Some(soon),
        ..TurnLimits::default()
    }
    .with(run(None, Some(3600)));
    assert_eq!(limits.deadline, Some(soon));
}
