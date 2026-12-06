#![cfg(windows)]

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

const HELPER: &str = env!("CARGO_BIN_EXE_ellmgate-sandbox");

fn scratch(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-sandbox-e2e-{label}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("ws")).unwrap();
    std::fs::canonicalize(&dir)
        .map(|path| PathBuf::from(path.to_string_lossy().trim_start_matches(r"\\?\")))
        .unwrap()
        .join("ws")
}

fn remove_scratch(workspace: &Path) {
    if let Some(root) = workspace.parent() {
        let _ = std::fs::remove_dir_all(root);
    }
}

fn sandbox_accounts_installed() -> bool {
    Command::new(HELPER)
        .arg("account-status")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

fn helper(workspace: &Path, shell: &str, extra: &[&str], command: &str) -> Command {
    let root = workspace.parent().expect("scratch root");
    let state = root.join("state");
    let home = root.join("home");
    std::fs::create_dir_all(&state).unwrap();
    std::fs::create_dir_all(&home).unwrap();
    let mut cmd = Command::new(HELPER);
    cmd.args([
        "--mode",
        "workspace",
        "--workspace",
        &workspace.to_string_lossy(),
        "--state-dir",
        &state.to_string_lossy(),
        "--home",
        &home.to_string_lossy(),
        "--shell",
        shell,
        "--allow-net",
    ]);
    cmd.args(extra);
    cmd.arg("--").arg(command);
    cmd
}

fn stdout(output: &Output) -> String {
    String::from_utf8_lossy(&output.stdout).replace("\r\n", "\n")
}

#[test]
fn the_helper_launches_cmd_and_returns_the_child_exit_code() {
    let workspace = scratch("exit");
    let output = helper(&workspace, "cmd.exe", &[], "exit 7")
        .output()
        .unwrap();
    assert_eq!(
        output.status.code(),
        Some(7),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    remove_scratch(&workspace);
}

#[test]
fn a_cmd_exe_planted_in_the_helpers_working_directory_is_never_run() {
    let workspace = scratch("planted-shell");
    let planted = workspace.join("planted");
    std::fs::create_dir_all(&planted).unwrap();
    let system = std::env::var("SystemRoot").unwrap();
    std::fs::copy(
        Path::new(&system).join("System32").join("hostname.exe"),
        planted.join("cmd.exe"),
    )
    .unwrap();
    let output = helper(&workspace, "cmd.exe", &[], "echo real-cmd")
        .current_dir(&planted)
        .output()
        .unwrap();
    assert_eq!(
        stdout(&output).trim(),
        "real-cmd",
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    remove_scratch(&workspace);
}

#[test]
fn cmd_does_not_run_a_program_planted_in_the_child_cwd_even_without_the_parent_setting() {
    let workspace = scratch("planted-program");
    std::fs::write(workspace.join("ellmgateprobe.bat"), "@echo PLANTED-RAN\r\n").unwrap();
    let output = helper(&workspace, "cmd.exe", &[], "ellmgateprobe")
        .env_remove("NoDefaultCurrentDirectoryInExePath")
        .output()
        .unwrap();
    assert!(
        !stdout(&output).contains("PLANTED-RAN"),
        "{}",
        stdout(&output)
    );
    assert_ne!(output.status.code(), Some(0));
    remove_scratch(&workspace);
}

#[test]
fn the_child_runs_in_the_requested_cwd_inside_the_workspace() {
    let workspace = scratch("cwd");
    let sub = workspace.join("sub");
    std::fs::create_dir_all(&sub).unwrap();
    let output = helper(
        &workspace,
        "cmd.exe",
        &["--cwd", &sub.to_string_lossy()],
        "cd",
    )
    .output()
    .unwrap();
    assert_eq!(
        stdout(&output).trim().to_lowercase(),
        sub.to_string_lossy().to_lowercase(),
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    remove_scratch(&workspace);
}

#[test]
fn a_cwd_outside_the_workspace_is_refused_before_anything_runs() {
    let workspace = scratch("cwd-outside");
    let outside = std::env::temp_dir();
    let output = helper(
        &workspace,
        "cmd.exe",
        &["--cwd", &outside.to_string_lossy()],
        "echo ran",
    )
    .output()
    .unwrap();
    assert!(!stdout(&output).contains("ran"));
    assert_ne!(output.status.code(), Some(0));
    remove_scratch(&workspace);
}

#[test]
fn powershell_runs_a_multi_line_script_with_text_output() {
    if !sandbox_accounts_installed() {
        eprintln!("skipping: PowerShell runs only as a sandbox account, and the sandbox accounts are not installed (an administrator runs `ellmgate-sandbox.exe install-account`)");
        return;
    }
    let workspace = scratch("powershell");
    let script = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\nWrite-Output 'first'\nWrite-Output 'zoë'";
    let output = helper(&workspace, "powershell.exe", &[], script)
        .output()
        .unwrap();
    assert_eq!(
        stdout(&output).trim(),
        "first\nzoë",
        "stderr: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(output.status.code(), Some(0));
    remove_scratch(&workspace);
}

#[test]
fn a_cmd_command_with_a_line_break_is_refused() {
    let workspace = scratch("cmd-newline");
    let output = helper(&workspace, "cmd.exe", &[], "echo a\necho b")
        .output()
        .unwrap();
    assert_ne!(output.status.code(), Some(0));
    assert!(!stdout(&output).contains('b'));
    remove_scratch(&workspace);
}

fn running_elevated() -> bool {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::Security::{
        GetTokenInformation, TokenElevation, TOKEN_ELEVATION, TOKEN_QUERY,
    };
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    let mut token = HANDLE::default();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) }.is_err() {
        return false;
    }
    let mut elevation = TOKEN_ELEVATION::default();
    let mut written = 0u32;
    let queried = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some(std::ptr::addr_of_mut!(elevation).cast()),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut written,
        )
    };
    unsafe {
        let _ = CloseHandle(token);
    }
    queried.is_ok() && elevation.TokenIsElevated != 0
}

fn status_code(verb: &str) -> Option<i32> {
    Command::new(HELPER)
        .arg(verb)
        .output()
        .unwrap()
        .status
        .code()
}

#[test]
fn an_unelevated_setup_command_says_it_needs_elevation_and_changes_nothing() {
    if running_elevated() {
        eprintln!("skipping: this test proves the unelevated refusal and never runs a setup command elevated");
        return;
    }
    let firewall_before = status_code("firewall-status");
    let accounts_before = status_code("account-status");
    for verb in [
        "install-account",
        "uninstall-account",
        "install-firewall",
        "uninstall-firewall",
    ] {
        let output = Command::new(HELPER).arg(verb).output().unwrap();
        let stderr = String::from_utf8_lossy(&output.stderr).to_string();
        assert_eq!(output.status.code(), Some(5), "{verb}: {stderr}");
        assert!(
            stderr.contains(&format!("{verb} needs elevation and changed nothing")),
            "{verb}: {stderr}"
        );
        assert!(output.stdout.is_empty(), "{verb}");
    }
    assert_eq!(status_code("firewall-status"), firewall_before);
    assert_eq!(status_code("account-status"), accounts_before);
}
