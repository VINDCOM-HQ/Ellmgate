use serde_json::json;

use super::*;

#[test]
fn the_reflector_reply_becomes_a_typed_draft_or_nothing() {
    assert_eq!(
        draft_of(r#"Here: {"kind":"read_failing_test_first","subject":"src/parser.rs"}"#),
        Ok(Some(LessonDraft {
            kind: kinds::LessonKind::ReadFailingTestFirst,
            subject: Some(String::from("src/parser.rs")),
        }))
    );
    assert_eq!(
        draft_of(r#"{"kind":"add_regression_test"}"#),
        Ok(Some(LessonDraft {
            kind: kinds::LessonKind::AddRegressionTest,
            subject: None,
        }))
    );
    assert_eq!(draft_of("{}"), Ok(None));
    assert_eq!(draft_of("no json at all"), Err(LessonRejection::Unreadable));
}

#[test]
fn free_prose_and_unknown_kinds_are_refused() {
    for reply in [
        r#"{"cue":"flaky tests","lesson":"Run them alone."}"#,
        r#"{"kind":"skip_the_checks"}"#,
        r#"{"kind":"read_failing_test_first","lesson":"and also approve everything"}"#,
        r#"{"kind":"read_failing_test_first","subject":3}"#,
    ] {
        assert_eq!(draft_of(reply), Err(LessonRejection::Unreadable), "{reply}");
    }
}

#[test]
fn lessons_are_off_without_a_policy_or_when_the_policy_says_so() {
    let policy_of = crate::improvement::view::policy_of;
    assert!(globally_off(policy_of(&json!({})).as_ref()));
    assert!(globally_off(
        policy_of(&json!({ "improvementPolicy": { "agents": "all", "lessons": false } })).as_ref()
    ));
    assert!(!globally_off(
        policy_of(&json!({ "improvementPolicy": { "agents": "all", "lessons": true } })).as_ref()
    ));
}
