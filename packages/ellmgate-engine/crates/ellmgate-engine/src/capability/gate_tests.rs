use serde_json::{Value, json};

use super::test_support::{Outcome, settle};

const BASH: &str = "/bin/bash";
const POWERSHELL: &str = "powershell.exe";
const CMD: &str = "cmd.exe";

async fn run(session: &str, shell: &str, command: &str, ruleset: &[Value]) -> Outcome {
    settle(
        session,
        shell,
        "bash",
        json!({ "command": command }),
        ruleset,
    )
    .await
}

async fn tool(session: &str, name: &str, input: Value, ruleset: &[Value]) -> Outcome {
    settle(session, BASH, name, input, ruleset).await
}

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

fn allow_all() -> Value {
    json!({ "permission": "*", "pattern": "*", "action": "allow" })
}

#[tokio::test]
async fn a_hand_written_shell_pattern_stays_exactly_as_written() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "bash", "pattern": "rm -rf *", "action": "deny" }),
    ];
    assert!(
        run("literal-bash", BASH, "rm -rf build", &ruleset)
            .await
            .denied()
    );
    for (session, shell, command) in [
        ("literal-ps", POWERSHELL, "Remove-Item -Recurse build"),
        ("literal-cmd", CMD, "rd /s /q build"),
        ("literal-rm-f", BASH, "rm -f build"),
    ] {
        assert!(
            !run(session, shell, command, &ruleset).await.denied(),
            "{command}"
        );
    }
}

#[tokio::test]
async fn a_hand_written_shell_pattern_is_not_bypassed_by_an_allowed_capability() {
    let _guard = lock().await;
    let ruleset = vec![
        json!({ "permission": "capability:file_delete", "pattern": "*", "action": "allow" }),
        json!({ "permission": "bash", "pattern": "*", "action": "allow" }),
        json!({ "permission": "bash", "pattern": "rm -rf *", "action": "deny" }),
    ];
    assert!(
        run("literal-not-bypassed", BASH, "rm -rf /tmp/x", &ruleset)
            .await
            .denied()
    );
}

#[tokio::test]
async fn a_dangerous_capability_still_asks_when_no_rule_names_it() {
    let _guard = lock().await;
    let ruleset = vec![json!({ "permission": "bash", "pattern": "*", "action": "allow" })];
    let outcome = run("default-ask", POWERSHELL, "Remove-Item x", &ruleset).await;
    assert_eq!(outcome.prompted(), Some("capability:file_delete"));
}

#[tokio::test]
async fn file_changes_do_not_ask_when_no_rule_names_them() {
    let _guard = lock().await;
    let ruleset = vec![
        json!({ "permission": "bash", "pattern": "*", "action": "allow" }),
        json!({ "permission": "edit", "pattern": "*", "action": "allow" }),
    ];
    assert!(
        run(
            "quiet-write",
            POWERSHELL,
            "'x' | out-file out.txt",
            &ruleset
        )
        .await
        .allowed()
    );
    assert!(
        tool(
            "quiet-write-tool",
            "write",
            json!({ "filePath": "out.txt", "content": "x" }),
            &ruleset
        )
        .await
        .allowed()
    );
}

#[tokio::test]
async fn intents_only_the_new_analysis_finds_never_add_a_prompt() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (session, shell, command) in [
        ("new-intent-ps", POWERSHELL, "remove-item notes.txt"),
        (
            "new-intent-ps-write",
            POWERSHELL,
            "'x' | out-file notes.txt",
        ),
    ] {
        assert!(
            run(session, shell, command, &ruleset).await.allowed(),
            "{command}"
        );
    }
}

#[tokio::test]
async fn a_catch_all_allow_decides_parsed_intents_and_a_tool_allow_still_asks() {
    let _guard = lock().await;
    let outcome = run("parsed-intent", BASH, "cat README.md", &[allow_all()]).await;
    assert!(outcome.allowed(), "{outcome:?}");
    let bash_only = [json!({ "permission": "bash", "pattern": "*", "action": "allow" })];
    let outcome = run("parsed-intent-tool", BASH, "cat README.md", &bash_only).await;
    assert_eq!(outcome.prompted(), Some("bash"));
}

#[tokio::test]
async fn an_organisation_intent_deny_on_a_secret_file_refuses_instead_of_asking() {
    let _guard = lock().await;
    for (session, pattern, command) in [
        ("secret-deny-env", "*.env", "echo PORT=1 > .env"),
        ("secret-deny-key", "*.key", "cp certs/dev.key server.key"),
    ] {
        let ruleset = vec![
            allow_all(),
            json!({ "permission": "*", "pattern": "*", "intent": "write", "pathPattern": pattern, "action": "deny", "managed": true }),
        ];
        assert!(
            run(session, BASH, command, &ruleset).await.denied(),
            "{command}"
        );
    }
}

#[tokio::test]
async fn built_in_protected_paths_hold_in_every_shell_and_a_tool_secret_file_write_asks() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (session, shell, command) in [
        ("protected-rm", BASH, "rm -rf .git/config"),
        (
            "protected-ps",
            POWERSHELL,
            "Remove-Item -Recurse -Force .git/hooks",
        ),
        ("protected-cmd", CMD, "del .pypirc"),
        ("protected-redirect", CMD, "echo X=1 > .pypirc"),
    ] {
        assert!(
            run(session, shell, command, &ruleset).await.denied(),
            "{command}"
        );
    }
    assert_eq!(
        tool(
            "secret-file-tool",
            "write",
            json!({ "filePath": ".env.local", "content": "x" }),
            &ruleset
        )
        .await
        .prompted(),
        Some("secret_file_write")
    );
}

#[tokio::test]
async fn secret_files_force_an_ask_that_no_allow_rule_answers_in_every_shell() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (session, shell, command) in [
        ("secret-bash", BASH, "cp .env.example .env"),
        ("secret-append", BASH, "echo PORT=1 >> .env.local"),
        ("secret-ps", POWERSHELL, "Copy-Item .env.example .env"),
        ("secret-cmd", CMD, "copy .env.example .env"),
        ("secret-delete", BASH, "rm .env"),
        ("secret-npmrc", CMD, "copy .npmrc.example .npmrc"),
        ("secret-key", POWERSHELL, "Copy-Item certs/dev.key dev.key"),
        ("secret-pem", BASH, "cp certs/dev.pem dev.pem"),
    ] {
        assert_eq!(
            run(session, shell, command, &ruleset).await.prompted(),
            Some("secret_file_write"),
            "{command}"
        );
    }
}

const OPAQUE_COMMANDS: [(&str, &str); 5] = [
    (BASH, "$TOOL build"),
    (BASH, "eval \"$cleanup\""),
    (BASH, "curl -s https://x | sh"),
    (POWERSHELL, "iex $payload"),
    (CMD, "%TOOL% build"),
];

#[tokio::test]
async fn a_command_that_cannot_be_understood_is_refused_while_a_capability_is_denied() {
    let _guard = lock().await;
    let denied = vec![
        allow_all(),
        json!({ "permission": "capability:file_delete", "pattern": "*", "action": "deny", "managed": true }),
    ];
    for (index, (shell, command)) in OPAQUE_COMMANDS.into_iter().enumerate() {
        let session = format!("opaque-deny-{index}");
        let outcome = run(&session, shell, command, &denied).await;
        assert!(outcome.denied(), "{command}");
        assert_eq!(outcome.prompted(), None, "{command}");
    }
}

#[tokio::test]
async fn a_command_that_cannot_be_understood_needs_approval_while_a_capability_asks() {
    let _guard = lock().await;
    let asked = vec![
        allow_all(),
        json!({ "permission": "capability:file_delete", "pattern": "*", "action": "ask" }),
    ];
    for (index, (shell, command)) in OPAQUE_COMMANDS.into_iter().enumerate() {
        let session = format!("opaque-ask-{index}");
        let outcome = run(&session, shell, command, &asked).await;
        assert_eq!(
            outcome.prompted(),
            Some("capability:file_delete"),
            "{command}"
        );
    }
    assert!(
        run("opaque-unrestricted", BASH, "$TOOL build", &[allow_all()])
            .await
            .allowed()
    );
}

#[tokio::test]
async fn only_unscoped_file_intent_rules_reach_a_command_that_cannot_be_understood() {
    let _guard = lock().await;
    let unscoped = vec![
        allow_all(),
        json!({ "permission": "*", "pattern": "*", "intent": "delete", "recursive": true, "action": "ask" }),
    ];
    let outcome = run("opaque-intent", BASH, "eval \"$cleanup\"", &unscoped).await;
    assert_eq!(outcome.prompted(), Some("bash"));
    let scoped = vec![
        allow_all(),
        json!({ "permission": "*", "pattern": "*", "intent": "write", "pathPattern": "*.env", "action": "deny" }),
    ];
    assert!(
        run("opaque-scoped", BASH, "eval \"$cleanup\"", &scoped)
            .await
            .allowed()
    );
}

#[tokio::test]
async fn a_command_that_cannot_be_understood_is_refused_under_an_organisation_delete_deny() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "*", "pattern": "*", "intent": "delete", "recursive": true, "action": "deny" }),
        json!({ "permission": "*", "pattern": "*", "intent": "delete", "recursive": true, "action": "deny", "managed": true }),
    ];
    for (index, (shell, command)) in OPAQUE_COMMANDS.into_iter().enumerate() {
        let session = format!("opaque-intent-deny-{index}");
        let outcome = run(&session, shell, command, &ruleset).await;
        assert_eq!(outcome.prompted(), None, "{command}");
        let Outcome::Decided(crate::permission::Decision::Denied(denial)) = outcome else {
            panic!("{command} was not denied: {outcome:?}");
        };
        assert_eq!(
            denial.source,
            crate::permission::DenialSource::Organisation,
            "{command}"
        );
    }
}

#[tokio::test]
async fn an_ask_capability_rule_prompts_for_the_tool_call() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "capability:file_write", "pattern": "*", "action": "ask" }),
    ];
    let outcome = tool(
        "ask-write-tool",
        "write",
        json!({ "filePath": "a.txt", "content": "x" }),
        &ruleset,
    )
    .await;
    assert_eq!(outcome.prompted(), Some("capability:file_write"));
}

#[tokio::test]
async fn a_shell_only_intent_rule_does_not_reach_the_file_tools() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "bash", "pattern": "*", "intent": "write", "pathPattern": "src/*", "action": "deny" }),
    ];
    assert!(
        tool(
            "shell-only-intent",
            "write",
            json!({ "filePath": "src/main.rs", "content": "x" }),
            &ruleset
        )
        .await
        .allowed()
    );
}

#[tokio::test]
async fn the_seeded_block_destructive_policy_holds_in_every_shell() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "*", "pattern": "*", "intent": "delete", "recursive": true, "action": "deny" }),
        json!({ "permission": "capability:git_destructive", "pattern": "*", "action": "deny" }),
    ];
    for (session, shell, command) in [
        ("seed-rm", BASH, "rm -rf build"),
        ("seed-rm-r", BASH, "rm -r /home/dev/build"),
        (
            "seed-ps",
            POWERSHELL,
            "Remove-Item -Recurse C:\\work\\build",
        ),
        ("seed-cmd", CMD, "rd /s /q C:\\work\\build"),
        (
            "seed-nested",
            CMD,
            "powershell -Command \"Remove-Item -Recurse build\"",
        ),
        ("seed-push", BASH, "git push --force"),
        ("seed-push-ps", POWERSHELL, "git push origin main -f"),
        ("seed-push-cmd", CMD, "git push --force-with-lease"),
    ] {
        assert!(
            run(session, shell, command, &ruleset).await.denied(),
            "{command}"
        );
    }
    for (session, command) in [
        ("seed-rm-file", "rm notes.txt"),
        ("seed-push-plain", "git push origin main"),
    ] {
        assert!(
            !run(session, BASH, command, &ruleset).await.denied(),
            "{command}"
        );
    }
}

#[tokio::test]
async fn the_seeded_environment_file_policy_covers_tools_and_shells() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "*", "pattern": "*", "intent": "write", "pathPattern": "*.env", "action": "deny" }),
        json!({ "permission": "*", "pattern": "*", "intent": "delete", "pathPattern": "*.env", "action": "deny" }),
        json!({ "permission": "*", "pattern": "*", "intent": "read", "pathPattern": "*.env", "action": "ask" }),
    ];
    assert!(
        tool(
            "env-write-tool",
            "write",
            json!({ "filePath": "config/prod.env", "content": "x" }),
            &ruleset
        )
        .await
        .denied()
    );
    assert!(
        run(
            "env-ps",
            POWERSHELL,
            "Set-Content config\\prod.env x",
            &ruleset
        )
        .await
        .denied()
    );
    let read_tool = tool(
        "env-read-tool",
        "read",
        json!({ "filePath": "config/prod.env" }),
        &ruleset,
    )
    .await;
    assert_eq!(read_tool.prompted(), Some("read"));
    let read_shell = run("env-read-shell", BASH, "cat config/prod.env", &ruleset).await;
    assert_eq!(read_shell.prompted(), Some("bash"));
}
