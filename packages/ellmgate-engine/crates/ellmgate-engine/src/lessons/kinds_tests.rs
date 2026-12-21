use super::*;

#[test]
fn every_kind_has_a_unique_name_a_sentence_and_a_cue() {
    let mut names: Vec<&str> = KINDS.iter().map(|kind| kind.name()).collect();
    names.sort_unstable();
    names.dedup();
    assert_eq!(names.len(), KINDS.len());
    for kind in KINDS {
        assert_eq!(LessonKind::named(kind.name()), Some(kind));
        assert!(kind.sentence().ends_with('.'));
        assert!(!kind.cue().is_empty());
        let text = note(kind, Some("src/lib.rs"));
        assert!(text.contains("src/lib.rs"));
        assert!(!text.contains('<') && !text.contains('`'));
    }
    assert_eq!(LessonKind::named("skip_checks"), None);
}

#[test]
fn the_cue_is_made_from_the_kind_and_subject_without_repeats() {
    let made = cue(
        LessonKind::AddRegressionTest,
        Some("src/test/test_parser.rs"),
    );
    let words: Vec<&str> = made.split(' ').collect();
    let mut unique = words.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(words.len(), unique.len(), "{made}");
    assert!(made.contains("regression"));
    assert!(made.contains("parser"));
}

#[test]
fn areas_have_stable_names() {
    for area in AREAS {
        assert_eq!(Area::named(area.name()), Some(area));
    }
    assert_eq!(Area::named("secrets"), None);
}
