use super::reportable_persona_name;
use ellmgate_engine_config::harness::NAME_MAX_LEN as MAX_PERSONA_NAME_BYTES;

#[test]
fn a_persona_name_that_follows_the_rules_is_reported() {
    for name in ["build", "code-review", "a", "9-lives"] {
        assert_eq!(reportable_persona_name(Some(name)), Some(name));
    }
    let longest = "p".repeat(MAX_PERSONA_NAME_BYTES);
    assert_eq!(
        reportable_persona_name(Some(&longest)),
        Some(longest.as_str())
    );
}

#[test]
fn surrounding_whitespace_is_trimmed_before_the_check() {
    assert_eq!(reportable_persona_name(Some("  build \t")), Some("build"));
}

#[test]
fn an_absent_persona_name_is_left_out() {
    assert_eq!(reportable_persona_name(None), None);
}

#[test]
fn a_persona_name_outside_the_rules_is_left_out() {
    let too_long = "p".repeat(MAX_PERSONA_NAME_BYTES + 1);
    for name in [
        "",
        "   ",
        "Build",
        "-build",
        "build_agent",
        "build agent",
        "build\nagent",
        "build\u{0}",
        "bü",
        too_long.as_str(),
    ] {
        assert_eq!(reportable_persona_name(Some(name)), None, "{name:?}");
    }
}
