#[path = "test_clock_guard.rs"]
mod test_clock_guard;

use ellmgate_windows_resource::Binary;

fn main() -> Result<(), String> {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=test_clock_guard.rs");
    let feature_on = std::env::var_os("CARGO_FEATURE_TEST_CLOCK").is_some();
    let profile = std::env::var("PROFILE").ok();
    println!("cargo::rustc-check-cfg=cfg(ellmgate_local_http_build)");
    println!("cargo::rustc-check-cfg=cfg(ellmgate_test_machine)");
    if profile.as_deref() == Some("debug") {
        println!("cargo::rustc-cfg=ellmgate_local_http_build");
        if std::env::var_os("CARGO_FEATURE_TESTING").is_some() {
            println!("cargo::rustc-cfg=ellmgate_test_machine");
        }
    }
    if let Some(reason) = test_clock_guard::refusal(feature_on, profile.as_deref()) {
        return Err(String::from(reason));
    }
    ellmgate_windows_resource::embed(
        "ellmgate-engine",
        &Binary {
            shipped_name: "ellmgate-engine",
            file_description: "Ellmgate engine",
        },
    )
}
