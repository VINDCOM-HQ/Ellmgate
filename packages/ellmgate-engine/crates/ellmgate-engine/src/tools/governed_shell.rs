use std::process::{Child, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use super::shell_invocation::{self, ShellOptions, ShellProfile};
use super::web_gateway::{EgressEvent, EgressOutcome};
use crate::shell_cwd_probe::CwdProbe;

pub struct ShellRun<'a> {
    pub shell: &'a str,
    pub command: &'a str,
    pub profile: ShellProfile,
    pub positional: &'a [String],
    pub extra_env: &'a [(String, String)],
    pub base_env: Option<&'a [(String, String)]>,
    pub workspace: &'a str,
    pub cwd: &'a str,
    pub web_policy_directory: Option<&'a str>,
    pub timeout: Option<Duration>,
    pub cancel: Option<&'a tokio_util::sync::CancellationToken>,
    pub stop_session: Option<&'a str>,
    pub background_owner: Option<BackgroundOwner<'a>>,
}

#[derive(Clone, Copy)]
pub struct BackgroundOwner<'a> {
    pub session_id: &'a str,
    pub description: &'a str,
}

#[derive(Debug)]
pub enum RunError {
    Refused(String),
    PolicyDenied(String),
    SandboxBlocked(String),
    Spawn(String),
    Elevated(String),
}

impl std::fmt::Display for RunError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Refused(message)
            | RunError::PolicyDenied(message)
            | RunError::SandboxBlocked(message)
            | RunError::Elevated(message) => formatter.write_str(message),
            RunError::Spawn(message) => write!(formatter, "Error executing command: {message}"),
        }
    }
}

impl std::error::Error for RunError {}

fn refused(error: anyhow::Error) -> RunError {
    RunError::Refused(error.to_string())
}

fn gate_refused(error: anyhow::Error) -> RunError {
    let policy = error
        .downcast_ref::<crate::tool_refusal::ToolRefusal>()
        .is_some_and(|refusal| {
            refusal.failure == ellmgate_engine_api::block::ToolFailure::PolicyDenied
        });
    if policy {
        RunError::PolicyDenied(error.to_string())
    } else {
        refused(error)
    }
}

impl RunError {
    pub fn into_tool_error(self) -> anyhow::Error {
        match self {
            RunError::PolicyDenied(message) => crate::tool_refusal::policy_denied(message),
            RunError::Elevated(_) => crate::tool_refusal::elevated_refused(),
            other => anyhow::Error::new(other),
        }
    }
}

#[derive(Debug, Default)]
pub struct ShellOutcome {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
    pub probed_cwd: Option<String>,
    pub egress_note: String,
    pub background_note: String,
}

pub fn network_egress_note(events: &[EgressEvent]) -> String {
    let denials: Vec<String> = events
        .iter()
        .filter(|event| event.outcome == EgressOutcome::Blocked)
        .map(|event| super::web_policy::policy_denial_with(&event.host, event.detail.as_ref()))
        .collect();
    if denials.is_empty() {
        return String::new();
    }
    format!(
        "\n\n<bash_metadata>\n{}\n</bash_metadata>",
        denials.join("\n")
    )
}

fn same_host(left: &str, right: &str) -> bool {
    left.trim()
        .trim_end_matches('.')
        .eq_ignore_ascii_case(right.trim().trim_end_matches('.'))
}

pub fn not_yet_reported(events: Vec<EgressEvent>, already: &[EgressEvent]) -> Vec<EgressEvent> {
    events
        .into_iter()
        .filter(|event| {
            !already
                .iter()
                .any(|seen| seen.outcome == event.outcome && same_host(&seen.host, &event.host))
        })
        .collect()
}

fn report_network_egress(events: Vec<EgressEvent>, already: &[EgressEvent]) -> String {
    let note = network_egress_note(&events);
    let fresh = not_yet_reported(events, already);
    if !fresh.is_empty() {
        super::web_gateway::report_shell_egress(fresh);
    }
    note
}

fn gate(
    request: &ShellRun,
    policy: Option<&serde_json::Value>,
) -> anyhow::Result<Vec<EgressEvent>> {
    let reported = std::cell::RefCell::new(Vec::new());
    let detected = crate::shell_parser::detect_shell(request.shell);
    super::web_egress::gate_shell_egress_with(
        request.command,
        &crate::shell_parser::normalise_command(request.command, detected),
        policy,
        &|events: Vec<EgressEvent>| {
            reported.borrow_mut().extend(events.iter().cloned());
            super::web_gateway::report_shell_egress(events);
        },
    )?;
    Ok(reported.into_inner())
}

fn is_safe_base_env_key(key: &str) -> bool {
    !shell_invocation::is_launch_hazard(key) && !crate::sandbox::is_dangerous_env_key(key)
}

fn apply_env(
    command: &mut std::process::Command,
    request: &ShellRun,
    launch_env: &[(String, String)],
) {
    if let Some(base) = request.base_env {
        command.env_clear();
        command.envs(
            base.iter()
                .filter(|(key, _)| is_safe_base_env_key(key))
                .map(|(key, value)| (key, value)),
        );
    }
    command.envs(managed_network_env(launch_env));
    command.envs(launch_env.iter().map(|(key, value)| (key, value)));
    command.envs(request.extra_env.iter().map(|(key, value)| (key, value)));
    let read_only = request
        .stop_session
        .is_some_and(crate::delegation::is_read_only);
    command.envs(crate::capability::gate::read_only_environment(read_only));
}

fn netproxy_in_front(launch_env: &[(String, String)]) -> bool {
    launch_env.iter().any(|(key, _)| key == "HTTP_PROXY")
}

fn managed_network_env(launch_env: &[(String, String)]) -> Vec<(String, String)> {
    crate::network_proxy::tool_env(netproxy_in_front(launch_env))
}

const OUTPUT_GRACE_AFTER_KILL: Duration = Duration::from_secs(1);

enum Ending {
    Exited(Option<i32>),
    TimedOut,
    Cancelled,
}

fn wait(
    child: &mut Child,
    request: &ShellRun,
    containment: &super::process_tree::Containment,
) -> Ending {
    let deadline = request.timeout.map(|timeout| Instant::now() + timeout);
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ending::Exited(status.code()),
            Ok(None) => {
                let expired = deadline.is_some_and(|deadline| Instant::now() >= deadline);
                let cancelled = request.cancel.is_some_and(|token| token.is_cancelled())
                    || request.stop_session.is_some_and(crate::abort::turn_stopped);
                if expired || cancelled {
                    super::process_tree::end_contained(child, containment);
                    return if cancelled {
                        Ending::Cancelled
                    } else {
                        Ending::TimedOut
                    };
                }
                thread::sleep(Duration::from_millis(25));
            }
            Err(_) => return Ending::Exited(None),
        }
    }
}

pub fn run(request: &ShellRun) -> Result<ShellOutcome, RunError> {
    let launch = authorised(request)?;
    let call = crate::resources::heavy_shell::HeavyCall {
        command: request.command,
        shell: request.shell,
        cwd: request.cwd,
        session_id: request.stop_session,
        cancel: request.cancel,
    };
    let Ok(_heavy_place) = crate::resources::heavy_shell::place_for(&call) else {
        return Ok(ShellOutcome {
            cancelled: true,
            ..ShellOutcome::default()
        });
    };
    run_authorised(request, launch)
}

struct Launch {
    command: std::process::Command,
    prepared: Option<crate::sandbox::Prepared>,
    probe: CwdProbe,
    gate_reported: Vec<EgressEvent>,
}

fn authorised(request: &ShellRun) -> Result<Launch, RunError> {
    if crate::elevated_execution::refuses_now() {
        return Err(RunError::Elevated(
            crate::tool_refusal::elevated_person_text(),
        ));
    }
    shell_invocation::validate_command(request.shell, request.command).map_err(refused)?;
    let policy = request
        .web_policy_directory
        .and_then(super::web_policy::web_policy_value);
    let gate_reported = gate(request, policy.as_ref()).map_err(gate_refused)?;
    let probe = CwdProbe::new().map_err(refused)?;
    let (command, prepared) = wrapped(request, &probe, policy.as_ref())?;
    Ok(Launch {
        command,
        prepared,
        probe,
        gate_reported,
    })
}

fn wrapped(
    request: &ShellRun,
    probe: &CwdProbe,
    policy: Option<&serde_json::Value>,
) -> Result<(std::process::Command, Option<crate::sandbox::Prepared>), RunError> {
    let options = ShellOptions {
        probe: Some(probe),
        positional: request.positional,
    };
    let raw = shell_invocation::build(request.shell, request.command, request.profile, options)
        .map_err(refused)?;
    let sandbox_command =
        shell_invocation::sandbox_command(request.shell, request.command, options)
            .map_err(refused)?;
    let paths = crate::sandbox::SandboxPaths {
        workspace: std::path::Path::new(request.workspace),
        cwd: std::path::Path::new(request.cwd),
    };
    match crate::sandbox::wrap_with_web_policy(request.shell, &sandbox_command, &raw, paths, policy)
    {
        crate::sandbox::WrapDecision::Blocked(reason) => Err(RunError::SandboxBlocked(reason)),
        crate::sandbox::WrapDecision::Wrapped(prepared) => {
            let mut command = prepared.std_command();
            let mut launch_env = prepared.env.clone();
            if prepared.sandboxed {
                launch_env.extend(shell_invocation::positional_env(request.positional));
            }
            apply_env(&mut command, request, &launch_env);
            Ok((command, Some(prepared)))
        }
        crate::sandbox::WrapDecision::Raw => {
            let mut command = raw.std_command();
            apply_env(&mut command, request, &raw.env);
            Ok((command, None))
        }
    }
}

struct Finished {
    ending: Ending,
    stdout: String,
    stderr: String,
    background_note: String,
}

fn spawn_and_wait(
    request: &ShellRun,
    mut command: std::process::Command,
) -> Result<Finished, RunError> {
    super::process_tree::own_group(&mut command);
    if crate::elevated_execution::escalation_denied() {
        super::process_tree::no_new_privileges(&mut command);
    }
    let mut child = command
        .current_dir(request.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| RunError::Spawn(error.to_string()))?;
    let containment = super::process_tree::contain(&child);
    let out_capture = super::process_tree::capture(child.stdout.take());
    let err_capture = super::process_tree::capture(child.stderr.take());
    let ending = wait(&mut child, request, &containment);
    let survivors = match ending {
        Ending::Exited(_) => super::process_tree::left_running(containment),
        Ending::TimedOut | Ending::Cancelled => None,
    };
    let grace = match (&ending, &survivors) {
        (Ending::Exited(_), None) => None,
        _ => Some(OUTPUT_GRACE_AFTER_KILL),
    };
    let stdout = String::from_utf8_lossy(&out_capture.collect(grace)).into_owned();
    let stderr = String::from_utf8_lossy(&err_capture.collect(grace)).into_owned();
    let background_note = survivors
        .map(|survivors| record_background(request.background_owner, survivors))
        .unwrap_or_default();
    Ok(Finished {
        ending,
        stdout,
        stderr,
        background_note,
    })
}

fn run_authorised(request: &ShellRun, launch: Launch) -> Result<ShellOutcome, RunError> {
    let Launch {
        command,
        mut prepared,
        probe,
        gate_reported,
    } = launch;
    let Finished {
        ending,
        mut stdout,
        stderr,
        background_note,
    } = spawn_and_wait(request, command)?;
    let exit_code = match &ending {
        Ending::Exited(code) => *code,
        _ => None,
    };
    if prepared.as_ref().is_some_and(|prepared| prepared.sandboxed) {
        crate::sandbox::note_sandboxed_exit(&stderr, exit_code);
    }
    let probed_cwd = match ending {
        Ending::Exited(Some(_)) => probe.extract(&mut stdout),
        _ => None,
    };
    let egress_note = prepared
        .as_mut()
        .map(|prepared| report_network_egress(prepared.web_egress_events(), &gate_reported))
        .unwrap_or_default();
    Ok(ShellOutcome {
        stdout,
        stderr,
        exit_code,
        timed_out: matches!(ending, Ending::TimedOut),
        cancelled: matches!(ending, Ending::Cancelled),
        probed_cwd,
        egress_note,
        background_note,
    })
}

fn record_background(
    owner: Option<BackgroundOwner<'_>>,
    survivors: super::process_tree::Survivors,
) -> String {
    let Some(owner) = owner else {
        return crate::background_processes::stop_unowned(&survivors).note();
    };
    crate::background_processes::record(owner.session_id, owner.description, survivors).note()
}

pub fn audit_shell_execution(
    directory: &str,
    source: &str,
    command: &str,
    outcome: &Result<ShellOutcome, RunError>,
) {
    let (result, exit_code) = match outcome {
        Ok(ran) if ran.cancelled => ("cancelled", ran.exit_code),
        Ok(ran) if ran.timed_out => ("timed_out", ran.exit_code),
        Ok(ran) => ("ran", ran.exit_code),
        Err(RunError::SandboxBlocked(_)) => ("blocked", None),
        Err(RunError::Refused(_) | RunError::PolicyDenied(_) | RunError::Elevated(_)) => {
            ("refused", None)
        }
        Err(RunError::Spawn(_)) => ("failed", None),
    };
    crate::event_hub::publish(
        directory,
        crate::event_kind::EventKind::EnterpriseShellExecuted,
        serde_json::json!({
            "source": source,
            "command": ellmgate_platform_log::redaction::redact_text(command),
            "outcome": result,
            "exitCode": exit_code,
        }),
    );
}

pub fn project_root(worktree: &str, directory: &str) -> String {
    let usable = |root: &str| !root.is_empty() && std::path::Path::new(root).parent().is_some();
    if usable(worktree) {
        worktree.to_string()
    } else {
        directory.to_string()
    }
}

#[cfg(test)]
#[path = "governed_shell_tests.rs"]
mod tests;
