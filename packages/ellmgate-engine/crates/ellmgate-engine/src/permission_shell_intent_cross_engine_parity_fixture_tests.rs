use super::*;
use crate::shell_parser::Shell;

const FIXTURES_JSON: &str =
    include_str!("../assets/fixtures/permission/shell-intent-parity-fixtures.json");

#[derive(serde::Deserialize)]
struct FixtureCase {
    description: String,
    shell: String,
    command: String,
    permission: String,
    patterns: Vec<String>,
    ruleset: Vec<Value>,
    #[serde(rename = "expectedAction")]
    expected_action: String,
}

#[derive(serde::Deserialize)]
struct FixtureFile {
    cases: Vec<FixtureCase>,
}

fn parse_shell(tag: &str) -> Shell {
    match tag {
        "bash" => Shell::Bash,
        "zsh" => Shell::Zsh,
        "sh" => Shell::Sh,
        "wsl" => Shell::Wsl,
        "powershell" => Shell::Powershell,
        "pwsh" => Shell::Pwsh,
        "cmd" => Shell::Cmd,
        other => panic!("unknown shell tag in fixture: {other:?}"),
    }
}

fn evaluate_with_intents(
    permission: &str,
    patterns: &[String],
    ruleset: &[Value],
    command: &str,
    shell: Shell,
) -> String {
    let normalised = crate::shell_parser::normalise_command(command, shell);
    let contexts = build_contexts(
        TargetKind::Text,
        "parity-fixture-session",
        permission,
        patterns,
        ruleset,
        Some(&normalised),
    );
    for (_, matched_rule) in &contexts {
        let action = matched_rule
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("ask");
        if action != "allow" {
            return action.to_string();
        }
    }
    String::from("allow")
}

#[test]
fn every_fixture_case_matches_the_rust_engine() {
    let fixtures: FixtureFile =
        serde_json::from_str(FIXTURES_JSON).expect("shell-intent-parity-fixtures.json must parse");
    assert!(
        !fixtures.cases.is_empty(),
        "the fixture file must not be empty"
    );
    for case in &fixtures.cases {
        let action = evaluate_with_intents(
            &case.permission,
            &case.patterns,
            &case.ruleset,
            &case.command,
            parse_shell(&case.shell),
        );
        assert_eq!(
            action, case.expected_action,
            "fixture case {:?} diverged: shell={:?} command={:?}",
            case.description, case.shell, case.command
        );
    }
}
