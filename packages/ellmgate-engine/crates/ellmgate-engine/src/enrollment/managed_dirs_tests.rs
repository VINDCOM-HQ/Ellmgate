use std::path::{Path, PathBuf};

use super::*;

#[cfg(target_os = "windows")]
fn lock() -> std::sync::MutexGuard<'static, ()> {
    crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

#[cfg(target_os = "windows")]
struct EnvGuard(Vec<(&'static str, Option<std::ffi::OsString>)>);

#[cfg(target_os = "windows")]
impl EnvGuard {
    fn set(pairs: &[(&'static str, &Path)]) -> Self {
        let saved = pairs
            .iter()
            .map(|(name, _)| (*name, std::env::var_os(name)))
            .collect();
        for (name, value) in pairs {
            unsafe { std::env::set_var(name, value) };
        }
        Self(saved)
    }
}

#[cfg(target_os = "windows")]
impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (name, value) in self.0.drain(..) {
            unsafe {
                match value {
                    Some(value) => std::env::set_var(name, value),
                    None => std::env::remove_var(name),
                }
            }
        }
    }
}

#[test]
fn the_windows_machine_path_is_built_from_the_known_folder() {
    assert_eq!(
        windows_machine_dir(Path::new(r"C:\ProgramData")),
        PathBuf::from(r"C:\ProgramData").join("ellmgate")
    );
}

#[test]
fn the_macos_machine_path_is_fixed() {
    assert_eq!(
        macos_machine_dir(),
        PathBuf::from("/Library/Application Support/ellmgate")
    );
}

#[test]
fn the_linux_machine_path_is_under_etc() {
    assert_eq!(linux_machine_dir(), PathBuf::from("/etc/ellmgate"));
}

#[test]
fn the_user_cache_path_is_the_managed_folder_of_the_user_root_on_every_platform() {
    assert_eq!(
        released_provisioned_dir(),
        Some(crate::config::user_layout().root.join("managed"))
    );
}

#[test]
fn an_override_or_released_path_is_made_absolute_and_forbidden_roots_are_refused() {
    let machine = PathBuf::from("machine-root");
    assert_eq!(
        resolve_dir(None, Some(machine.clone())),
        Some(std::path::absolute(&machine).expect("absolute"))
    );
    assert_eq!(resolve_dir(None, None), None);
    let chosen = std::env::temp_dir().join("ellmgate-managed-override");
    assert_eq!(
        resolve_dir(Some(chosen.to_string_lossy().to_string()), Some(machine)),
        Some(chosen)
    );
    let forbidden = if cfg!(target_os = "windows") {
        r"C:\Windows\System32\ellmgate"
    } else {
        "/usr/share/ellmgate"
    };
    assert_eq!(resolve_dir(Some(String::from(forbidden)), None), None);
}

#[cfg(target_os = "windows")]
#[test]
fn release_resolution_uses_the_known_folders_and_ignores_every_override() {
    let _guard = lock();
    let override_dir = std::env::temp_dir().join("ellmgate-ignored-override");
    let elsewhere = std::env::temp_dir().join("ellmgate-ignored-programdata");
    let _scope = ManagedDirScope::enter(&override_dir);
    let _env = EnvGuard::set(&[
        ("ELLMGATE_MANAGED_CONFIG_DIR", override_dir.as_path()),
        ("ProgramData", elsewhere.as_path()),
    ]);
    let known = ellmgate_local_storage::machine_trust::program_data_dir().expect("known");
    assert_eq!(released_machine_dir(), Some(known.join("ellmgate")));
    assert_eq!(
        released_provisioned_dir(),
        Some(crate::storage::data_dir().join("managed"))
    );
    assert_ne!(released_machine_dir(), released_provisioned_dir());
}

#[test]
fn test_builds_point_both_scopes_at_a_thread_scoped_override() {
    let override_dir = std::env::temp_dir().join("ellmgate-both-scopes-override");
    let scope = ManagedDirScope::enter(&override_dir);
    let (machine, cache) = (managed_dir(), provisioned_dir());
    let other_thread = std::thread::spawn(provisioned_dir)
        .join()
        .expect("probe thread");
    drop(scope);
    assert_eq!(machine.as_deref(), Some(override_dir.as_path()));
    assert_eq!(cache.as_deref(), Some(override_dir.as_path()));
    assert_ne!(other_thread.as_deref(), Some(override_dir.as_path()));
    assert_ne!(provisioned_dir().as_deref(), Some(override_dir.as_path()));
}

#[test]
fn release_builds_have_no_directory_override() {
    assert_eq!(released_managed_dir_override(), None);
}
