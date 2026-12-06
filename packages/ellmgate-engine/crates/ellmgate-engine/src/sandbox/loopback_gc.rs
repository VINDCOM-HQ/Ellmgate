use std::process::{Command, Stdio};

const GC_VERB: &str = "gc-loopback";
const MAX_SUMMARY_CHARS: usize = 200;
const TEST_STORAGE_KEY_DIR_ENV: &str = "ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR";

fn invocation(
    os: &str,
    helper: Option<String>,
    test_storage: bool,
) -> Option<(String, Vec<String>)> {
    if os != "windows" || test_storage {
        return None;
    }
    helper.map(|binary| (binary, vec![String::from(GC_VERB)]))
}

fn summary(stream: &[u8]) -> String {
    String::from_utf8_lossy(stream)
        .lines()
        .next()
        .unwrap_or_default()
        .trim()
        .chars()
        .take(MAX_SUMMARY_CHARS)
        .collect()
}

fn test_storage_active() -> bool {
    std::env::var_os(crate::test_storage_guard::REQUIRE_INSECURE_TEST_STORAGE_ENV).is_some()
        || std::env::var_os(TEST_STORAGE_KEY_DIR_ENV).is_some()
}

#[cfg(windows)]
fn hidden(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hidden(_command: &mut Command) {}

fn run_blocking(binary: &str, args: &[String]) {
    let mut command = Command::new(binary);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hidden(&mut command);
    match command.output() {
        Ok(output) if output.status.success() => {
            tracing::info!(outcome = %summary(&output.stdout), "sandbox: loopback exemption cleanup finished");
        }
        Ok(output) => {
            tracing::warn!(
                code = output.status.code().unwrap_or(-1),
                outcome = %summary(&output.stderr),
                "sandbox: loopback exemption cleanup failed"
            );
        }
        Err(_) => tracing::warn!("sandbox: loopback exemption cleanup could not start"),
    }
}

pub(crate) async fn run_at_startup() {
    let os = std::env::consts::OS;
    let helper = if os == "windows" {
        super::windows::find_helper()
    } else {
        None
    };
    let Some((binary, args)) = invocation(os, helper, test_storage_active()) else {
        return;
    };
    if crate::blocking::spawn_blocking(move || run_blocking(&binary, &args))
        .await
        .is_err()
    {
        tracing::warn!("sandbox: loopback exemption cleanup task failed");
    }
}

#[cfg(test)]
#[path = "loopback_gc_tests.rs"]
mod tests;
