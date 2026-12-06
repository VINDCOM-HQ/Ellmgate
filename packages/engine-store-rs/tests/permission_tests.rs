#![allow(clippy::unwrap_used)]

mod common;

use std::path::{Path, PathBuf};

use common::*;
use ellmgate_engine_store::Store;

fn companions(root: &Path) -> Vec<PathBuf> {
    let db = Store::database_path(root);
    vec![
        db.clone(),
        PathBuf::from(format!("{}-wal", db.display())),
        PathBuf::from(format!("{}-shm", db.display())),
    ]
}

fn open_with_companions(root: &Path) -> Store {
    let mut store = open(root);
    create_session(&mut store, SESSION);
    append(&mut store, SESSION, b"x");
    for path in companions(root) {
        assert!(path.exists(), "{} missing", path.display());
    }
    store
}

#[cfg(unix)]
#[test]
fn the_database_and_its_companions_are_owner_only() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = ScratchDir::new("perm");
    let root = scratch.root();
    let _store = open_with_companions(&root);
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&root), 0o700);
    for path in companions(&root) {
        assert_eq!(mode(&path), 0o600, "{}", path.display());
    }
    assert_eq!(mode(&root.join(".store.lock")), 0o600);
}

#[cfg(unix)]
#[test]
fn an_existing_database_file_is_restricted_again_on_open() {
    use std::os::unix::fs::PermissionsExt;
    let scratch = ScratchDir::new("reperm");
    let root = scratch.root();
    drop(open(&root));
    let db = Store::database_path(&root);
    std::fs::set_permissions(&db, std::fs::Permissions::from_mode(0o644)).unwrap();
    drop(open(&root));
    assert_eq!(
        std::fs::metadata(&db).unwrap().permissions().mode() & 0o777,
        0o600
    );
}

#[cfg(unix)]
#[test]
fn a_symlinked_database_is_refused() {
    let scratch = ScratchDir::new("symlink");
    let root = scratch.root();
    std::fs::create_dir_all(&root).unwrap();
    let target = scratch.path().join("elsewhere.db");
    std::fs::write(&target, b"").unwrap();
    std::os::unix::fs::symlink(&target, Store::database_path(&root)).unwrap();
    assert!(Store::open(&root, cipher(), options()).is_err());
}

#[cfg(target_os = "windows")]
mod windows {
    use std::collections::BTreeSet;
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Authorization::{
        ConvertSecurityDescriptorToStringSecurityDescriptorW, ConvertSidToStringSidW,
    };
    use windows_sys::Win32::Security::{
        ACCESS_ALLOWED_ACE, ACL, CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, GetAce,
        GetFileSecurityW, GetSecurityDescriptorControl, GetSecurityDescriptorDacl,
        OBJECT_INHERIT_ACE, PSECURITY_DESCRIPTOR, SE_DACL_PROTECTED,
    };
    use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;
    use windows_sys::Win32::System::SystemServices::ACCESS_ALLOWED_ACE_TYPE;

    use super::*;

    const LOCAL_SYSTEM: &str = "S-1-5-18";
    const EVERYONE: &str = "S-1-1-0";
    const DIRECTORY_INHERITANCE: u32 = OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE;
    const NO_INHERITANCE: u32 = 0;

    #[derive(Debug, Clone, PartialEq, Eq)]
    struct Ace {
        sid: String,
        mask: u32,
        flags: u32,
    }

    struct Dacl {
        protected: bool,
        aces: Vec<Ace>,
        sddl: String,
    }

    fn security_descriptor(path: &Path) -> Vec<usize> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut size = 0;
        unsafe {
            GetFileSecurityW(
                wide.as_ptr(),
                DACL_SECURITY_INFORMATION,
                null_mut(),
                0,
                &mut size,
            );
        }
        assert!(size > 0, "{}", path.display());
        let mut buffer = vec![0usize; (size as usize).div_ceil(std::mem::size_of::<usize>())];
        assert_ne!(
            unsafe {
                GetFileSecurityW(
                    wide.as_ptr(),
                    DACL_SECURITY_INFORMATION,
                    buffer.as_mut_ptr().cast(),
                    size,
                    &mut size,
                )
            },
            0
        );
        buffer
    }

    fn take_wide_text(text: *mut u16) -> String {
        let mut length = 0;
        while unsafe { *text.add(length) } != 0 {
            length += 1;
        }
        let value =
            String::from_utf16(unsafe { std::slice::from_raw_parts(text, length) }).unwrap();
        unsafe {
            LocalFree(text.cast());
        }
        value
    }

    fn sddl_of(descriptor: PSECURITY_DESCRIPTOR) -> String {
        let mut text = null_mut();
        assert_ne!(
            unsafe {
                ConvertSecurityDescriptorToStringSecurityDescriptorW(
                    descriptor,
                    1,
                    DACL_SECURITY_INFORMATION,
                    &mut text,
                    null_mut(),
                )
            },
            0
        );
        take_wide_text(text)
    }

    fn ace_at(acl: *const ACL, index: u32, sddl: &str) -> Ace {
        let mut raw = null_mut();
        assert_ne!(unsafe { GetAce(acl, index, &mut raw) }, 0, "{sddl}");
        let allowed = raw.cast::<ACCESS_ALLOWED_ACE>();
        let header = unsafe { (*allowed).Header };
        assert_eq!(u32::from(header.AceType), ACCESS_ALLOWED_ACE_TYPE, "{sddl}");
        let mut text = null_mut();
        assert_ne!(
            unsafe {
                ConvertSidToStringSidW(
                    std::ptr::addr_of_mut!((*allowed).SidStart).cast(),
                    &mut text,
                )
            },
            0,
            "{sddl}"
        );
        Ace {
            sid: take_wide_text(text),
            mask: unsafe { (*allowed).Mask },
            flags: u32::from(header.AceFlags),
        }
    }

    fn dacl(path: &Path) -> Dacl {
        let mut buffer = security_descriptor(path);
        let descriptor: PSECURITY_DESCRIPTOR = buffer.as_mut_ptr().cast();
        let sddl = sddl_of(descriptor);
        let mut control = 0u16;
        let mut revision = 0u32;
        assert_ne!(
            unsafe { GetSecurityDescriptorControl(descriptor, &mut control, &mut revision) },
            0,
            "{sddl}"
        );
        let mut present = 0;
        let mut defaulted = 0;
        let mut acl: *mut ACL = null_mut();
        assert_ne!(
            unsafe {
                GetSecurityDescriptorDacl(descriptor, &mut present, &mut acl, &mut defaulted)
            },
            0,
            "{sddl}"
        );
        assert!(present != 0 && !acl.is_null(), "{}: {sddl}", path.display());
        let count = u32::from(unsafe { (*acl).AceCount });
        let aces = (0..count).map(|index| ace_at(acl, index, &sddl)).collect();
        Dacl {
            protected: control & SE_DACL_PROTECTED != 0,
            aces,
            sddl,
        }
    }

    fn current_user_sid() -> String {
        let output = std::process::Command::new("whoami")
            .args(["/user", "/fo", "csv", "/nh"])
            .output()
            .unwrap();
        let text = String::from_utf8(output.stdout).unwrap();
        text.trim()
            .rsplit(',')
            .next()
            .unwrap()
            .trim_matches('"')
            .to_owned()
    }

    fn full_access(sid: &str, flags: u32) -> Ace {
        Ace {
            sid: sid.to_owned(),
            mask: FILE_ALL_ACCESS,
            flags,
        }
    }

    fn assert_owner_only(path: &Path, protected: bool) {
        let found = dacl(path);
        if protected {
            assert!(found.protected, "{}: {}", path.display(), found.sddl);
        }
        assert_eq!(found.aces.len(), 2, "{}: {}", path.display(), found.sddl);
        let sids: BTreeSet<String> = found.aces.iter().map(|ace| ace.sid.clone()).collect();
        let expected: BTreeSet<String> = [current_user_sid(), LOCAL_SYSTEM.to_owned()]
            .into_iter()
            .collect();
        assert_eq!(sids, expected, "{}: {}", path.display(), found.sddl);
    }

    fn assert_protected_aces(path: &Path, expected: &[Ace]) {
        let found = dacl(path);
        assert!(found.protected, "{}: {}", path.display(), found.sddl);
        assert_eq!(found.aces, expected, "{}: {}", path.display(), found.sddl);
    }

    #[test]
    fn the_root_and_database_dacls_are_exactly_owner_and_system_full_access() {
        let scratch = ScratchDir::new("dacl-exact");
        let root = scratch.root();
        let _store = open_with_companions(&root);
        let sid = current_user_sid();
        let directory = [
            full_access(&sid, DIRECTORY_INHERITANCE),
            full_access(LOCAL_SYSTEM, DIRECTORY_INHERITANCE),
        ];
        let file = [
            full_access(&sid, NO_INHERITANCE),
            full_access(LOCAL_SYSTEM, NO_INHERITANCE),
        ];
        assert_protected_aces(&root, &directory);
        assert_protected_aces(&Store::database_path(&root), &file);
        assert_protected_aces(&root.join(".store.lock"), &file);
    }

    #[test]
    fn a_loosened_database_dacl_is_restricted_again_on_open() {
        let scratch = ScratchDir::new("dacl-reopen");
        let root = scratch.root();
        drop(open(&root));
        let db = Store::database_path(&root);
        let granted = std::process::Command::new("icacls")
            .arg(&db)
            .args(["/grant", "*S-1-1-0:(R)"])
            .output()
            .unwrap();
        assert!(granted.status.success());
        assert!(dacl(&db).aces.iter().any(|ace| ace.sid == EVERYONE));
        drop(open(&root));
        assert_owner_only(&db, true);
    }

    #[test]
    fn the_root_database_and_lock_carry_a_protected_owner_only_dacl() {
        let scratch = ScratchDir::new("dacl");
        let root = scratch.root();
        let _store = open_with_companions(&root);
        assert_owner_only(&root, true);
        assert_owner_only(&Store::database_path(&root), true);
        assert_owner_only(&root.join(".store.lock"), true);
    }

    #[test]
    fn the_wal_and_shm_companions_inherit_only_the_owner_and_system() {
        let scratch = ScratchDir::new("dacl-wal");
        let root = scratch.root();
        let _store = open_with_companions(&root);
        for path in companions(&root).into_iter().skip(1) {
            assert_owner_only(&path, false);
        }
    }
}
