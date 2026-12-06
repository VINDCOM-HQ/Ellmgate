use super::build_guard::{TEST_CLOCK_RELEASE_REFUSAL, test_clock_refusal};

#[test]
fn the_test_clock_is_refused_with_a_release_profile() {
    assert_eq!(
        test_clock_refusal(true, Some("release")),
        Some(TEST_CLOCK_RELEASE_REFUSAL)
    );
}

#[test]
fn the_test_clock_builds_with_a_debug_profile() {
    assert_eq!(test_clock_refusal(true, Some("debug")), None);
}

#[test]
fn a_build_without_the_test_clock_is_never_refused() {
    for profile in [Some("release"), Some("debug"), None] {
        assert_eq!(test_clock_refusal(false, profile), None, "{profile:?}");
    }
}

#[test]
fn an_unknown_profile_with_the_test_clock_is_refused() {
    assert_eq!(
        test_clock_refusal(true, None),
        Some(TEST_CLOCK_RELEASE_REFUSAL)
    );
}

#[test]
fn the_clock_module_refuses_the_test_clock_without_debug_assertions() {
    let source = include_str!("clock.rs");
    let guard =
        "#[cfg(all(feature = \"test-clock\", not(debug_assertions), not(test)))]\ncompile_error!(";
    assert!(source.contains(guard));
}
