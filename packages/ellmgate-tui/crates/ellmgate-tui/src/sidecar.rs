use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use anyhow::{Context, Result};
use ellmgate_client::Client;
use tokio::process::{Child, Command};

const HEALTH_INTERVAL: Duration = Duration::from_millis(250);
const HEALTH_CALL_TIMEOUT: Duration = Duration::from_secs(3);
#[cfg(not(unix))]
use ellmgate_engine_api::launch::{
    SERVER_PASSWORD_ENV, SERVER_USERNAME, SERVER_USERNAME_ENV, TCP_SERVE_ARGUMENTS,
};
const LOG_FILE: &str = "ellmgate-tui-sidecar.log";

pub struct Sidecar {
    #[cfg(unix)]
    socket: std::path::PathBuf,
    #[cfg(unix)]
    socket_dir: std::path::PathBuf,
    #[cfg(not(unix))]
    url: String,
    #[cfg(not(unix))]
    password: String,
    child: Child,
}

impl Sidecar {
    pub fn client(&self, directory: Option<&str>) -> Client {
        #[cfg(unix)]
        let mut client = Client::new_unix(&self.socket);
        #[cfg(not(unix))]
        let mut client =
            Client::new(self.url.clone()).with_basic_auth(SERVER_USERNAME, self.password.clone());
        if let Some(dir) = directory {
            client = client.with_workspace(dir.to_string());
        }
        client
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
        #[cfg(unix)]
        {
            let _ = std::fs::remove_file(&self.socket);
            let _ = ellmgate_safe_remove::remove_dir_all_checked(&self.socket_dir);
        }
    }
}

#[cfg(any(not(unix), test))]
fn launch_password() -> Result<String> {
    let mut random = [0u8; ellmgate_engine_api::launch::SERVER_PASSWORD_BYTES];
    getrandom::getrandom(&mut random)
        .map_err(|error| anyhow::anyhow!("system CSPRNG unavailable: {error}"))?;
    Ok(ellmgate_engine_api::launch::launch_password(random))
}

#[cfg(unix)]
fn runtime_socket_dir() -> Result<std::path::PathBuf> {
    ellmgate_local_storage::user_runtime::create_private_runtime_dir(
        &ellmgate_local_storage::user_runtime::user_runtime_base(),
        "ellmgate-",
    )
}

#[cfg(any(not(unix), test))]
async fn forward_engine_stdout<R, W>(
    stdout: R,
    mut log: W,
    address: tokio::sync::oneshot::Sender<String>,
    allow_development_http: bool,
) where
    R: tokio::io::AsyncRead + Unpin,
    W: std::io::Write,
{
    use tokio::io::AsyncBufReadExt;

    let mut lines = tokio::io::BufReader::new(stdout).lines();
    let mut address = Some(address);
    while let Ok(Some(line)) = lines.next_line().await {
        let _ = writeln!(log, "{line}");
        if let Some(announced) =
            ellmgate_engine_api::launch::listening_url(&line, allow_development_http)
            && let Some(sender) = address.take()
        {
            let _ = sender.send(announced);
        }
    }
}

fn parse_command_env(raw: &str) -> Result<Vec<String>> {
    let trimmed = raw.trim();
    if !trimmed.starts_with('[') {
        return Ok(trimmed.split_whitespace().map(str::to_string).collect());
    }
    serde_json::from_str::<Vec<String>>(trimmed)
        .context("ELLMGATE_SERVE_COMMAND is not a valid JSON array of strings")
}

fn executable_names(program: &str) -> Vec<String> {
    if cfg!(windows) && Path::new(program).extension().is_none() {
        vec![format!("{program}.exe")]
    } else {
        vec![program.to_string()]
    }
}

fn resolve_executable(program: &str, path_var: Option<&std::ffi::OsStr>) -> Result<PathBuf> {
    if program.trim().is_empty() {
        anyhow::bail!("the engine command program is empty");
    }
    let candidate = Path::new(program);
    if candidate.is_absolute() {
        return Ok(candidate.to_path_buf());
    }
    if program.contains('/') || program.contains('\\') || program.contains(':') {
        anyhow::bail!("refusing relative engine command path `{program}`: use an absolute path");
    }
    let names = executable_names(program);
    let directories = path_var
        .map(std::env::split_paths)
        .into_iter()
        .flatten()
        .filter(|dir| dir.is_absolute());
    for dir in directories {
        for name in &names {
            let found = dir.join(name);
            if found.is_absolute() && found.is_file() {
                return Ok(found);
            }
        }
    }
    anyhow::bail!(
        "could not find {program} on PATH: install it or set ELLMGATE_SERVE_COMMAND to an absolute path"
    )
}

fn engine_command_from(
    raw: Option<&str>,
    bundled: Option<PathBuf>,
    path_var: Option<&std::ffi::OsStr>,
) -> Result<Vec<String>> {
    let parts = parse_command_env(raw.unwrap_or_default())?;
    let (program, args) = match parts.split_first() {
        Some((program, args)) => (resolve_executable(program, path_var)?, args.to_vec()),
        None => match bundled {
            Some(path) => (path, Vec::new()),
            None => (resolve_executable("ellmgate-engine", path_var)?, Vec::new()),
        },
    };
    Ok(std::iter::once(program.to_string_lossy().into_owned())
        .chain(args)
        .collect())
}

#[cfg(debug_assertions)]
fn development_serve_command() -> Option<String> {
    std::env::var("ELLMGATE_SERVE_COMMAND").ok()
}

#[cfg(not(debug_assertions))]
fn development_serve_command() -> Option<String> {
    None
}

fn released_engine_command(
    bundled: Option<PathBuf>,
    verify: impl Fn(&Path) -> Result<()>,
) -> Result<Vec<String>> {
    let Some(path) = bundled else {
        anyhow::bail!(
            "the Ellmgate engine is not installed beside the terminal client; install the Ellmgate package from your administrator"
        );
    };
    verify(&path).map_err(|error| {
        anyhow::anyhow!(
            "the Ellmgate engine installed for the terminal client is missing or not protected by an administrator, so it will not be started; reinstall the Ellmgate package from your administrator ({error:#})"
        )
    })?;
    Ok(vec![path.to_string_lossy().into_owned()])
}

pub(crate) fn engine_command() -> Result<Vec<String>> {
    if !cfg!(debug_assertions) {
        return released_engine_command(
            release_engine(),
            ellmgate_local_storage::release_executable::verify_release_executable,
        );
    }
    let raw = development_serve_command();
    let path_var = std::env::var_os("PATH");
    let bundled = bundled_engine();
    let nothing_built = raw.is_none() && bundled.is_none();
    let command = engine_command_from(raw.as_deref(), bundled, path_var.as_deref());
    if nothing_built {
        command.context(DEVELOPMENT_ENGINE_MISSING)
    } else {
        command
    }
}

pub(crate) const DEVELOPMENT_ENGINE_MISSING: &str = "no development engine was found beside this terminal client; build it first with `bun run --cwd packages/ellmgate-tui dev` (or `bun run --cwd packages/ellmgate-tui bundle-engine`), which builds the engine and network proxy and places them in target/debug";

const DEVELOPMENT_ENGINE_ENV_REMOVED: [&str; 3] = [
    "ELLMGATE_ENGINE_BACKEND",
    "ELLMGATE_CONFIG_SIGNING_KEY",
    "ELLMGATE_CONFIG_TRUST_ANCHOR",
];

fn apply_engine_env(command: &mut Command, release: bool) -> Result<()> {
    if release {
        let env = ellmgate_local_storage::sidecar_env::release_engine_env()
            .context("could not prepare the engine environment")?;
        command.env_clear().envs(env);
        return Ok(());
    }
    for name in DEVELOPMENT_ENGINE_ENV_REMOVED {
        command.env_remove(name);
    }
    Ok(())
}

fn child_working_dir(managed_dir: &Path, directory: Option<&str>) -> PathBuf {
    directory
        .map(Path::new)
        .filter(|dir| dir.is_absolute() && dir.is_dir())
        .map(Path::to_path_buf)
        .unwrap_or_else(|| managed_dir.to_path_buf())
}

fn current_executable() -> Option<PathBuf> {
    let exe = ellmgate_process_self::image_path().ok()?;
    #[cfg(unix)]
    let exe = std::fs::canonicalize(&exe).unwrap_or(exe);
    Some(exe)
}

fn release_engine() -> Option<PathBuf> {
    ellmgate_local_storage::release_engine::release_engine_location(&current_executable()?)
}

pub(crate) fn bundled_engine() -> Option<PathBuf> {
    let exe = current_executable()?;
    let dir = exe.parent()?;
    let name = if cfg!(windows) {
        "ellmgate-engine.exe"
    } else {
        "ellmgate-engine"
    };
    let candidate = dir.join(name);
    candidate.is_file().then_some(candidate)
}

fn log_file(path: &Path) -> Result<std::fs::File> {
    match std::fs::remove_file(path) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(error).with_context(|| {
                format!("could not replace the sidecar log at {}", path.display())
            });
        }
    }
    ellmgate_local_storage::scratch_file::create_new_private(path)
        .with_context(|| format!("could not open the sidecar log at {}", path.display()))
}

fn log_output(path: &Path) -> String {
    std::fs::read(path)
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .unwrap_or_default()
}

fn sidecar_log_dir() -> Result<PathBuf> {
    match crate::active_log_dir() {
        Some(dir) => Ok(dir),
        None => ellmgate_local_storage::layout::user_tmp_dir(),
    }
}

pub async fn spawn(managed_dir: &Path, directory: Option<&str>) -> Result<Sidecar> {
    let parts = engine_command()?;
    let (program, base_args) = parts
        .split_first()
        .context("the ellmgate server command was empty")?;

    let log_path = sidecar_log_dir()?.join(LOG_FILE);
    let out = log_file(&log_path)?;
    let err = out
        .try_clone()
        .context("could not duplicate the sidecar log handle")?;

    let mut command = Command::new(program);
    apply_engine_env(&mut command, !cfg!(debug_assertions))?;
    command
        .args(base_args)
        .arg("serve")
        .current_dir(child_working_dir(managed_dir, directory));

    #[cfg(unix)]
    let (socket, socket_dir) = {
        let dir = runtime_socket_dir()?;
        let socket = dir.join("engine.sock");
        command.arg("--socket").arg(&socket);
        (socket, dir)
    };
    #[cfg(not(unix))]
    let password = {
        let password = launch_password()?;
        command
            .args(&TCP_SERVE_ARGUMENTS[1..])
            .env(SERVER_USERNAME_ENV, SERVER_USERNAME)
            .env(SERVER_PASSWORD_ENV, &password);
        password
    };

    #[cfg(unix)]
    command.stdout(Stdio::from(out));
    #[cfg(not(unix))]
    command.stdout(Stdio::piped());
    command
        .env("ELLMGATE_ENTERPRISE", "true")
        .stdin(Stdio::null())
        .stderr(Stdio::from(err))
        .kill_on_drop(true);

    let mut child = command
        .spawn()
        .with_context(|| format!("could not start the ellmgate engine via `{program}`"))?;

    #[cfg(not(unix))]
    let mut announced = {
        let stdout = child
            .stdout
            .take()
            .context("could not read the ellmgate engine output")?;
        let (sender, receiver) = tokio::sync::oneshot::channel();
        tokio::spawn(forward_engine_stdout(
            stdout,
            out,
            sender,
            ellmgate_engine_api::launch::allow_development_http_listener(),
        ));
        receiver
    };
    #[cfg(not(unix))]
    let mut url: Option<String> = None;

    #[cfg(unix)]
    let client = {
        let client = Client::new_unix(&socket);
        Some(match directory {
            Some(dir) => client.with_workspace(dir.to_string()),
            None => client,
        })
    };

    let development = cfg!(debug_assertions);
    let deadline = crate::sidecar_wait::deadline(development);
    let started = std::time::Instant::now();
    let mut progress = crate::sidecar_wait::Progress::default();
    loop {
        let elapsed = started.elapsed();
        if let Ok(Some(status)) = child.try_wait() {
            let output = log_output(&log_path);
            tracing::error!("engine startup output:\n{output}");
            anyhow::bail!(crate::sidecar_wait::exited(&status.to_string(), &output));
        }
        #[cfg(not(unix))]
        if url.is_none()
            && let Ok(address) = announced.try_recv()
        {
            url = Some(address);
        }
        #[cfg(not(unix))]
        let listening = url.is_some();
        #[cfg(unix)]
        let listening = socket.exists();
        if elapsed >= deadline {
            let output = log_output(&log_path);
            tracing::error!("engine startup output:\n{output}");
            let stage = crate::sidecar_wait::stage(&output, listening);
            anyhow::bail!(crate::sidecar_wait::timed_out(
                stage,
                elapsed,
                &output,
                development,
                program
            ));
        }
        if let Some(line) = progress.due(elapsed, deadline) {
            eprintln!("{line}");
        }
        #[cfg(not(unix))]
        let client = url.as_ref().map(|url| {
            let client =
                Client::new(url.clone()).with_basic_auth(SERVER_USERNAME, password.clone());
            match directory {
                Some(dir) => client.with_workspace(dir.to_string()),
                None => client,
            }
        });
        let Some(client) = client.as_ref() else {
            tokio::time::sleep(HEALTH_INTERVAL).await;
            continue;
        };
        if let Ok(Ok(_)) = tokio::time::timeout(HEALTH_CALL_TIMEOUT, client.system_health()).await {
            #[cfg(unix)]
            return Ok(Sidecar {
                socket,
                socket_dir,
                child,
            });
            #[cfg(not(unix))]
            return Ok(Sidecar {
                url: url.unwrap_or_default(),
                password,
                child,
            });
        }
        tokio::time::sleep(HEALTH_INTERVAL).await;
    }
}

#[cfg(test)]
#[path = "sidecar_socket_tests.rs"]
mod socket_tests;

#[cfg(test)]
mod engine_command_tests {
    use std::path::PathBuf;

    use super::{
        child_working_dir, engine_command_from, parse_command_env, released_engine_command,
        resolve_executable,
    };

    fn trusted(_: &std::path::Path) -> anyhow::Result<()> {
        Ok(())
    }

    fn untrusted(_: &std::path::Path) -> anyhow::Result<()> {
        anyhow::bail!("a folder on the executable path is writable by group or other users")
    }

    #[test]
    fn a_release_build_runs_only_the_engine_bundled_beside_the_terminal_client() {
        let bundled = std::env::temp_dir().join("bundled-ellmgate-engine");
        assert_eq!(
            released_engine_command(Some(bundled.clone()), trusted).unwrap(),
            vec![bundled.to_string_lossy().into_owned()]
        );
        let error = released_engine_command(None, trusted)
            .unwrap_err()
            .to_string();
        assert!(error.contains("install the Ellmgate package"), "{error}");
    }

    #[test]
    fn a_release_build_looks_for_the_engine_where_the_package_installs_it() {
        let expected = ellmgate_local_storage::release_engine::release_engine_location(
            &ellmgate_local_storage::release_engine::current_client_executable().unwrap(),
        );
        assert_eq!(super::release_engine(), expected);
        if cfg!(target_os = "macos") {
            assert_eq!(
                expected,
                Some(ellmgate_local_storage::release_engine::macos_package_engine())
            );
        }
    }

    #[test]
    fn a_release_build_refuses_a_bundled_engine_an_administrator_does_not_protect() {
        let bundled = std::env::temp_dir().join("bundled-ellmgate-engine");
        let error = format!(
            "{:#}",
            released_engine_command(Some(bundled), untrusted).unwrap_err()
        );
        assert!(
            error.contains("not protected by an administrator"),
            "{error}"
        );
        assert!(
            error.contains("writable by group or other users"),
            "{error}"
        );
    }

    #[test]
    fn a_release_build_verifies_with_the_shared_release_executable_check() {
        let error = released_engine_command(
            Some(std::env::temp_dir().join("ellmgate-engine-unprotected")),
            ellmgate_local_storage::release_executable::verify_release_executable,
        )
        .unwrap_err();
        assert!(format!("{error:#}").contains("not protected by an administrator"));
    }

    fn binary_name() -> &'static str {
        if cfg!(windows) {
            "ellmgate-engine.exe"
        } else {
            "ellmgate-engine"
        }
    }

    fn temp_dir(label: &str) -> PathBuf {
        let dir =
            std::env::temp_dir().join(format!("ellmgate-sidecar-{label}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn absolute(path: &str) -> String {
        if cfg!(windows) {
            format!("C:{path}")
        } else {
            path.to_string()
        }
    }

    #[test]
    fn an_explicit_absolute_serve_command_wins() {
        let program = absolute("/opt/ellmgate-engine");
        let raw = format!("{program} --x");
        assert_eq!(
            engine_command_from(Some(&raw), None, None).unwrap(),
            vec![program, String::from("--x")]
        );
    }

    #[test]
    fn a_json_array_serve_command_keeps_paths_with_spaces() {
        let program = absolute("/Program Files/Ellmgate/ellmgate-engine");
        let raw = serde_json::to_string(&vec![program.clone(), String::from("--x")]).unwrap();
        assert_eq!(
            engine_command_from(Some(&raw), None, None).unwrap(),
            vec![program, String::from("--x")]
        );
    }

    #[test]
    fn a_malformed_json_serve_command_is_rejected() {
        assert!(parse_command_env("[1, 2]").is_err());
        assert!(parse_command_env("[").is_err());
    }

    #[test]
    fn a_relative_serve_command_path_is_rejected() {
        let error = engine_command_from(Some("bin/ellmgate-engine"), None, None).unwrap_err();
        assert!(error.to_string().contains("absolute path"), "{error}");
        assert!(engine_command_from(Some("./ellmgate-engine"), None, None).is_err());
    }

    #[test]
    fn a_drive_relative_or_empty_program_is_rejected() {
        let drive_relative =
            engine_command_from(Some("C:ellmgate-engine.exe"), None, None).unwrap_err();
        assert!(
            drive_relative.to_string().contains("absolute path"),
            "{drive_relative}"
        );
        let empty = engine_command_from(Some(r#"["", "--x"]"#), None, None).unwrap_err();
        assert!(empty.to_string().contains("empty"), "{empty}");
    }

    #[test]
    fn the_bundled_engine_is_preferred_over_path() {
        let bundled = PathBuf::from(absolute("/app/ellmgate-engine"));
        assert_eq!(
            engine_command_from(Some("  "), Some(bundled.clone()), None).unwrap(),
            vec![bundled.to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn the_fallback_resolves_the_rust_engine_from_absolute_path_entries_only() {
        let dir = temp_dir("path");
        std::fs::write(dir.join(binary_name()), b"").unwrap();
        let path_var = std::env::join_paths([PathBuf::from("relative-dir"), dir.clone()]).unwrap();
        let command = engine_command_from(None, None, Some(&path_var)).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(
            command,
            vec![dir.join(binary_name()).to_string_lossy().into_owned()]
        );
    }

    #[test]
    fn relative_path_entries_and_the_working_directory_are_never_searched() {
        let path_var = std::env::join_paths([PathBuf::from("."), PathBuf::from("sub")]).unwrap();
        let error = resolve_executable("ellmgate-engine", Some(&path_var)).unwrap_err();
        assert!(
            error
                .to_string()
                .contains("could not find ellmgate-engine on PATH"),
            "{error}"
        );
        assert!(resolve_executable("ellmgate-engine", None).is_err());
    }

    #[test]
    fn the_engine_runs_in_the_project_directory_or_the_managed_directory() {
        let managed = temp_dir("managed");
        let project = temp_dir("project");
        let project_name = project.to_string_lossy().into_owned();
        assert_eq!(child_working_dir(&managed, Some(&project_name)), project);
        assert_eq!(child_working_dir(&managed, Some("relative/dir")), managed);
        assert_eq!(child_working_dir(&managed, None), managed);
        assert_eq!(
            child_working_dir(&managed, Some(&absolute("/no/such/ellmgate/dir"))),
            managed
        );
        std::fs::remove_dir_all(&project).unwrap();
        std::fs::remove_dir_all(&managed).unwrap();
    }
}

#[cfg(test)]
#[path = "sidecar_env_tests.rs"]
mod env_tests;
