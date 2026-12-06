use std::ffi::CString;
use std::io::Write;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ellmgate_safe_remove::ScratchDir;

use super::super::*;
use crate::kek_envelope::{Kek, envelope_kek_id};
use crate::kek_file_policy::parse_key_material;
use crate::{Binding, SecureStore};

const ACCOUNT_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

struct Host {
    scratch: ScratchDir,
}

impl Host {
    fn new(name: &str) -> Self {
        let scratch = ScratchDir::new(name).expect("scratch");
        let host = Self { scratch };
        std::fs::create_dir(host.keys()).expect("keys dir");
        set_mode(&host.keys(), 0o700);
        host
    }

    fn keys(&self) -> PathBuf {
        self.scratch.path().join("keys")
    }

    fn data(&self) -> PathBuf {
        self.scratch.path().join("data")
    }

    fn write_key(&self, name: &str, bytes: &[u8], mode: u32) -> PathBuf {
        let path = self.keys().join(name);
        write_file(&path, bytes, mode);
        path
    }

    fn config(&self, kek: &Path) -> KekFileConfig {
        KekFileConfig::new(kek.to_path_buf(), self.data()).expect("config")
    }

    fn open(&self, kek: &Path) -> anyhow::Result<KekFile> {
        KekFile::open(self.config(kek))
    }

    fn valid(&self) -> PathBuf {
        self.write_key("kek", hex::encode([0x42u8; 32]).as_bytes(), 0o400)
    }

    fn kek_id(&self, kek: &Path) -> [u8; 8] {
        let bytes = std::fs::read(kek).expect("read kek");
        Kek::new(parse_key_material(&bytes).expect("kek")).id
    }

    fn wrapped_by(&self, account: &str) -> [u8; 8] {
        envelope_kek_id(&std::fs::read(self.wrapped(account)).expect("envelope")).expect("id")
    }

    fn wrapped(&self, account: &str) -> PathBuf {
        self.data()
            .join(WRAPPED_DIR)
            .join(format!("{account}{WRAPPED_DEK_SUFFIX}"))
    }
}

fn hex_key(byte: u8) -> Vec<u8> {
    hex::encode([byte; 32]).into_bytes()
}

fn write_file(path: &Path, bytes: &[u8], mode: u32) {
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .expect("create key file");
    file.write_all(bytes).expect("write key file");
    drop(file);
    set_mode(path, mode);
}

fn set_mode(path: &Path, mode: u32) {
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).expect("chmod");
}

fn refusal(result: anyhow::Result<KekFile>) -> String {
    match result {
        Ok(_) => String::from("accepted"),
        Err(error) => format!("{error:#}"),
    }
}

#[test]
fn an_owner_only_key_file_is_accepted() {
    let host = Host::new("kek-owner-0400");
    let kek = host.valid();
    assert!(host.open(&kek).is_ok());
    let owner_rw = host.write_key("owner-rw", &hex_key(0x24), 0o600);
    assert!(host.open(&owner_rw).is_ok());
    let raw = host.write_key("raw", &[0x24u8; 32], 0o400);
    assert!(refusal(host.open(&raw)).contains("64 hex characters"));
    let newline = host.write_key(
        "newline",
        format!("{}\n", hex::encode([0x24u8; 32])).as_bytes(),
        0o400,
    );
    assert!(host.open(&newline).is_ok());
}

#[test]
fn a_group_or_world_readable_key_file_is_refused() {
    let host = Host::new("kek-modes");
    for (name, mode) in [("w0444", 0o444), ("w0640", 0o640), ("w0660", 0o660)] {
        let kek = host.write_key(name, &hex_key(0x24), mode);
        assert!(
            refusal(host.open(&kek)).contains("permissions"),
            "mode {mode:o}"
        );
    }
}

#[test]
fn a_key_file_owned_by_another_group_and_readable_by_it_is_refused() {
    let host = Host::new("kek-other-group");
    let kek = host.write_key("kek", &hex_key(0x24), 0o640);
    let groups = supplementary_groups();
    let egid = unsafe { libc::getegid() };
    if let Some(other) = groups.into_iter().find(|group| *group != egid) {
        let path = CString::new(kek.as_os_str().as_bytes()).expect("path");
        assert_eq!(unsafe { libc::chown(path.as_ptr(), u32::MAX, other) }, 0);
    }
    assert!(refusal(host.open(&kek)).contains("permissions"));
}

fn supplementary_groups() -> Vec<libc::gid_t> {
    let count = unsafe { libc::getgroups(0, std::ptr::null_mut()) };
    let Ok(length) = usize::try_from(count) else {
        return Vec::new();
    };
    let mut groups = vec![0 as libc::gid_t; length];
    let filled = unsafe { libc::getgroups(count, groups.as_mut_ptr()) };
    groups.truncate(usize::try_from(filled).unwrap_or(0));
    groups
}

#[test]
fn a_symlinked_key_file_is_refused() {
    let host = Host::new("kek-symlink");
    let target = host.valid();
    let link = host.keys().join("link");
    std::os::unix::fs::symlink(&target, &link).expect("symlink");
    assert!(refusal(host.open(&link)).contains("symlink"));
}

#[test]
fn a_fifo_is_refused_without_blocking() {
    let host = Host::new("kek-fifo");
    let fifo = host.keys().join("fifo");
    let path = CString::new(fifo.as_os_str().as_bytes()).expect("path");
    assert_eq!(unsafe { libc::mkfifo(path.as_ptr(), 0o400) }, 0);
    assert!(refusal(host.open(&fifo)).contains("regular file"));
}

#[test]
fn a_directory_is_refused() {
    let host = Host::new("kek-directory");
    let directory = host.keys().join("dir");
    std::fs::create_dir(&directory).expect("dir");
    set_mode(&directory, 0o700);
    assert!(refusal(host.open(&directory)).contains("regular file"));
}

#[test]
fn a_key_of_the_wrong_length_or_all_zero_is_refused() {
    let host = Host::new("kek-length");
    for (name, bytes) in [
        ("short", vec![0x24u8; 31]),
        ("long", vec![0x24u8; 33]),
        ("zero", vec![0u8; 32]),
        ("zero-hex", "00".repeat(32).into_bytes()),
        ("huge", vec![0x41u8; 4096]),
        ("empty", Vec::new()),
    ] {
        let kek = host.write_key(name, &bytes, 0o400);
        assert!(host.open(&kek).is_err(), "accepted {name}");
    }
}

#[test]
fn a_key_inside_the_data_directory_is_refused() {
    let host = Host::new("kek-in-data");
    std::fs::create_dir(host.data()).expect("data");
    set_mode(&host.data(), 0o700);
    let inside = host.data().join("kek");
    write_file(&inside, &hex_key(0x24), 0o400);
    assert!(refusal(host.open(&inside)).contains("data directory"));
    let nested = host.data().join("nested");
    std::fs::create_dir(&nested).expect("nested");
    set_mode(&nested, 0o700);
    let deeper = nested.join("kek");
    write_file(&deeper, &hex_key(0x24), 0o400);
    assert!(refusal(host.open(&deeper)).contains("data directory"));
}

#[test]
fn a_group_or_world_writable_parent_is_refused() {
    let host = Host::new("kek-parent");
    let kek = host.valid();
    for mode in [0o770, 0o707, 0o777] {
        set_mode(&host.keys(), mode);
        assert!(
            refusal(host.open(&kek)).contains("directory"),
            "parent mode {mode:o}"
        );
    }
    set_mode(&host.keys(), 0o750);
    assert!(host.open(&kek).is_ok());
}

#[test]
fn a_missing_key_file_is_refused() {
    let host = Host::new("kek-missing");
    assert!(host.open(&host.keys().join("absent")).is_err());
}

#[test]
fn a_dek_is_created_once_wrapped_and_reused() {
    let host = Host::new("kek-roundtrip");
    let source = host.open(&host.valid()).expect("open");
    let first = source.dek(ACCOUNT_A, true).expect("create");
    let again = source.dek(ACCOUNT_A, false).expect("load");
    assert_eq!(*first, *again);
    assert_ne!(*first, [0u8; 32]);
    let other = source.dek(ACCOUNT_B, true).expect("other");
    assert_ne!(*first, *other);
    let wrapped = host.wrapped(ACCOUNT_A);
    let metadata = std::fs::symlink_metadata(&wrapped).expect("wrapped file");
    assert!(metadata.is_file());
    assert_eq!(metadata.permissions().mode() & 0o7777, 0o600);
    let bytes = std::fs::read(&wrapped).expect("read wrapped");
    assert!(!bytes.windows(32).any(|window| window == *first));
    let reopened = host.open(&host.keys().join("kek")).expect("reopen");
    assert_eq!(*reopened.dek(ACCOUNT_A, false).expect("reload"), *first);
}

#[test]
fn every_wrapped_account_is_listed_until_it_is_forgotten() {
    let host = Host::new("kek-accounts");
    let kek = host.valid();
    let source = host.open(&kek).expect("open");
    assert!(source.accounts().expect("accounts").is_empty());
    source.dek(ACCOUNT_A, true).expect("dek a");
    source.dek(ACCOUNT_B, true).expect("dek b");
    assert_eq!(
        source.accounts().expect("accounts"),
        vec![ACCOUNT_A.to_string(), ACCOUNT_B.to_string()]
    );
    source.forget_dek(ACCOUNT_A).expect("forget");
    assert_eq!(
        source.accounts().expect("accounts"),
        vec![ACCOUNT_B.to_string()]
    );
}

#[test]
fn concurrent_first_use_settles_on_one_dek() {
    let host = Arc::new(Host::new("kek-concurrent"));
    let kek = host.valid();
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let host = Arc::clone(&host);
            let kek = kek.clone();
            std::thread::spawn(move || {
                *host
                    .open(&kek)
                    .expect("open")
                    .dek(ACCOUNT_A, true)
                    .expect("dek")
            })
        })
        .collect();
    let keys: Vec<[u8; 32]> = workers
        .into_iter()
        .map(|worker| worker.join().expect("worker"))
        .collect();
    assert!(keys.windows(2).all(|pair| pair[0] == pair[1]));
    let stored = host
        .open(&kek)
        .expect("reopen")
        .dek(ACCOUNT_A, false)
        .expect("stored");
    assert_eq!(*stored, keys[0]);
}

#[test]
fn a_missing_dek_is_not_created_when_creation_is_not_allowed() {
    let host = Host::new("kek-no-create");
    let source = host.open(&host.valid()).expect("open");
    assert!(source.dek(ACCOUNT_A, false).is_err());
    assert!(!host.wrapped(ACCOUNT_A).exists());
}

#[test]
fn a_corrupted_wrapped_dek_fails_closed_and_is_never_replaced() {
    let host = Host::new("kek-corrupt");
    let source = host.open(&host.valid()).expect("open");
    source.dek(ACCOUNT_A, true).expect("create");
    let wrapped = host.wrapped(ACCOUNT_A);
    let mut bytes = std::fs::read(&wrapped).expect("read");
    let last = bytes.len() - 1;
    bytes[last] ^= 0x80;
    std::fs::write(&wrapped, &bytes).expect("corrupt");
    assert!(source.dek(ACCOUNT_A, true).is_err());
    assert_eq!(std::fs::read(&wrapped).expect("unchanged"), bytes);
    std::fs::write(&wrapped, b"").expect("truncate");
    assert!(source.dek(ACCOUNT_A, true).is_err());
    assert_eq!(std::fs::read(&wrapped).expect("still empty"), b"");
}

#[test]
fn a_wrapped_dek_moved_to_another_account_is_refused() {
    let host = Host::new("kek-moved");
    let source = host.open(&host.valid()).expect("open");
    source.dek(ACCOUNT_A, true).expect("create");
    std::fs::copy(host.wrapped(ACCOUNT_A), host.wrapped(ACCOUNT_B)).expect("copy");
    assert!(source.dek(ACCOUNT_B, true).is_err());
}

#[test]
fn a_symlinked_wrapped_dek_is_refused() {
    let host = Host::new("kek-wrapped-link");
    let source = host.open(&host.valid()).expect("open");
    source.dek(ACCOUNT_A, true).expect("create");
    std::os::unix::fs::symlink(host.wrapped(ACCOUNT_A), host.wrapped(ACCOUNT_B)).expect("symlink");
    assert!(source.dek(ACCOUNT_B, true).is_err());
}

#[test]
fn rotation_rewraps_every_dek_under_the_new_kek() {
    let host = Host::new("kek-rotate");
    let old = host.valid();
    let source = host.open(&old).expect("open");
    let first = source.dek(ACCOUNT_A, true).expect("a");
    let second = source.dek(ACCOUNT_B, true).expect("b");
    let new = host.write_key("kek-next", &hex_key(0x77), 0o400);
    let summary = KekFile::rewrap(host.data(), &old, &new).expect("rotate");
    assert_eq!(
        summary,
        RewrapSummary {
            rewrapped: 2,
            already_current: 0,
            remaining: 0
        }
    );
    let rotated = host.open(&new).expect("open new");
    assert_eq!(*rotated.dek(ACCOUNT_A, false).expect("a"), *first);
    assert_eq!(*rotated.dek(ACCOUNT_B, false).expect("b"), *second);
    assert!(source.dek(ACCOUNT_A, false).is_err());
    let rerun = KekFile::rewrap(host.data(), &old, &new).expect("idempotent");
    assert_eq!(
        rerun,
        RewrapSummary {
            rewrapped: 0,
            already_current: 2,
            remaining: 0
        }
    );
}

#[test]
fn an_interrupted_rotation_resumes_where_it_stopped() {
    let host = Host::new("kek-rotate-resume");
    let old = host.valid();
    let source = host.open(&old).expect("open");
    let first = source.dek(ACCOUNT_A, true).expect("a");
    let second = source.dek(ACCOUNT_B, true).expect("b");
    let new = host.write_key("kek-next", &hex_key(0x77), 0o400);
    let mut crash = || anyhow::bail!("simulated crash after one re-wrap");
    assert!(KekFile::rewrap_with(host.data(), &old, &new, &mut crash).is_err());
    let next_id = host.kek_id(&new);
    let under_new = [ACCOUNT_A, ACCOUNT_B]
        .iter()
        .filter(|account| host.wrapped_by(account) == next_id)
        .count();
    assert_eq!(under_new, 1);
    let resumed = KekFile::rewrap(host.data(), &old, &new).expect("resume");
    assert_eq!(
        resumed,
        RewrapSummary {
            rewrapped: 1,
            already_current: 1,
            remaining: 0
        }
    );
    let rotated = host.open(&new).expect("open new");
    assert_eq!(*rotated.dek(ACCOUNT_A, false).expect("a"), *first);
    assert_eq!(*rotated.dek(ACCOUNT_B, false).expect("b"), *second);
}

#[test]
fn rotation_refuses_the_same_kek_and_an_unsafe_new_kek() {
    let host = Host::new("kek-rotate-refused");
    let old = host.valid();
    let source = host.open(&old).expect("open");
    source.dek(ACCOUNT_A, true).expect("a");
    let same = host.write_key("same", &hex_key(0x42), 0o400);
    assert!(KekFile::rewrap(host.data(), &old, &same).is_err());
    let readable = host.write_key("readable", &hex_key(0x77), 0o644);
    assert!(KekFile::rewrap(host.data(), &old, &readable).is_err());
    assert!(source.dek(ACCOUNT_A, false).is_ok());
}

#[test]
fn rotation_reports_and_fails_on_a_dek_wrapped_by_an_unknown_kek() {
    let host = Host::new("kek-rotate-unknown");
    let old = host.valid();
    let source = host.open(&old).expect("open");
    let first = source.dek(ACCOUNT_A, true).expect("a");
    let stranger = host.write_key("stranger", &hex_key(0x55), 0o400);
    host.open(&stranger)
        .expect("stranger")
        .dek(ACCOUNT_B, true)
        .expect("b");
    let new = host.write_key("kek-next", &hex_key(0x77), 0o400);
    let error = KekFile::rewrap(host.data(), &old, &new).expect_err("incomplete");
    let incomplete = error.downcast_ref::<RewrapIncomplete>().expect("summary");
    assert_eq!(
        incomplete.0,
        RewrapSummary {
            rewrapped: 1,
            already_current: 0,
            remaining: 1
        }
    );
    let rotated = host.open(&new).expect("open new");
    assert_eq!(*rotated.dek(ACCOUNT_A, false).expect("a"), *first);
}

#[test]
fn a_missing_dek_names_the_bot_host_data_directory() {
    let host = Host::new("kek-missing-dek");
    let source = host.open(&host.valid()).expect("open");
    let error = source.dek(ACCOUNT_A, false).expect_err("missing");
    assert!(format!("{error:#}").contains("bot host data directory"));
}

#[test]
fn a_symlinked_directory_on_the_key_path_is_refused() {
    let host = Host::new("kek-symlinked-dir");
    host.valid();
    let alias = host.scratch.path().join("alias");
    std::os::unix::fs::symlink(host.keys(), &alias).expect("symlink");
    assert!(refusal(host.open(&alias.join("kek"))).contains("symlink"));
}

#[test]
fn a_data_directory_reached_through_a_symlink_is_still_recognised() {
    let host = Host::new("kek-data-alias");
    let kek = host.valid();
    let alias = host.scratch.path().join("data-alias");
    std::os::unix::fs::symlink(host.keys(), &alias).expect("symlink");
    let config = KekFileConfig::new(kek, alias).expect("config");
    assert!(refusal(KekFile::open(config)).contains("data directory"));
}

#[test]
fn a_key_beside_the_data_directory_in_one_of_its_ancestors_is_refused() {
    let host = Host::new("kek-data-ancestor");
    let volume = host.scratch.path().join("volume");
    std::fs::create_dir(&volume).expect("volume");
    set_mode(&volume, 0o700);
    let kek = volume.join("kek");
    write_file(&kek, &hex_key(0x24), 0o400);
    let beside = KekFileConfig::new(kek.clone(), volume.join("data")).expect("config");
    assert!(refusal(KekFile::open(beside)).contains("contains the bot host data directory"));
    let alias = host.scratch.path().join("data-link");
    std::os::unix::fs::symlink(volume.join("data"), &alias).expect("symlink");
    let through_alias = KekFileConfig::new(kek, alias).expect("config");
    assert!(refusal(KekFile::open(through_alias)).contains("contains the bot host data directory"));
}

#[test]
fn a_key_file_with_an_extended_acl_is_refused() {
    let host = Host::new("kek-acl");
    let kek = host.valid();
    let euid = unsafe { libc::geteuid() };
    let mut acl = 2u32.to_le_bytes().to_vec();
    for (tag, permissions, id) in [
        (0x01u16, 4u16, u32::MAX),
        (0x02, 4, euid.wrapping_add(1)),
        (0x04, 0, u32::MAX),
        (0x10, 0, u32::MAX),
        (0x20, 0, u32::MAX),
    ] {
        acl.extend_from_slice(&tag.to_le_bytes());
        acl.extend_from_slice(&permissions.to_le_bytes());
        acl.extend_from_slice(&id.to_le_bytes());
    }
    let path = CString::new(kek.as_os_str().as_bytes()).expect("path");
    let applied = unsafe {
        libc::setxattr(
            path.as_ptr(),
            c"system.posix_acl_access".as_ptr(),
            acl.as_ptr().cast(),
            acl.len(),
            0,
        )
    };
    if applied != 0 {
        let error = std::io::Error::last_os_error();
        assert_eq!(error.raw_os_error(), Some(libc::ENOTSUP), "{error}");
        return;
    }
    assert!(refusal(host.open(&kek)).contains("access control list"));
}

#[test]
#[ignore = "needs root; CI runs it under sudo"]
fn as_root_a_root_owned_group_read_only_key_is_accepted() {
    assert_eq!(unsafe { libc::geteuid() }, 0, "run this test as root");
    let host = Host::new("kek-root-0440");
    let kek = host.write_key("kek", &hex_key(0x24), 0o440);
    let path = CString::new(kek.as_os_str().as_bytes()).expect("path");
    let egid = unsafe { libc::getegid() };
    assert_eq!(unsafe { libc::chown(path.as_ptr(), 0, egid) }, 0);
    host.open(&kek).expect("a root-owned 0440 key is accepted");
    set_mode(&kek, 0o444);
    assert!(refusal(host.open(&kek)).contains("permissions"));
    set_mode(&kek, 0o440);
    if unsafe { libc::chown(path.as_ptr(), 0, egid.wrapping_add(4242)) } == 0 {
        assert!(refusal(host.open(&kek)).contains("permissions"));
    }
}

#[test]
fn forgetting_a_dek_removes_its_wrapped_copy() {
    let host = Host::new("kek-forget");
    let source = host.open(&host.valid()).expect("open");
    source.dek(ACCOUNT_A, true).expect("create");
    source.forget_dek(ACCOUNT_A).expect("forget");
    assert!(!host.wrapped(ACCOUNT_A).exists());
    assert!(source.dek(ACCOUNT_A, false).is_err());
    source.forget_dek(ACCOUNT_A).expect("forget again");
}

#[test]
fn secure_store_encrypts_under_a_kek_file_dek() {
    let host = Host::new("kek-store");
    let kek = host.valid();
    let root = host.scratch.path().join("store");
    let binding = Binding::local(String::from("bot-worker")).expect("binding");
    let store = SecureStore::open_with_source(
        root.clone(),
        binding.clone(),
        Arc::new(host.open(&kek).expect("open")),
    )
    .expect("store");
    store.write_bytes(&["record"], b"secret").expect("write");
    let reopened =
        SecureStore::open_with_source(root, binding, Arc::new(host.open(&kek).expect("reopen")))
            .expect("reopen store");
    assert_eq!(
        reopened.read_bytes(&["record"]).expect("read"),
        Some(b"secret".to_vec())
    );
}

#[test]
fn secure_store_data_survives_a_kek_rotation() {
    let host = Host::new("kek-store-rotate");
    let old = host.valid();
    let root = host.scratch.path().join("store");
    let binding = Binding::local(String::from("bot-replica:r1")).expect("binding");
    let store = SecureStore::open_with_source(
        root.clone(),
        binding.clone(),
        Arc::new(host.open(&old).expect("open")),
    )
    .expect("store");
    store
        .write_bytes(&["replica", "key"], b"seed")
        .expect("write");
    let new = host.write_key("kek-next", &hex_key(0x77), 0o400);
    KekFile::rewrap(host.data(), &old, &new).expect("rotate");
    let reopened = SecureStore::open_with_source(
        root.clone(),
        binding.clone(),
        Arc::new(host.open(&new).expect("open new")),
    )
    .expect("reopen under the new kek");
    assert_eq!(
        reopened.read_bytes(&["replica", "key"]).expect("read"),
        Some(b"seed".to_vec())
    );
    assert!(
        SecureStore::open_with_source(root, binding, Arc::new(host.open(&old).expect("old")))
            .is_err(),
        "the old kek no longer opens the store"
    );
}

const PROBE_TEST: &str =
    "kek_file::tests::linux::as_root_probe_opens_the_key_as_the_child_identity";
const PROBE_KEK: &str = "ELLMGATE_TEST_KEK_PROBE_KEK";
const PROBE_DATA: &str = "ELLMGATE_TEST_KEK_PROBE_DATA";
const PROBE_EXPECT: &str = "ELLMGATE_TEST_KEK_PROBE_EXPECT";
const NOBODY: u32 = 65534;
const POD_GROUP: u32 = 4242;

#[test]
#[ignore = "child process of the root-only Kubernetes-shaped test"]
fn as_root_probe_opens_the_key_as_the_child_identity() {
    let (Some(kek), Some(data), Some(expect)) = (
        std::env::var_os(PROBE_KEK),
        std::env::var_os(PROBE_DATA),
        std::env::var(PROBE_EXPECT).ok(),
    ) else {
        return;
    };
    let config = KekFileConfig::new(PathBuf::from(kek), PathBuf::from(data)).expect("config");
    let opened = KekFile::open(config);
    if expect == "accepted" {
        opened.expect("the engine in the pod group reads the key");
    } else {
        assert!(
            opened.is_err(),
            "an engine outside the pod group read the key"
        );
    }
}

fn chown(path: &Path, uid: u32, gid: u32) {
    let path = CString::new(path.as_os_str().as_bytes()).expect("path");
    assert_eq!(unsafe { libc::chown(path.as_ptr(), uid, gid) }, 0);
}

fn run_probe(probe: &Path, kek: &Path, data: &Path, gid: u32, expect: &str) -> bool {
    use std::os::unix::process::CommandExt;
    std::process::Command::new(probe)
        .args([PROBE_TEST, "--exact", "--ignored", "--test-threads=1"])
        .env(PROBE_KEK, kek)
        .env(PROBE_DATA, data)
        .env(PROBE_EXPECT, expect)
        .uid(NOBODY)
        .gid(gid)
        .status()
        .expect("run the probe")
        .success()
}

#[test]
#[ignore = "needs root; CI runs it under sudo"]
fn as_root_a_kubernetes_shaped_key_is_read_only_by_an_engine_in_the_pod_group() {
    assert_eq!(unsafe { libc::geteuid() }, 0, "run this test as root");
    let scratch = ScratchDir::new("kek-pod").expect("scratch");
    set_mode(scratch.path(), 0o755);
    let secrets = scratch.path().join("secrets");
    std::fs::create_dir(&secrets).expect("secrets");
    set_mode(&secrets, 0o755);
    let kek = secrets.join("kek");
    write_file(&kek, &hex_key(0x24), 0o440);
    chown(&kek, 0, POD_GROUP);
    let data = scratch.path().join("data");
    std::fs::create_dir(&data).expect("data");
    set_mode(&data, 0o700);
    chown(&data, NOBODY, POD_GROUP);
    let probe = scratch.path().join("probe");
    std::fs::copy(
        ellmgate_process_self::image_path().expect("test binary"),
        &probe,
    )
    .expect("copy");
    set_mode(&probe, 0o755);
    assert!(run_probe(&probe, &kek, &data, POD_GROUP, "accepted"));
    assert!(run_probe(&probe, &kek, &data, POD_GROUP + 1, "refused"));
}
