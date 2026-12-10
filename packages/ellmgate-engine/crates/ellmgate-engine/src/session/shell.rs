use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::HeaderMap;
use axum::response::{IntoResponse, Json, Response};
use serde_json::{Value, json};

use super::handlers::parse_body;
use super::{cleanup_revert, last_model, set_idle, set_status, update_message, update_part};
use crate::AppState;
use crate::config;
use crate::id_mint::{EidKind, mint_string};

fn session_shell_program() -> String {
    std::env::var("SHELL")
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| {
            if cfg!(target_os = "windows") {
                String::from("cmd.exe")
            } else {
                String::from("/bin/bash")
            }
        })
}

pub async fn session_shell(
    State(state): State<AppState>,
    Path(session_id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    let directory = config::request_directory(&headers);
    crate::project::warm_project_id(&directory).await;
    let lease = match crate::store::turn_lease::begin(
        &state.storage,
        &super::workspace(&directory),
        &session_id,
    ) {
        Ok(lease) => lease,
        Err(error) => return error.into_response(),
    };
    let worktree = crate::project::worktree_off_runtime(&directory).await;
    let cwd = crate::prompt::resolve_session_cwd(&directory, &worktree, &session_id);
    let input = parse_body(&body);
    let agent = crate::agent_controls::requested_or_default_off_runtime(
        &directory,
        input.get("agent").and_then(Value::as_str),
        crate::agent_controls::request_client(&headers),
    )
    .await;
    let command = input
        .get("command")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let token = crate::abort::register(&session_id);
    cleanup_revert(&state, &directory, &session_id);

    let (provider_id, model_id) = match input.get("model").filter(|value| !value.is_null()) {
        Some(model) => (
            model
                .get("providerId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            model
                .get("modelId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        ),
        None => last_model(&state, &directory, &session_id),
    };

    let user_id = mint_string(EidKind::Message);
    let user_message = json!({
        "id": user_id,
        "sessionId": session_id,
        "time": { "created": crate::clock::now_ms() },
        "role": "user",
        "agent": agent,
        "model": { "providerId": provider_id, "modelId": model_id },
    });
    update_message(&state, &directory, &user_message);
    let user_part = json!({
        "type": "text",
        "id": mint_string(EidKind::Block),
        "messageId": user_id,
        "sessionId": session_id,
        "text": "The following tool was executed by the user",
        "synthetic": true,
    });
    update_part(&state, &directory, &user_part, None);

    let assistant_id = mint_string(EidKind::Message);
    let started = crate::clock::now_ms();
    let assistant = json!({
        "id": assistant_id,
        "sessionId": session_id,
        "parentId": user_id,
        "mode": agent,
        "agent": agent,
        "cost": 0,
        "path": { "cwd": cwd, "root": worktree },
        "time": { "created": started },
        "role": "assistant",
        "tokens": { "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } },
        "modelId": model_id,
        "providerId": provider_id,
    });
    update_message(&state, &directory, &assistant);

    let part_id = mint_string(EidKind::Block);
    let call_id = mint_string(EidKind::ToolCall);
    let running_part = json!({
        "type": "tool",
        "id": part_id,
        "messageId": assistant_id,
        "sessionId": session_id,
        "tool": "bash",
        "callId": call_id,
        "state": {
            "status": "running",
            "time": { "start": started },
            "input": { "command": command },
        },
    });
    update_part(&state, &directory, &running_part, None);

    let accepted = json!({ "id": user_id });

    tokio::spawn(run_session_shell_command(RunSessionShellArgs {
        state,
        directory,
        worktree: worktree.clone(),
        shell: session_shell_program(),
        session_id,
        cwd,
        command,
        token,
        assistant,
        part_id,
        call_id,
        started,
        lease: Some(lease),
    }));

    Json(accepted).into_response()
}

struct RunSessionShellArgs {
    state: AppState,
    directory: String,
    worktree: String,
    shell: String,
    session_id: String,
    cwd: String,
    command: String,
    token: tokio_util::sync::CancellationToken,
    assistant: Value,
    part_id: String,
    call_id: String,
    started: u64,
    lease: Option<crate::store::turn_lease::TurnGuard>,
}

struct Passthrough<'a> {
    shell: &'a str,
    command: &'a str,
    worktree: &'a str,
    directory: &'a str,
    cwd: &'a str,
    session_id: &'a str,
    token: &'a tokio_util::sync::CancellationToken,
}

async fn run_passthrough(
    run: Passthrough<'_>,
) -> Result<crate::tools::governed_shell::ShellOutcome, crate::tools::governed_shell::RunError> {
    let Passthrough {
        shell,
        command,
        worktree,
        directory,
        cwd,
        session_id,
        token,
    } = run;
    let shell = crate::tools::trusted_program::shell_program(shell)
        .map_err(|error| crate::tools::governed_shell::RunError::Refused(error.to_string()))?;
    let command = command.to_string();
    let workspace = crate::tools::governed_shell::project_root(worktree, directory);
    let cwd = cwd.to_string();
    let policy_directory = directory.to_string();
    let session_id = session_id.to_string();
    let token = token.clone();
    crate::blocking::spawn_blocking(move || {
        let term = [(String::from("TERM"), String::from("dumb"))];
        crate::tools::governed_shell::run(&crate::tools::governed_shell::ShellRun {
            shell: &shell,
            command: &command,
            profile: crate::tools::shell_invocation::ShellProfile::WithUserRc,
            positional: &[],
            extra_env: &term,
            base_env: None,
            workspace: &workspace,
            cwd: &cwd,
            web_policy_directory: Some(&policy_directory),
            timeout: None,
            cancel: Some(&token),
            stop_session: None,
            background_owner: Some(crate::tools::governed_shell::BackgroundOwner {
                session_id: &session_id,
                description: &command,
            }),
        })
    })
    .await
    .map_err(|error| crate::tools::governed_shell::RunError::Spawn(error.to_string()))?
}

async fn run_session_shell_command(args: RunSessionShellArgs) -> String {
    let RunSessionShellArgs {
        state,
        directory,
        worktree,
        shell,
        session_id,
        cwd,
        command,
        token,
        mut assistant,
        part_id,
        call_id,
        started,
        lease,
    } = args;

    set_status(&directory, &session_id, "busy");

    let roots = [worktree.clone(), directory.clone()];
    let outcome = run_passthrough(Passthrough {
        shell: &shell,
        command: &command,
        worktree: &worktree,
        directory: &directory,
        cwd: &cwd,
        session_id: &session_id,
        token: &token,
    })
    .await;

    let mut output = String::new();
    let mut blocked_reason: Option<String> = None;
    let mut exit_code: Option<i32> = None;
    let mut aborted = false;
    let mut probed_cwd: Option<String> = None;
    crate::tools::governed_shell::audit_shell_execution(
        &directory,
        "passthrough",
        &command,
        &outcome,
    );
    match outcome {
        Ok(ran) => {
            output.push_str(&ran.stdout);
            output.push_str(&ran.stderr);
            output.push_str(&ran.egress_note);
            output.push_str(&ran.background_note);
            exit_code = ran.exit_code;
            aborted = ran.cancelled;
            probed_cwd = ran.probed_cwd;
        }
        Err(crate::tools::governed_shell::RunError::SandboxBlocked(reason)) => {
            output.push_str(&format!("Command blocked by sandbox policy: {reason}"));
            blocked_reason = Some(reason);
        }
        Err(
            crate::tools::governed_shell::RunError::Refused(reason)
            | crate::tools::governed_shell::RunError::PolicyDenied(reason)
            | crate::tools::governed_shell::RunError::Elevated(reason),
        ) => {
            output.push_str(&reason);
            blocked_reason = Some(reason);
        }
        Err(error @ crate::tools::governed_shell::RunError::Spawn(_)) => {
            output.push_str(&error.to_string());
        }
    }
    let blocked = blocked_reason.is_some();
    if aborted {
        output.push_str("\n\n<metadata>\nUser aborted the command\n</metadata>");
    }

    let root_refs = [roots[0].as_str(), roots[1].as_str()];
    let reported_cwd = if aborted || blocked {
        cwd.clone()
    } else {
        probed_cwd
            .and_then(|value| {
                crate::session_cwd::adopt_within(&session_id, &cwd, &value, &root_refs).ok()
            })
            .or_else(|| {
                crate::tools::bash::update_session_cwd_after_cd(
                    &session_id,
                    &cwd,
                    &command,
                    &root_refs,
                    &shell,
                )
            })
            .unwrap_or_else(|| cwd.clone())
    };

    let completed = crate::clock::now_ms();
    if let Value::Object(map) = &mut assistant
        && let Some(time) = map.get_mut("time").and_then(Value::as_object_mut)
    {
        time.insert(String::from("completed"), json!(completed));
    }
    let assistant_id = assistant
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    update_message(&state, &directory, &assistant);

    let mut completed_part = json!({
        "type": "tool",
        "id": part_id,
        "messageId": assistant_id,
        "sessionId": session_id,
        "tool": "bash",
        "callId": call_id,
        "state": {
            "status": if blocked { "error" } else { "completed" },
            "time": { "start": started, "end": completed },
            "input": { "command": command },
            "title": "",
            "metadata": crate::tools::ToolMetadata::Shell(
                ellmgate_engine_api::tool_metadata::ShellMetadata {
                    output: output.clone(),
                    exit_code,
                    description: String::new(),
                    cwd: reported_cwd.clone(),
                },
            ),
            "output": output,
        },
    });
    if let Some(reason) = blocked_reason
        && let Some(part_state) = completed_part
            .get_mut("state")
            .and_then(Value::as_object_mut)
    {
        part_state.insert(String::from("error"), json!(reason));
    }
    update_part(&state, &directory, &completed_part, None);

    crate::abort::clear(&session_id);
    set_idle(&state, &directory, &session_id);
    drop(lease);
    output
}

#[cfg(test)]
#[path = "../session_shell_sandbox_tests.rs"]
mod session_shell_sandbox_tests;
