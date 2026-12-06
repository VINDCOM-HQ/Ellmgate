use tokio::process::Command;

use super::apply_engine_env;

#[cfg(target_os = "windows")]
fn environment_lister() -> Command {
    let root = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from(r"C:\Windows"));
    let mut command = Command::new(root.join("System32").join("cmd.exe"));
    command.args(["/D", "/C", "set"]);
    command
}

#[cfg(unix)]
fn environment_lister() -> Command {
    Command::new("/usr/bin/env")
}

async fn listed_environment(release: bool, decoy: &str) -> String {
    unsafe { std::env::set_var(decoy, "decoy-value") };
    let mut command = environment_lister();
    let applied = apply_engine_env(&mut command, release);
    command.env("ELLMGATE_ENTERPRISE", "true");
    let output = match applied {
        Ok(()) => command.output().await.map(|output| output.stdout),
        Err(error) => Err(std::io::Error::other(error.to_string())),
    };
    unsafe { std::env::remove_var(decoy) };
    String::from_utf8_lossy(&output.expect("environment listing")).into_owned()
}

#[tokio::test]
async fn a_release_engine_starts_with_only_the_allowlisted_environment() {
    let decoy = format!("ELLMGATE_TUI_SIDECAR_DECOY_{}", std::process::id());
    let listed = listed_environment(true, &decoy).await;
    assert!(!listed.contains(&decoy), "{listed}");
    assert!(listed.contains("ELLMGATE_ENTERPRISE=true"), "{listed}");
    assert!(listed.to_ascii_uppercase().contains("PATH="), "{listed}");
}

#[tokio::test]
async fn a_debug_engine_keeps_the_developer_environment() {
    let decoy = format!("ELLMGATE_TUI_SIDECAR_DEBUG_{}", std::process::id());
    let listed = listed_environment(false, &decoy).await;
    assert!(listed.contains(&decoy), "{listed}");
}
