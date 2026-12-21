use std::path::PathBuf;
use std::process::{Command, Output};

pub const HELPER: &str = env!("CARGO_BIN_EXE_ellmgate-sandbox");

pub struct Scratch {
    pub root: PathBuf,
    pub workspace: PathBuf,
    pub state: PathBuf,
    pub home: PathBuf,
}

impl Scratch {
    pub fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-sandbox-confine-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();
        let root = std::fs::canonicalize(&root)
            .map(|path| PathBuf::from(path.to_string_lossy().trim_start_matches(r"\\?\")))
            .unwrap();
        let workspace = root.join("ws");
        let state = root.join("state");
        let home = root.join("home");
        for dir in [&workspace, &state, &home] {
            std::fs::create_dir_all(dir).unwrap();
        }
        Self {
            root,
            workspace,
            state,
            home,
        }
    }

    pub fn run(&self, mode: &str, shell: &str, extra: &[&str], command: &str) -> Output {
        Command::new(HELPER)
            .args([
                "--mode",
                mode,
                "--workspace",
                &self.workspace.to_string_lossy(),
                "--state-dir",
                &self.state.to_string_lossy(),
                "--home",
                &self.home.to_string_lossy(),
                "--shell",
                shell,
            ])
            .args(extra)
            .arg("--")
            .arg(command)
            .output()
            .unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

pub fn describe(output: &Output) -> String {
    format!(
        "exit {:?}\nstdout: {}\nstderr: {}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

pub fn sandbox_accounts_installed() -> bool {
    Command::new(HELPER)
        .arg("account-status")
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false)
}

pub fn skip_without_accounts(test: &str) -> bool {
    if sandbox_accounts_installed() {
        return false;
    }
    eprintln!(
        "skipping {test}: the sandbox accounts are not installed on this machine (an administrator runs `ellmgate-sandbox.exe install-account`)"
    );
    true
}
