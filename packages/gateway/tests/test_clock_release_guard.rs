use std::path::PathBuf;
use std::process::Command;

const REFUSAL: &str = "the test-clock feature lets a caller move the gateway's clock";

fn cargo() -> String {
    std::env::var("CARGO").unwrap_or_else(|_| String::from("cargo"))
}

fn guard_target_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("test-clock-release-guard")
}

fn release_check(manifest: &str) -> std::io::Result<std::process::Output> {
    Command::new(cargo())
        .args([
            "check",
            "--release",
            "--lib",
            "--features",
            "test-clock",
            "--manifest-path",
            manifest,
        ])
        .env("CARGO_TARGET_DIR", guard_target_dir())
        .env_remove("RUSTFLAGS")
        .env_remove("CARGO_BUILD_RUSTFLAGS")
        .output()
}

#[test]
fn a_release_build_with_the_test_clock_feature_fails() {
    let manifest = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml");
    let output = release_check(manifest).expect("cargo starts");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        !output.status.success(),
        "a release build with test-clock must fail:\n{stderr}"
    );
    assert!(stderr.contains(REFUSAL), "{stderr}");
}

#[test]
fn a_release_build_of_the_core_crate_with_the_test_clock_feature_fails() {
    let manifest = concat!(env!("CARGO_MANIFEST_DIR"), "/crates/core/Cargo.toml");
    let output = release_check(manifest).expect("cargo starts");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        !output.status.success(),
        "a release build of gateway-core with test-clock must fail:\n{stderr}"
    );
    assert!(stderr.contains(REFUSAL), "{stderr}");
}
