use super::acl::owner_only_bytes;
use super::sid::{Sid, user_sid_from_token_user};
use super::{current_user, restrict_handle};

fn whoami_sid() -> String {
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

#[test]
fn the_current_user_sid_matches_the_operating_system() {
    assert_eq!(current_user().unwrap().to_string(), whoami_sid());
}

#[test]
fn sids_render_like_convert_sid_to_string_sid() {
    assert_eq!(Sid::local_system().unwrap().to_string(), "S-1-5-18");
    let user = Sid::from_parts(5, &[21, 1, 2, 3, 1001]).unwrap();
    assert_eq!(user.to_string(), "S-1-5-21-1-2-3-1001");
    let wide = Sid::from_parts(0x1_0000_0000, &[7]).unwrap();
    assert_eq!(wide.to_string(), "S-1-0x000100000000-7");
    assert_eq!(Sid::parse(user.as_bytes()).unwrap(), user);
}

#[test]
fn malformed_sids_are_refused() {
    assert!(Sid::parse(&[]).is_err());
    assert!(Sid::parse(&[2, 0, 0, 0, 0, 0, 0, 5]).is_err());
    assert!(Sid::parse(&[1, 16, 0, 0, 0, 0, 0, 5]).is_err());
    assert!(Sid::parse(&[1, 1, 0, 0, 0, 0, 0, 5, 18, 0]).is_err());
    assert!(Sid::from_parts(5, &[0; 16]).is_err());
    assert!(Sid::from_parts(1 << 48, &[]).is_err());
}

fn token_buffer(offset: usize, sid: &Sid) -> (Vec<u8>, usize) {
    let base = 0x1000usize;
    let pointer = (base + offset).to_ne_bytes();
    let padding = vec![0u8; offset - pointer.len()];
    let bytes = pointer
        .into_iter()
        .chain(padding)
        .chain(sid.as_bytes().iter().copied())
        .collect();
    (bytes, base)
}

#[test]
fn the_token_user_sid_must_lie_inside_the_returned_buffer() {
    let sid = Sid::from_parts(5, &[21, 9, 1001]).unwrap();
    let header = 2 * std::mem::size_of::<usize>();
    let (bytes, base) = token_buffer(header, &sid);
    assert_eq!(
        user_sid_from_token_user(&bytes, base, bytes.len(), header).unwrap(),
        sid
    );
    assert!(user_sid_from_token_user(&bytes, base, bytes.len() - 1, header).is_err());
    assert!(user_sid_from_token_user(&bytes, base, bytes.len() + 1, header).is_err());
    assert!(user_sid_from_token_user(&bytes, base + 1, bytes.len(), header).is_err());
    assert!(user_sid_from_token_user(&bytes, base, bytes.len(), header + 1).is_err());
    assert!(user_sid_from_token_user(&bytes, base + 0x10_0000, bytes.len(), header).is_err());
}

#[test]
fn the_owner_only_dacl_has_exactly_the_owner_and_system() {
    let owner = Sid::from_parts(5, &[21, 1, 2, 3, 1001]).unwrap();
    let system = Sid::local_system().unwrap();
    let bytes = owner_only_bytes(&owner, &system, true).unwrap();
    let owner_ace = 8 + owner.as_bytes().len();
    let system_ace = 8 + system.as_bytes().len();
    assert_eq!(bytes.len(), 8 + owner_ace + system_ace);
    assert_eq!(&bytes[..8], &[2, 0, bytes.len() as u8, 0, 2, 0, 0, 0]);
    assert_eq!(
        &bytes[8..16],
        &[0, 3, owner_ace as u8, 0, 0xFF, 0x01, 0x1F, 0]
    );
    assert_eq!(&bytes[16..owner_ace + 8], owner.as_bytes());
    let system_start = 8 + owner_ace;
    assert_eq!(
        &bytes[system_start..system_start + 8],
        &[0, 3, system_ace as u8, 0, 0xFF, 0x01, 0x1F, 0]
    );
    let file = owner_only_bytes(&owner, &system, false).unwrap();
    assert_eq!(file[9], 0);
    assert_eq!(file[system_start + 1], 0);
}

#[test]
fn restricting_a_file_succeeds_for_the_current_user() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_GENERIC_WRITE, READ_CONTROL, WRITE_DAC};

    let path = std::env::temp_dir().join(format!(
        "ellmgate-store-dacl-{}-{}",
        std::process::id(),
        crate::now_ms()
    ));
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .access_mode(FILE_GENERIC_WRITE | READ_CONTROL | WRITE_DAC)
        .open(&path)
        .unwrap();
    let result = restrict_handle(&file, false);
    drop(file);
    std::fs::remove_file(&path).unwrap();
    result.unwrap();
}
