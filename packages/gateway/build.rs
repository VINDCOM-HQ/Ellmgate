include!("crates/core/build_guard.rs");

fn main() -> Result<(), String> {
    println!("cargo::rerun-if-changed=build.rs");
    println!("cargo::rerun-if-changed=crates/core/build_guard.rs");
    let feature_on = std::env::var_os("CARGO_FEATURE_TEST_CLOCK").is_some();
    let profile = std::env::var("PROFILE").ok();
    match test_clock_refusal(feature_on, profile.as_deref()) {
        Some(refusal) => Err(String::from(refusal)),
        None => Ok(()),
    }
}
