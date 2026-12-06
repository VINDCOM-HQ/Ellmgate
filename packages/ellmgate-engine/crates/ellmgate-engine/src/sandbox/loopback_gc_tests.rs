use super::*;

#[test]
fn windows_with_a_helper_runs_the_gc_verb() {
    assert_eq!(
        invocation(
            "windows",
            Some(String::from("C:/Ellmgate/ellmgate-sandbox.exe")),
            false
        ),
        Some((
            String::from("C:/Ellmgate/ellmgate-sandbox.exe"),
            vec![String::from("gc-loopback")],
        ))
    );
}

#[test]
fn no_helper_means_nothing_to_run() {
    assert_eq!(invocation("windows", None, false), None);
}

#[test]
fn other_platforms_never_run_it() {
    for os in ["linux", "macos"] {
        assert_eq!(
            invocation(os, Some(String::from("/usr/bin/ellmgate-sandbox")), false),
            None
        );
    }
}

#[test]
fn test_storage_runs_never_touch_the_real_exemption_list() {
    assert_eq!(
        invocation(
            "windows",
            Some(String::from("C:/x/ellmgate-sandbox.exe")),
            true
        ),
        None
    );
}

#[test]
fn the_outcome_summary_keeps_only_the_first_line_and_bounds_it() {
    assert_eq!(
        summary(b"ellmgate-sandbox: removed 2 orphaned loopback exemptions\r\nextra"),
        "ellmgate-sandbox: removed 2 orphaned loopback exemptions"
    );
    assert_eq!(summary(b""), "");
    assert_eq!(
        summary("x".repeat(500).as_bytes()).chars().count(),
        MAX_SUMMARY_CHARS
    );
}
