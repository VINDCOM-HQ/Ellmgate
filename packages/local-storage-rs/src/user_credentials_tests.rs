use super::*;

fn with_decoy_environment<T>(read: impl FnOnce() -> T) -> T {
    let _guard = crate::test_env_lock::lock();
    let names = ["HOME", "LOCALAPPDATA", "XDG_DATA_HOME", "USER", "USERNAME"];
    let previous: Vec<_> = names.iter().map(std::env::var_os).collect();
    for name in names {
        unsafe { std::env::set_var(name, std::env::temp_dir().join("decoy-account")) };
    }
    let value = read();
    for (name, value) in names.iter().zip(previous) {
        match value {
            Some(value) => unsafe { std::env::set_var(name, value) },
            None => unsafe { std::env::remove_var(name) },
        }
    }
    value
}

#[test]
fn the_store_root_is_the_secure_folder_of_the_per_user_layout() {
    let _guard = crate::test_env_lock::lock();
    let previous = std::env::var_os(crate::layout::TEST_HOME_ENV);
    unsafe { std::env::remove_var(crate::layout::TEST_HOME_ENV) };
    let root = layout_data_root();
    if let Some(value) = previous {
        unsafe { std::env::set_var(crate::layout::TEST_HOME_ENV, value) };
    }
    let expected = crate::managed_paths::user_dir()
        .unwrap()
        .join(SECURE_DIRECTORY);
    assert_eq!(root, Some(expected));
}

#[test]
fn the_managed_account_name_comes_from_the_operating_system() {
    let resolved = with_decoy_environment(managed_os_user).expect("account name");
    assert_eq!(resolved, crate::os_account::account_name().unwrap());
}

#[cfg(not(debug_assertions))]
#[test]
fn a_release_build_takes_the_store_root_and_user_from_the_operating_system() {
    let (root, user) = with_decoy_environment(|| (data_root(), os_user()));
    assert_eq!(root, layout_data_root());
    assert_eq!(user, managed_os_user());
    assert!(
        !root
            .unwrap()
            .starts_with(std::env::temp_dir().join("decoy-account"))
    );
}

#[test]
fn each_issuer_gets_its_own_namespace_for_the_same_user_and_deployment() {
    let first = binding_for("first-client", "deployment", "alice").unwrap();
    let second = binding_for("second-client", "deployment", "alice").unwrap();
    assert_ne!(first.namespace().unwrap(), second.namespace().unwrap());
}

#[test]
fn the_namespace_is_stable_for_the_same_issuer_deployment_and_user() {
    let first = binding_for("client", "deployment", "alice").unwrap();
    let again = binding_for("client", "deployment", "alice").unwrap();
    assert_eq!(first.namespace().unwrap(), again.namespace().unwrap());
}

#[test]
fn a_test_that_resolves_the_real_credential_root_fails() {
    let _guard = crate::test_env_lock::lock();
    let resolved_root = layout_data_root();
    let real = resolved_root
        .as_deref()
        .is_some_and(crate::real_data_guard::is_real_user_data);
    let attempt = std::panic::catch_unwind(data_root);
    assert_eq!(attempt.is_err(), real);
}

#[test]
fn the_test_home_moves_the_credential_root_out_of_the_real_folder() {
    let _guard = crate::test_env_lock::lock();
    let home =
        std::env::temp_dir().join(format!("ellmgate-credential-home-{}", std::process::id()));
    let previous = std::env::var_os(crate::layout::TEST_HOME_ENV);
    unsafe { std::env::set_var(crate::layout::TEST_HOME_ENV, &home) };
    let root = data_root();
    match previous {
        Some(value) => unsafe { std::env::set_var(crate::layout::TEST_HOME_ENV, value) },
        None => unsafe { std::env::remove_var(crate::layout::TEST_HOME_ENV) },
    }
    assert_eq!(
        root,
        Some(crate::layout::user_root_under(&home).join(SECURE_DIRECTORY))
    );
}
