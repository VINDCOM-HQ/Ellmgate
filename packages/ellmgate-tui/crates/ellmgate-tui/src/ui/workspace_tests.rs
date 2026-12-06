use super::HOME_COMMAND_HINT;
use ellmgate_app_core::commands::by_slash;

fn slash_names(text: &str) -> Vec<&str> {
    text.split_whitespace()
        .filter_map(|word| word.strip_prefix('/'))
        .filter(|name| !name.is_empty())
        .collect()
}

#[test]
fn every_slash_command_in_the_home_hint_is_a_registered_command() {
    let names = slash_names(HOME_COMMAND_HINT);
    assert!(!names.is_empty(), "the hint names no slash commands");
    for name in names {
        assert!(
            by_slash(name).is_some(),
            "the home hint names /{name}, which is not a registered command"
        );
    }
}

#[test]
fn the_home_hint_points_at_resume_for_previous_sessions() {
    assert!(slash_names(HOME_COMMAND_HINT).contains(&"resume"));
}
