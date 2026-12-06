pub const SEARCH_PATH_MARKER: &str = "ELLMGATE_LOGIN_SHELL_PATH=";
pub const SYSTEM_SEARCH_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
pub const LOGIN_SHELL_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const MAX_SEARCH_PATH_BYTES: usize = 32 * 1024;

pub fn validated_unix_search_path(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > MAX_SEARCH_PATH_BYTES {
        return None;
    }
    let usable = raw
        .split(':')
        .all(|segment| segment.starts_with('/') && !segment.chars().any(char::is_control));
    usable.then(|| raw.to_string())
}

pub fn search_path_from_output(stdout: &[u8]) -> Option<String> {
    let text = String::from_utf8_lossy(stdout);
    text.lines()
        .rev()
        .find_map(|line| line.strip_prefix(SEARCH_PATH_MARKER))
        .and_then(validated_unix_search_path)
}

pub fn has_complete_marker_line(stdout: &[u8]) -> bool {
    let text = String::from_utf8_lossy(stdout);
    let mut lines = text.split_inclusive('\n');
    lines.any(|line| line.starts_with(SEARCH_PATH_MARKER) && line.ends_with('\n'))
}

pub fn print_search_path_command() -> String {
    format!("printf '\\n{SEARCH_PATH_MARKER}%s\\n' \"$PATH\"")
}

pub fn fallback_search_path(system: Option<&str>) -> String {
    system
        .and_then(validated_unix_search_path)
        .unwrap_or_else(|| SYSTEM_SEARCH_PATH.to_string())
}

#[cfg(unix)]
pub fn login_shell_search_path(timeout: std::time::Duration) -> anyhow::Result<String> {
    let shell = crate::account_home::account_shell()?;
    let env = crate::sidecar_env::release_engine_env()?;
    run_login_shell(&shell, &env, timeout)
}

#[cfg(unix)]
pub fn run_login_shell(
    shell: &std::path::Path,
    env: &[crate::sidecar_env::EnvPair],
    timeout: std::time::Duration,
) -> anyhow::Result<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};

    let mut child = Command::new(shell)
        .args(["-i", "-l", "-c", &print_search_path_command()])
        .env_clear()
        .envs(env.iter().map(|(name, value)| (name, value)))
        .env("PATH", SYSTEM_SEARCH_PATH)
        .env("TERM", "dumb")
        .current_dir("/")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| anyhow::anyhow!("the login shell could not be started"))?;
    let Some(mut stdout) = child.stdout.take() else {
        let _ = child.kill();
        anyhow::bail!("the login shell output could not be read");
    };
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 4096];
        while bytes.len() < MAX_SEARCH_PATH_BYTES * 4 {
            match stdout.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(read) => bytes.extend_from_slice(&chunk[..read]),
            }
            if has_complete_marker_line(&bytes) {
                break;
            }
        }
        let _ = sender.send(bytes);
    });
    let output = receiver.recv_timeout(timeout);
    let _ = child.kill();
    let _ = child.wait();
    let bytes =
        output.map_err(|_| anyhow::anyhow!("the login shell did not finish within {timeout:?}"))?;
    search_path_from_output(&bytes)
        .ok_or_else(|| anyhow::anyhow!("the login shell did not report a usable PATH"))
}

#[cfg(test)]
#[path = "login_shell_tests.rs"]
mod tests;
