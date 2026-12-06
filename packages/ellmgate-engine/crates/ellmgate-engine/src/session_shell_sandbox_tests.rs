use super::*;
use crate::shell_cwd_probe::test_support::{assert_native_same_dir, bash_shell, quoted};

fn nanos() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos()
}

fn test_state(storage_root: std::path::PathBuf) -> AppState {
    AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(storage_root),
    }
}

fn test_args(state: AppState, session_id: &str, cwd: &str, command: &str) -> RunSessionShellArgs {
    let assistant =
        json!({ "id": format!("msg_{session_id}"), "sessionId": session_id, "role": "assistant" });
    crate::store::test_support::seed_message(&state.storage, cwd, &assistant);
    RunSessionShellArgs {
        state,
        directory: cwd.to_string(),
        worktree: cwd.to_string(),
        shell: bash_shell(),
        session_id: session_id.to_string(),
        cwd: cwd.to_string(),
        command: command.to_string(),
        token: crate::abort::register(session_id),
        assistant,
        part_id: format!("part_{session_id}"),
        call_id: format!("call_{session_id}"),
        lease: None,
        started: crate::clock::now_ms(),
    }
}

struct SandboxFree {
    _managed: crate::enrollment::console::ManagedDirScope,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl SandboxFree {
    fn new() -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let empty =
            std::env::temp_dir().join(format!("ellmgate-sandbox-free-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&empty);
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&empty);
        Self {
            _managed: managed_scope,
            _lock: lock,
        }
    }
}

struct TestManagedDir {
    managed_dir: std::path::PathBuf,
    extra_dirs: Vec<std::path::PathBuf>,
    extra_files: Vec<std::path::PathBuf>,
    _managed: crate::enrollment::console::ManagedDirScope,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl TestManagedDir {
    #[cfg(target_os = "macos")]
    async fn strict(nonce: u128) -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let managed_dir = std::env::temp_dir().join(format!("ellmgate-session-shell-sbx-{nonce}"));
        std::fs::create_dir_all(&managed_dir).unwrap();
        std::fs::write(
            managed_dir.join(crate::local_integrity::TEST_KEY_FILE),
            "test-signing-key",
        )
        .unwrap();
        crate::sandbox::persist_state(
            &managed_dir,
            Some("test-signing-key"),
            &serde_json::from_value::<Vec<ellmgate_engine_config::ManagedSandboxEntry>>(json!([{
                "scope": "user",
                "scopeId": "test-user",
                "spec": { "mode": "strict", "allowNetwork": false, "allowHosts": [], "allowPaths": [] }
            }]))
            .unwrap(),
            &json!({ "user": { "id": "test-user" } }),
        )
        .unwrap();
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed_dir);
        Self {
            managed_dir,
            extra_dirs: Vec::new(),
            extra_files: Vec::new(),
            _managed: managed_scope,
            _lock: lock,
        }
    }

    async fn tampered(nonce: u128) -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let managed_dir =
            std::env::temp_dir().join(format!("ellmgate-session-shell-tampered-{nonce}"));
        std::fs::create_dir_all(&managed_dir).unwrap();
        std::fs::write(
            managed_dir.join(crate::local_integrity::TEST_KEY_FILE),
            "original-signing-key",
        )
        .unwrap();
        crate::sandbox::persist_state(
            &managed_dir,
            Some("original-signing-key"),
            &[],
            &json!({ "user": { "id": "test-user" }, "config": {} }),
        )
        .unwrap();
        std::fs::write(
            managed_dir.join(crate::local_integrity::TEST_KEY_FILE),
            "different-signing-key",
        )
        .unwrap();
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed_dir);
        Self {
            managed_dir,
            extra_dirs: Vec::new(),
            extra_files: Vec::new(),
            _managed: managed_scope,
            _lock: lock,
        }
    }

    #[cfg(target_os = "macos")]
    fn track_dir(&mut self, dir: std::path::PathBuf) -> &std::path::PathBuf {
        self.extra_dirs.push(dir);
        self.extra_dirs.last().unwrap()
    }

    #[cfg(target_os = "macos")]
    fn track_file(&mut self, file: std::path::PathBuf) -> &std::path::PathBuf {
        self.extra_files.push(file);
        self.extra_files.last().unwrap()
    }
}

impl Drop for TestManagedDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.managed_dir);
        for dir in &self.extra_dirs {
            let _ = std::fs::remove_dir_all(dir);
        }
        for file in &self.extra_files {
            let _ = std::fs::remove_file(file);
        }
    }
}

#[tokio::test]
#[cfg(target_os = "macos")]
async fn strict_policy_blocks_writes_outside_the_workspace_through_session_shell() {
    let Ok(home) = std::env::var("HOME") else {
        return;
    };
    if !home.starts_with('/') {
        return;
    }

    let nonce = nanos();
    let mut guard = TestManagedDir::strict(nonce).await;

    let workspace = std::env::temp_dir().join(format!("ellmgate-session-shell-ws-{nonce}"));
    std::fs::create_dir_all(&workspace).unwrap();
    let storage_root = std::env::temp_dir().join(format!("ellmgate-session-shell-storage-{nonce}"));
    let deny_target = format!("{home}/ellmgate-session-shell-deny-{nonce}");
    let allow_target = workspace.join("allowed.txt");
    guard.track_dir(workspace.clone());
    guard.track_dir(storage_root.clone());
    guard.track_file(std::path::PathBuf::from(&deny_target));

    let workspace_str = workspace.to_string_lossy().to_string();

    let allow_output = run_session_shell_command(test_args(
        test_state(storage_root.clone()),
        "ses_test_allow",
        &workspace_str,
        &format!("echo ok > {}", allow_target.display()),
    ))
    .await;
    assert!(
        allow_target.exists(),
        "write inside the workspace must still succeed under session_shell: {allow_output}"
    );

    let deny_output = run_session_shell_command(test_args(
        test_state(storage_root),
        "ses_test_deny",
        &workspace_str,
        &format!("echo bad > {deny_target}"),
    ))
    .await;
    assert!(
        !std::path::Path::new(&deny_target).exists(),
        "session_shell must route through the sandbox and deny writes outside the workspace: {deny_output}"
    );
}

#[tokio::test]
#[cfg(target_os = "macos")]
async fn strict_policy_blocks_a_symlink_escape_through_session_shell() {
    let Ok(home) = std::env::var("HOME") else {
        return;
    };
    if !home.starts_with('/') {
        return;
    }
    let nonce = nanos();
    let mut guard = TestManagedDir::strict(nonce).await;
    let workspace_scratch = ellmgate_safe_remove::ScratchDir::new_in(
        std::path::Path::new(&home),
        "ellmgate-symlink-escape-ws",
    )
    .expect("a private workspace under HOME");
    let workspace = workspace_scratch.path().to_path_buf();
    let storage_root =
        std::env::temp_dir().join(format!("ellmgate-symlink-escape-storage-{nonce}"));
    let escape_target =
        std::path::PathBuf::from(&home).join(format!("ellmgate-symlink-escape-{nonce}.txt"));
    guard.track_dir(storage_root.clone());
    guard.track_file(escape_target.clone());
    let workspace_str = workspace.to_string_lossy().to_string();

    let output = run_session_shell_command(test_args(
        test_state(storage_root),
        "ses_symlink_escape",
        &workspace_str,
        &format!(
            "ln -s \"$HOME\" escape-link && echo pwned > escape-link/{}",
            escape_target.file_name().unwrap().to_string_lossy()
        ),
    ))
    .await;

    assert!(
        !escape_target.exists(),
        "a symlink inside the workspace pointing outside it must not let a write escape the \
         sandbox -- the OS must resolve the symlink target before evaluating the write, not \
         the literal in-workspace path: {output}"
    );
}

#[tokio::test]
async fn blocked_command_renders_as_error_not_completed() {
    let nonce = nanos();
    let _guard = TestManagedDir::tampered(nonce).await;
    let storage_root =
        std::env::temp_dir().join(format!("ellmgate-session-shell-blocked-storage-{nonce}"));
    let workspace = std::env::temp_dir().to_string_lossy().to_string();
    let session_id = format!("ses_test_blocked_{nonce}");

    let state = test_state(storage_root.clone());
    let output = run_session_shell_command(test_args(
        state.clone(),
        &session_id,
        &workspace,
        "echo unreachable",
    ))
    .await;
    assert!(
        output.contains("blocked by sandbox policy"),
        "expected a blocked-by-policy message, got: {output}"
    );

    let part: Value =
        crate::store::test_support::part(&state.storage, &workspace, &format!("part_{session_id}"))
            .expect("completed part must be persisted");
    assert_eq!(
        part.get("state")
            .and_then(|s| s.get("status"))
            .and_then(Value::as_str),
        Some("error"),
        "a sandbox-blocked command must render as an error tool call, not a successful one: {part}"
    );
    assert!(
        part.get("state")
            .and_then(|s| s.get("error"))
            .and_then(Value::as_str)
            .is_some_and(|error| !error.is_empty()),
        "a blocked command must carry state.error so clients don't render it as a plain \
         successful command with no warning: {part}"
    );

    let _ = std::fs::remove_dir_all(&storage_root);
}

#[tokio::test]
async fn reports_the_real_exit_code_for_a_passthrough_command() {
    let _guard = SandboxFree::new();
    let nonce = nanos();
    let storage_root =
        std::env::temp_dir().join(format!("ellmgate-session-shell-exit-storage-{nonce}"));
    let workspace = std::env::temp_dir().to_string_lossy().to_string();
    let session_id = format!("ses_test_exit_{nonce}");

    let state = test_state(storage_root.clone());
    run_session_shell_command(test_args(state.clone(), &session_id, &workspace, "exit 3")).await;

    let part: Value =
        crate::store::test_support::part(&state.storage, &workspace, &format!("part_{session_id}"))
            .expect("completed part must be persisted");
    assert_eq!(
        part.get("state")
            .and_then(|s| s.get("metadata"))
            .and_then(|m| m.get("exitCode")),
        Some(&json!(3)),
        "the passthrough must report the shell's real exit code, the same way the model's own \
         bash tool already does, so clients can flag a failed command even when it produced no \
         error text: {part}"
    );

    let _ = std::fs::remove_dir_all(&storage_root);
}

#[tokio::test]
async fn publishes_busy_then_idle_status_around_the_shell_command() {
    let _guard = SandboxFree::new();
    let mut receiver = crate::event_hub::subscribe();
    let nonce = nanos();
    let storage_root =
        std::env::temp_dir().join(format!("ellmgate-session-shell-status-storage-{nonce}"));
    let session_id = format!("ses_test_status_{nonce}");
    let workspace = std::env::temp_dir().to_string_lossy().to_string();

    run_session_shell_command(test_args(
        test_state(storage_root.clone()),
        &session_id,
        &workspace,
        "echo status-check",
    ))
    .await;
    let _ = std::fs::remove_dir_all(&storage_root);

    let mut saw_busy = false;
    let mut saw_idle_after_busy = false;
    loop {
        let event = match receiver.try_recv() {
            Ok(event) => event,
            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => break,
        };
        let properties = event.payload.get("properties");
        let matches_session = properties
            .and_then(|value| value.get("sessionId"))
            .and_then(Value::as_str)
            == Some(session_id.as_str());
        if !matches_session {
            continue;
        }
        if event.payload.get("type").and_then(Value::as_str) != Some("session.activity.changed") {
            continue;
        }
        let kind = properties
            .and_then(|value| value.get("status"))
            .and_then(|status| status.get("type"))
            .and_then(Value::as_str);
        if kind == Some("busy") {
            saw_busy = true;
        }
        if kind == Some("idle") && saw_busy {
            saw_idle_after_busy = true;
        }
    }
    assert!(
        saw_busy,
        "session_shell must publish a busy status before running the command"
    );
    assert!(
        saw_idle_after_busy,
        "session_shell must publish an idle status after the command completes, or TUI/Desktop/VS Code busy indicators get stuck forever"
    );
}

#[tokio::test]
async fn a_cd_command_through_the_passthrough_updates_the_session_cwd() {
    let _guard = SandboxFree::new();
    let nonce = nanos();
    let session_id = format!("ses_test_cd_passthrough_{nonce}");
    crate::session_cwd::reset(&session_id);
    let storage_root =
        std::env::temp_dir().join(format!("ellmgate-session-shell-cd-storage-{nonce}"));
    let workspace = dunce::canonicalize(std::env::temp_dir()).unwrap();
    let workspace_str = workspace.to_string_lossy().to_string();
    let target = workspace.join(format!("cd-target-{nonce}"));
    std::fs::create_dir_all(&target).unwrap();
    let target_str = target.to_string_lossy().to_string();

    let output = run_session_shell_command(test_args(
        test_state(storage_root.clone()),
        &session_id,
        &workspace_str,
        &format!("cd {}", quoted(&target_str)),
    ))
    .await;
    assert!(!output.contains("blocked"), "unexpected block: {output}");

    assert_native_same_dir(
        &crate::session_cwd::get(&session_id, &workspace_str),
        &target_str,
        "a cd sent via the '!' shell passthrough must persist for the next command in the session, \
         the same way the model's own bash tool already does",
    );

    let _ = std::fs::remove_dir_all(&storage_root);
    let _ = std::fs::remove_dir_all(&target);
    crate::session_cwd::reset(&session_id);
}

#[tokio::test]
async fn a_compound_cd_command_through_the_passthrough_updates_the_session_cwd() {
    let _guard = SandboxFree::new();
    let nonce = nanos();
    let session_id = format!("ses_test_cd_compound_passthrough_{nonce}");
    crate::session_cwd::reset(&session_id);
    let storage_root = std::env::temp_dir().join(format!(
        "ellmgate-session-shell-cd-compound-storage-{nonce}"
    ));
    let workspace = dunce::canonicalize(std::env::temp_dir()).unwrap();
    let workspace_str = workspace.to_string_lossy().to_string();
    let target = workspace.join(format!("cd-compound-target-{nonce}"));
    std::fs::create_dir_all(&target).unwrap();
    let target_str = target.to_string_lossy().to_string();

    let state = test_state(storage_root.clone());
    run_session_shell_command(test_args(
        state.clone(),
        &session_id,
        &workspace_str,
        &format!("cd {} && echo done", quoted(&target_str)),
    ))
    .await;

    assert_native_same_dir(
        &crate::session_cwd::get(&session_id, &workspace_str),
        &target_str,
        "a cd inside a compound '!' command must also update the tracked cwd",
    );

    let part: Value = crate::store::test_support::part(
        &state.storage,
        &workspace_str,
        &format!("part_{session_id}"),
    )
    .expect("completed part must be persisted");
    let reported_cwd = part
        .get("state")
        .and_then(|s| s.get("metadata"))
        .and_then(|m| m.get("cwd"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    assert_native_same_dir(
        reported_cwd,
        &target_str,
        &format!(
            "the completed part's metadata must report the post-cd directory so the TUI's live sidebar picks it up: {part}"
        ),
    );

    let _ = std::fs::remove_dir_all(&storage_root);
    let _ = std::fs::remove_dir_all(&target);
    crate::session_cwd::reset(&session_id);
}

async fn passthrough_output(label: &str, command: &str) -> String {
    let nonce = nanos();
    let session_id = format!("ses_test_exact_{label}_{nonce}");
    let storage_root =
        std::env::temp_dir().join(format!("ellmgate-session-shell-exact-{label}-{nonce}"));
    let workspace = dunce::canonicalize(std::env::temp_dir())
        .unwrap()
        .to_string_lossy()
        .to_string();
    let output = run_session_shell_command(test_args(
        test_state(storage_root.clone()),
        &session_id,
        &workspace,
        command,
    ))
    .await;
    let _ = std::fs::remove_dir_all(&storage_root);
    crate::session_cwd::reset(&session_id);
    output
}

#[tokio::test]
async fn the_passthrough_runs_shell_metacharacters_exactly_as_typed() {
    let _guard = SandboxFree::new();
    let command = "printf '%s|' '$HOME' '`echo injected`' '$(echo injected)' 'back\\slash' \"dq\" '!x' 'zoë 项目'";
    assert_eq!(
        passthrough_output("metachars", command).await,
        "$HOME|`echo injected`|$(echo injected)|back\\slash|dq|!x|zoë 项目|",
        "the shell must receive the command exactly as typed, with no extra expansion before it runs"
    );
}

#[tokio::test]
async fn the_passthrough_runs_every_line_of_a_multi_line_command() {
    let _guard = SandboxFree::new();
    assert_eq!(
        passthrough_output("multiline", "printf 'one'\nprintf 'two'").await,
        "onetwo"
    );
}

#[tokio::test]
async fn the_passthrough_executes_the_byte_for_byte_command_the_policy_evaluated() {
    let _guard = SandboxFree::new();
    let command = format!(
        "printf '%s' \"${}\"; exit 0\n# $HOME $(id) `id` ' \" \\ \\n ! zoë 🙂",
        crate::tools::shell_invocation::COMMAND_VARIABLE
    );
    assert_eq!(passthrough_output("bytes", &command).await, command);
}

#[tokio::test]
async fn the_passthrough_refuses_a_command_containing_a_nul_byte() {
    let _guard = SandboxFree::new();
    let output = passthrough_output("nul", "echo a\0b").await;
    assert!(output.contains("NUL"), "{output}");
}

#[tokio::test]
async fn the_passthrough_obeys_the_web_access_policy_before_running_anything() {
    let workspace = crate::tools::web_access_wiring_tests::GovernedWorkspace::new(
        "passthrough-egress",
        crate::tools::web_access_wiring_tests::blocklist(&["blocked.example"]),
    );
    let directory = workspace.directory();
    let marker = std::path::Path::new(&directory).join("passthrough-ran");
    let nonce = nanos();
    let session_id = format!("ses_test_egress_{nonce}");
    let storage_root = std::env::temp_dir().join(format!("ellmgate-session-shell-egress-{nonce}"));
    let command = format!(
        "touch {}; curl https://blocked.example/x",
        quoted(&marker.to_string_lossy().replace('\\', "/"))
    );
    let output = run_session_shell_command(test_args(
        test_state(storage_root.clone()),
        &session_id,
        &directory,
        &command,
    ))
    .await;
    assert!(output.contains("blocked.example"), "{output}");
    assert!(
        !marker.exists(),
        "a policy-refused passthrough command must not run"
    );
    let _ = std::fs::remove_dir_all(&storage_root);
}

#[tokio::test]
async fn a_refused_passthrough_command_is_still_audited() {
    let _guard = SandboxFree::new();
    let mut receiver = crate::event_hub::subscribe();
    let nonce = nanos();
    let storage_root = std::env::temp_dir().join(format!("ellmgate-session-shell-audit-{nonce}"));
    let session_id = format!("ses_test_audit_{nonce}");
    let workspace = std::env::temp_dir().to_string_lossy().to_string();
    let marker = format!("audit-marker-{nonce}");
    run_session_shell_command(test_args(
        test_state(storage_root.clone()),
        &session_id,
        &workspace,
        &format!("echo {marker}\0"),
    ))
    .await;
    let _ = std::fs::remove_dir_all(&storage_root);
    let mut outcomes = Vec::new();
    loop {
        let event = match receiver.try_recv() {
            Ok(event) => event,
            Err(tokio::sync::broadcast::error::TryRecvError::Lagged(_)) => continue,
            Err(_) => break,
        };
        let properties = event.payload.get("properties").cloned().unwrap_or_default();
        let is_ours = properties
            .get("command")
            .and_then(Value::as_str)
            .is_some_and(|command| command.contains(&marker));
        if event.payload.get("type").and_then(Value::as_str) == Some("enterprise.shell.executed")
            && is_ours
        {
            outcomes.push(properties.get("outcome").cloned().unwrap_or_default());
        }
    }
    assert_eq!(outcomes, vec![json!("refused")]);
}
