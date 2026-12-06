use std::path::{Path, PathBuf};

use ellmgate_local_storage::managed_paths as paths;

fn released_managed_dir_override() -> Option<String> {
    None
}

#[cfg(test)]
mod test_scope {
    use std::cell::RefCell;
    use std::path::{Path, PathBuf};

    thread_local! {
        static SCOPED_DIR: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    }

    pub(crate) struct ManagedDirScope {
        previous: Option<PathBuf>,
    }

    impl ManagedDirScope {
        pub(crate) fn enter(dir: &Path) -> Self {
            let previous = SCOPED_DIR.with(|cell| cell.replace(Some(dir.to_path_buf())));
            Self { previous }
        }
    }

    impl Drop for ManagedDirScope {
        fn drop(&mut self) {
            let previous = self.previous.take();
            SCOPED_DIR.with(|cell| cell.replace(previous));
        }
    }

    pub(super) fn current() -> Option<PathBuf> {
        SCOPED_DIR.with(|cell| cell.borrow().clone())
    }

    pub(crate) fn carried<F, T>(work: F) -> impl FnOnce() -> T + Send + 'static
    where
        F: FnOnce() -> T + Send + 'static,
    {
        let scoped = current();
        move || {
            let _scope = scoped.as_deref().map(ManagedDirScope::enter);
            work()
        }
    }
}

#[cfg(test)]
pub(crate) use test_scope::{ManagedDirScope, carried};

#[cfg(test)]
fn managed_dir_override() -> Option<String> {
    test_scope::current().map(|dir| dir.to_string_lossy().into_owned())
}

#[cfg(all(not(test), feature = "testing"))]
fn managed_dir_override() -> Option<String> {
    std::env::var("ELLMGATE_MANAGED_CONFIG_DIR")
        .ok()
        .filter(|value| !value.is_empty())
        .or_else(released_managed_dir_override)
        .or_else(|| {
            Some(
                crate::test_store::process_root("managed-config")
                    .to_string_lossy()
                    .into_owned(),
            )
        })
}

#[cfg(all(not(test), not(feature = "testing"), feature = "insecure-test-storage"))]
fn managed_dir_override() -> Option<String> {
    std::env::var("ELLMGATE_MANAGED_CONFIG_DIR")
        .ok()
        .filter(|value| !value.is_empty())
        .or_else(released_managed_dir_override)
}

#[cfg(not(any(test, feature = "testing", feature = "insecure-test-storage")))]
fn managed_dir_override() -> Option<String> {
    released_managed_dir_override()
}

#[cfg(test)]
pub(crate) fn is_test_managed_dir(dir: &Path) -> bool {
    test_scope::current()
        .map(|candidate| std::path::absolute(&candidate).unwrap_or(candidate))
        .is_some_and(|candidate| candidate == dir)
}

#[cfg(all(not(test), feature = "testing"))]
pub(crate) fn is_test_managed_dir(dir: &Path) -> bool {
    std::env::var_os("ELLMGATE_MANAGED_CONFIG_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .map(|candidate| std::path::absolute(&candidate).unwrap_or(candidate))
        .is_some_and(|candidate| candidate == dir)
}

#[cfg(any(test, target_os = "windows"))]
fn windows_machine_dir(program_data: &Path) -> PathBuf {
    paths::windows_machine_dir(program_data)
}

#[cfg(any(test, target_os = "macos"))]
fn macos_machine_dir() -> PathBuf {
    paths::macos_machine_dir()
}

#[cfg(any(test, all(unix, not(target_os = "macos"))))]
fn linux_machine_dir() -> PathBuf {
    paths::linux_machine_dir()
}

#[cfg(target_os = "windows")]
fn released_machine_dir() -> Option<PathBuf> {
    ellmgate_local_storage::machine_trust::program_data_dir()
        .ok()
        .map(|program_data| windows_machine_dir(&program_data))
}

#[cfg(target_os = "macos")]
fn released_machine_dir() -> Option<PathBuf> {
    Some(macos_machine_dir())
}

#[cfg(all(unix, not(target_os = "macos")))]
fn released_machine_dir() -> Option<PathBuf> {
    Some(linux_machine_dir())
}

#[cfg(not(any(unix, target_os = "windows")))]
fn released_machine_dir() -> Option<PathBuf> {
    None
}

fn released_provisioned_dir() -> Option<PathBuf> {
    Some(crate::config::user_layout().managed)
}

fn forbidden_managed_path(resolved: &Path) -> bool {
    let mut forbidden: Vec<&str> = vec![
        "/etc/passwd",
        "/etc/shadow",
        "/etc/sudoers",
        "/bin",
        "/sbin",
        "/usr",
    ];
    if cfg!(target_os = "windows") {
        forbidden.push("C:\\Windows\\System32");
        forbidden.push("C:\\Windows\\SysWOW64");
    }
    let resolved_lower = resolved.to_string_lossy().to_lowercase();
    forbidden
        .into_iter()
        .any(|entry| resolved_lower.starts_with(&entry.to_lowercase()))
}

fn resolve_dir(override_dir: Option<String>, released: Option<PathBuf>) -> Option<PathBuf> {
    let raw = match override_dir {
        Some(dir) => PathBuf::from(dir),
        None => released?,
    };
    let resolved = std::path::absolute(&raw).unwrap_or(raw);
    if forbidden_managed_path(&resolved) {
        return None;
    }
    Some(resolved)
}

pub(crate) fn managed_dir() -> Option<PathBuf> {
    resolve_dir(managed_dir_override(), released_machine_dir())
}

pub(crate) fn provisioned_dir() -> Option<PathBuf> {
    resolve_dir(managed_dir_override(), released_provisioned_dir())
}

#[cfg(test)]
#[path = "managed_dirs_tests.rs"]
mod tests;
