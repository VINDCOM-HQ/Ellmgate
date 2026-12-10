use std::mem::{offset_of, size_of};

use windows_sys::Win32::Foundation::LUID;
use windows_sys::Win32::Security::{
    LUID_AND_ATTRIBUTES, SID_AND_ATTRIBUTES, TOKEN_GROUPS, TOKEN_MANDATORY_LABEL, TOKEN_PRIVILEGES,
    TokenElevationTypeDefault, TokenElevationTypeFull, TokenElevationTypeLimited,
};

use super::{
    ElevationType, Facts, SidEntry, elevated, elevation_kind, facts, group_entries, label_sid,
    privilege_luids, sid_text,
};

const ADMINISTRATORS: [u8; 16] = [1, 2, 0, 0, 0, 0, 0, 5, 32, 0, 0, 0, 0x20, 0x02, 0, 0];
const EVERYONE: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];
const MEDIUM_INTEGRITY: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 16, 0, 0x20, 0, 0];

fn put(buffer: &mut [u8], offset: usize, bytes: &[u8]) {
    buffer[offset..offset + bytes.len()].copy_from_slice(bytes);
}

fn put_address(buffer: &mut [u8], at: usize, target: usize) {
    let address = buffer.as_ptr().addr() + target;
    put(buffer, at, &address.to_ne_bytes());
}

fn group_at(index: usize) -> usize {
    offset_of!(TOKEN_GROUPS, Groups) + index * size_of::<SID_AND_ATTRIBUTES>()
}

fn first_sid() -> usize {
    group_at(2)
}

fn second_sid() -> usize {
    first_sid() + ADMINISTRATORS.len()
}

fn two_groups() -> Vec<u8> {
    let mut buffer = vec![0u8; second_sid() + EVERYONE.len()];
    put(
        &mut buffer,
        offset_of!(TOKEN_GROUPS, GroupCount),
        &2u32.to_ne_bytes(),
    );
    for (index, sid, attributes) in [(0, first_sid(), 7u32), (1, second_sid(), 0u32)] {
        let entry = group_at(index);
        put_address(
            &mut buffer,
            entry + offset_of!(SID_AND_ATTRIBUTES, Sid),
            sid,
        );
        put(
            &mut buffer,
            entry + offset_of!(SID_AND_ATTRIBUTES, Attributes),
            &attributes.to_ne_bytes(),
        );
    }
    put(&mut buffer, first_sid(), &ADMINISTRATORS);
    put(&mut buffer, second_sid(), &EVERYONE);
    buffer
}

#[test]
fn token_groups_are_read_with_their_attributes_and_in_buffer_sids() {
    let buffer = two_groups();
    let entries = group_entries(&buffer).expect("parse the groups");
    assert_eq!(
        entries,
        [
            SidEntry {
                sid: first_sid(),
                attributes: 7,
            },
            SidEntry {
                sid: second_sid(),
                attributes: 0,
            },
        ]
    );
    assert_eq!(
        sid_text(&buffer, entries[0].sid).expect("first sid"),
        "S-1-5-32-544"
    );
    assert_eq!(
        sid_text(&buffer, entries[1].sid).expect("second sid"),
        "S-1-1-0"
    );
}

#[test]
fn a_group_count_past_the_buffer_is_rejected() {
    for count in [3u32, u32::MAX] {
        let mut buffer = two_groups();
        put(
            &mut buffer,
            offset_of!(TOKEN_GROUPS, GroupCount),
            &count.to_ne_bytes(),
        );
        assert_eq!(group_entries(&buffer), None, "{count}");
    }
}

#[test]
fn a_sid_pointer_outside_the_buffer_is_rejected() {
    let sid_field = group_at(1) + offset_of!(SID_AND_ATTRIBUTES, Sid);
    let mut null = two_groups();
    put(&mut null, sid_field, &0usize.to_ne_bytes());
    assert_eq!(group_entries(&null), None);

    let mut past_end = two_groups();
    let length = past_end.len();
    put_address(&mut past_end, sid_field, length);
    assert_eq!(group_entries(&past_end), None);
}

#[test]
fn a_sid_whose_sub_authorities_run_past_the_buffer_is_rejected() {
    let mut buffer = two_groups();
    put(&mut buffer, second_sid() + 1, &[2]);
    assert_eq!(group_entries(&buffer), None);
}

#[test]
fn a_short_buffer_reads_nothing() {
    assert_eq!(group_entries(&[]), None);
    assert_eq!(group_entries(&[1, 0]), None);
    assert!(privilege_luids(&[]).is_none());
    assert_eq!(elevated(&[1, 0]), None);
    assert_eq!(label_sid(&[0; 4]), None);
    assert_eq!(elevation_kind(&[1, 0]), ElevationType::Unknown);
}

#[test]
fn token_privileges_are_read_as_luids() {
    let first = offset_of!(TOKEN_PRIVILEGES, Privileges);
    let stride = size_of::<LUID_AND_ATTRIBUTES>();
    let luid = offset_of!(LUID_AND_ATTRIBUTES, Luid);
    let mut buffer = vec![0u8; first + 2 * stride];
    put(
        &mut buffer,
        offset_of!(TOKEN_PRIVILEGES, PrivilegeCount),
        &2u32.to_ne_bytes(),
    );
    put(&mut buffer, first + luid, &20u32.to_ne_bytes());
    put(&mut buffer, first + stride + luid, &7u32.to_ne_bytes());
    put(
        &mut buffer,
        first + stride + luid + offset_of!(LUID, HighPart),
        &1i32.to_ne_bytes(),
    );

    let parsed: Vec<(u32, i32)> = privilege_luids(&buffer)
        .expect("parse the privileges")
        .iter()
        .map(|luid| (luid.LowPart, luid.HighPart))
        .collect();
    assert_eq!(parsed, [(20, 0), (7, 1)]);

    put(
        &mut buffer,
        offset_of!(TOKEN_PRIVILEGES, PrivilegeCount),
        &3u32.to_ne_bytes(),
    );
    assert!(privilege_luids(&buffer).is_none());
}

#[test]
fn the_elevation_type_is_read_and_an_unknown_value_fails_safe() {
    for (raw, expected) in [
        (TokenElevationTypeDefault, ElevationType::Default),
        (TokenElevationTypeFull, ElevationType::Full),
        (TokenElevationTypeLimited, ElevationType::Limited),
        (99, ElevationType::Unknown),
    ] {
        assert_eq!(elevation_kind(&raw.to_ne_bytes()), expected, "{raw}");
    }
}

#[test]
fn the_elevation_flag_is_read() {
    assert_eq!(elevated(&1u32.to_ne_bytes()), Some(true));
    assert_eq!(elevated(&0u32.to_ne_bytes()), Some(false));
}

#[test]
fn the_integrity_label_sid_is_read_from_the_buffer() {
    let sid = size_of::<TOKEN_MANDATORY_LABEL>();
    let mut buffer = vec![0u8; sid + MEDIUM_INTEGRITY.len()];
    put_address(
        &mut buffer,
        offset_of!(TOKEN_MANDATORY_LABEL, Label) + offset_of!(SID_AND_ATTRIBUTES, Sid),
        sid,
    );
    put(&mut buffer, sid, &MEDIUM_INTEGRITY);
    assert_eq!(label_sid(&buffer), Some(sid));
    assert_eq!(sid_text(&buffer, sid).expect("label sid"), "S-1-16-8192");
}

#[test]
fn the_current_process_token_is_read() {
    let Facts::Windows(windows) = facts() else {
        panic!("the current process token could not be read");
    };
    assert!(windows.user_sid.starts_with("S-1-5-"));
    assert!(!windows.groups.is_empty());
    assert!(
        windows
            .groups
            .iter()
            .all(|group| group.sid.starts_with("S-1-"))
    );
    assert!(windows.integrity_rid.is_some());
}
