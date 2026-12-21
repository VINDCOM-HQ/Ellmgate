use super::*;

#[test]
fn a_subject_must_be_a_safe_path_in_the_applied_diff_or_an_area() {
    let applied = vec![String::from("src/parser.rs"), String::from("docs/guide.md")];
    assert_eq!(checked_subject("src/parser.rs", &applied), Ok(()));
    assert_eq!(checked_subject("tests", &applied), Ok(()));
    assert_eq!(
        checked_subject("src/other.rs", &applied),
        Err(LessonRejection::NotApplied)
    );
    assert_eq!(
        checked_subject("../src/parser.rs", &applied),
        Err(LessonRejection::Subject)
    );
    let with_instructions = vec![String::from("AGENTS.md")];
    assert_eq!(
        checked_subject("AGENTS.md", &with_instructions),
        Err(LessonRejection::InstructionFile)
    );
}

#[test]
fn lesson_ids_have_a_fixed_shape() {
    let id = new_id();
    assert!(is_lesson_id(&id), "{id}");
    assert!(!is_lesson_id("lsn_1"));
    assert!(!is_lesson_id("mem_0123456789abcdef"));
    assert!(!is_lesson_id("lsn_0123456789ABCDEF"));
}

pub(super) fn lesson(wins: u16, losses: u16) -> Lesson {
    Lesson {
        id: String::from("lsn_0123456789abcdef"),
        workspace: String::from("ws"),
        persona: String::from("build"),
        kind: LessonKind::ReadFailingTestFirst,
        subject: None,
        status: LessonStatus::Kept,
        evidence: Evidence {
            loop_id: String::from("lp_1"),
            session_id: String::from("sn_1"),
            candidate: 1,
        },
        provenance: Provenance {
            persona: String::from("build"),
            harness_version: 1,
            model: String::from("model"),
            provider: String::from("provider"),
            date: 1,
        },
        created_at: 1,
        updated_at: 1,
        expires_at: 1 + LIFETIME_MS,
        kept_at: Some(1),
        wins,
        losses,
        retired: false,
    }
}

#[test]
fn retirement_needs_two_losses_and_more_losses_than_wins() {
    assert!(!lesson(0, 1).retirement_due());
    assert!(lesson(0, 2).retirement_due());
    assert!(lesson(1, 2).retirement_due());
    assert!(!lesson(2, 2).retirement_due());
    assert!(!lesson(3, 2).retirement_due());
}

#[test]
fn only_a_kept_lesson_that_is_not_retired_can_be_used() {
    assert!(lesson(0, 0).usable());
    let pending = Lesson {
        status: LessonStatus::Pending,
        ..lesson(0, 0)
    };
    assert!(!pending.usable());
    let retired = Lesson {
        retired: true,
        ..lesson(0, 0)
    };
    assert!(!retired.usable());
}

#[test]
fn a_lesson_expires_thirty_days_after_it_was_kept() {
    let kept = lesson(0, 0);
    assert_eq!(LIFETIME_MS, 30 * 24 * 60 * 60 * 1000);
    assert!(!kept.expired(LIFETIME_MS));
    assert!(kept.expired(LIFETIME_MS + 1));
}
