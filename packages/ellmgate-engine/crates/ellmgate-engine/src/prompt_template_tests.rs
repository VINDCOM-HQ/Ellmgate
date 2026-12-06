use super::*;
use crate::shell_cwd_probe::test_support::SandboxFree;
use serde_json::{Value, json};

#[test]
fn parses_and_trims_quoted_args() {
    let args = parse_command_args(r#"foo "bar baz" 'qux'"#);
    assert_eq!(args, vec!["foo", "bar baz", "qux"]);
}

#[test]
fn last_placeholder_swallows_remaining_args() {
    let args = parse_command_args("a b c d");
    let out = substitute_placeholders("$1 :: $2", &args, "a b c d");
    assert_eq!(out, "a :: b c d");
}

#[test]
fn arguments_placeholder_and_append_fallback() {
    let out = substitute_placeholders("do $ARGUMENTS now", &[], "the thing");
    assert_eq!(out, "do the thing now");
    let appended = substitute_placeholders("no placeholders", &[], "extra args");
    assert_eq!(appended, "no placeholders\n\nextra args");
}

fn allow_all() -> Vec<Value> {
    vec![
        json!({ "permission": "bash", "action": "allow", "pattern": "*" }),
        json!({ "permission": "bash:*", "action": "allow", "pattern": "*" }),
    ]
}

async fn rendered(template: &str, arguments: &str, ruleset: &[Value]) -> String {
    let cwd = dunce::canonicalize(std::env::temp_dir())
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let context = BlockContext {
        gate: GateContext {
            directory: &cwd,
            session_id: "template-block-test",
            ruleset,
            agent_ruleset: &[],
        },
        worktree: &cwd,
        cwd: &cwd,
    };
    render(template, arguments, &context).await
}

#[tokio::test]
async fn arguments_never_become_part_of_a_shell_block_program() {
    let _guard = SandboxFree::new();
    let (template, expected) = if cfg!(target_os = "windows") {
        (
            "before !`echo $ARGUMENTS $1` after",
            "before $ARGUMENTS $1 after",
        )
    } else {
        (
            "before !`printf '[%s|%s]' \"$ARGUMENTS\" \"$1\"` after",
            "before [x; echo injected `id`|x;] after",
        )
    };
    let out = rendered(template, "x; echo injected `id`", &allow_all()).await;
    assert_eq!(out.replace(['\r', '\n'], ""), expected);
}

#[tokio::test]
async fn literal_text_outside_blocks_still_gets_its_placeholders() {
    let _guard = SandboxFree::new();
    let out = rendered("review $1 then !`echo done`", "pr-42", &allow_all()).await;
    assert!(out.starts_with("review pr-42 then done"), "{out}");
}

#[tokio::test]
async fn block_output_is_not_re_substituted_as_a_placeholder() {
    let _guard = SandboxFree::new();
    let block = if cfg!(target_os = "windows") {
        "!`echo $ARGUMENTS`"
    } else {
        "!`printf '%s' '$ARGUMENTS'`"
    };
    let out = rendered(&format!("{block} and $ARGUMENTS"), "secret", &allow_all()).await;
    assert_eq!(out.replace(['\r', '\n'], ""), "$ARGUMENTS and secret");
}

#[tokio::test]
async fn a_block_the_bash_policy_denies_is_not_run() {
    let _guard = SandboxFree::new();
    let deny = vec![json!({ "permission": "bash", "action": "deny", "pattern": "*" })];
    let out = rendered("!`echo should-not-run`", "", &deny).await;
    assert!(out.contains("Organisation Policy Denial"), "{out}");
    assert!(!out.contains("should-not-run\n"), "{out}");
}

#[cfg(target_os = "windows")]
#[tokio::test]
async fn a_cmd_block_that_expands_arguments_as_a_variable_is_refused() {
    let _guard = SandboxFree::new();
    let out = rendered("!`echo %ARGUMENTS%`", "a & calc", &allow_all()).await;
    assert!(out.contains("re-parses %ARGUMENTS%"), "{out}");
}

const SHARED_FIXTURES: &str =
    include_str!("../../../../platform-core/src/commands/command-template-fixtures.json");

fn shared_fixtures() -> Value {
    serde_json::from_str(SHARED_FIXTURES).expect("command template fixtures parse")
}

fn text(case: &Value, key: &str) -> String {
    case.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string()
}

#[test]
fn parses_arguments_like_the_shared_fixtures() {
    let fixtures = shared_fixtures();
    for case in fixtures["parse"].as_array().expect("parse cases") {
        let expected: Vec<String> = serde_json::from_value(case["args"].clone()).expect("args");
        assert_eq!(
            parse_command_args(&text(case, "arguments")),
            expected,
            "{case}"
        );
    }
}

#[test]
fn substitutes_like_the_shared_fixtures() {
    let fixtures = shared_fixtures();
    for case in fixtures["substitute"].as_array().expect("substitute cases") {
        let arguments = text(case, "arguments");
        let args = parse_command_args(&arguments);
        let out = substitute_placeholders(&text(case, "template"), &args, &arguments);
        assert_eq!(out, text(case, "expected"), "{}", text(case, "name"));
    }
}
