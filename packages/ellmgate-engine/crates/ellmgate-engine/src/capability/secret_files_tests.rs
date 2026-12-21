use serde_json::{Value, json};

use super::test_support::{Outcome, settle};

const BASH: &str = "/bin/bash";
const SECRET: &str = "secret_file_write";

const NESTED_SECRETS: [&str; 6] = [
    "apps/api/.env",
    "config/.env",
    "sub/.npmrc",
    "keys/dev.key",
    "./id_ed25519",
    "apps/web/.env.local",
];

const TEMPLATES: [&str; 5] = [
    ".env.example",
    "apps/api/.env.sample",
    ".env.template",
    "config/.env.dist",
    ".env.defaults",
];

const ORDINARY: [&str; 5] = [
    "src/keys.ts",
    "docs/env.md",
    "apps/api/main.ts",
    "config/settings.json",
    "certs/README.md",
];

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

fn allow_all() -> Value {
    json!({ "permission": "*", "pattern": "*", "action": "allow" })
}

fn file_tool_calls(path: &str) -> Vec<(&'static str, Value)> {
    vec![
        ("write", json!({ "filePath": path, "content": "x" })),
        (
            "edit",
            json!({ "filePath": path, "oldString": "a", "newString": "b" }),
        ),
        (
            "apply_patch",
            json!({ "patchText": format!("*** Begin Patch\n*** Add File: {path}\n+x\n*** End Patch") }),
        ),
        (
            "office_write",
            json!({ "filePath": path, "spec": { "format": "docx" } }),
        ),
    ]
}

async fn tool(session: &str, name: &str, input: Value, ruleset: &[Value]) -> Outcome {
    settle(session, BASH, name, input, ruleset).await
}

#[tokio::test]
async fn a_secret_file_anywhere_in_the_workspace_forces_an_ask_through_every_file_tool() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (index, path) in NESTED_SECRETS.into_iter().enumerate() {
        for (name, input) in file_tool_calls(path) {
            let session = format!("secret-tool-{index}-{name}");
            assert_eq!(
                tool(&session, name, input, &ruleset).await.prompted(),
                Some(SECRET),
                "{name} {path}"
            );
        }
    }
}

#[tokio::test]
async fn a_secret_file_in_a_sub_folder_forces_an_ask_through_the_shell() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (index, path) in NESTED_SECRETS.into_iter().enumerate() {
        let session = format!("secret-shell-{index}");
        let command = format!("echo token=x > {path}");
        assert_eq!(
            settle(
                &session,
                BASH,
                "bash",
                json!({ "command": command }),
                &ruleset
            )
            .await
            .prompted(),
            Some(SECRET),
            "{command}"
        );
    }
}

#[tokio::test]
async fn a_read_only_edit_deny_refuses_a_secret_file_instead_of_asking() {
    let _guard = lock().await;
    let ruleset = vec![
        allow_all(),
        json!({ "permission": "edit", "pattern": "*", "action": "deny" }),
    ];
    for (name, input) in file_tool_calls("apps/api/.env") {
        let session = format!("secret-plan-{name}");
        let outcome = tool(&session, name, input, &ruleset).await;
        assert!(outcome.denied(), "{name}: {outcome:?}");
    }
}

#[tokio::test]
async fn secret_file_templates_are_written_without_a_prompt_under_allow_everything() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (index, path) in TEMPLATES.into_iter().enumerate() {
        for (name, input) in file_tool_calls(path) {
            let session = format!("template-tool-{index}-{name}");
            let outcome = tool(&session, name, input, &ruleset).await;
            assert!(outcome.allowed(), "{name} {path}: {outcome:?}");
        }
        let session = format!("template-shell-{index}");
        let command = format!("cp .env.local.example {path}");
        let outcome = settle(
            &session,
            BASH,
            "bash",
            json!({ "command": command }),
            &ruleset,
        )
        .await;
        assert!(outcome.allowed(), "{command}: {outcome:?}");
    }
}

#[tokio::test]
async fn ordinary_files_are_written_without_a_prompt_under_allow_everything() {
    let _guard = lock().await;
    let ruleset = vec![allow_all()];
    for (index, path) in ORDINARY.into_iter().enumerate() {
        for (name, input) in file_tool_calls(path) {
            let session = format!("ordinary-tool-{index}-{name}");
            let outcome = tool(&session, name, input, &ruleset).await;
            assert!(outcome.allowed(), "{name} {path}: {outcome:?}");
        }
    }
}
