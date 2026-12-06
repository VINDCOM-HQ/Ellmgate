fn main() -> Result<(), String> {
    println!("cargo::rerun-if-changed=build.rs");
    let feature_on = std::env::var_os("CARGO_FEATURE_INSECURE_TEST_STORAGE").is_some();
    let release_profile = std::env::var("PROFILE").is_ok_and(|profile| profile == "release");
    if feature_on && release_profile {
        return Err(String::from(
            "the insecure-test-storage feature keeps storage keys in plain files and must never be built with a release profile, whatever debug assertions are set to",
        ));
    }
    Ok(())
}
