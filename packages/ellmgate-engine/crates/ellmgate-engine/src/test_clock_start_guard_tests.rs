use super::*;

const fn state(built: bool, offset_file_set: bool) -> TestClockState {
    TestClockState {
        built,
        offset_file_set,
    }
}

#[test]
fn a_required_test_clock_is_refused_when_the_build_has_no_test_clock() {
    for offset_file_set in [false, true] {
        let refusal = requirement_error(true, state(false, offset_file_set));
        assert_eq!(
            refusal,
            Some(NOT_BUILT_WITH_TEST_CLOCK),
            "{offset_file_set}"
        );
        assert!(
            refusal.is_some_and(|reason| reason.contains("test-clock")),
            "{refusal:?}"
        );
    }
}

#[test]
fn a_required_test_clock_is_refused_without_an_offset_file() {
    let refusal = requirement_error(true, state(true, false));
    assert_eq!(refusal, Some(NO_OFFSET_FILE));
    assert!(
        refusal.is_some_and(|reason| reason.contains("ELLMGATE_TEST_CLOCK_OFFSET_FILE")),
        "{refusal:?}"
    );
}

#[test]
fn a_required_test_clock_starts_when_built_with_it_and_given_an_offset_file() {
    assert_eq!(requirement_error(true, state(true, true)), None);
}

#[test]
fn a_start_that_does_not_ask_for_the_test_clock_is_never_refused() {
    for built in [false, true] {
        for offset_file_set in [false, true] {
            assert_eq!(
                requirement_error(false, state(built, offset_file_set)),
                None,
                "{built} {offset_file_set}"
            );
        }
    }
}

#[test]
fn the_build_state_follows_the_test_clock_feature() {
    assert_eq!(current_state().built, cfg!(feature = "test-clock"));
}

#[test]
fn the_refusals_name_no_path_and_use_no_dashes() {
    for reason in [NOT_BUILT_WITH_TEST_CLOCK, NO_OFFSET_FILE] {
        assert!(reason.starts_with(REQUIRE_TEST_CLOCK_ENV), "{reason}");
        assert!(!reason.contains('\u{2013}') && !reason.contains('\u{2014}'));
        assert!(!reason.contains('/') && !reason.contains('\\'), "{reason}");
    }
}
