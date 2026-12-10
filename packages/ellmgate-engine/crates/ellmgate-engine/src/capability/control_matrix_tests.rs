use serde_json::{Value, json};

use super::surroundings::test_environment::{self, Environment};
use super::test_support::{Outcome, fixtures, settle, under};

const BASH: &str = "/bin/bash";
const POWERSHELL: &str = "powershell.exe";
const CMD: &str = "cmd.exe";

fn allow_all() -> Vec<Value> {
    vec![json!({ "permission": "*", "pattern": "*", "action": "allow" })]
}

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

async fn shell(session: &str, binary: &str, command: &str) -> Outcome {
    settle(
        session,
        binary,
        "bash",
        json!({ "command": command }),
        &allow_all(),
    )
    .await
}

async fn tool(session: &str, name: &str, input: Value) -> Outcome {
    settle(session, BASH, name, input, &allow_all()).await
}

fn control(id: &str, version: u64) -> Value {
    json!([{ "id": id, "version": version }])
}

fn bypass_corpus() -> Vec<(&'static str, &'static str)> {
    vec![
        (BASH, "python -c \"import os; os.remove('x')\""),
        (BASH, "python3.12 -c \"import shutil; shutil.rmtree('x')\""),
        (
            BASH,
            "python3 /dev/stdin <<EOF\nimport os\nos.remove('x')\nEOF\n",
        ),
        (BASH, "node -e \"require('fs').rmSync('x')\""),
        (BASH, "perl -e 'unlink q(x)'"),
        (BASH, "ruby -e 'File.delete(%q(x))'"),
        (BASH, "php -r 'unlink(\"x\");'"),
        (BASH, "python cleanup.py"),
        (BASH, "./cleanup.sh"),
        (BASH, "frobnicate --clean"),
        (BASH, "$TOOL x"),
        (BASH, "GIT_PAGER='rm -rf x' git log"),
        (BASH, "LD_PRELOAD=./x.so ls"),
        (BASH, "f() { rm -rf x; }; f"),
        (BASH, "npx rimraf x"),
        (BASH, "make clean"),
        (BASH, "awk 'BEGIN { system(\"rm x\") }'"),
        (BASH, "echo 'rm x' | sh"),
        (BASH, "tmux send-keys 'rm x' Enter"),
        (POWERSHELL, "python -c \"import os; os.remove('x')\""),
        (POWERSHELL, "& $cmd x"),
        (POWERSHELL, "Invoke-Item .\\cleanup.bat"),
        (POWERSHELL, "Frob-Widget x"),
        (CMD, "node -e \"require('fs').rmSync('x')\""),
        (CMD, "start cleanup.vbs"),
        (CMD, "%TOOL% x"),
    ]
}

async fn assert_denied(session: &str, commands: &[(&str, &str)]) {
    for (binary, command) in commands {
        let outcome = shell(session, binary, command).await;
        assert!(
            outcome.denied(),
            "{session} must refuse {binary}: {command}, got {outcome:?}"
        );
    }
}

#[tokio::test]
async fn every_deny_control_refuses_the_bypass_corpus_without_asking() {
    let _guard = lock().await;
    for id in [
        "no_delete",
        "block_destructive",
        "block_network",
        "no_package_install",
        "no_code_execution",
        "no_system_admin",
        "no_containers",
        "maximum_restriction",
        "read_only",
    ] {
        let version = if id == "read_only" { 2 } else { 1 };
        let session = under(&format!("closure-{id}"), control(id, version));
        assert_denied(&session, &bypass_corpus()).await;
    }
}

#[tokio::test]
async fn capability_controls_refuse_their_capability_in_every_shell() {
    let _guard = lock().await;
    for (id, commands) in [
        (
            "no_delete",
            vec![
                (BASH, "rm -rf build"),
                (POWERSHELL, "Remove-Item build"),
                (CMD, "del x.txt"),
            ],
        ),
        (
            "block_destructive",
            vec![
                (BASH, "git push --force"),
                (BASH, "dd if=/dev/zero of=/dev/sda"),
            ],
        ),
        (
            "block_network",
            vec![
                (BASH, "curl https://example.com"),
                (POWERSHELL, "iwr https://example.com"),
                (CMD, "curl https://example.com"),
            ],
        ),
        (
            "no_package_install",
            vec![
                (BASH, "npm install left-pad"),
                (BASH, "bun add zod"),
                (POWERSHELL, "Install-Module X"),
            ],
        ),
        (
            "no_system_admin",
            vec![
                (BASH, "sudo ls"),
                (BASH, "systemctl stop nginx"),
                (CMD, "taskkill /F /IM node.exe"),
            ],
        ),
        (
            "no_containers",
            vec![
                (BASH, "docker run alpine"),
                (BASH, "kubectl exec pod -- ls"),
            ],
        ),
        (
            "no_code_execution",
            vec![(BASH, "bash -c 'ls'"), (BASH, "docker run alpine")],
        ),
    ] {
        let session = under(&format!("capability-{id}"), control(id, 1));
        assert_denied(&session, &commands).await;
    }
}

#[tokio::test]
async fn capability_controls_still_let_known_programs_outside_their_set_run() {
    let _guard = lock().await;
    let session = under("outside-set", control("no_delete", 1));
    for (binary, command) in [
        (BASH, "ls -la"),
        (BASH, "git status"),
        (BASH, "curl https://example.com"),
        (BASH, "echo x > notes.txt"),
        (POWERSHELL, "Get-ChildItem"),
        (CMD, "dir"),
    ] {
        let outcome = shell(&session, binary, command).await;
        assert!(!outcome.denied(), "{command}: {outcome:?}");
    }
}

#[tokio::test]
async fn a_project_runner_runs_only_before_the_session_writes_on_a_clean_tree() {
    let _guard = lock().await;
    let session = under("runner", control("no_delete", 1));
    let session_id = format!("capability-{session}");
    test_environment::set(
        &session_id,
        Environment {
            tree_clean: Some(true),
            ..Environment::default()
        },
    );
    assert!(shell(&session, BASH, "cargo test").await.allowed());
    assert!(
        tool(
            &session,
            "write",
            json!({ "filePath": "notes.txt", "content": "x" })
        )
        .await
        .allowed()
    );
    assert!(shell(&session, BASH, "cargo test").await.denied());
    let dirty = under("runner-dirty", control("no_delete", 1));
    test_environment::set(
        &format!("capability-{dirty}"),
        Environment {
            tree_clean: Some(false),
            ..Environment::default()
        },
    );
    assert!(shell(&dirty, BASH, "npm test").await.denied());
}

#[tokio::test]
async fn read_only_admits_its_allow_list_and_refuses_every_change() {
    let _guard = lock().await;
    let session = under("read-only", control("read_only", 2));
    for program in fixtures("/shell/posix") {
        for example in &program.allowed {
            let outcome = shell(&session, BASH, example).await;
            assert!(!outcome.denied(), "{example}: {outcome:?}");
        }
        for example in &program.denied {
            assert!(shell(&session, BASH, example).await.denied(), "{example}");
        }
    }
    for program in fixtures("/shell/powershell/cmdlets") {
        for example in &program.allowed {
            let outcome = shell(&session, POWERSHELL, example).await;
            assert!(!outcome.denied(), "{example}: {outcome:?}");
        }
    }
    for program in fixtures("/shell/cmd") {
        for example in &program.allowed {
            let outcome = shell(&session, CMD, example).await;
            assert!(!outcome.denied(), "{example}: {outcome:?}");
        }
    }
    for name in ["write", "edit", "apply_patch", "office_write"] {
        let outcome = tool(&session, name, json!({ "filePath": "x.txt", "content": "x", "oldString": "a", "newString": "b", "patchText": "*** Begin Patch\n*** Add File: x.txt\n+x\n*** End Patch" })).await;
        assert!(outcome.denied(), "{name}: {outcome:?}");
    }
    assert!(
        tool(&session, "read", json!({ "filePath": "README.md" }))
            .await
            .allowed()
    );
    assert!(
        tool(
            &session,
            "webfetch",
            json!({ "url": "https://example.com" })
        )
        .await
        .allowed()
    );
    assert!(
        tool(&session, "remember", json!({ "content": "x" }))
            .await
            .denied()
    );
    let offline = under(
        "read-only-offline",
        json!([{ "id": "read_only", "version": 2 }, { "id": "block_network", "version": 1 }]),
    );
    assert!(
        tool(
            &offline,
            "webfetch",
            json!({ "url": "https://example.com" })
        )
        .await
        .denied()
    );
}

#[tokio::test]
async fn no_command_line_refuses_every_shell_and_keeps_the_file_tools() {
    let _guard = lock().await;
    let session = under("no-shell", control("no_shell", 1));
    for (binary, command) in [(BASH, "ls"), (POWERSHELL, "Get-ChildItem"), (CMD, "dir")] {
        assert!(shell(&session, binary, command).await.denied(), "{command}");
    }
    assert!(
        tool(&session, "read", json!({ "filePath": "README.md" }))
            .await
            .allowed()
    );
    assert!(
        tool(
            &session,
            "write",
            json!({ "filePath": "x.txt", "content": "x" })
        )
        .await
        .allowed()
    );
}

#[tokio::test]
async fn approval_for_every_edit_asks_each_time_and_strictest_wins() {
    let _guard = lock().await;
    let session = under("approve-edits", control("approve_edits", 1));
    for (binary, command) in [
        (BASH, "echo x > notes.txt"),
        (BASH, "rm notes.txt"),
        (BASH, "python -c 1"),
    ] {
        let outcome = shell(&session, binary, command).await;
        assert!(outcome.prompted().is_some(), "{command}: {outcome:?}");
    }
    let outcome = tool(
        &session,
        "write",
        json!({ "filePath": "x.txt", "content": "x" }),
    )
    .await;
    assert_eq!(outcome.prompted(), Some("capability:file_write"));
    assert!(!shell(&session, BASH, "ls").await.denied());
    let both = under(
        "approve-and-deny",
        json!([{ "id": "approve_edits", "version": 1 }, { "id": "no_delete", "version": 1 }]),
    );
    assert!(shell(&both, BASH, "rm notes.txt").await.denied());
}

#[tokio::test]
async fn protect_sensitive_files_refuses_writes_to_the_chosen_groups() {
    let _guard = lock().await;
    let session = under(
        "sensitive",
        json!([{ "id": "protect_sensitive_files", "version": 1, "params": { "groups": ["env"] } }]),
    );
    assert!(
        tool(
            &session,
            "write",
            json!({ "filePath": "config/prod.env", "content": "x" })
        )
        .await
        .denied()
    );
    assert!(
        shell(&session, BASH, "echo x > config/prod.env")
            .await
            .denied()
    );
    assert!(
        shell(&session, POWERSHELL, "Remove-Item config\\prod.env")
            .await
            .denied()
    );
    assert!(
        tool(
            &session,
            "write",
            json!({ "filePath": "notes.txt", "content": "x" })
        )
        .await
        .allowed()
    );
    assert!(
        tool(&session, "read", json!({ "filePath": "config/prod.env" }))
            .await
            .allowed()
    );
}

#[tokio::test]
async fn an_engine_older_than_the_policy_fails_closed() {
    let _guard = lock().await;
    for (label, entries) in [
        ("unknown", json!([{ "id": "future_control", "version": 1 }])),
        ("newer", json!([{ "id": "read_only", "version": 9 }])),
    ] {
        let session = under(&format!("too-old-{label}"), entries);
        assert!(shell(&session, BASH, "ls").await.denied());
        assert!(
            tool(
                &session,
                "write",
                json!({ "filePath": "x.txt", "content": "x" })
            )
            .await
            .denied()
        );
        assert!(
            tool(&session, "read", json!({ "filePath": "README.md" }))
                .await
                .allowed()
        );
    }
}

#[tokio::test]
async fn custom_rules_only_tighten_what_the_controls_allow() {
    let _guard = lock().await;
    let session = under("tighten", control("read_only", 2));
    let rules = vec![
        json!({ "permission": "*", "pattern": "*", "action": "allow" }),
        json!({ "permission": "read", "pattern": "*", "action": "deny" }),
    ];
    let outcome = settle(
        &session,
        BASH,
        "read",
        json!({ "filePath": "README.md" }),
        &rules,
    )
    .await;
    assert!(outcome.denied());
    let loosen = vec![
        json!({ "permission": "*", "pattern": "*", "action": "allow" }),
        json!({ "permission": "capability:file_delete", "pattern": "*", "action": "allow" }),
    ];
    let deny = under("no-loosen", control("no_delete", 1));
    let outcome = settle(&deny, BASH, "bash", json!({ "command": "rm x" }), &loosen).await;
    assert!(outcome.denied());
}

#[tokio::test]
async fn trusted_programs_pass_the_closure_rule_only_where_they_were_declared() {
    let _guard = lock().await;
    let session = under(
        "trusted",
        json!([{ "id": "no_delete", "version": 1, "params": { "trustedPrograms": [{ "name": "frobnicate", "pathGlob": "*" }] } }]),
    );
    assert!(!shell(&session, BASH, "frobnicate --all").await.denied());
    assert!(shell(&session, BASH, "other-tool --all").await.denied());
}

#[tokio::test]
async fn mcp_and_plugin_tools_are_refused_under_read_only_unless_marked() {
    let _guard = lock().await;
    let session = under(
        "mcp",
        json!([{ "id": "read_only", "version": 2, "params": { "readOnlyTools": ["docs_search"] } }]),
    );
    let session_id = format!("capability-{session}");
    let ask = |tool: &'static str| {
        let session_id = session_id.clone();
        async move {
            let patterns = vec![String::from("*")];
            let rules = allow_all();
            crate::permission::ask_with_agent_ruleset(crate::permission::AskRequest {
                directory: "/tmp",
                session_id: &session_id,
                permission: tool,
                patterns: &patterns,
                always: &patterns,
                ruleset: &rules,
                is_mcp: true,
                agent_ruleset: None,
                normalised: None,
                severity: crate::permission::AskSeverity::default(),
            })
            .await
        }
    };
    assert!(matches!(
        ask("docs_search").await,
        crate::permission::Decision::Allowed
    ));
    assert!(matches!(
        ask("docs_delete").await,
        crate::permission::Decision::Denied(_)
    ));
}

#[tokio::test]
async fn a_relocated_program_needs_approval_every_time_unless_it_is_trusted() {
    let _guard = lock().await;
    let relocated = || Environment {
        resolutions: vec![(
            String::from("cargo"),
            super::classes::Resolution::Untrusted(String::from("/home/dev/.cargo/bin/cargo")),
        )],
        tree_clean: Some(true),
        ..Environment::default()
    };
    let session = under("relocated", control("block_network", 1));
    test_environment::set(&format!("capability-{session}"), relocated());
    let outcome = shell(&session, BASH, "cargo --version").await;
    assert_eq!(
        outcome.prompted(),
        Some("control:unanalysed"),
        "{outcome:?}"
    );
    let trusted = under(
        "relocated-trusted",
        json!([{ "id": "block_network", "version": 1, "params": { "trustedPrograms": [{ "name": "cargo", "pathGlob": "/home/*/.cargo/bin/cargo" }] } }]),
    );
    test_environment::set(&format!("capability-{trusted}"), relocated());
    assert!(!shell(&trusted, BASH, "cargo --version").await.denied());
    assert!(
        shell(&trusted, BASH, "cargo --version")
            .await
            .prompted()
            .is_none()
    );
    let read_only = under("relocated-read-only", control("read_only", 2));
    test_environment::set(&format!("capability-{read_only}"), relocated());
    assert!(shell(&read_only, BASH, "cargo --version").await.denied());
}

#[tokio::test]
async fn a_ninth_background_launch_is_refused_before_it_runs() {
    let _guard = lock().await;
    let session = under("background-cap", json!([]));
    let session_id = format!("capability-{session}");
    for process in crate::background_processes::list(&session_id) {
        crate::background_processes::stop(&session_id, &process.id);
    }
    for _ in 0..crate::background_processes::max_per_session() {
        let _ = crate::background_processes::record(
            &session_id,
            "server",
            crate::background_processes::tests_support::detached_survivors(),
        );
    }
    assert!(shell(&session, BASH, "sleep 100 &").await.denied());
    assert!(!shell(&session, BASH, "ls").await.denied());
    for process in crate::background_processes::list(&session_id) {
        crate::background_processes::stop(&session_id, &process.id);
    }
}
