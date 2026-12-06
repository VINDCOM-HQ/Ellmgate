use super::*;

#[test]
fn only_our_own_engine_may_answer_the_socket() {
    assert!(peer_allowed(501, Some(4242), 501, Some(4242)));
    assert!(peer_allowed(501, Some(4242), 501, None));
    assert!(peer_allowed(501, None, 501, None));
    assert!(!peer_allowed(502, Some(4242), 501, Some(4242)));
    assert!(!peer_allowed(501, Some(4243), 501, Some(4242)));
    assert!(!peer_allowed(501, None, 501, Some(4242)));
    assert!(!peer_allowed(0, Some(4242), 501, None));
}

#[test]
fn runtime_folder_names_are_long_random_and_prefixed() {
    let first = random_folder_name("ellmgate-desktop-").expect("name");
    let second = random_folder_name("ellmgate-desktop-").expect("name");
    assert_ne!(first, second);
    let suffix = first.strip_prefix("ellmgate-desktop-").expect("prefix");
    assert_eq!(suffix.len(), 32);
    assert!(suffix.bytes().all(|byte| byte.is_ascii_hexdigit()));
}

#[cfg(unix)]
mod unix {
    use std::os::unix::fs::PermissionsExt;
    use std::path::PathBuf;

    use super::*;

    fn scratch(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-user-runtime-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700)).expect("mode");
        dir
    }

    #[test]
    fn a_private_folder_we_own_is_accepted_as_the_base() {
        let dir = scratch("private");
        assert_eq!(private_folder(&dir), Some(dir.clone()));
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o750)).expect("mode");
        assert_eq!(private_folder(&dir), None);
        let link = dir.with_extension("link");
        let _ = std::fs::remove_file(&link);
        std::os::unix::fs::symlink(&dir, &link).expect("link");
        assert_eq!(private_folder(&link), None);
        let _ = std::fs::remove_file(&link);
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(private_folder(std::path::Path::new("relative")), None);
    }

    #[test]
    fn the_base_comes_from_the_operating_system_or_tmp() {
        let _guard = crate::test_env_lock::lock();
        let previous = std::env::var_os("XDG_RUNTIME_DIR");
        let decoy = scratch("decoy");
        unsafe { std::env::set_var("XDG_RUNTIME_DIR", &decoy) };
        let base = user_runtime_base();
        match previous {
            Some(value) => unsafe { std::env::set_var("XDG_RUNTIME_DIR", value) },
            None => unsafe { std::env::remove_var("XDG_RUNTIME_DIR") },
        }
        let _ = std::fs::remove_dir_all(&decoy);
        assert_ne!(base, decoy);
        assert!(base.is_absolute());
    }

    #[test]
    fn a_runtime_folder_is_created_private_and_never_reused() {
        let base = scratch("create");
        let dir = create_private_runtime_dir(&base, "ellmgate-test-").expect("dir");
        let metadata = std::fs::symlink_metadata(&dir).expect("metadata");
        assert!(metadata.is_dir());
        assert_eq!(metadata.permissions().mode() & 0o777, 0o700);
        assert!(dir.starts_with(&base));
        let second = create_private_runtime_dir(&base, "ellmgate-test-").expect("second");
        assert_ne!(dir, second);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn creation_fails_when_the_base_is_missing() {
        let base = scratch("missing").join("absent");
        assert!(create_private_runtime_dir(&base, "ellmgate-test-").is_err());
    }
}
