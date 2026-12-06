use std::path::{Component, Path, PathBuf};

const FORBIDDEN_PATHS: &[&str] = &[
    "/etc/passwd",
    "/etc/shadow",
    "/etc/sudoers",
    "/bin",
    "/sbin",
    "/usr",
];

#[cfg(debug_assertions)]
fn env_nonempty(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

#[cfg(debug_assertions)]
fn development_override() -> Option<PathBuf> {
    env_nonempty("ELLMGATE_MANAGED_CONFIG_DIR")
        .or_else(|| env_nonempty("ELLMGATE_TEST_MANAGED_CONFIG_DIR"))
        .map(PathBuf::from)
}

#[cfg(not(debug_assertions))]
fn development_override() -> Option<PathBuf> {
    None
}

fn forbidden() -> Vec<String> {
    let mut list: Vec<String> = FORBIDDEN_PATHS.iter().map(|p| p.to_lowercase()).collect();
    if cfg!(target_os = "windows") {
        list.push("c:\\windows\\system32".to_string());
        list.push("c:\\windows\\syswow64".to_string());
    }
    list
}

fn resolve_with(
    override_dir: Option<PathBuf>,
    system: impl FnOnce() -> anyhow::Result<PathBuf>,
) -> anyhow::Result<PathBuf> {
    let raw = match override_dir {
        Some(dir) => dir,
        None => system()?,
    };
    resolve_raw(raw)
}

pub fn machine_dir() -> anyhow::Result<PathBuf> {
    resolve_with(
        development_override(),
        ellmgate_local_storage::managed_paths::machine_dir,
    )
}

pub fn user_state_dir() -> anyhow::Result<PathBuf> {
    resolve_with(
        development_override(),
        ellmgate_local_storage::managed_paths::user_dir,
    )
}

fn read_admin_input_from(
    override_dir: Option<PathBuf>,
    name: &str,
) -> anyhow::Result<Option<Vec<u8>>> {
    match override_dir {
        Some(dir) => match std::fs::read(resolve_raw(dir)?.join(name)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        },
        None => {
            ellmgate_local_storage::managed_paths::read_admin_file_strict(&machine_dir()?, name)
                .map_err(anyhow::Error::from)
        }
    }
}

pub fn read_admin_input(name: &str) -> anyhow::Result<Option<Vec<u8>>> {
    read_admin_input_from(development_override(), name)
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn resolve_raw(raw: PathBuf) -> anyhow::Result<PathBuf> {
    let absolute = if raw.is_absolute() {
        raw
    } else {
        std::env::current_dir()?.join(raw)
    };
    let resolved = lexical_normalize(&absolute);

    let lower = resolved.to_string_lossy().to_lowercase();
    let separator = std::path::MAIN_SEPARATOR;
    for prefix in forbidden() {
        if lower == prefix || lower.starts_with(&format!("{prefix}{separator}")) {
            anyhow::bail!(
                "managed config dir resolves to forbidden path: {}",
                resolved.display()
            );
        }
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_machine_and_user_folders_are_the_shared_resolvers() {
        assert_eq!(
            resolve_with(None, ellmgate_local_storage::managed_paths::machine_dir).unwrap(),
            ellmgate_local_storage::managed_paths::machine_dir().unwrap()
        );
        assert_eq!(
            resolve_with(None, ellmgate_local_storage::managed_paths::user_dir).unwrap(),
            ellmgate_local_storage::managed_paths::user_dir().unwrap()
        );
    }

    #[test]
    fn per_user_state_never_lands_in_the_machine_folder() {
        let user = resolve_with(None, ellmgate_local_storage::managed_paths::user_dir).unwrap();
        let machine =
            resolve_with(None, ellmgate_local_storage::managed_paths::machine_dir).unwrap();
        assert!(!user.starts_with(&machine));
    }

    #[test]
    fn a_development_override_points_both_scopes_at_one_folder() {
        let dir = std::env::temp_dir().join("ellmgate-tui-managed-override");
        assert_eq!(
            resolve_with(Some(dir.clone()), || anyhow::bail!("unused")).unwrap(),
            dir
        );
    }

    #[test]
    fn a_development_override_reads_admin_inputs_from_that_folder() {
        let dir =
            std::env::temp_dir().join(format!("ellmgate-tui-admin-input-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("ellmgate.json"), b"{}").unwrap();
        assert_eq!(
            read_admin_input_from(Some(dir.clone()), "ellmgate.json").unwrap(),
            Some(b"{}".to_vec())
        );
        assert_eq!(
            read_admin_input_from(Some(dir.clone()), "absent.json").unwrap(),
            None
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(not(debug_assertions))]
    #[test]
    fn a_release_build_reads_no_managed_dir_setting() {
        let _guard = crate::test_env_lock::lock();
        let names = [
            "ELLMGATE_MANAGED_CONFIG_DIR",
            "ELLMGATE_TEST_MANAGED_CONFIG_DIR",
        ];
        let previous: Vec<_> = names.iter().map(std::env::var_os).collect();
        for name in names {
            unsafe { std::env::set_var(name, "decoy") };
        }
        let override_dir = development_override();
        for (name, value) in names.iter().zip(previous) {
            match value {
                Some(value) => unsafe { std::env::set_var(name, value) },
                None => unsafe { std::env::remove_var(name) },
            }
        }
        assert_eq!(override_dir, None);
    }

    #[test]
    fn absolute_dir_is_preserved() {
        let dir = std::env::temp_dir().join("ellmgate-managed-test-xyz");
        assert_eq!(resolve_raw(dir.clone()).unwrap(), dir);
    }

    #[cfg(unix)]
    #[test]
    fn rejects_forbidden_root() {
        assert!(resolve_raw(PathBuf::from("/usr/evil")).is_err());
        assert!(resolve_raw(PathBuf::from("/etc/passwd")).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn rejects_forbidden_root() {
        assert!(resolve_raw(PathBuf::from("C:\\Windows\\System32\\evil")).is_err());
        assert!(resolve_raw(PathBuf::from("c:\\windows\\syswow64")).is_err());
        assert!(resolve_raw(PathBuf::from("C:\\Windows\\Temp\\..\\System32")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn rejects_forbidden_via_noncanonical_paths() {
        assert!(resolve_raw(PathBuf::from("/x/../bin")).is_err());
        assert!(resolve_raw(PathBuf::from("//etc/passwd")).is_err());
        assert!(resolve_raw(PathBuf::from("/etc/../etc/shadow")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn allows_lookalike_prefix_paths() {
        assert!(resolve_raw(PathBuf::from("/usrshare/ellmgate")).is_ok());
    }
}
