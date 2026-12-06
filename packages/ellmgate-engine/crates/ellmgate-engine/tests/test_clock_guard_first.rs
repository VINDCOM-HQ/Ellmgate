use std::path::Path;
use std::process::{Command, Output};

fn run_engine(sandbox: &Path, args: &[&str], extra: &[(&str, &str)]) -> Output {
    let mut command = Command::new(env!("CARGO_BIN_EXE_ellmgate-engine"));
    command
        .args(args)
        .env_clear()
        .env("ELLMGATE_REQUIRE_TEST_CLOCK", "1")
        .env("ELLMGATE_TEST_HOME", sandbox)
        .env("HOME", sandbox)
        .env("USERPROFILE", sandbox)
        .env("LOCALAPPDATA", sandbox.join("local"))
        .env("APPDATA", sandbox.join("roaming"))
        .env("XDG_DATA_HOME", sandbox.join("share"))
        .env("XDG_CONFIG_HOME", sandbox.join("config"))
        .env("XDG_CACHE_HOME", sandbox.join("cache"));
    for (key, value) in extra {
        command.env(key, value);
    }
    command.output().expect("engine binary runs")
}

fn sandbox(label: &str) -> std::path::PathBuf {
    std::env::temp_dir().join(format!(
        "ellmgate-clock-guard-{label}-{}",
        std::process::id()
    ))
}

#[test]
fn the_test_clock_guard_runs_before_any_subcommand() {
    for args in [vec!["--version"], vec!["debug", "config"]] {
        let root = sandbox("first");
        let output = run_engine(&root, &args, &[]);
        let _ = std::fs::remove_dir_all(&root);
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(
            !output.status.success(),
            "{args:?}: the engine must refuse to start"
        );
        assert!(
            stderr.contains("ELLMGATE_REQUIRE_TEST_CLOCK"),
            "{args:?}: {stderr}"
        );
    }
}

#[test]
fn a_required_test_clock_with_an_offset_file_starts_only_in_a_test_clock_build() {
    let root = sandbox("offset");
    let offset = root.join("offset-ms");
    let offset_text = offset.to_string_lossy().into_owned();
    let output = run_engine(
        &root,
        &["--version"],
        &[("ELLMGATE_TEST_CLOCK_OFFSET_FILE", offset_text.as_str())],
    );
    let _ = std::fs::remove_dir_all(&root);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert_eq!(
        output.status.success(),
        cfg!(feature = "test-clock"),
        "{stderr}"
    );
}
