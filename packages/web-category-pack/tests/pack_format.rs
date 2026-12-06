use ellmgate_web_category_pack::{Pack, PackError, sha256_hex};
use serde_json::Value;

const TINY_PACK: &[u8] = include_bytes!("fixtures/tiny.pack");
const COMMITTED_PACK: &[u8] = include_bytes!("../../web-categories/pack/categories.pack");
const COMMITTED_MANIFEST: &str = include_str!("../../web-categories/pack/manifest.json");

fn first_entry_offset(bytes: &[u8]) -> usize {
    let count = usize::from(u16::from_le_bytes([bytes[8], bytes[9]]));
    let mut offset = 10;
    for _ in 0..count {
        offset += 1 + usize::from(bytes[offset]);
    }
    offset + 4
}

fn with(bytes: &[u8], offset: usize, value: u8) -> Vec<u8> {
    let mut copy = bytes.to_vec();
    copy[offset] = value;
    copy
}

#[test]
fn corrupt_headers_are_rejected() {
    assert_eq!(
        Pack::from_bytes(&with(TINY_PACK, 0, b'X')).err(),
        Some(PackError::BadMagic)
    );
    assert_eq!(
        Pack::from_bytes(&with(TINY_PACK, 4, 2)).err(),
        Some(PackError::UnsupportedVersion(2))
    );
    assert_eq!(
        Pack::from_bytes(&with(TINY_PACK, 6, 1)).err(),
        Some(PackError::ReservedNotZero)
    );
    assert_eq!(
        Pack::from_bytes(&with(TINY_PACK, 8, 0)).err(),
        Some(PackError::InvalidCategoryCount(0))
    );
    assert_eq!(
        Pack::from_bytes(&TINY_PACK[..9]).err(),
        Some(PackError::Truncated("header"))
    );
    assert_eq!(
        Pack::from_bytes(&with(TINY_PACK, 11, b'A')).err(),
        Some(PackError::InvalidCategoryId)
    );
}

#[test]
fn the_entry_table_must_match_the_count_exactly() {
    let mut longer = TINY_PACK.to_vec();
    longer.push(0);
    assert_eq!(
        Pack::from_bytes(&longer).err(),
        Some(PackError::EntryTableLength)
    );
    assert_eq!(
        Pack::from_bytes(&TINY_PACK[..TINY_PACK.len() - 1]).err(),
        Some(PackError::EntryTableLength)
    );
}

#[test]
fn entries_must_be_sorted_unique_and_well_formed() {
    let start = first_entry_offset(TINY_PACK);
    let mut swapped = TINY_PACK.to_vec();
    swapped[start..start + 13].copy_from_slice(&TINY_PACK[start + 13..start + 26]);
    swapped[start + 13..start + 26].copy_from_slice(&TINY_PACK[start..start + 13]);
    assert_eq!(
        Pack::from_bytes(&swapped).err(),
        Some(PackError::NotSortedOrUnique(1))
    );
    let mut duplicated = TINY_PACK.to_vec();
    duplicated[start + 13..start + 21].copy_from_slice(&TINY_PACK[start..start + 8]);
    assert_eq!(
        Pack::from_bytes(&duplicated).err(),
        Some(PackError::NotSortedOrUnique(1))
    );
    assert_eq!(
        Pack::from_bytes(&with(TINY_PACK, start + 12, 2)).err(),
        Some(PackError::UnknownFlags(0))
    );
    let mut empty_mask = TINY_PACK.to_vec();
    empty_mask[start + 8..start + 12].copy_from_slice(&[0, 0, 0, 0]);
    assert_eq!(
        Pack::from_bytes(&empty_mask).err(),
        Some(PackError::InvalidCategoryMask(0))
    );
    let mut unknown_bit = TINY_PACK.to_vec();
    unknown_bit[start + 8..start + 12].copy_from_slice(&[0, 0, 0, 0x80]);
    assert_eq!(
        Pack::from_bytes(&unknown_bit).err(),
        Some(PackError::InvalidCategoryMask(0))
    );
}

#[test]
fn the_committed_pack_matches_its_manifest_and_parses() {
    let manifest: Value = serde_json::from_str(COMMITTED_MANIFEST).expect("manifest parses");
    assert_eq!(
        manifest["sha256"].as_str().expect("sha256"),
        sha256_hex(COMMITTED_PACK)
    );
    let pack = Pack::from_bytes(COMMITTED_PACK).expect("committed pack parses");
    assert_eq!(
        Some(pack.entry_count() as u64),
        manifest["entryCount"].as_u64()
    );
    assert_eq!(pack.lookup_ids("m.facebook.com"), ["social-media"]);
    assert_eq!(
        pack.lookup_ids("www.linkedin.com"),
        ["professional-networking"]
    );
    assert_eq!(pack.lookup_ids("anything.xxx"), ["adult"]);
    assert!(pack.lookup("github.com").is_empty());
}
