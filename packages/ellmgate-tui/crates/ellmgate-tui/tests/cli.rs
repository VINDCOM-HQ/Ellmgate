use std::process::{Command, Output, Stdio};

fn invoke(args: &[&str]) -> std::io::Result<Output> {
    Command::new(env!("CARGO_BIN_EXE_ellmgate-tui"))
        .args(args)
        .env("ELLMGATE_SERVE_COMMAND", "ellmgate-test-missing-engine")
        .env("ELLMGATE_URL", "")
        .stdin(Stdio::null())
        .output()
}

#[test]
fn help_exits_without_a_terminal_or_engine() {
    let output = invoke(&["--help"]).expect("CLI should launch");
    assert!(output.status.success());
    let stdout = String::from_utf8(output.stdout).unwrap();
    assert!(stdout.contains("--session"));
    assert!(stdout.contains("--continue"));
    assert!(!stdout.contains('\u{1b}'));
    assert!(output.stderr.is_empty());
}

#[test]
fn version_is_plain_output_without_starting_the_ui() {
    let output = invoke(&["--version"]).expect("CLI should launch");
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        ellmgate_product_version::current()
    );
    assert!(output.stderr.is_empty());
}

#[test]
fn a_missing_prompt_value_cannot_become_an_executable_prompt() {
    let output = invoke(&["--prompt", "--continue"]).expect("CLI should launch");
    assert_eq!(output.status.code(), Some(2));
    assert!(output.stdout.is_empty());
    let stderr = String::from_utf8(output.stderr).unwrap();
    assert!(stderr.contains("requires a value"));
    assert!(!stderr.contains("Starting"));
    assert!(!stderr.contains('\u{1b}'));
}

#[test]
fn fork_requires_a_session_selector_before_starting_the_ui() {
    let output = invoke(&["--fork"]).expect("CLI should launch");
    assert_eq!(output.status.code(), Some(2));
    assert!(
        String::from_utf8(output.stderr)
            .unwrap()
            .contains("--fork requires")
    );
}
