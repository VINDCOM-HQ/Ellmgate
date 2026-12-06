use std::ffi::OsString;
use std::path::PathBuf;

use super::resolve_managed_config_dir;

fn resolve(override_dir: Option<&str>, base: Option<PathBuf>) -> Result<PathBuf, String> {
    resolve_managed_config_dir(override_dir.map(OsString::from), || base)
}

#[test]
fn an_absolute_override_is_used_as_is() {
    let dir = std::env::temp_dir().join("ellmgate-managed-override");
    let resolved = resolve(Some(dir.to_str().expect("utf8")), None).expect("override");
    assert_eq!(resolved, dir);
}

#[test]
fn an_empty_or_relative_override_is_refused() {
    let base = std::env::temp_dir().join("ellmgate-managed-base");
    for value in ["", ".", "./", "managed", "./managed", "..", "../managed"] {
        let error = resolve(Some(value), Some(base.clone())).expect_err(value);
        assert!(
            error.contains("ELLMGATE_MANAGED_CONFIG_DIR"),
            "{value}: {error}"
        );
    }
}

#[test]
fn a_missing_or_relative_system_folder_fails_closed() {
    for base in [None, Some(PathBuf::new()), Some(PathBuf::from("config"))] {
        let error = resolve(None, base.clone()).expect_err("no base");
        assert!(
            error.contains("managed config directory"),
            "{base:?}: {error}"
        );
    }
}

#[test]
fn the_per_user_state_folder_is_the_shared_per_user_folder() {
    assert_eq!(
        resolve(None, ellmgate_local_storage::managed_paths::user_dir().ok()).unwrap(),
        ellmgate_local_storage::managed_paths::user_dir().unwrap()
    );
}

#[test]
fn the_sandbox_state_folder_is_the_per_user_managed_folder_the_engine_writes() {
    if std::env::var_os("ELLMGATE_MANAGED_CONFIG_DIR").is_some() {
        return;
    }
    let managed = super::user_managed_dir().expect("managed folder");
    assert_eq!(
        managed,
        ellmgate_local_storage::layout::UserLayout::resolve()
            .unwrap()
            .managed
    );
    assert!(!managed.starts_with(ellmgate_local_storage::managed_paths::machine_dir().unwrap()));
}

#[cfg(not(debug_assertions))]
#[test]
fn a_release_build_reads_no_managed_dir_setting() {
    let _guard = crate::test_env_lock::lock();
    let previous = std::env::var_os("ELLMGATE_MANAGED_CONFIG_DIR");
    unsafe { std::env::set_var("ELLMGATE_MANAGED_CONFIG_DIR", "decoy") };
    let override_dir = super::development_override();
    let resolved = super::user_managed_dir();
    match previous {
        Some(value) => unsafe { std::env::set_var("ELLMGATE_MANAGED_CONFIG_DIR", value) },
        None => unsafe { std::env::remove_var("ELLMGATE_MANAGED_CONFIG_DIR") },
    }
    assert_eq!(override_dir, None);
    assert_eq!(
        resolved.unwrap(),
        ellmgate_local_storage::managed_paths::user_dir()
            .unwrap()
            .join("managed")
    );
}
