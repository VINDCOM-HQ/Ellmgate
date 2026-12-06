use std::path::{Path, PathBuf};

use super::read_protected_file;

const LIMIT: u64 = 64 * 1024;

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let root = std::env::temp_dir().join(format!(
            "ellmgate-machine-trust-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&root).expect("temp dir");
        #[cfg(unix)]
        let root = std::fs::canonicalize(&root).expect("canonical temp dir");
        Self(root)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn assert_untrusted_owner_or_writer(message: &str) {
    assert!(
        message.contains("not owned by") || message.contains("writable by"),
        "{message}"
    );
}

fn rejection(path: &Path) -> String {
    match read_protected_file(path, LIMIT) {
        Ok(found) => panic!(
            "{} was trusted: {:?}",
            path.display(),
            found.map(|bytes| bytes.len())
        ),
        Err(error) => format!("{error:#}"),
    }
}

#[test]
fn smoke_a_file_the_current_user_owns_is_never_trusted() {
    let temp = TempDir::new("user-owned");
    let file = temp.path().join("enrollment-record.json");
    std::fs::write(&file, "{}").expect("file");
    assert_untrusted_owner_or_writer(&rejection(&file));
}

#[test]
fn a_missing_file_or_directory_is_reported_as_absent() {
    let temp = TempDir::new("missing");
    assert_eq!(
        read_protected_file(&temp.path().join("absent.json"), LIMIT).expect("absent"),
        None,
        "nothing exists to trust, whatever the ancestors allow"
    );
    assert_eq!(
        read_protected_file(&temp.path().join("absent").join("record.json"), LIMIT)
            .expect("absent"),
        None
    );
    let system_missing = system_dir().join("ellmgate-machine-trust-absent.json");
    assert_eq!(
        read_protected_file(&system_missing, LIMIT).expect("absent"),
        None
    );
    let deeper = system_dir()
        .join("ellmgate-machine-trust-absent")
        .join("record.json");
    assert_eq!(read_protected_file(&deeper, LIMIT).expect("absent"), None);
}

#[test]
fn relative_paths_and_parent_segments_are_refused() {
    assert!(read_protected_file(Path::new("relative/record.json"), LIMIT).is_err());
    let traversal = system_dir().join("..").join("record.json");
    assert!(read_protected_file(&traversal, LIMIT).is_err());
}

#[test]
fn an_administrator_owned_system_file_is_trusted_and_size_limited() {
    let file = system_file();
    let bytes = read_protected_file(&file, LIMIT)
        .expect("system file is trusted")
        .expect("system file exists");
    assert!(!bytes.is_empty());
    let message = format!(
        "{:#}",
        read_protected_file(&file, 1).expect_err("one byte limit")
    );
    assert!(message.contains("too large"), "{message}");
}

#[cfg(all(unix, not(target_os = "macos")))]
fn system_dir() -> PathBuf {
    PathBuf::from("/etc")
}

#[cfg(target_os = "macos")]
fn system_dir() -> PathBuf {
    PathBuf::from("/private/etc")
}

#[cfg(unix)]
fn system_file() -> PathBuf {
    system_dir().join("hosts")
}

#[cfg(target_os = "windows")]
fn system_dir() -> PathBuf {
    windows_root().join("System32").join("drivers").join("etc")
}

#[cfg(target_os = "windows")]
fn system_file() -> PathBuf {
    system_dir().join("hosts")
}

#[cfg(target_os = "windows")]
fn windows_root() -> PathBuf {
    std::env::var_os("SystemRoot")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(r"C:\Windows"))
}

#[test]
fn only_the_initial_user_namespace_identity_map_is_accepted() {
    use super::is_identity_uid_map;
    assert!(is_identity_uid_map("         0          0 4294967295\n"));
    assert!(!is_identity_uid_map("         0       1000          1\n"));
    assert!(!is_identity_uid_map("         0     100000      65536\n"));
    assert!(!is_identity_uid_map(
        "         0          0 4294967295\n         1          1 1\n"
    ));
    assert!(!is_identity_uid_map(""));
}

#[cfg(unix)]
mod unix {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn smoke_a_world_writable_file_under_the_temp_directory_is_refused() {
        let temp = TempDir::new("world-writable");
        let file = temp.path().join("enrollment-record.json");
        std::fs::write(&file, "{}").expect("file");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o666)).expect("chmod");
        assert!(read_protected_file(&file, LIMIT).is_err());
    }

    #[test]
    fn smoke_a_symlink_under_the_temp_directory_is_refused() {
        let temp = TempDir::new("symlink");
        let link = temp.path().join("hosts");
        std::os::unix::fs::symlink("/etc/hosts", &link).expect("symlink");
        assert!(read_protected_file(&link, LIMIT).is_err());
        let dir_link = temp.path().join("etc");
        std::os::unix::fs::symlink("/etc", &dir_link).expect("dir symlink");
        assert!(read_protected_file(&dir_link.join("hosts"), LIMIT).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_root_owned_system_symlink_on_the_path_is_still_refused() {
        let link_is_symlink = std::fs::symlink_metadata("/etc")
            .expect("etc")
            .file_type()
            .is_symlink();
        assert!(link_is_symlink);
        assert!(read_protected_file(Path::new("/etc/hosts"), LIMIT).is_err());
        assert!(read_protected_file(&system_file(), LIMIT).is_ok());
    }

    #[test]
    fn owner_and_mode_rules_reject_non_root_and_group_or_other_writable_entries() {
        use super::super::platform::{Entry, check_entry};
        let root_dir = Entry {
            uid: 0,
            mode: 0o040755,
        };
        assert!(check_entry(&root_dir, true).is_ok());
        assert!(
            check_entry(
                &Entry {
                    uid: 501,
                    ..root_dir
                },
                true
            )
            .is_err()
        );
        assert!(
            check_entry(
                &Entry {
                    mode: 0o040775,
                    ..root_dir
                },
                true
            )
            .is_err()
        );
        assert!(
            check_entry(
                &Entry {
                    mode: 0o040757,
                    ..root_dir
                },
                true
            )
            .is_err()
        );
        assert!(
            check_entry(
                &Entry {
                    mode: 0o041777,
                    ..root_dir
                },
                true
            )
            .is_err()
        );
        let root_file = Entry {
            uid: 0,
            mode: 0o100644,
        };
        assert!(check_entry(&root_file, false).is_ok());
        assert!(check_entry(&root_file, true).is_err());
        assert!(check_entry(&root_dir, false).is_err());
        assert!(
            check_entry(
                &Entry {
                    mode: 0o100664,
                    ..root_file
                },
                false
            )
            .is_err()
        );
    }
}

#[cfg(target_os = "windows")]
mod windows {
    use super::*;
    use crate::machine_trust::platform::{Ace, AceKind, Scope, evaluate};
    use crate::machine_trust::{PolicyValue, read_protected_policy};

    const SYSTEM: &str = "S-1-5-18";
    const ADMINISTRATORS: &str = "S-1-5-32-544";
    const USERS: &str = "S-1-5-32-545";
    const READ: u32 = 0x0012_00a9;
    const FULL: u32 = 0x001f_01ff;

    fn ace(sid: &str, mask: u32) -> Ace {
        Ace {
            kind: AceKind::Allow,
            inherit_only: false,
            mask,
            sid: sid.to_string(),
        }
    }

    fn admin_only(extra: Vec<Ace>) -> Vec<Ace> {
        let mut aces = vec![
            ace(SYSTEM, FULL),
            ace(ADMINISTRATORS, FULL),
            ace(USERS, READ),
        ];
        aces.extend(extra);
        aces
    }

    #[test]
    fn descriptor_rules_accept_only_administrator_controlled_objects() {
        let aces = admin_only(vec![]);
        assert!(evaluate(SYSTEM, Some(&aces), Scope::File).is_ok());
        assert!(evaluate(ADMINISTRATORS, Some(&aces), Scope::Parent).is_ok());
        assert!(evaluate(USERS, Some(&aces), Scope::File).is_err());
        assert!(evaluate(SYSTEM, None, Scope::File).is_err());

        let user_write = admin_only(vec![ace(USERS, 0x0000_0002)]);
        assert!(evaluate(SYSTEM, Some(&user_write), Scope::File).is_err());
        assert!(evaluate(SYSTEM, Some(&user_write), Scope::Parent).is_err());
        assert!(evaluate(SYSTEM, Some(&user_write), Scope::Ancestor).is_ok());

        let delete_child = admin_only(vec![ace(USERS, 0x0000_0040)]);
        assert!(evaluate(SYSTEM, Some(&delete_child), Scope::Ancestor).is_err());
        let write_dac = admin_only(vec![ace(USERS, 0x0004_0000)]);
        assert!(evaluate(SYSTEM, Some(&write_dac), Scope::Ancestor).is_err());

        let inherit_only = admin_only(vec![Ace {
            inherit_only: true,
            ..ace(USERS, FULL)
        }]);
        assert!(evaluate(SYSTEM, Some(&inherit_only), Scope::File).is_ok());
        let denied = admin_only(vec![Ace {
            kind: AceKind::Deny,
            ..ace(USERS, FULL)
        }]);
        assert!(evaluate(SYSTEM, Some(&denied), Scope::File).is_ok());
        let unknown = admin_only(vec![Ace {
            kind: AceKind::Other,
            ..ace(USERS, READ)
        }]);
        assert!(evaluate(SYSTEM, Some(&unknown), Scope::File).is_err());
    }

    #[test]
    fn a_junction_on_the_path_is_refused() {
        let temp = TempDir::new("junction");
        let junction = temp.path().join("etc");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(system_dir())
            .output()
            .expect("mklink");
        assert!(status.status.success(), "{status:?}");
        let message = rejection(&junction.join("hosts"));
        assert!(
            message.contains("not owned by")
                || message.contains("writable by")
                || message.contains("reparse point"),
            "{message}"
        );
        let handle = crate::machine_trust::platform::open(&junction, true)
            .expect("open junction")
            .expect("junction exists");
        let refused = crate::machine_trust::platform::reject_reparse_point(&handle, true)
            .expect_err("a junction is a reparse point");
        assert!(format!("{refused:#}").contains("reparse point"));
    }

    #[test]
    fn smoke_a_copied_file_under_the_user_profile_is_refused() {
        let temp = TempDir::new("writable-parent");
        let copy = temp.path().join("hosts");
        std::fs::copy(system_file(), &copy).expect("copy");
        assert_untrusted_owner_or_writer(&rejection(&copy));
    }

    #[test]
    fn network_and_device_paths_are_refused_before_anything_is_opened() {
        for path in [
            r"\\server\share\Ellmgate\Machine\enrollment-record.json",
            r"\\?\UNC\server\share\enrollment-record.json",
            r"\\.\pipe\enrollment-record.json",
        ] {
            let message = format!(
                "{:#}",
                read_protected_file(Path::new(path), LIMIT).expect_err("non-local path")
            );
            assert!(message.contains("local fixed volume"), "{path}: {message}");
        }
        assert!(crate::machine_trust::platform::require_local_fixed_volume(&system_file()).is_ok());
    }

    #[test]
    fn program_data_comes_from_the_known_folder_not_the_environment() {
        let _guard = crate::test_env_lock::lock();
        let previous = std::env::var_os("ProgramData");
        let known = crate::machine_trust::program_data_dir().expect("known folder");
        assert!(known.is_absolute());
        assert!(
            known
                .to_string_lossy()
                .to_ascii_lowercase()
                .ends_with("programdata"),
            "{}",
            known.display()
        );
        assert_eq!(std::env::var_os("ProgramData"), previous);
    }

    #[test]
    fn a_held_directory_cannot_be_renamed_while_the_check_runs() {
        let temp = TempDir::new("hold-directory");
        let held = temp.path().join("held");
        std::fs::create_dir_all(&held).expect("dir");
        let handle = crate::machine_trust::platform::open(&held, true)
            .expect("open")
            .expect("exists");
        assert!(std::fs::rename(&held, temp.path().join("moved")).is_err());
        drop(handle);
        assert!(std::fs::rename(&held, temp.path().join("moved")).is_ok());
    }

    #[test]
    fn a_registry_symbolic_link_is_refused() {
        use windows_sys::Win32::System::Registry::{
            HKEY, HKEY_CURRENT_USER, KEY_ALL_ACCESS, REG_LINK, REG_OPTION_CREATE_LINK,
            REG_OPTION_VOLATILE, RegCloseKey, RegCreateKeyExW, RegSetValueExW,
        };
        let mut random = [0u8; 6];
        getrandom::getrandom(&mut random).expect("random");
        let subkey = format!(r"Software\EllmgateMachineTrustLink-{}", hex::encode(random));
        let wide = |value: &str| value.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let mut key: HKEY = std::ptr::null_mut();
        let created = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                wide(&subkey).as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_VOLATILE | REG_OPTION_CREATE_LINK,
                KEY_ALL_ACCESS,
                std::ptr::null(),
                &mut key,
                std::ptr::null_mut(),
            )
        };
        assert_eq!(created, 0);
        let target: Vec<u16> = r"\REGISTRY\MACHINE\SOFTWARE\Policies"
            .encode_utf16()
            .collect();
        let name = wide("SymbolicLinkValue");
        let set = unsafe {
            RegSetValueExW(
                key,
                name.as_ptr(),
                0,
                REG_LINK,
                target.as_ptr().cast(),
                u32::try_from(target.len() * 2).expect("size"),
            )
        };
        let refused = crate::machine_trust::platform::open_policy_key(HKEY_CURRENT_USER, &subkey);
        unsafe {
            windows_sys::Win32::System::Registry::RegDeleteKeyW(key, wide("").as_ptr());
            RegCloseKey(key);
        }
        assert_eq!(set, 0);
        let message = format!("{:#}", refused.err().expect("a link is refused"));
        assert!(message.contains("symbolic link"), "{message}");
    }

    #[test]
    fn machine_policy_is_read_from_an_administrator_controlled_key() {
        let values = read_protected_policy(
            r"SYSTEM\CurrentControlSet\Control\ComputerName\ComputerName",
            &["ComputerName", "Missing"],
        )
        .expect("protected key")
        .expect("key exists");
        assert!(
            matches!(values.get("ComputerName"), Some(PolicyValue::Text(name)) if !name.is_empty())
        );
        assert!(!values.contains_key("Missing"));
    }

    #[test]
    fn machine_policy_with_a_non_administrator_writer_is_refused() {
        let error = read_protected_policy(
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion",
            &["ProductName"],
        )
        .expect_err("a service account can set values here");
        assert!(format!("{error:#}").contains("writable by"), "{error:#}");
    }

    #[test]
    fn a_policy_that_exists_only_for_the_current_user_is_ignored() {
        use windows_sys::Win32::System::Registry::{
            HKEY, HKEY_CURRENT_USER, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RegCloseKey,
            RegCreateKeyExW, RegDeleteTreeW, RegSetValueExW,
        };
        let mut random = [0u8; 6];
        getrandom::getrandom(&mut random).expect("random");
        let subkey = format!(r"Software\EllmgateMachineTrustTest-{}", hex::encode(random));
        let wide = |value: &str| value.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
        let subkey_wide = wide(&subkey);
        let mut key: HKEY = std::ptr::null_mut();
        let created = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey_wide.as_ptr(),
                0,
                std::ptr::null(),
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                std::ptr::null(),
                &mut key,
                std::ptr::null_mut(),
            )
        };
        assert_eq!(created, 0);
        let name = wide("ConsoleUrl");
        let value = wide("https://user-chosen.example");
        let bytes = u32::try_from(value.len() * 2).expect("size");
        let set =
            unsafe { RegSetValueExW(key, name.as_ptr(), 0, REG_SZ, value.as_ptr().cast(), bytes) };
        unsafe { RegCloseKey(key) };
        let read = read_protected_policy(&subkey, &["ConsoleUrl"]);
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, subkey_wide.as_ptr()) };
        assert_eq!(set, 0);
        assert_eq!(read.expect("read"), None);
    }
}
