use super::budget::{
    ACTIONS_PER_STEP, ACTIONS_PER_TURN, CONTINUATIONS_PER_TURN, Limit, TurnBudget, end_turn,
    with_turn,
};

#[test]
fn a_step_takes_at_most_four_actions() {
    let mut budget = TurnBudget::default();
    for used in 0..ACTIONS_PER_STEP {
        assert_eq!(budget.take(used), Ok(()));
    }
    assert_eq!(budget.take(ACTIONS_PER_STEP), Err(Limit::Step));
}

#[test]
fn a_turn_takes_at_most_sixteen_actions() {
    let mut budget = TurnBudget::default();
    for _ in 0..ACTIONS_PER_TURN {
        assert_eq!(budget.take(0), Ok(()));
    }
    assert_eq!(budget.take(0), Err(Limit::Turn));
    assert!(Limit::Turn.message().contains("16"));
    assert!(Limit::Step.message().contains('4'));
}

#[test]
fn before_finish_continues_a_turn_at_most_three_times() {
    let mut budget = TurnBudget::default();
    let allowed = (0..10).filter(|_| budget.continue_turn(None)).count();
    assert_eq!(allowed, CONTINUATIONS_PER_TURN as usize);
}

#[test]
fn max_retries_only_narrows_the_continuations() {
    for (retries, expected) in [(0, 0), (1, 1), (2, 2), (3, 3), (10, 3)] {
        let mut budget = TurnBudget::default();
        let allowed = (0..10)
            .filter(|_| budget.continue_turn(Some(retries)))
            .count();
        assert_eq!(allowed, expected, "maxRetries {retries}");
    }
}

#[test]
fn a_new_turn_starts_with_a_full_budget() {
    let session = "ses_budget_turns";
    for _ in 0..ACTIONS_PER_TURN {
        assert_eq!(
            with_turn(session, "msg_one", |budget| budget.take(0)),
            Ok(())
        );
    }
    assert_eq!(
        with_turn(session, "msg_one", |budget| budget.take(0)),
        Err(Limit::Turn)
    );
    assert_eq!(
        with_turn(session, "msg_two", |budget| budget.take(0)),
        Ok(())
    );
    end_turn(session, "msg_one");
    assert_eq!(
        with_turn(session, "msg_one", |budget| budget.take(0)),
        Ok(())
    );
    end_turn(session, "msg_one");
    end_turn(session, "msg_two");
}
