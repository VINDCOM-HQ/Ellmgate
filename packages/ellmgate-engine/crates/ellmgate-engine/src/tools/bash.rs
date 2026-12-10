use std::time::Duration;

use serde_json::Value;

use ellmgate_engine_api::tool_metadata::ShellMetadata;

use super::{ToolContext, ToolResult};

pub const DESCRIPTION: &str = include_str!("../../assets/tools/bash.txt");

const DEFAULT_TIMEOUT: u64 = 2 * 60 * 1000;
const MAX_METADATA_LENGTH: usize = 30_000;

const POWERSHELL_NOTE: &str = "\n\n<bash_metadata>\nThis machine runs commands with Windows PowerShell because the Windows sandbox only supports cmd.exe and PowerShell. Use PowerShell syntax.\n</bash_metadata>";

const CMD_NOTE: &str = "\n\n<bash_metadata>\nThis machine runs commands with cmd.exe because the Windows sandbox runs them inside an AppContainer, where PowerShell cannot run. Use cmd.exe syntax on a single line, and run programs by name or put a full program path in double quotes.\n</bash_metadata>";

fn windows_git_bash() -> Option<String> {
    let program_files = std::env::var_os("ProgramFiles")?;
    let candidate = std::path::Path::new(&program_files)
        .join("Git")
        .join("bin")
        .join("bash.exe");
    candidate
        .is_file()
        .then(|| candidate.to_string_lossy().into_owned())
}

fn configured_shell() -> Option<String> {
    std::env::var("SHELL")
        .ok()
        .filter(|value| !value.is_empty())
}

fn shell_for(configured: Option<String>, windows: bool, sandbox_shell: Option<&str>) -> String {
    if windows && let Some(shell) = sandbox_shell {
        return String::from(shell);
    }
    configured.unwrap_or_else(|| {
        if windows {
            windows_git_bash().unwrap_or_else(|| String::from("powershell.exe"))
        } else {
            String::from("/bin/sh")
        }
    })
}

fn switched_to(
    family: crate::shell_cwd_probe::ShellFamily,
    shell_used: &str,
    configured: Option<&str>,
) -> bool {
    let is_family = |shell: &str| crate::shell_cwd_probe::classify(shell) == family;
    is_family(shell_used) && !configured.is_some_and(is_family)
}

fn powershell_note_needed(shell_used: &str, configured: Option<&str>) -> bool {
    switched_to(
        crate::shell_cwd_probe::ShellFamily::PowerShell,
        shell_used,
        configured,
    )
}

fn shell_note(shell_used: &str, configured: Option<&str>) -> Option<&'static str> {
    if powershell_note_needed(shell_used, configured) {
        return Some(POWERSHELL_NOTE);
    }
    switched_to(
        crate::shell_cwd_probe::ShellFamily::Cmd,
        shell_used,
        configured,
    )
    .then_some(CMD_NOTE)
}

fn windows_sandbox_shell(directory: &str) -> Option<&'static str> {
    if !cfg!(target_os = "windows") {
        return None;
    }
    let policy = super::web_policy::web_policy_value(directory);
    crate::sandbox::windows_sandbox_shell(policy.as_ref())
}

pub(crate) fn shell(directory: &str) -> String {
    shell_for(
        configured_shell(),
        cfg!(target_os = "windows"),
        windows_sandbox_shell(directory),
    )
}

fn normalised_for_shell(command: &str, shell: &str) -> crate::shell_parser::NormalisedCommand {
    let detected = crate::shell_parser::detect_shell(shell);
    crate::shell_parser::normalise_command(command, detected)
}

pub(crate) fn normalised_command_for_shell(
    command: &str,
    shell: &str,
) -> crate::shell_parser::NormalisedCommand {
    normalised_for_shell(command, shell)
}

fn home_dir() -> String {
    std::env::var("HOME").unwrap_or_default()
}

pub(crate) fn update_session_cwd_after_cd(
    session_id: &str,
    cwd: &str,
    command: &str,
    roots: &[&str],
    shell: &str,
) -> Option<String> {
    let normalised = normalised_for_shell(command, shell);
    let [crate::shell_parser::Intent::Exec { binary, args }] = normalised.intents.as_slice() else {
        return None;
    };
    if binary != "cd" {
        return None;
    }
    let target = args.first().cloned().unwrap_or_else(home_dir);
    if target.is_empty() {
        return None;
    }
    crate::session_cwd::adopt_within(session_id, cwd, &target, roots).ok()
}

fn clamp_utf8(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_string();
    }
    let mut end = max;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n\n...", &text[..end])
}

fn timeout_ms(args: &Value) -> anyhow::Result<u64> {
    match args.get("timeout").and_then(Value::as_f64) {
        Some(value) if value < 0.0 => Err(anyhow::anyhow!(
            "Invalid timeout value: {value}. Timeout must be a positive number."
        )),
        Some(value) => Ok(value as u64),
        None => Ok(DEFAULT_TIMEOUT),
    }
}

fn checked_workdir(ctx: &ToolContext, workdir: &str) -> anyhow::Result<String> {
    let requested = super::resolve_path(&ctx.cwd, workdir);
    let canonical = dunce::canonicalize(&requested)
        .map_err(|_| anyhow::anyhow!("workdir does not exist: {workdir}"))?;
    if canonical != requested {
        return Err(anyhow::anyhow!(
            "workdir changed after it was checked; retry with the resolved path {}",
            canonical.to_string_lossy()
        ));
    }
    Ok(canonical.to_string_lossy().into_owned())
}

pub(crate) fn run_folder(args: &Value, ctx: &ToolContext) -> anyhow::Result<String> {
    match args.get("workdir").and_then(Value::as_str) {
        Some(value) if !value.is_empty() => checked_workdir(ctx, value),
        _ => Ok(crate::session_cwd::get(&ctx.session_id, &ctx.cwd)),
    }
}

pub fn execute(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
    execute_with_shell(args, ctx, &shell(&ctx.directory))
}

pub(crate) fn execute_with_shell(
    args: &Value,
    ctx: &ToolContext,
    shell_name: &str,
) -> anyhow::Result<ToolResult> {
    let command = args
        .get("command")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("command is required"))?;
    let timeout_ms = timeout_ms(args)?;
    let shell_path = super::trusted_program::shell_program(shell_name)?;
    super::shell_invocation::validate_command(&shell_path, command)?;
    let cwd = run_folder(args, ctx)?;
    crate::capability::script_pins::verify(&ctx.session_id, command, &cwd)?;
    let description = args
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or(command)
        .to_string();
    let workspace = super::governed_shell::project_root(&ctx.worktree, &ctx.directory);
    let roots = [ctx.worktree.as_str(), ctx.directory.as_str()];

    let outcome = super::governed_shell::run(&super::governed_shell::ShellRun {
        shell: &shell_path,
        command,
        profile: super::shell_invocation::ShellProfile::Plain,
        positional: &[],
        extra_env: &[],
        base_env: None,
        workspace: &workspace,
        cwd: &cwd,
        web_policy_directory: Some(&ctx.directory),
        timeout: Some(Duration::from_millis(timeout_ms + 100)),
        cancel: None,
        stop_session: Some(&ctx.session_id),
        background_owner: (!ctx.session_id.is_empty()).then_some(
            super::governed_shell::BackgroundOwner {
                session_id: &ctx.session_id,
                description: &description,
            },
        ),
    })
    .map_err(super::governed_shell::RunError::into_tool_error)?;

    let mut output = outcome.stdout;
    let note = shell_note(shell_name, configured_shell().as_deref());
    output.push_str(&outcome.stderr);
    output.push_str(&outcome.egress_note);
    output.push_str(&outcome.background_note);
    if let Some(note) = note {
        output.push_str(note);
    }
    if outcome.timed_out {
        output.push_str(&format!(
            "\n\n<bash_metadata>\nbash tool terminated command after exceeding timeout {timeout_ms} ms\n</bash_metadata>"
        ));
    }
    if outcome.cancelled {
        return Err(crate::tool_execution_audit::stopped_while_running());
    }

    let reported_cwd = if outcome.timed_out || outcome.cancelled {
        cwd
    } else {
        outcome
            .probed_cwd
            .and_then(|value| {
                crate::session_cwd::adopt_within(&ctx.session_id, &cwd, &value, &roots).ok()
            })
            .or_else(|| {
                if outcome.exit_code == Some(0) {
                    update_session_cwd_after_cd(&ctx.session_id, &cwd, command, &roots, shell_name)
                } else {
                    None
                }
            })
            .unwrap_or(cwd)
    };

    Ok(ToolResult {
        title: description.clone(),
        metadata: Some(super::ToolMetadata::Shell(ShellMetadata {
            output: clamp_utf8(&output, MAX_METADATA_LENGTH),
            exit_code: outcome.exit_code,
            description: description.clone(),
            cwd: reported_cwd,
        })),
        output,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell_cwd_probe::test_support::{
        PRINT_WORKING_DIRECTORY, assert_native_same_dir, assert_same_dir, bash_shell, quoted,
    };
    use serde_json::json;

    struct SandboxFree {
        _managed: crate::enrollment::console::ManagedDirScope,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl SandboxFree {
        fn new() -> Self {
            let lock = crate::config_get::managed_config_test_lock()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let managed = std::env::temp_dir()
                .join(format!("ellmgate-bash-tool-managed-{}", std::process::id()));
            let _ = std::fs::create_dir_all(&managed);
            let config = json!({
                "elevatedExecution": crate::elevated_execution::escalation_follows_controls_for_test(),
            });
            std::fs::write(managed.join("ellmgate.json"), config.to_string())
                .expect("write managed config");
            let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed);
            Self {
                _managed: managed_scope,
                _lock: lock,
            }
        }
    }

    fn ctx() -> ToolContext {
        ctx_for("")
    }

    #[test]
    fn runs_command_and_captures_stdout() {
        let _guard = SandboxFree::new();
        let result = run_bash(
            &json!({ "command": "echo hello", "description": "echo" }),
            &ctx(),
        )
        .unwrap();
        assert_eq!(result.output.trim(), "hello");
        assert_eq!(result.metadata_json().get("exitCode"), Some(&json!(0)));
    }

    #[test]
    fn the_shell_executes_byte_for_byte_the_command_the_policy_gate_evaluated() {
        let _guard = SandboxFree::new();
        let command = format!(
            "printf '%s' \"${}\"; exit 0\n# $HOME $(id) `id` ' \" \\ \\n ! zoë 🙂",
            crate::tools::shell_invocation::COMMAND_VARIABLE
        );
        let result =
            run_bash(&json!({ "command": command }), &ctx_for("bash-exact-bytes")).unwrap();
        assert_eq!(result.output, command);
        assert_eq!(result.metadata_json().get("exitCode"), Some(&json!(0)));
        crate::session_cwd::reset("bash-exact-bytes");
    }

    #[test]
    fn shell_metacharacters_inside_single_quotes_are_never_expanded() {
        let _guard = SandboxFree::new();
        let result = run_bash(
            &json!({ "command": "printf '%s|' '$HOME' '`echo injected`' '$(echo injected)'\nprintf 'line2'" }),
            &ctx_for("bash-metachars"),
        )
        .unwrap();
        assert_eq!(
            result.output,
            "$HOME|`echo injected`|$(echo injected)|line2"
        );
        crate::session_cwd::reset("bash-metachars");
    }

    #[test]
    fn a_command_containing_a_nul_byte_is_refused() {
        let error = run_bash(&json!({ "command": "echo a\u{0}b" }), &ctx())
            .err()
            .map(|error| error.to_string())
            .unwrap_or_default();
        assert!(error.contains("NUL"), "{error}");
    }

    #[test]
    fn the_permission_gate_parses_the_command_with_the_shell_it_is_handed() {
        let command = "echo a;del b";
        let posix = normalised_command_for_shell(command, "/bin/sh");
        let cmd = normalised_command_for_shell(command, "cmd.exe");
        assert_eq!(
            posix.intents,
            normalised_for_shell(command, "/bin/sh").intents
        );
        assert_eq!(
            cmd.intents,
            normalised_for_shell(command, "cmd.exe").intents
        );
        assert_ne!(posix.intents, cmd.intents);
    }

    #[test]
    fn a_managed_windows_sandbox_switches_the_tool_to_the_shell_the_sandbox_names() {
        for sandbox_shell in ["powershell.exe", "cmd.exe"] {
            assert_eq!(shell_for(None, true, Some(sandbox_shell)), sandbox_shell);
            assert_eq!(
                shell_for(
                    Some(String::from(r"C:\Git\bin\bash.exe")),
                    true,
                    Some(sandbox_shell)
                ),
                sandbox_shell
            );
            assert_eq!(
                shell_for(Some(String::from("/bin/zsh")), false, Some(sandbox_shell)),
                "/bin/zsh"
            );
        }
        assert_eq!(shell_for(None, false, None), "/bin/sh");
    }

    #[test]
    fn the_model_is_told_when_commands_run_in_cmd_instead_of_its_shell() {
        assert_eq!(shell_note("cmd.exe", Some("/usr/bin/bash")), Some(CMD_NOTE));
        assert_eq!(shell_note("cmd.exe", None), Some(CMD_NOTE));
        assert_eq!(shell_note("cmd.exe", Some("cmd.exe")), None);
        assert_eq!(shell_note("powershell.exe", None), Some(POWERSHELL_NOTE));
        assert_eq!(shell_note("/bin/bash", Some("/bin/bash")), None);
    }

    #[test]
    fn windows_without_shell_picks_a_resolvable_shell() {
        let picked = shell_for(None, true, None);
        assert!(
            picked.ends_with("bash.exe") || picked == "powershell.exe",
            "{picked}"
        );
        if cfg!(target_os = "windows") {
            assert!(crate::tools::trusted_program::shell_program(&picked).is_ok());
        }
    }

    #[test]
    fn the_model_is_told_when_commands_run_in_powershell_instead_of_its_shell() {
        assert!(powershell_note_needed(
            "powershell.exe",
            Some("/usr/bin/bash")
        ));
        assert!(powershell_note_needed("powershell.exe", None));
        assert!(!powershell_note_needed("powershell.exe", Some("pwsh")));
        assert!(!powershell_note_needed("/bin/bash", Some("/bin/bash")));
    }

    #[test]
    fn rejects_negative_timeout() {
        let err = run_bash(&json!({ "command": "echo x", "timeout": -1 }), &ctx())
            .unwrap_err()
            .to_string();
        assert!(err.contains("Invalid timeout"));
    }

    fn base_dir() -> String {
        let base = std::env::temp_dir().join("ellmgate-bash-tool-session-base");
        std::fs::create_dir_all(&base).unwrap();
        dunce::canonicalize(base)
            .unwrap()
            .to_string_lossy()
            .into_owned()
    }

    fn target_dir() -> String {
        let target = std::path::Path::new(&base_dir()).join("cd-target");
        std::fs::create_dir_all(&target).unwrap();
        dunce::canonicalize(target)
            .unwrap()
            .to_string_lossy()
            .into_owned()
    }

    fn run_bash(args: &Value, ctx: &ToolContext) -> anyhow::Result<ToolResult> {
        execute_with_shell(args, ctx, &bash_shell())
    }

    #[test]
    fn a_cd_outside_the_project_is_not_adopted_so_the_sandbox_root_cannot_ratchet() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-outside-project";
        crate::session_cwd::reset(session_id);
        let outside = dunce::canonicalize(std::env::temp_dir())
            .unwrap()
            .to_string_lossy()
            .into_owned();
        let cd_result = run_bash(
            &json!({ "command": format!("cd {}", quoted(&outside)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_eq!(cd_result.metadata_json().get("exitCode"), Some(&json!(0)));
        assert_metadata_cwd(
            &cd_result,
            &base_dir(),
            "a cd outside the project is reported as not taken",
        );
        assert_eq!(
            crate::session_cwd::get(session_id, "unchanged"),
            "unchanged"
        );
        let home_cd = run_bash(&json!({ "command": "cd ~" }), &ctx_for(session_id)).unwrap();
        assert_metadata_cwd(
            &home_cd,
            &base_dir(),
            "cd ~ must not move the session to the home directory",
        );
        assert_eq!(
            crate::session_cwd::get(session_id, "unchanged"),
            "unchanged"
        );
        crate::session_cwd::reset(session_id);
    }

    fn assert_metadata_cwd(result: &ToolResult, expected: &str, context: &str) {
        let metadata = result.metadata_json();
        let reported = metadata
            .get("cwd")
            .and_then(Value::as_str)
            .unwrap_or_else(|| panic!("{context}: metadata has no cwd: {metadata}"));
        assert_native_same_dir(reported, expected, context);
    }

    #[test]
    fn stopping_the_turn_kills_a_running_command_promptly() {
        let _guard = SandboxFree::new();
        let session_id = "bash-stop-kills-command";
        crate::session_cwd::reset(session_id);
        let token = crate::abort::register(session_id);
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            token.cancel();
        });
        let started = std::time::Instant::now();
        let result = run_bash(
            &json!({ "command": "sleep 30", "timeout": 60000 }),
            &ctx_for(session_id),
        );
        stopper.join().unwrap();
        crate::abort::clear(session_id);
        crate::session_cwd::reset(session_id);
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "took {:?}",
            started.elapsed()
        );
        let stopped = result.expect_err("a stopped command is reported as stopped");
        assert_eq!(
            crate::tool_execution_audit::outcome_of::<()>(&Err(stopped)),
            Some(crate::tool_execution_audit::ExecutionOutcome::Cancelled)
        );
    }

    #[test]
    fn a_follow_up_message_lets_a_running_command_finish() {
        let _guard = SandboxFree::new();
        let session_id = "bash-steer-keeps-command";
        crate::session_cwd::reset(session_id);
        let _token = crate::abort::register(session_id);
        let steerer = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            crate::abort::steer(session_id);
        });
        let result = run_bash(
            &json!({ "command": "sleep 1 && echo finished", "timeout": 60000 }),
            &ctx_for(session_id),
        );
        steerer.join().unwrap();
        crate::abort::clear(session_id);
        crate::session_cwd::reset(session_id);
        let result = result.expect("a steer never stops the command");
        assert!(result.output.contains("finished"), "{}", result.output);
    }

    #[test]
    fn a_command_runs_to_completion_when_the_turn_is_not_stopped() {
        let _guard = SandboxFree::new();
        let session_id = "bash-not-stopped";
        let _token = crate::abort::register(session_id);
        let result = run_bash(&json!({ "command": "echo done" }), &ctx_for(session_id)).unwrap();
        crate::abort::clear(session_id);
        crate::session_cwd::reset(session_id);
        assert_eq!(result.output.trim(), "done");
    }

    fn ctx_for(session_id: &str) -> ToolContext {
        let base = base_dir();
        ToolContext {
            session_id: session_id.to_string(),
            message_id: String::new(),
            worktree: base.clone(),
            cwd: base.clone(),
            directory: base,
        }
    }

    #[test]
    fn a_standalone_cd_persists_the_session_cwd_for_the_next_invocation() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-persists";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();

        let cd_result = run_bash(
            &json!({ "command": format!("cd {}", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_eq!(cd_result.metadata_json().get("exitCode"), Some(&json!(0)));
        assert_metadata_cwd(
            &cd_result,
            &target_str,
            "the cd call reports where it moved to",
        );

        let pwd_result = run_bash(
            &json!({ "command": PRINT_WORKING_DIRECTORY }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_same_dir(
            &pwd_result.output,
            &target_str,
            "the next invocation starts in the directory the previous cd moved to",
        );
        #[cfg(unix)]
        assert_eq!(pwd_result.output.trim(), target_str);
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn a_compound_cd_command_updates_the_session_cwd() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-compound-updates";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();

        let result = run_bash(
            &json!({ "command": format!("cd {} && echo done", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_eq!(result.metadata_json().get("exitCode"), Some(&json!(0)));

        let pwd_result = run_bash(
            &json!({ "command": PRINT_WORKING_DIRECTORY }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_same_dir(
            &pwd_result.output,
            &target_str,
            "a cd inside a compound command genuinely moves the shell -- the tracked cwd must follow it, \
             not just a standalone `cd`",
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn a_cd_followed_by_a_failing_command_still_updates_the_session_cwd() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-then-failure-still-updates";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();

        let result = run_bash(
            &json!({ "command": format!("cd {} && false", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_eq!(result.metadata_json().get("exitCode"), Some(&json!(1)));

        let pwd_result = run_bash(
            &json!({ "command": PRINT_WORKING_DIRECTORY }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_same_dir(
            &pwd_result.output,
            &target_str,
            "the shell really did end up in the new directory even though the overall command failed",
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn cd_via_an_alias_updates_the_session_cwd() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-alias-updates";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();

        let result = run_bash(
            &json!({ "command": format!("goto() {{ cd \"$1\"; }}; goto {}", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_eq!(result.metadata_json().get("exitCode"), Some(&json!(0)));

        let pwd_result = run_bash(
            &json!({ "command": PRINT_WORKING_DIRECTORY }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_same_dir(
            &pwd_result.output,
            &target_str,
            "a shell function that cds is invisible to text-based cd detection but not to a real $PWD read",
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn a_failed_cd_does_not_update_the_session_cwd() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-failure-no-op";
        crate::session_cwd::reset(session_id);

        let cd_result = run_bash(
            &json!({ "command": "cd /this-directory-does-not-exist-anywhere" }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_ne!(cd_result.metadata_json().get("exitCode"), Some(&json!(0)));
        assert_metadata_cwd(
            &cd_result,
            &base_dir(),
            "a failed cd reports the unchanged directory",
        );

        let pwd_result = run_bash(
            &json!({ "command": PRINT_WORKING_DIRECTORY }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_same_dir(
            &pwd_result.output,
            &base_dir(),
            "a failed cd must leave the session where it was",
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn metadata_reports_the_directory_a_plain_command_actually_ran_in() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cwd-metadata-plain";
        crate::session_cwd::reset(session_id);
        let result = run_bash(&json!({ "command": "pwd" }), &ctx_for(session_id)).unwrap();
        assert_metadata_cwd(
            &result,
            &base_dir(),
            "a plain command reports its own directory",
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn metadata_reports_the_post_cd_directory_immediately_not_the_pre_cd_one() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cwd-metadata-post-cd";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();

        let cd_result = run_bash(
            &json!({ "command": format!("cd {}", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_metadata_cwd(
            &cd_result,
            &target_str,
            "the cd call itself should already report the NEW directory, so the UI does not \
             have to wait for a following command before it reflects the move",
        );
        #[cfg(unix)]
        assert_eq!(
            cd_result.metadata_json().get("cwd"),
            Some(&json!(target_str))
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn a_workdir_override_still_wins_over_the_session_cwd() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-workdir-override";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();
        let cd_result = run_bash(
            &json!({ "command": format!("cd {}", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_eq!(cd_result.metadata_json().get("exitCode"), Some(&json!(0)));

        let pwd_result = run_bash(
            &json!({ "command": PRINT_WORKING_DIRECTORY, "workdir": base_dir() }),
            &ctx_for(session_id),
        )
        .unwrap();
        assert_same_dir(
            &pwd_result.output,
            &base_dir(),
            "an explicit workdir must beat the tracked session cwd",
        );
        crate::session_cwd::reset(session_id);
    }

    #[test]
    fn the_tracked_cwd_after_a_cd_is_a_native_path_usable_without_a_shell() {
        let _guard = SandboxFree::new();
        let session_id = "bash-cd-native-session-cwd";
        crate::session_cwd::reset(session_id);
        let target_str = target_dir();

        run_bash(
            &json!({ "command": format!("cd {}", quoted(&target_str)) }),
            &ctx_for(session_id),
        )
        .unwrap();

        assert_native_same_dir(
            &crate::session_cwd::get(session_id, "unset"),
            &target_str,
            "native file operations read the tracked cwd directly, so it must be a native path",
        );
        crate::session_cwd::reset(session_id);
    }
}
