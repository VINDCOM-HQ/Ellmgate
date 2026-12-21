use std::ffi::OsString;

use tauri::{AppHandle, Manager};
use tauri_plugin_shell::{
    ShellExt,
    process::{Command, CommandChild},
};

use crate::{EnterpriseMode, engine_output, engine_output::EngineOutput, sandbox_commands};

#[derive(serde::Deserialize)]
struct ListenSection {
    hostname: Option<String>,
    port: Option<u32>,
}

#[derive(serde::Deserialize)]
struct EngineSettings {
    server: Option<ListenSection>,
}

pub(crate) struct ListenAddress {
    pub hostname: Option<String>,
    pub port: u32,
}

fn listen_address_from(settings_json: &str) -> Option<ListenAddress> {
    let section = serde_json::from_str::<EngineSettings>(settings_json)
        .ok()?
        .server?;
    Some(ListenAddress {
        hostname: section.hostname,
        port: section.port?,
    })
}

pub(crate) async fn configured_listen_address(app: &AppHandle) -> Option<ListenAddress> {
    let command = match prepared_engine(app, &["debug", "config"]) {
        Ok(command) => command,
        Err(reason) => {
            tracing::warn!("[engine] could not prepare the settings query: {reason}");
            return None;
        }
    };
    let finished = match command.output().await {
        Ok(finished) => finished,
        Err(failure) => {
            tracing::warn!("[engine] could not query the engine settings: {failure}");
            return None;
        }
    };
    listen_address_from(&String::from_utf8_lossy(&finished.stdout))
}

#[cfg(not(debug_assertions))]
fn engine_base_command(app: &AppHandle, args: &[&str]) -> Result<Command, String> {
    let executable = crate::engine_launch::verified_release_engine()?;
    let environment = crate::engine_launch::release_engine_launch_env()?;
    Ok(app
        .shell()
        .command(executable)
        .env_clear()
        .envs(environment)
        .args(args))
}

#[cfg(all(debug_assertions, windows))]
fn engine_base_command(app: &AppHandle, args: &[&str]) -> Result<Command, String> {
    app.shell()
        .sidecar("ellmgate-engine")
        .map(|command| command.args(args))
        .map_err(|_| String::from("the ellmgate-engine sidecar is not bundled"))
}

#[cfg(any(all(debug_assertions, not(windows)), test))]
pub(crate) fn login_shell_script(shell: &str, engine: &std::path::Path, args: &[&str]) -> String {
    let call_operator = if shell.ends_with("/nu") { "^" } else { "" };
    let quoted = format!("{call_operator}\"{}\"", engine.display());
    std::iter::once(quoted.as_str())
        .chain(args.iter().copied())
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(all(debug_assertions, not(windows)))]
fn engine_base_command(app: &AppHandle, args: &[&str]) -> Result<Command, String> {
    let desktop = tauri::process::current_binary(&app.env())
        .map_err(|_| String::from("the desktop executable could not be located"))?;
    let engine = desktop
        .parent()
        .ok_or_else(|| String::from("the desktop executable has no parent folder"))?
        .join("ellmgate-engine");
    let shell = std::env::var("SHELL").unwrap_or_else(|_| String::from("/bin/sh"));
    let script = login_shell_script(&shell, &engine, args);
    Ok(app.shell().command(&shell).args(["-il", "-c", &script]))
}

pub(crate) fn development_engine_variables(
    release: bool,
    sandbox: impl FnOnce() -> Option<String>,
    webview_origin: impl FnOnce() -> Option<String>,
) -> Vec<(&'static str, OsString)> {
    if release {
        return Vec::new();
    }
    [
        ("ELLMGATE_SANDBOX", sandbox().map(OsString::from)),
        (
            "ELLMGATE_ALLOWED_ORIGINS",
            webview_origin().map(OsString::from),
        ),
    ]
    .into_iter()
    .filter_map(|(name, value)| value.map(|value| (name, value)))
    .collect()
}

fn development_webview_origin(app: &AppHandle) -> Option<String> {
    let origin = app
        .config()
        .build
        .dev_url
        .as_ref()?
        .origin()
        .ascii_serialization();
    (origin.starts_with("http://") || origin.starts_with("https://")).then_some(origin)
}

fn prepared_engine(app: &AppHandle, args: &[&str]) -> Result<Command, String> {
    let enterprise = app.try_state::<EnterpriseMode>().is_some_and(|mode| mode.0);
    let development = development_engine_variables(
        crate::engine_launch::release_build(),
        sandbox_commands::read_local_preference_mode,
        || development_webview_origin(app),
    );
    let command = engine_base_command(app, args)?;
    let command = if enterprise {
        command.env("ELLMGATE_ENTERPRISE", "true")
    } else {
        command
    };
    Ok(command.envs(development))
}

fn output_buffer(app: &AppHandle) -> EngineOutput {
    app.try_state::<EngineOutput>()
        .map(|output| output.inner().clone())
        .unwrap_or_default()
}

#[cfg(windows)]
fn tie_to_app_lifetime(app: &AppHandle, child: &CommandChild) {
    let Some(reaper) = app.try_state::<crate::process_reaper::ProcessReaper>() else {
        return;
    };
    if let Err(reason) = reaper.adopt(child.pid()) {
        tracing::warn!(
            "[engine] process {} is not tied to the app lifetime: {reason}",
            child.pid()
        );
    }
}

#[cfg(not(unix))]
pub(crate) fn spawn_on_port(
    app: &AppHandle,
    port: u32,
    password: &str,
) -> Result<(CommandChild, tokio::sync::oneshot::Receiver<String>), String> {
    use ellmgate_engine_api::launch::{
        LOOPBACK_HOST, SERVER_PASSWORD_ENV, SERVER_USERNAME, SERVER_USERNAME_ENV,
    };
    let port = port.to_string();
    let (events, child) = prepared_engine(
        app,
        &["serve", "--hostname", LOOPBACK_HOST, "--port", &port],
    )?
    .env(SERVER_USERNAME_ENV, SERVER_USERNAME)
    .env(SERVER_PASSWORD_ENV, password)
    .spawn()
    .map_err(|_| String::from("Failed to spawn the Ellmgate engine"))?;

    #[cfg(windows)]
    tie_to_app_lifetime(app, &child);

    let (announce, announced) = tokio::sync::oneshot::channel();
    engine_output::follow_engine_output(events, output_buffer(app), Some(announce));
    Ok((child, announced))
}

#[cfg(unix)]
pub(crate) fn spawn_on_socket(
    app: &AppHandle,
) -> Result<(CommandChild, std::path::PathBuf), String> {
    use ellmgate_local_storage::user_runtime::{create_private_runtime_dir, user_runtime_base};

    let folder = create_private_runtime_dir(&user_runtime_base(), "ellmgate-desktop-")
        .map_err(|failure| format!("Could not create the engine socket folder: {failure:#}"))?;
    let socket = folder.join("engine.sock");
    let socket_argument = socket.display().to_string();
    let (events, child) = prepared_engine(app, &["serve", "--socket", &socket_argument])?
        .spawn()
        .map_err(|_| String::from("Failed to spawn the Ellmgate engine"))?;
    engine_output::follow_engine_output(events, output_buffer(app), None);
    Ok((child, socket))
}

#[cfg(test)]
#[path = "engine_process_tests.rs"]
mod tests;
