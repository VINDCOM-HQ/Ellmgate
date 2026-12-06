use super::*;
use crate::kek_envelope::{Kek, envelope_kek_id, unwrap_dek, wrap_dek};
use crate::kek_file_policy::{
    AclScope, FileOwnership, acl_permitted, directory_permitted, ownership_permitted,
    parse_key_material,
};

const EUID: u32 = 1000;
const EGID: u32 = 1000;
const OTHER_GID: u32 = 2000;
const ACCOUNT_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const ACCOUNT_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

fn ownership(uid: u32, gid: u32, mode: u32) -> FileOwnership {
    FileOwnership {
        uid,
        gid,
        mode: 0o100000 | mode,
    }
}

fn directory(uid: u32, mode: u32) -> FileOwnership {
    FileOwnership {
        uid,
        gid: EGID,
        mode: 0o040000 | mode,
    }
}

fn kek(byte: u8) -> Kek {
    Kek::new(zeroize::Zeroizing::new([byte; 32]))
}

fn acl(entries: &[(u16, u16)]) -> Vec<u8> {
    let mut blob = 2u32.to_le_bytes().to_vec();
    for (tag, permissions) in entries {
        blob.extend_from_slice(&tag.to_le_bytes());
        blob.extend_from_slice(&permissions.to_le_bytes());
        blob.extend_from_slice(&u32::MAX.to_le_bytes());
    }
    blob
}

#[test]
fn hex_key_material_is_accepted() {
    let hex = hex::encode([0xabu8; 32]);
    assert_eq!(
        *parse_key_material(hex.as_bytes()).expect("hex"),
        [0xabu8; 32]
    );
    let with_newline = format!("{hex}\n");
    assert_eq!(
        *parse_key_material(with_newline.as_bytes()).expect("hex with LF"),
        [0xabu8; 32]
    );
    let upper = hex.to_ascii_uppercase();
    assert_eq!(
        *parse_key_material(upper.as_bytes()).expect("upper-case hex"),
        [0xabu8; 32]
    );
}

#[test]
fn raw_bytes_are_refused_even_when_they_look_like_hex() {
    assert!(parse_key_material(&[7u8; 32]).is_err());
    assert!(parse_key_material("ab".repeat(16).as_bytes()).is_err());
    assert!(parse_key_material(&[0x41u8; 32]).is_err());
}

#[test]
fn malformed_key_material_is_refused() {
    let hex = hex::encode([0x11u8; 32]);
    let refused: Vec<Vec<u8>> = vec![
        Vec::new(),
        vec![7u8; 31],
        vec![7u8; 33],
        hex.as_bytes()[..63].to_vec(),
        format!("{hex}\r\n").into_bytes(),
        format!("{hex}\n\n").into_bytes(),
        format!("{hex} ").into_bytes(),
        format!("\n{hex}").into_bytes(),
        "zz".repeat(32).into_bytes(),
        "00".repeat(32).into_bytes(),
        format!("{}\n", "00".repeat(32)).into_bytes(),
    ];
    for material in refused {
        assert!(
            parse_key_material(&material).is_err(),
            "accepted {} bytes",
            material.len()
        );
    }
}

#[test]
fn owner_only_keys_and_root_group_read_only_keys_are_permitted() {
    for permitted in [
        ownership(EUID, EGID, 0o400),
        ownership(EUID, OTHER_GID, 0o400),
        ownership(EUID, EGID, 0o600),
        ownership(0, EGID, 0o440),
        ownership(0, EGID, 0o400),
    ] {
        assert!(
            ownership_permitted(&permitted, EUID, EGID).is_ok(),
            "refused {:o} {}:{}",
            permitted.mode,
            permitted.uid,
            permitted.gid
        );
    }
}

#[test]
fn every_other_ownership_and_mode_is_refused() {
    for refused in [
        ownership(EUID, EGID, 0o444),
        ownership(EUID, EGID, 0o440),
        ownership(EUID, EGID, 0o640),
        ownership(EUID, EGID, 0o660),
        ownership(EUID, EGID, 0o604),
        ownership(EUID, EGID, 0o4400),
        ownership(0, OTHER_GID, 0o640),
        ownership(0, OTHER_GID, 0o440),
        ownership(0, EGID, 0o640),
        ownership(0, EGID, 0o660),
        ownership(0, EGID, 0o444),
        ownership(0, EGID, 0o600),
        ownership(4242, EGID, 0o400),
        ownership(4242, EGID, 0o440),
    ] {
        assert!(
            ownership_permitted(&refused, EUID, EGID).is_err(),
            "permitted {:o} {}:{}",
            refused.mode,
            refused.uid,
            refused.gid
        );
    }
}

#[test]
fn a_root_process_still_needs_an_owner_only_or_root_group_read_only_key() {
    assert!(ownership_permitted(&ownership(0, 0, 0o400), 0, 0).is_ok());
    assert!(ownership_permitted(&ownership(0, 0, 0o440), 0, 0).is_ok());
    assert!(ownership_permitted(&ownership(0, 0, 0o640), 0, 0).is_err());
    assert!(ownership_permitted(&ownership(0, 0, 0o644), 0, 0).is_err());
}

#[test]
fn path_directories_must_be_owned_by_root_or_us_and_not_writable_by_others() {
    for permitted in [
        directory(0, 0o755),
        directory(0, 0o1777),
        directory(0, 0o1770),
        directory(EUID, 0o700),
        directory(EUID, 0o750),
        directory(EUID, 0o755),
    ] {
        assert!(
            directory_permitted(&permitted, EUID).is_ok(),
            "refused {:o} {}",
            permitted.mode,
            permitted.uid
        );
    }
    for refused in [
        directory(EUID, 0o770),
        directory(EUID, 0o707),
        directory(EUID, 0o1777),
        directory(0, 0o777),
        directory(0, 0o775),
        directory(4242, 0o700),
        directory(4242, 0o1755),
    ] {
        assert!(
            directory_permitted(&refused, EUID).is_err(),
            "permitted {:o} {}",
            refused.mode,
            refused.uid
        );
    }
}

#[test]
fn a_minimal_acl_is_permitted_everywhere() {
    let minimal = acl(&[(0x01, 6), (0x04, 4), (0x20, 0)]);
    assert!(acl_permitted(&minimal, AclScope::KeyFile).is_ok());
    assert!(acl_permitted(&minimal, AclScope::Directory).is_ok());
}

#[test]
fn a_key_file_with_any_extended_acl_entry_is_refused() {
    for extended in [
        acl(&[(0x01, 4), (0x02, 4), (0x04, 0), (0x10, 4), (0x20, 0)]),
        acl(&[(0x01, 4), (0x04, 0), (0x08, 0), (0x10, 0), (0x20, 0)]),
        acl(&[(0x01, 4), (0x04, 0), (0x10, 0), (0x20, 0)]),
    ] {
        let error = acl_permitted(&extended, AclScope::KeyFile).expect_err("refused");
        assert!(format!("{error:#}").contains("access control list"));
    }
}

#[test]
fn a_directory_acl_is_refused_only_when_a_named_entry_can_write() {
    let readable = acl(&[(0x01, 7), (0x02, 5), (0x04, 5), (0x10, 5), (0x20, 5)]);
    assert!(acl_permitted(&readable, AclScope::Directory).is_ok());
    let writable = acl(&[(0x01, 7), (0x08, 7), (0x04, 5), (0x10, 7), (0x20, 5)]);
    assert!(acl_permitted(&writable, AclScope::Directory).is_err());
}

#[test]
fn a_malformed_acl_fails_closed() {
    let mut wrong_version = acl(&[(0x01, 6), (0x04, 4), (0x20, 0)]);
    wrong_version[0] = 1;
    let truncated = acl(&[(0x01, 6), (0x04, 4), (0x20, 0)])[..10].to_vec();
    for malformed in [
        Vec::new(),
        vec![2, 0, 0],
        acl(&[]),
        wrong_version,
        truncated,
    ] {
        assert!(acl_permitted(&malformed, AclScope::KeyFile).is_err());
        assert!(acl_permitted(&malformed, AclScope::Directory).is_err());
    }
}

#[test]
fn a_wrapped_dek_round_trips_only_under_its_kek_and_account() {
    let current = kek(1);
    let dek = [9u8; 32];
    let envelope = wrap_dek(&current, ACCOUNT_A, &dek).expect("wrap");
    assert!(!envelope.windows(32).any(|window| window == dek));
    assert_eq!(
        *unwrap_dek(&current, ACCOUNT_A, &envelope).expect("unwrap"),
        dek
    );
    assert!(unwrap_dek(&kek(2), ACCOUNT_A, &envelope).is_err());
    assert!(unwrap_dek(&current, ACCOUNT_B, &envelope).is_err());
    let again = wrap_dek(&current, ACCOUNT_A, &dek).expect("wrap again");
    assert_ne!(envelope, again);
}

#[test]
fn a_corrupted_or_truncated_envelope_fails_closed() {
    let current = kek(1);
    let envelope = wrap_dek(&current, ACCOUNT_A, &[9u8; 32]).expect("wrap");
    for index in 0..envelope.len() {
        let mut corrupted = envelope.clone();
        corrupted[index] ^= 0x01;
        assert!(
            unwrap_dek(&current, ACCOUNT_A, &corrupted).is_err(),
            "accepted a flipped byte at {index}"
        );
    }
    for length in 0..envelope.len() {
        assert!(unwrap_dek(&current, ACCOUNT_A, &envelope[..length]).is_err());
    }
    let mut extended = envelope.clone();
    extended.push(0);
    assert!(unwrap_dek(&current, ACCOUNT_A, &extended).is_err());
}

#[test]
fn an_envelope_names_the_kek_that_wrapped_it() {
    let envelope = wrap_dek(&kek(1), ACCOUNT_A, &[9u8; 32]).expect("wrap");
    assert_eq!(envelope_kek_id(&envelope).expect("id"), kek(1).id);
    assert_ne!(kek(1).id, kek(2).id);
}

#[test]
fn accounts_must_be_storage_key_accounts() {
    let current = kek(1);
    for account in ["", "abc", "../escape", &"g".repeat(64), &"a".repeat(65)] {
        assert!(wrap_dek(&current, account, &[9u8; 32]).is_err());
    }
}

#[test]
fn the_config_needs_absolute_paths() {
    assert!(KekFileConfig::new(PathBuf::from("kek"), absolute_dir()).is_err());
    assert!(KekFileConfig::new(absolute_dir().join("kek"), PathBuf::from("data")).is_err());
}

fn absolute_dir() -> PathBuf {
    std::env::temp_dir()
}

#[cfg(not(target_os = "linux"))]
#[test]
fn a_kek_file_is_refused_outside_linux() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("kek-file-non-linux").expect("scratch");
    let config = KekFileConfig::new(
        scratch.path().join("keys").join("kek"),
        scratch.path().join("data"),
    )
    .expect("config");
    let error = KekFile::open(config).err().expect("refused");
    assert!(format!("{error:#}").contains("Linux"));
}

#[cfg(target_os = "linux")]
#[path = "kek_file_linux_tests.rs"]
mod linux;
