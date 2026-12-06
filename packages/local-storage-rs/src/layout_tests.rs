use super::*;

fn scratch(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-layout-{name}-{}-{}",
        std::process::id(),
        crate::user_runtime::random_folder_name("").unwrap_or_default()
    ));
    std::fs::create_dir_all(&dir).expect("scratch folder");
    dir
}

fn with_test_home<T>(home: Option<&Path>, run: impl FnOnce() -> T) -> T {
    let _guard = crate::test_env_lock::lock();
    let previous = std::env::var_os(TEST_HOME_ENV);
    match home {
        Some(home) => unsafe { std::env::set_var(TEST_HOME_ENV, home) },
        None => unsafe { std::env::remove_var(TEST_HOME_ENV) },
    }
    let value = run();
    match previous {
        Some(value) => unsafe { std::env::set_var(TEST_HOME_ENV, value) },
        None => unsafe { std::env::remove_var(TEST_HOME_ENV) },
    }
    value
}

#[test]
fn every_folder_sits_directly_under_the_one_user_root() {
    let root = PathBuf::from("/accounts/someone/root");
    let layout = UserLayout::at(root.clone());
    for (folder, name) in [
        (&layout.storage, "storage"),
        (&layout.secure, "secure"),
        (&layout.state, "state"),
        (&layout.logs, "logs"),
        (&layout.cache, "cache"),
        (&layout.prefs, "prefs"),
        (&layout.tmp, "tmp"),
        (&layout.managed, "managed"),
        (&layout.sandbox_scratch, "managed-sandbox"),
    ] {
        assert_eq!(folder, &root.join(name));
    }
}

#[test]
fn the_user_root_under_a_home_follows_the_platform_convention() {
    let home = PathBuf::from("/accounts/someone");
    let expected = if cfg!(target_os = "windows") {
        home.join("AppData").join("Local").join("Ellmgate")
    } else if cfg!(target_os = "macos") {
        home.join("Library")
            .join("Application Support")
            .join("ellmgate")
    } else {
        home.join(".local").join("share").join("ellmgate")
    };
    assert_eq!(user_root_under(&home), expected);
}

#[test]
fn without_a_test_home_the_root_is_the_account_folder_not_the_environment() {
    let layout = with_test_home(None, UserLayout::resolve).expect("layout");
    assert_eq!(layout.root, crate::managed_paths::user_dir().expect("user"));
    assert!(layout.root.is_absolute());
}

#[test]
fn a_test_home_moves_the_user_root_and_the_machine_logs() {
    let home = scratch("home");
    let (user, machine) = with_test_home(Some(&home), || {
        (UserLayout::resolve(), MachineLayout::resolve())
    });
    assert_eq!(user.expect("user").root, user_root_under(&home));
    assert_eq!(machine.expect("machine").logs, home.join("machine-logs"));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_relative_test_home_is_ignored() {
    let layout =
        with_test_home(Some(Path::new("relative-home")), UserLayout::resolve).expect("layout");
    assert_eq!(layout.root, crate::managed_paths::user_dir().expect("user"));
}

#[test]
fn the_machine_log_folder_is_the_fixed_administrator_location() {
    let logs = with_test_home(None, machine_logs_dir).expect("logs");
    if cfg!(target_os = "macos") {
        assert_eq!(logs, PathBuf::from("/Library/Logs/Ellmgate"));
    } else if cfg!(target_os = "windows") {
        assert!(logs.ends_with(Path::new("Ellmgate").join("logs")));
        assert!(logs.is_absolute());
    } else {
        assert_eq!(logs, PathBuf::from("/var/log/ellmgate"));
    }
}

#[test]
fn the_account_id_is_a_stable_identifier_without_the_account_name() {
    let id = account_id().expect("account id");
    assert_eq!(id, account_id().expect("again"));
    assert!(valid_account_id(&id).is_ok());
    if let Ok(name) = crate::os_account::account_name() {
        assert_ne!(id, name);
    }
    if cfg!(target_os = "windows") {
        assert!(id.starts_with("S-1-"));
    } else {
        assert!(id.chars().all(|character| character.is_ascii_digit()));
    }
}

#[test]
fn account_ids_that_could_escape_the_log_folder_are_refused() {
    for bad in ["", "..", "a/b", "a\\b", "S-1-5\0", &"9".repeat(185)] {
        assert!(valid_account_id(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn a_missing_machine_log_folder_falls_back_to_the_private_user_logs() {
    let base = scratch("fallback");
    let user = UserLayout::at(base.join("root"));
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("missing"),
    };
    let chosen = client_log_dir_for(&user, &machine, "1000").expect("fallback");
    assert_eq!(
        chosen,
        ClientLogDir::UserFallback(user.logs.clone(), LogFallback::MachineFolderMissing)
    );
    assert!(chosen.is_fallback());
    assert!(user.logs.is_dir());
    assert!(!machine.logs.exists());
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn a_present_machine_log_folder_gets_a_private_per_account_subfolder() {
    let base = scratch("machine");
    let user = UserLayout::at(base.join("root"));
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    std::fs::create_dir_all(&machine.logs).expect("machine logs");
    let account = account_id().expect("account id");
    let chosen = client_log_dir_for(&user, &machine, &account).expect("machine");
    assert_eq!(chosen, ClientLogDir::Machine(machine.logs.join(&account)));
    assert!(!user.logs.exists());
    let again = client_log_dir_for(&user, &machine, &account).expect("reuse");
    assert_eq!(again, chosen);
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let mode = std::fs::metadata(chosen.path()).expect("metadata").mode();
        assert_eq!(mode & 0o777, 0o700);
    }
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(unix)]
#[test]
fn a_machine_log_folder_without_create_rights_falls_back_to_the_private_user_logs() {
    use std::os::unix::fs::PermissionsExt;

    if unsafe { libc::geteuid() } == 0 {
        return;
    }
    let base = scratch("denied");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    std::fs::create_dir_all(&machine.logs).expect("machine logs");
    std::fs::set_permissions(&machine.logs, std::fs::Permissions::from_mode(0o555))
        .expect("read only");
    let user = UserLayout::at(base.join("root"));
    let account = account_id().expect("account id");
    let chosen = client_log_dir_for(&user, &machine, &account).expect("fallback");
    assert_eq!(
        chosen,
        ClientLogDir::UserFallback(user.logs.clone(), LogFallback::OwnFolderUnavailable)
    );
    assert!(user.logs.is_dir());
    std::fs::set_permissions(&machine.logs, std::fs::Permissions::from_mode(0o755))
        .expect("restore");
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(target_os = "windows")]
#[test]
fn a_subfolder_this_account_cannot_open_is_treated_as_foreign_and_falls_back() {
    let base = scratch("foreign");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    let account = account_id().expect("account id");
    let own = machine.logs.join(&account);
    std::fs::create_dir_all(&own).expect("own folder");
    let locked = std::process::Command::new("icacls")
        .arg(&own)
        .args(["/inheritance:r", "/grant:r", "*S-1-5-18:F"])
        .output()
        .expect("icacls lock");
    assert!(locked.status.success(), "{locked:?}");
    let user = UserLayout::at(base.join("root"));
    let chosen = client_log_dir_for(&user, &machine, &account).expect("fallback");
    assert_eq!(
        chosen,
        ClientLogDir::UserFallback(user.logs.clone(), LogFallback::OwnFolderForeign)
    );
    assert_eq!(
        LogFallback::OwnFolderForeign.reason(),
        "machine_log_folder_foreign"
    );
    assert!(user.logs.is_dir());
    let _ = std::process::Command::new("icacls")
        .arg(&own)
        .args(["/reset"])
        .output();
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(target_os = "windows")]
#[test]
fn a_machine_log_folder_without_create_rights_falls_back_to_the_private_user_logs() {
    let base = scratch("denied");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    std::fs::create_dir_all(&machine.logs).expect("machine logs");
    let account = account_id().expect("account id");
    let deny = std::process::Command::new("icacls")
        .arg(&machine.logs)
        .args(["/deny", &format!("*{account}:(AD)")])
        .output()
        .expect("icacls deny");
    assert!(deny.status.success(), "{deny:?}");
    let user = UserLayout::at(base.join("root"));
    let chosen = client_log_dir_for(&user, &machine, &account).expect("fallback");
    assert_eq!(
        chosen,
        ClientLogDir::UserFallback(user.logs.clone(), LogFallback::OwnFolderUnavailable)
    );
    assert!(user.logs.is_dir());
    let _ = std::process::Command::new("icacls")
        .arg(&machine.logs)
        .args(["/remove:d", &format!("*{account}")])
        .output();
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(unix)]
#[test]
fn a_widened_subfolder_is_made_private_again() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};

    let base = scratch("widened");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    let account = account_id().expect("account id");
    let own = machine.logs.join(&account);
    std::fs::create_dir_all(&own).expect("own folder");
    std::fs::set_permissions(&own, std::fs::Permissions::from_mode(0o755)).expect("widen");
    let user = UserLayout::at(base.join("root"));
    client_log_dir_for(&user, &machine, &account).expect("claimed");
    assert_eq!(
        std::fs::metadata(&own).expect("metadata").mode() & 0o777,
        0o700
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(unix)]
#[test]
fn a_symlinked_subfolder_is_refused() {
    let base = scratch("symlink");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    std::fs::create_dir_all(&machine.logs).expect("machine logs");
    let elsewhere = base.join("elsewhere");
    std::fs::create_dir_all(&elsewhere).expect("elsewhere");
    let account = account_id().expect("account id");
    std::os::unix::fs::symlink(&elsewhere, machine.logs.join(&account)).expect("symlink");
    let user = UserLayout::at(base.join("root"));
    assert!(client_log_dir_for(&user, &machine, &account).is_err());
    assert!(!user.logs.exists());
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(unix)]
#[test]
fn a_subfolder_that_is_a_file_is_refused() {
    let base = scratch("file");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    std::fs::create_dir_all(&machine.logs).expect("machine logs");
    let account = account_id().expect("account id");
    std::fs::write(machine.logs.join(&account), b"x").expect("file");
    let user = UserLayout::at(base.join("root"));
    assert!(client_log_dir_for(&user, &machine, &account).is_err());
    let _ = std::fs::remove_dir_all(&base);
}

#[cfg(target_os = "windows")]
#[test]
fn the_windows_subfolder_is_owned_by_the_account_with_a_protected_private_acl() {
    let base = scratch("acl");
    let machine = MachineLayout {
        config: base.join("config"),
        logs: base.join("logs"),
    };
    std::fs::create_dir_all(&machine.logs).expect("machine logs");
    let account = account_id().expect("account id");
    let user = UserLayout::at(base.join("root"));
    let chosen = client_log_dir_for(&user, &machine, &account).expect("claimed");
    let output = std::process::Command::new("icacls")
        .arg(chosen.path())
        .output()
        .expect("icacls");
    let listing = String::from_utf8_lossy(&output.stdout).to_lowercase();
    assert!(!listing.contains("everyone"), "{listing}");
    assert!(!listing.contains("builtin\\users"), "{listing}");
    assert!(!listing.contains("creator owner"), "{listing}");
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn ensure_tmp_creates_a_private_folder() {
    let base = scratch("tmp");
    let layout = UserLayout::at(base.join("root"));
    let tmp = layout.ensure_tmp().expect("tmp");
    assert_eq!(tmp, layout.tmp);
    assert!(tmp.is_dir());
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(
            std::fs::metadata(&tmp).expect("metadata").mode() & 0o777,
            0o700
        );
    }
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn legacy_files_move_once_and_never_overwrite_new_state() {
    let base = scratch("migrate");
    let old = base.join("old").join("queue.json");
    let new = base.join("new").join("state").join("queue.json");
    std::fs::create_dir_all(old.parent().expect("parent")).expect("old folder");
    std::fs::write(&old, b"legacy").expect("old file");
    assert!(migrate_legacy_entry(&old, &new).expect("moved"));
    assert_eq!(std::fs::read(&new).expect("new file"), b"legacy");
    assert!(!old.exists());
    std::fs::write(&old, b"stale").expect("stale file");
    assert!(!migrate_legacy_entry(&old, &new).expect("kept"));
    assert_eq!(std::fs::read(&new).expect("new file"), b"legacy");
    assert!(!migrate_legacy_entry(&base.join("absent"), &base.join("target")).expect("absent"));
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn legacy_folders_move_with_their_contents() {
    let base = scratch("migrate-dir");
    let old = base.join("old").join("trust");
    let new = base.join("root").join("state").join("trust");
    std::fs::create_dir_all(&old).expect("old folder");
    std::fs::write(old.join("pin.json"), b"pin").expect("old file");
    assert!(migrate_legacy_entry(&old, &new).expect("moved"));
    assert_eq!(
        std::fs::read(new.join("pin.json")).expect("moved file"),
        b"pin"
    );
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn the_legacy_folders_are_the_old_dotfolders_under_the_home() {
    let home = PathBuf::from("/accounts/someone");
    assert_eq!(
        legacy_state_dir(&home),
        home.join(".local").join("state").join("ellmgate")
    );
    assert_eq!(
        legacy_config_dir(&home),
        home.join(".config").join("ellmgate")
    );
}

#[test]
fn the_log_folder_choice_reports_a_fallback_and_a_refusal_once() {
    let machine = client_log_folder_from(Ok(ClientLogDir::Machine(PathBuf::from("/m/1000"))));
    assert_eq!(machine.dir, Some(PathBuf::from("/m/1000")));
    assert_eq!(machine.notice, None);
    assert_eq!(machine.fallback, None);
    let fallback = client_log_folder_from(Ok(ClientLogDir::UserFallback(
        PathBuf::from("/u/logs"),
        LogFallback::MachineFolderMissing,
    )));
    assert_eq!(fallback.dir, Some(PathBuf::from("/u/logs")));
    assert_eq!(fallback.notice.as_deref(), Some(MACHINE_LOGS_MISSING));
    assert_eq!(fallback.fallback, Some(LogFallback::MachineFolderMissing));
    let unavailable = client_log_folder_from(Ok(ClientLogDir::UserFallback(
        PathBuf::from("/u/logs"),
        LogFallback::OwnFolderUnavailable,
    )));
    assert_eq!(
        unavailable.notice.as_deref(),
        Some(OWN_MACHINE_LOGS_UNAVAILABLE)
    );
    assert_eq!(
        unavailable.fallback.map(LogFallback::reason),
        Some("machine_log_folder_unavailable")
    );
    let foreign = client_log_folder_from(Ok(ClientLogDir::UserFallback(
        PathBuf::from("/u/logs"),
        LogFallback::OwnFolderForeign,
    )));
    assert_eq!(foreign.notice.as_deref(), Some(OWN_MACHINE_LOGS_FOREIGN));
    assert_eq!(
        foreign.fallback.map(LogFallback::reason),
        Some("machine_log_folder_foreign")
    );
    let refused = client_log_folder_from(Err(anyhow::anyhow!("refusing the per-user log folder")));
    assert_eq!(refused.dir, None);
    assert_eq!(refused.fallback, None);
    assert!(
        refused
            .notice
            .is_some_and(|notice| notice.contains("refusing"))
    );
}

#[cfg(unix)]
#[test]
fn the_account_id_is_the_effective_uid_and_a_borrowed_uid_is_refused() {
    assert_eq!(same_account(1000, 1000).expect("same"), 1000);
    assert!(same_account(1000, 0).is_err());
    assert!(same_account(0, 1000).is_err());
    let effective = unsafe { libc::geteuid() };
    assert_eq!(account_id().expect("account id"), effective.to_string());
}

#[test]
fn a_layout_without_an_absolute_root_is_refused_with_a_clear_reason() {
    let relative = UserLayout::for_home(Path::new(""));
    assert!(relative.root.is_relative());
    let refused = usable_layout(relative).expect_err("refused");
    assert!(refused.to_string().contains("refuses to start"));
    let home = std::env::temp_dir().join("ellmgate-layout-absolute");
    assert!(usable_layout(UserLayout::for_home(&home)).is_ok());
}

#[test]
fn the_required_layout_is_the_resolved_one() {
    let home = scratch("required");
    let required = with_test_home(Some(&home), require_user_layout).expect("layout");
    assert_eq!(required, UserLayout::for_home(&home));
    let _ = std::fs::remove_dir_all(&home);
}

#[test]
fn a_given_home_places_the_user_root_under_it_and_ignores_the_test_home() {
    let home = std::env::temp_dir().join("ellmgate-layout-given-home");
    let decoy = scratch("given-home-decoy");
    let given = with_test_home(Some(&decoy), || require_user_layout_under(&home)).expect("layout");
    assert_eq!(given, UserLayout::for_home(&home));
    assert!(given.root.starts_with(&home));
    let _ = std::fs::remove_dir_all(&decoy);
}

#[test]
fn a_relative_given_home_is_refused() {
    let refused = require_user_layout_under(Path::new("partition/home")).expect_err("refused");
    assert!(refused.to_string().contains("refuses to start"));
}

#[test]
fn the_sandbox_hides_every_trusted_folder_and_the_bridge_and_proxy_runs_stay_outside_tmp() {
    let layout = UserLayout::at(PathBuf::from("/accounts/someone/root"));
    for hidden in [STATE_DIR, SECURE_DIR, TMP_DIR, STORAGE_DIR, LOGS_DIR] {
        assert!(SANDBOX_HIDDEN_DIRS.contains(&hidden), "{hidden}");
    }
    assert!(!SANDBOX_HIDDEN_DIRS.contains(&MANAGED_SANDBOX_DIR));
    assert!(!SANDBOX_HIDDEN_DIRS.contains(&EGRESS_DIR));
    assert_eq!(layout.egress(), layout.root.join("egress"));
    assert_eq!(layout.netproxy_runs(), layout.state.join("netproxy"));
    assert!(!layout.netproxy_runs().starts_with(&layout.tmp));
}
