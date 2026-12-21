use super::*;

fn checks(passed: u32, failed: u32, last_failed: bool) -> CheckCounts {
    CheckCounts {
        passed,
        failed,
        last_failed,
    }
}

#[test]
fn a_lesson_is_kept_only_after_an_applied_result_whose_last_check_passed() {
    assert!(lesson_allowed("applied", &checks(1, 0, false)));
    assert!(lesson_allowed("applied", &checks(1, 2, false)));
    assert!(!lesson_allowed("applied", &checks(0, 0, false)));
    assert!(!lesson_allowed("applied", &checks(1, 1, true)));
    for outcome in [
        "not_applied",
        "drift",
        "no_change",
        "none_chosen",
        "stopped",
        "external_content",
    ] {
        assert!(!lesson_allowed(outcome, &checks(3, 0, false)), "{outcome}");
    }
}
