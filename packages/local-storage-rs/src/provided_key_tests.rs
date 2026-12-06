use std::fs::File;
use std::io::{Cursor, Write};
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::sync::Arc;

use ellmgate_safe_remove::ScratchDir;
use hkdf::Hkdf;
use sha2::Sha256;

use super::*;
use crate::{Binding, KeySource, SecureStore};

const ACCOUNT_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const KEY: [u8; 32] = [0x31; 32];

type Identity = (libc::dev_t, libc::ino_t);

fn identity(fd: RawFd) -> Option<Identity> {
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd, &mut stat) } != 0 {
        return None;
    }
    Some((stat.st_dev, stat.st_ino))
}

fn pipe() -> (OwnedFd, OwnedFd) {
    let mut fds = [0 as libc::c_int; 2];
    assert_eq!(unsafe { libc::pipe(fds.as_mut_ptr()) }, 0);
    unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) }
}

fn piped(bytes: &[u8]) -> OwnedFd {
    let (read, write) = pipe();
    let mut writer = File::from(write);
    writer.write_all(bytes).expect("write");
    drop(writer);
    read
}

struct Consumed {
    key: anyhow::Result<ProvidedKey>,
    raw: RawFd,
    before: Identity,
}

fn consume(fd: OwnedFd) -> Consumed {
    let raw = fd.as_raw_fd();
    let before = identity(raw).expect("identity");
    Consumed {
        key: ProvidedKey::from_fd(fd),
        raw,
        before,
    }
}

fn assert_closed(consumed: &Consumed) {
    assert_ne!(
        identity(consumed.raw),
        Some(consumed.before),
        "the key descriptor is still open"
    );
}

#[test]
fn a_key_from_a_pipe_is_read_once_and_the_descriptor_is_closed() {
    let consumed = consume(piped(&KEY));
    assert!(consumed.key.is_ok());
    assert_closed(&consumed);
}

#[test]
fn the_descriptor_is_closed_even_when_the_key_is_refused() {
    for bytes in [
        vec![0x31u8; 31],
        vec![0x31u8; 33],
        Vec::new(),
        vec![0u8; 32],
    ] {
        let consumed = consume(piped(&bytes));
        assert!(consumed.key.is_err(), "accepted {} bytes", bytes.len());
        assert_closed(&consumed);
    }
}

#[test]
fn a_key_from_a_socket_is_accepted() {
    let (ours, theirs) = std::os::unix::net::UnixStream::pair().expect("pair");
    let mut writer = theirs;
    writer.write_all(&KEY).expect("write");
    drop(writer);
    let consumed = consume(OwnedFd::from(ours));
    assert!(consumed.key.is_ok());
    assert_closed(&consumed);
}

#[cfg(target_os = "linux")]
#[test]
fn a_key_from_a_memfd_is_accepted_whatever_its_offset() {
    let raw = unsafe { libc::memfd_create(c"worker-dek".as_ptr(), libc::MFD_CLOEXEC) };
    assert!(raw >= 0);
    let fd = unsafe { OwnedFd::from_raw_fd(raw) };
    let mut file = File::from(fd);
    file.write_all(&KEY).expect("write");
    let consumed = consume(OwnedFd::from(file));
    assert!(consumed.key.is_ok());
    assert_closed(&consumed);
}

#[cfg(target_os = "linux")]
#[test]
fn a_sealed_memfd_is_accepted() {
    let raw = unsafe {
        libc::memfd_create(
            c"worker-dek-sealed".as_ptr(),
            libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING,
        )
    };
    assert!(raw >= 0);
    let mut file = File::from(unsafe { OwnedFd::from_raw_fd(raw) });
    file.write_all(&KEY).expect("write");
    let seals = libc::F_SEAL_SHRINK | libc::F_SEAL_GROW | libc::F_SEAL_WRITE | libc::F_SEAL_SEAL;
    assert_eq!(unsafe { libc::fcntl(raw, libc::F_ADD_SEALS, seals) }, 0);
    let consumed = consume(OwnedFd::from(file));
    assert!(consumed.key.is_ok());
    assert_closed(&consumed);
}

#[cfg(target_os = "linux")]
#[test]
fn a_named_tmpfs_file_is_refused_and_closed() {
    let scratch = ScratchDir::new_in(std::path::Path::new("/dev/shm"), "provided-key-shm")
        .expect("scratch on tmpfs");
    let path = scratch.path().join("dek");
    std::fs::write(&path, KEY).expect("write");
    let consumed = consume(OwnedFd::from(File::open(&path).expect("open")));
    let error = consumed.key.as_ref().err().expect("refused");
    assert!(format!("{error:#}").contains("pipe, a socket or a memfd"));
    assert_closed(&consumed);
}

#[test]
fn a_regular_file_is_refused_and_closed() {
    let scratch = ScratchDir::new("provided-key-file").expect("scratch");
    let path = scratch.path().join("dek");
    std::fs::write(&path, KEY).expect("write");
    let consumed = consume(OwnedFd::from(File::open(&path).expect("open")));
    let error = consumed.key.as_ref().err().expect("refused");
    assert!(format!("{error:#}").contains("pipe, a socket or a memfd"));
    assert_closed(&consumed);
}

#[test]
fn a_write_only_descriptor_is_refused_and_closed() {
    let (read, write) = pipe();
    let consumed = consume(write);
    let error = consumed.key.as_ref().err().expect("refused");
    assert!(format!("{error:#}").contains("not readable"));
    assert_closed(&consumed);
    drop(read);
}

#[test]
fn the_read_buffer_is_zeroized_whatever_the_outcome() {
    let mut scratch = [0xffu8; SCRATCH_LEN];
    let key = read_key_into(&mut Cursor::new(KEY.to_vec()), &mut scratch).expect("key");
    assert_eq!(*key, KEY);
    assert_eq!(scratch, [0u8; SCRATCH_LEN]);
    let mut scratch = [0xffu8; SCRATCH_LEN];
    assert!(read_key_into(&mut Cursor::new(vec![0x31u8; 40]), &mut scratch).is_err());
    assert_eq!(scratch, [0u8; SCRATCH_LEN]);
    let mut scratch = [0xffu8; SCRATCH_LEN];
    assert!(read_key_into(&mut Cursor::new(vec![0x31u8; 5]), &mut scratch).is_err());
    assert_eq!(scratch, [0u8; SCRATCH_LEN]);
}

fn provided() -> ProvidedKey {
    ProvidedKey::from_fd(piped(&KEY)).expect("key")
}

#[test]
fn each_account_gets_its_own_derived_key() {
    let key = provided();
    let first = key.load_or_create(ACCOUNT_A, false).expect("a");
    assert_eq!(*first, *key.load_or_create(ACCOUNT_A, true).expect("again"));
    let second = key.load_or_create(ACCOUNT_B, false).expect("b");
    assert_ne!(*first, *second);
    assert_ne!(*first, KEY);
    assert!(key.load_or_create("not-an-account", true).is_err());
}

#[test]
fn the_derived_key_is_the_first_hkdf_expand_block() {
    let key = provided();
    for account in [ACCOUNT_A, ACCOUNT_B] {
        let info = [DERIVE_LABEL, b"\0".as_slice(), account.as_bytes()].concat();
        let mut expected = [0u8; 32];
        Hkdf::<Sha256>::from_prk(&KEY)
            .expect("prk")
            .expand(&info, &mut expected)
            .expect("expand");
        assert_eq!(
            *key.load_or_create(account, false).expect("derive"),
            expected
        );
    }
}

#[test]
fn a_worker_cannot_forget_its_provided_key() {
    assert!(provided().forget(ACCOUNT_A).is_err());
}

#[test]
fn secure_store_opens_with_a_provided_key() {
    let scratch = ScratchDir::new("provided-key-store").expect("scratch");
    let root = scratch.path().join("store");
    let binding = Binding::local(String::from("bot-worker")).expect("binding");
    let source = || -> Arc<dyn KeySource> { Arc::new(provided()) };
    let store =
        SecureStore::open_with_source(root.clone(), binding.clone(), source()).expect("store");
    store.write_bytes(&["turn"], b"secret").expect("write");
    let reopened = SecureStore::open_with_source(root, binding, source()).expect("reopen");
    assert_eq!(
        reopened.read_bytes(&["turn"]).expect("read"),
        Some(b"secret".to_vec())
    );
}
