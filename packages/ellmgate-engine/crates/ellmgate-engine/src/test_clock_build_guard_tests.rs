#[path = "../test_clock_guard.rs"]
mod guard;

#[test]
fn the_test_clock_is_refused_with_a_release_profile() {
    let refusal = guard::refusal(true, Some("release"));
    assert!(
        refusal.is_some_and(|reason| reason.contains("test-clock") && reason.contains("release")),
        "{refusal:?}"
    );
}

#[test]
fn the_test_clock_is_allowed_with_a_debug_profile() {
    assert_eq!(guard::refusal(true, Some("debug")), None);
}

#[test]
fn a_build_without_the_test_clock_is_never_refused() {
    for profile in [Some("release"), Some("debug"), None] {
        assert_eq!(guard::refusal(false, profile), None, "{profile:?}");
    }
}

#[test]
fn an_unknown_profile_does_not_refuse_the_debug_harness() {
    assert_eq!(guard::refusal(true, None), None);
}

#[test]
fn the_clock_module_refuses_the_test_clock_without_debug_assertions() {
    let source = include_str!("clock.rs");
    let guard =
        "#[cfg(all(feature = \"test-clock\", not(debug_assertions), not(test)))]\ncompile_error!(";
    assert!(source.contains(guard));
}
