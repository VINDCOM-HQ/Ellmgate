use super::*;

#[cfg(unix)]
fn set_mode(path: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("helper mode");
}

#[cfg(unix)]
fn mark_executable(path: &Path) {
    set_mode(path, 0o755);
}

#[cfg(not(unix))]
fn mark_executable(path: &Path) {
    assert!(path.is_file(), "helper written");
}

#[cfg(unix)]
fn write_runnable_helper(path: &Path, script: &str) {
    crate::test_executable::install_executable_out_of_process(path, script);
}

#[cfg(not(unix))]
fn write_runnable_helper(path: &Path, script: &str) {
    std::fs::write(path, script).expect("write mock helper");
    mark_executable(path);
}

struct Fixture {
    directory: PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let directory = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join("discovery-fixtures")
            .join(format!("{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("fixture directory");
        let directory = std::fs::canonicalize(&directory).expect("canonical fixture directory");
        Self { directory }
    }

    fn keychain_dir(&self) -> PathBuf {
        let path = self.directory.join("keychain");
        std::fs::create_dir_all(&path).expect("keychain directory");
        path
    }

    fn mock_helper(&self, name: &str) -> PathBuf {
        let store = self.keychain_dir();
        let path = self.directory.join(name);
        let script = format!(
            "#!/bin/sh\nstore='{}'\ncase \"$1\" in\n\
             store) cat > \"$store/$2.$3\" ;;\n\
             load) [ -f \"$store/$2.$3\" ] || exit 4; cat \"$store/$2.$3\" ;;\n\
             delete) rm -f \"$store/$2.$3\" ;;\n\
             *) exit 2 ;;\nesac\n",
            store.display()
        );
        write_runnable_helper(&path, &script);
        path
    }

    fn discovery(&self, managed: bool, env_override: Option<PathBuf>) -> HelperDiscovery {
        HelperDiscovery {
            executable_dir: Some(self.directory.join("no-bundled-helper")),
            install_dir: None,
            env_override,
            managed,
            current_uid: current_uid(),
            trusted_owner_uid: current_uid(),
        }
    }
}

#[test]
fn the_bundled_helper_beside_the_binary_is_preferred_over_the_env_override() {
    let fixture = Fixture::new("prefers-bundled");
    let bundled_dir = fixture.directory.join("bundled");
    std::fs::create_dir_all(&bundled_dir).expect("bundled directory");
    let bundled = bundled_dir.join(HELPER_BINARY_NAME);
    std::fs::write(&bundled, "#!/bin/sh\nexit 0\n").expect("bundled helper");
    mark_executable(&bundled);
    let override_path = fixture.mock_helper("override-helper");

    let discovery = HelperDiscovery {
        executable_dir: Some(bundled_dir),
        install_dir: None,
        env_override: Some(override_path),
        managed: false,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    let resolved = discovery.resolve().expect("a helper resolves");
    assert_eq!(resolved.path(), bundled);
}

#[test]
fn the_env_override_is_honoured_only_when_the_agent_is_not_managed() {
    let fixture = Fixture::new("override-gating");
    let helper = fixture.mock_helper("override-helper");

    let unmanaged = fixture.discovery(false, Some(helper.clone()));
    assert!(unmanaged.env_override_allowed());
    assert_eq!(
        unmanaged.resolve().map(|found| found.path().to_path_buf()),
        Some(helper.clone())
    );

    let managed = fixture.discovery(true, Some(helper));
    assert!(!managed.env_override_allowed());
    assert!(managed.resolve().is_none());
}

#[test]
fn an_unsigned_bundled_helper_is_accepted_on_an_unmanaged_host() {
    let fixture = Fixture::new("unsigned-unmanaged");
    let bundled_dir = fixture.directory.join("bundled");
    std::fs::create_dir_all(&bundled_dir).expect("bundled directory");
    let bundled = bundled_dir.join(HELPER_BINARY_NAME);
    std::fs::write(&bundled, "#!/bin/sh\nexit 0\n").expect("bundled helper");
    mark_executable(&bundled);
    let discovery = HelperDiscovery {
        executable_dir: Some(bundled_dir),
        install_dir: None,
        env_override: None,
        managed: false,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    assert!(!discovery.is_managed());
    assert_eq!(
        discovery
            .try_resolve()
            .map(|found| found.path().to_path_buf()),
        Ok(bundled)
    );
}

#[test]
fn a_missing_helper_is_reported_as_not_found() {
    let fixture = Fixture::new("not-found");
    let discovery = fixture.discovery(false, Some(fixture.directory.join("absent")));
    assert_eq!(
        discovery
            .try_resolve()
            .map(|found| found.path().to_path_buf()),
        Err(DiscoveryFailure::NotFound)
    );
}

#[test]
fn an_unsigned_helper_on_a_managed_host_is_reported_as_a_rejected_signature() {
    let fixture = Fixture::new("rejected-signature");
    let bundled_dir = fixture.directory.join("bundled");
    std::fs::create_dir_all(&bundled_dir).expect("bundled directory");
    let bundled = bundled_dir.join(HELPER_BINARY_NAME);
    std::fs::write(
        &bundled,
        "#!/bin/sh
exit 0
",
    )
    .expect("bundled helper");
    mark_executable(&bundled);
    let discovery = HelperDiscovery {
        executable_dir: None,
        install_dir: Some(bundled_dir),
        env_override: None,
        managed: true,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    assert_eq!(
        discovery
            .try_resolve()
            .map(|found| found.path().to_path_buf()),
        Err(DiscoveryFailure::Rejected(TrustFailure::SignatureRejected))
    );
    assert!(discovery.resolve().is_none());
}

fn identity_of(path: &Path) -> FileIdentity {
    file_identity(path).expect("helper identity")
}

fn counting_rejection(
    calls: &std::cell::Cell<usize>,
) -> impl Fn(&Path) -> Result<(), TrustFailure> + '_ {
    move |_| {
        calls.set(calls.get() + 1);
        Err(TrustFailure::SignatureRejected)
    }
}

#[test]
fn a_rejected_signature_is_not_rechecked_for_the_same_file_within_the_window() {
    let fixture = Fixture::new("rejection-cache");
    let helper = fixture.mock_helper("helper");
    let verdicts = Mutex::new(SignatureVerdicts::default());
    let calls = std::cell::Cell::new(0);
    let now = std::time::Instant::now();
    for _ in 0..3 {
        assert_eq!(
            verify_signature_with(
                &verdicts,
                &helper,
                identity_of(&helper),
                now,
                counting_rejection(&calls)
            ),
            Err(TrustFailure::SignatureRejected)
        );
    }
    assert_eq!(calls.get(), 1);
}

#[test]
fn a_rejected_signature_is_rechecked_once_the_window_has_passed() {
    let fixture = Fixture::new("rejection-expiry");
    let helper = fixture.mock_helper("helper");
    let verdicts = Mutex::new(SignatureVerdicts::default());
    let calls = std::cell::Cell::new(0);
    let now = std::time::Instant::now();
    let _ = verify_signature_with(
        &verdicts,
        &helper,
        identity_of(&helper),
        now,
        counting_rejection(&calls),
    );
    let later = now + REJECTED_SIGNATURE_TTL;
    assert_eq!(
        verify_signature_with(
            &verdicts,
            &helper,
            identity_of(&helper),
            later,
            counting_rejection(&calls)
        ),
        Err(TrustFailure::SignatureRejected)
    );
    assert_eq!(calls.get(), 2);
}

#[test]
fn a_changed_file_is_always_rechecked_after_a_rejection() {
    let fixture = Fixture::new("rejection-change");
    let helper = fixture.mock_helper("helper");
    let verdicts = Mutex::new(SignatureVerdicts::default());
    let calls = std::cell::Cell::new(0);
    let now = std::time::Instant::now();
    let _ = verify_signature_with(
        &verdicts,
        &helper,
        identity_of(&helper),
        now,
        counting_rejection(&calls),
    );
    std::fs::write(
        &helper,
        "#!/bin/sh
exit 0
# replaced with a different size
",
    )
    .expect("replace helper");
    let accepted = verify_signature_with(&verdicts, &helper, identity_of(&helper), now, |_| {
        calls.set(calls.get() + 1);
        Ok(())
    });
    assert_eq!(accepted, Ok(()));
    assert_eq!(calls.get(), 2);
}

#[test]
fn an_accepted_signature_is_not_rechecked_until_the_file_changes() {
    let fixture = Fixture::new("acceptance-cache");
    let helper = fixture.mock_helper("helper");
    let verdicts = Mutex::new(SignatureVerdicts::default());
    let calls = std::cell::Cell::new(0);
    let now = std::time::Instant::now();
    let accept = |_: &Path| {
        calls.set(calls.get() + 1);
        Ok(())
    };
    assert_eq!(
        verify_signature_with(&verdicts, &helper, identity_of(&helper), now, accept),
        Ok(())
    );
    assert_eq!(
        verify_signature_with(
            &verdicts,
            &helper,
            identity_of(&helper),
            now + REJECTED_SIGNATURE_TTL,
            accept
        ),
        Ok(())
    );
    assert_eq!(calls.get(), 1);
}

#[cfg(unix)]
#[test]
fn a_tamperable_helper_is_never_resolved() {
    let fixture = Fixture::new("tamperable");
    let helper = fixture.mock_helper("override-helper");
    set_mode(&helper, 0o777);
    let discovery = fixture.discovery(false, Some(helper));
    assert!(discovery.resolve().is_none());
}

#[cfg(unix)]
#[test]
fn a_stored_secret_is_read_back_byte_for_byte_and_then_removed() {
    let fixture = Fixture::new("round-trip");
    let helper = fixture.mock_helper("override-helper");
    let discovery = fixture.discovery(false, Some(helper));
    let resolved = discovery.resolve().expect("a helper resolves");

    assert_eq!(resolved.load("svc", "acct").expect("load"), None);
    resolved
        .store("svc", "acct", b"\x00\x01\xfe\xff")
        .expect("store");
    assert_eq!(
        resolved.load("svc", "acct").expect("load"),
        Some(b"\x00\x01\xfe\xff".to_vec())
    );
    resolved.delete("svc", "acct").expect("delete");
    assert_eq!(resolved.load("svc", "acct").expect("load"), None);
}

#[cfg(unix)]
#[test]
fn an_unexpected_exit_code_is_an_error_rather_than_a_missing_item() {
    let fixture = Fixture::new("unexpected-exit");
    let path = fixture.directory.join("denying-helper");
    write_runnable_helper(&path, "#!/bin/sh\nexit 3\n");
    let discovery = fixture.discovery(false, Some(path));
    let resolved = discovery.resolve().expect("a helper resolves");

    assert!(matches!(
        resolved.load("svc", "acct"),
        Err(HelperError::Rejected {
            command: "load",
            code: 3
        })
    ));
    assert!(matches!(
        resolved.store("svc", "acct", b"secret"),
        Err(HelperError::Rejected {
            command: "store",
            code: 3
        })
    ));
}

#[cfg(target_os = "macos")]
#[test]
fn a_managed_host_rejects_a_helper_that_is_not_developer_id_signed() {
    let fixture = Fixture::new("managed-codesign");
    let bundled_dir = fixture.directory.join("bundled");
    std::fs::create_dir_all(&bundled_dir).expect("bundled directory");
    let bundled = bundled_dir.join(HELPER_BINARY_NAME);
    std::fs::write(&bundled, "#!/bin/sh\nexit 0\n").expect("bundled helper");
    mark_executable(&bundled);

    let discovery = HelperDiscovery {
        executable_dir: None,
        install_dir: Some(bundled_dir),
        env_override: None,
        managed: true,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    assert!(discovery.resolve().is_none());
}

#[cfg(not(debug_assertions))]
#[test]
fn a_release_build_treats_every_install_as_managed_and_ignores_the_helper_override() {
    let _guard = crate::test_env_lock::lock();
    let fixture = Fixture::new("release-override");
    let planted = fixture.mock_helper("planted-helper");
    const IGNORED_OVERRIDES: [&str; 2] =
        ["ELLMGATE_KEYCHAIN_HELPER", "ELLMGATE_MANAGED_CONFIG_DIR"];
    let previous: Vec<_> = IGNORED_OVERRIDES.iter().map(std::env::var_os).collect();
    for name in IGNORED_OVERRIDES {
        unsafe { std::env::set_var(name, &planted) };
    }
    let discovery = HelperDiscovery::from_process();
    let candidates = discovery.candidates();
    let resolved = discovery
        .try_resolve()
        .map(|found| found.path().to_path_buf());
    for (name, value) in IGNORED_OVERRIDES.iter().zip(previous) {
        match value {
            Some(value) => unsafe { std::env::set_var(name, value) },
            None => unsafe { std::env::remove_var(name) },
        }
    }
    assert!(discovery.is_managed());
    assert!(!discovery.env_override_allowed());
    assert_eq!(discovery.env_override, None);
    assert_eq!(discovery.trusted_owner_uid, 0);
    assert!(!candidates.contains(&planted));
    assert_ne!(resolved, Ok(planted));
}

#[cfg(debug_assertions)]
#[test]
fn a_debug_build_keeps_the_unmanaged_development_mode() {
    let discovery = HelperDiscovery::from_process();
    assert!(!discovery.is_managed());
    assert!(discovery.env_override_allowed());
}

#[cfg(unix)]
fn bundled_helper(fixture: &Fixture) -> (PathBuf, PathBuf) {
    let bundled_dir = fixture.directory.join("bundled");
    std::fs::create_dir_all(&bundled_dir).expect("bundled directory");
    let bundled = bundled_dir.join(HELPER_BINARY_NAME);
    std::fs::write(&bundled, "#!/bin/sh\nexit 0\n").expect("bundled helper");
    mark_executable(&bundled);
    (bundled_dir, bundled)
}

#[cfg(unix)]
#[test]
fn a_managed_host_refuses_a_helper_not_owned_by_the_trusted_owner() {
    let fixture = Fixture::new("managed-owner");
    let (bundled_dir, _) = bundled_helper(&fixture);
    let discovery = HelperDiscovery {
        executable_dir: None,
        install_dir: Some(bundled_dir),
        env_override: None,
        managed: true,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid().wrapping_add(1),
    };
    assert_eq!(
        discovery
            .try_resolve()
            .map(|found| found.path().to_path_buf()),
        Err(DiscoveryFailure::Rejected(TrustFailure::ForeignOwner))
    );
}

#[cfg(unix)]
#[test]
fn an_unmanaged_host_accepts_a_helper_owned_by_the_current_user() {
    let fixture = Fixture::new("unmanaged-owner");
    let (bundled_dir, bundled) = bundled_helper(&fixture);
    let discovery = HelperDiscovery {
        executable_dir: Some(bundled_dir),
        install_dir: None,
        env_override: None,
        managed: false,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid().wrapping_add(1),
    };
    assert_eq!(
        discovery
            .try_resolve()
            .map(|found| found.path().to_path_buf()),
        Ok(bundled)
    );
}

#[cfg(unix)]
#[test]
fn an_in_place_rewrite_that_restores_size_and_mtime_is_rechecked() {
    use std::io::Write;
    let fixture = Fixture::new("forged-identity");
    let helper = fixture.mock_helper("helper");
    let original = std::fs::metadata(&helper).expect("helper metadata");
    let original_modified = original.modified().expect("helper mtime");
    let verdicts = Mutex::new(SignatureVerdicts::default());
    let calls = std::cell::Cell::new(0);
    let now = std::time::Instant::now();
    let accept = |_: &Path| {
        calls.set(calls.get() + 1);
        Ok(())
    };
    assert_eq!(
        verify_signature_with(&verdicts, &helper, identity_of(&helper), now, accept),
        Ok(())
    );
    std::thread::sleep(Duration::from_millis(20));
    let forged_bytes = vec![b'#'; usize::try_from(original.len()).expect("helper length")];
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .open(&helper)
        .expect("open helper in place");
    file.write_all(&forged_bytes).expect("rewrite helper");
    file.set_modified(original_modified).expect("restore mtime");
    drop(file);
    let forged = std::fs::metadata(&helper).expect("forged metadata");
    assert_eq!(forged.len(), original.len());
    assert_eq!(forged.modified().expect("forged mtime"), original_modified);
    assert_eq!(
        verify_signature_with(&verdicts, &helper, identity_of(&helper), now, accept),
        Ok(())
    );
    assert_eq!(calls.get(), 2);
}

#[test]
fn the_package_install_folder_is_a_candidate_after_the_executable_folder() {
    let fixture = Fixture::new("install-dir");
    let executable_dir = fixture.directory.join("bin");
    let install_dir = fixture.directory.join("app");
    let discovery = HelperDiscovery {
        executable_dir: Some(executable_dir.clone()),
        install_dir: Some(install_dir.clone()),
        env_override: None,
        managed: false,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    assert_eq!(
        discovery.candidates(),
        vec![
            executable_dir.join(HELPER_BINARY_NAME),
            install_dir.join(HELPER_BINARY_NAME)
        ]
    );
}

#[test]
fn a_missing_helper_tells_the_user_to_install_the_package() {
    assert!(
        DiscoveryFailure::NotFound
            .reason()
            .contains("install the Ellmgate package from your administrator")
    );
}

#[cfg(unix)]
fn managed_discovery(executable_dir: PathBuf) -> HelperDiscovery {
    HelperDiscovery {
        executable_dir: None,
        install_dir: Some(executable_dir),
        env_override: None,
        managed: true,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    }
}

#[cfg(unix)]
#[test]
fn a_managed_host_refuses_a_helper_that_is_a_symlink() {
    let fixture = Fixture::new("managed-symlink");
    let (_, bundled) = bundled_helper(&fixture);
    let linked_dir = fixture.directory.join("linked");
    std::fs::create_dir_all(&linked_dir).expect("linked directory");
    std::os::unix::fs::symlink(&bundled, linked_dir.join(HELPER_BINARY_NAME)).expect("symlink");
    assert_eq!(
        managed_discovery(linked_dir)
            .try_resolve()
            .map(|found| found.path().to_path_buf()),
        Err(DiscoveryFailure::Rejected(TrustFailure::NotRegularFile))
    );
}

#[cfg(unix)]
#[test]
fn a_managed_host_refuses_a_hardlink_placed_in_a_writable_folder() {
    let fixture = Fixture::new("managed-hardlink");
    let (_, bundled) = bundled_helper(&fixture);
    let open_dir = fixture.directory.join("open");
    std::fs::create_dir_all(&open_dir).expect("open directory");
    std::fs::hard_link(&bundled, open_dir.join(HELPER_BINARY_NAME)).expect("hardlink");
    set_mode(&open_dir, 0o777);
    let outcome = managed_discovery(open_dir.clone())
        .try_resolve()
        .map(|found| found.path().to_path_buf());
    set_mode(&open_dir, 0o755);
    assert_eq!(
        outcome,
        Err(DiscoveryFailure::Rejected(
            TrustFailure::GroupOrWorldWritable
        ))
    );
}

#[cfg(unix)]
#[test]
fn a_helper_swapped_after_discovery_is_refused_before_it_runs() {
    let fixture = Fixture::new("swap-after-discovery");
    let helper = fixture.mock_helper("helper");
    let discovery = HelperDiscovery {
        executable_dir: None,
        install_dir: None,
        env_override: Some(helper.clone()),
        managed: false,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    let resolved = discovery.resolve().expect("a helper resolves");
    let replacement = fixture.directory.join("replacement");
    std::fs::write(&replacement, "#!/bin/sh\nexit 0\n").expect("replacement helper");
    set_mode(&replacement, 0o777);
    std::fs::rename(&replacement, &helper).expect("swap helper");
    assert!(matches!(
        resolved.load("svc", "acct"),
        Err(HelperError::Untrusted(TrustFailure::GroupOrWorldWritable))
    ));
}

#[test]
fn a_release_build_looks_only_in_the_root_only_machine_folder() {
    assert_eq!(
        MACOS_PACKAGE_INSTALL_DIR,
        "/Library/Application Support/ellmgate/bin"
    );
    let fixture = Fixture::new("release-candidates");
    let install_dir = fixture.directory.join("machine").join("bin");
    let discovery = HelperDiscovery {
        executable_dir: Some(fixture.directory.join("app")),
        install_dir: Some(install_dir.clone()),
        env_override: Some(fixture.directory.join("override")),
        managed: true,
        current_uid: current_uid(),
        trusted_owner_uid: current_uid(),
    };
    assert_eq!(
        discovery.candidates(),
        vec![install_dir.join(HELPER_BINARY_NAME)]
    );
}

#[cfg(unix)]
#[test]
fn the_folder_walk_accepts_the_package_layout_and_refuses_a_group_writable_applications_folder() {
    let fixture = Fixture::new("package-layout");
    let bin = fixture
        .directory
        .join("Library")
        .join("Application Support")
        .join("ellmgate")
        .join("bin");
    std::fs::create_dir_all(&bin).expect("package folders");
    let helper = bin.join(HELPER_BINARY_NAME);
    std::fs::write(&helper, "#!/bin/sh\nexit 0\n").expect("package helper");
    mark_executable(&helper);
    assert!(trusted_path::verify_executable(&helper, current_uid()).is_ok());

    let applications = fixture.directory.join("Applications");
    let bundle = applications
        .join("Ellmgate.app")
        .join("Contents")
        .join("MacOS");
    std::fs::create_dir_all(&bundle).expect("bundle folders");
    let bundled = bundle.join(HELPER_BINARY_NAME);
    std::fs::write(&bundled, "#!/bin/sh\nexit 0\n").expect("bundled helper");
    mark_executable(&bundled);
    set_mode(&applications, 0o775);
    let outcome = trusted_path::verify_executable(&bundled, current_uid());
    set_mode(&applications, 0o755);
    assert_eq!(outcome, Err(TrustFailure::GroupOrWorldWritable));
}
