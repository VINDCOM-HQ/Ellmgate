use std::path::{Path, PathBuf};

use super::*;

fn client() -> PathBuf {
    std::env::temp_dir().join("Ellmgate").join("ellmgate-tui")
}

#[test]
fn a_mac_release_runs_only_the_engine_the_package_installs() {
    assert_eq!(
        engine_location_for(true, &client()),
        Some(PathBuf::from(
            "/Library/Application Support/ellmgate/bin/ellmgate-engine"
        ))
    );
    assert_eq!(
        macos_package_engine(),
        Path::new(ellmgate_keychain_helper_client::MACOS_PACKAGE_INSTALL_DIR)
            .join("ellmgate-engine")
    );
}

#[test]
fn other_platforms_run_the_engine_installed_beside_the_client() {
    assert_eq!(
        engine_location_for(false, &client()),
        Some(client().with_file_name(ENGINE_BINARY))
    );
    assert_eq!(engine_location_for(false, Path::new("ellmgate-tui")), None);
}

#[test]
fn the_platform_location_follows_the_operating_system() {
    assert_eq!(
        release_engine_location(&client()),
        engine_location_for(cfg!(target_os = "macos"), &client())
    );
}

#[test]
fn an_unprotected_engine_is_refused() {
    assert!(verified_release_engine(&client()).is_err());
}

#[test]
fn the_client_executable_is_absolute() {
    assert!(current_client_executable().expect("client").is_absolute());
}
