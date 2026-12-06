use std::process::Command;

#[test]
fn the_test_storage_guard_runs_before_any_subcommand() {
    let sandbox = std::env::temp_dir().join(format!("ellmgate-guard-first-{}", std::process::id()));
    let output = Command::new(env!("CARGO_BIN_EXE_ellmgate-engine"))
        .arg("--version")
        .env_clear()
        .env("ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE", "1")
        .env("ELLMGATE_TEST_HOME", &sandbox)
        .env("HOME", &sandbox)
        .env("USERPROFILE", &sandbox)
        .env("LOCALAPPDATA", sandbox.join("local"))
        .env("APPDATA", sandbox.join("roaming"))
        .env("XDG_DATA_HOME", sandbox.join("share"))
        .env("XDG_CONFIG_HOME", sandbox.join("config"))
        .env("XDG_CACHE_HOME", sandbox.join("cache"))
        .output()
        .expect("engine binary runs");
    let _ = std::fs::remove_dir_all(&sandbox);
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!output.status.success(), "the engine must refuse to start");
    assert!(
        stderr.contains("ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE"),
        "{stderr}"
    );
}
