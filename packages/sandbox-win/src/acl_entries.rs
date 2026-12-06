use crate::sid_bytes::sid_length;
use anyhow::{bail, Result};
use windows::Win32::Security::{
    ACE_FLAGS, CONTAINER_INHERIT_ACE, INHERIT_ONLY_ACE, OBJECT_INHERIT_ACE,
};
use windows::Win32::System::SystemServices::ACCESS_ALLOWED_ACE_TYPE;

const ACL_HEADER_BYTES: usize = 8;
const ACE_HEADER_BYTES: usize = 4;
const ALLOWED_ACE_SID_OFFSET: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ace<'a> {
    pub kind: u8,
    pub flags: u8,
    pub body: &'a [u8],
}

fn u16_at(bytes: &[u8], offset: usize) -> Option<u16> {
    let pair = bytes.get(offset..offset + 2)?;
    Some(u16::from_le_bytes([pair[0], pair[1]]))
}

fn u32_at(bytes: &[u8], offset: usize) -> Option<u32> {
    let quad = bytes.get(offset..offset + 4)?;
    Some(u32::from_le_bytes([quad[0], quad[1], quad[2], quad[3]]))
}

pub fn aces(acl: &[u8]) -> Result<Vec<Ace<'_>>> {
    let (Some(_), Some(count)) = (u16_at(acl, 2), u16_at(acl, 4)) else {
        bail!("the DACL header is truncated");
    };
    let mut offset = ACL_HEADER_BYTES;
    let mut found = Vec::with_capacity(usize::from(count));
    for _ in 0..count {
        let Some(size) = u16_at(acl, offset + 2).map(usize::from) else {
            bail!("an ACE header lies outside the DACL");
        };
        let Some(body) = acl
            .get(offset..offset + size)
            .filter(|_| size >= ACE_HEADER_BYTES)
        else {
            bail!("an ACE lies outside the DACL");
        };
        found.push(Ace {
            kind: body[0],
            flags: body[1],
            body,
        });
        offset += size;
    }
    Ok(found)
}

pub fn ace_grants(ace: &Ace<'_>, sid: &[u8], needs_inheritance: bool, wanted: u32) -> bool {
    if u32::from(ace.kind) != ACCESS_ALLOWED_ACE_TYPE {
        return false;
    }
    let flags = ACE_FLAGS(u32::from(ace.flags));
    if flags.contains(INHERIT_ONLY_ACE) {
        return false;
    }
    if needs_inheritance && !flags.contains(OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) {
        return false;
    }
    let Some(mask) = u32_at(ace.body, ACE_HEADER_BYTES) else {
        return false;
    };
    if mask & wanted != wanted {
        return false;
    }
    let ace_sid = ace.body.get(ALLOWED_ACE_SID_OFFSET..).unwrap_or_default();
    match (sid_length(ace_sid), sid_length(sid)) {
        (Some(left), Some(right)) => ace_sid[..left] == sid[..right],
        _ => false,
    }
}

pub fn dacl_grants_mask(
    acl: &[u8],
    sid: &[u8],
    needs_inheritance: bool,
    wanted: u32,
) -> Result<bool> {
    Ok(aces(acl)?
        .iter()
        .any(|ace| ace_grants(ace, sid, needs_inheritance, wanted)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const INHERITS: u8 = 0x03;

    fn sid(last: u8) -> Vec<u8> {
        vec![1, 1, 0, 0, 0, 0, 0, 5, last, 0, 0, 0]
    }

    fn ace(kind: u8, flags: u8, mask: u32, sid: &[u8]) -> Vec<u8> {
        let size = (8 + sid.len()) as u16;
        [kind, flags]
            .into_iter()
            .chain(size.to_le_bytes())
            .chain(mask.to_le_bytes())
            .chain(sid.iter().copied())
            .collect()
    }

    fn acl(entries: &[Vec<u8>]) -> Vec<u8> {
        let body: Vec<u8> = entries.concat();
        let size = (8 + body.len()) as u16;
        [2u8, 0]
            .into_iter()
            .chain(size.to_le_bytes())
            .chain((entries.len() as u16).to_le_bytes())
            .chain([0, 0])
            .chain(body)
            .collect()
    }

    #[test]
    fn an_allowed_ace_with_every_wanted_bit_grants_its_sid_only() {
        let dacl = acl(&[ace(0, INHERITS, 0x1f01ff, &sid(7))]);
        assert!(dacl_grants_mask(&dacl, &sid(7), true, 0x1200a9).unwrap());
        assert!(!dacl_grants_mask(&dacl, &sid(8), true, 0x1200a9).unwrap());
        assert!(!dacl_grants_mask(&dacl, &sid(7), true, 0x2000_0000).unwrap());
    }

    #[test]
    fn deny_inherit_only_and_non_inheritable_entries_do_not_count() {
        let deny = acl(&[ace(1, INHERITS, u32::MAX, &sid(7))]);
        assert!(!dacl_grants_mask(&deny, &sid(7), false, 1).unwrap());
        let inherit_only = acl(&[ace(0, INHERITS | 0x08, u32::MAX, &sid(7))]);
        assert!(!dacl_grants_mask(&inherit_only, &sid(7), false, 1).unwrap());
        let plain = acl(&[ace(0, 0, u32::MAX, &sid(7))]);
        assert!(dacl_grants_mask(&plain, &sid(7), false, 1).unwrap());
        assert!(!dacl_grants_mask(&plain, &sid(7), true, 1).unwrap());
    }

    #[test]
    fn later_entries_are_found_after_skipping_by_ace_size() {
        let dacl = acl(&[
            ace(1, 0, 1, &sid(3)),
            ace(0, 0, 1, &[1, 2, 0, 0, 0, 0, 0, 5, 1, 0, 0, 0, 2, 0, 0, 0]),
            ace(0, 0, 1, &sid(9)),
        ]);
        assert_eq!(aces(&dacl).unwrap().len(), 3);
        assert!(dacl_grants_mask(&dacl, &sid(9), false, 1).unwrap());
    }

    #[test]
    fn a_truncated_dacl_is_an_error_not_a_grant() {
        let dacl = acl(&[ace(0, 0, 1, &sid(7))]);
        assert!(dacl_grants_mask(&dacl[..dacl.len() - 1], &sid(7), false, 1).is_err());
        assert!(aces(&dacl[..5]).is_err());
        let mut zero_size = dacl.clone();
        zero_size[10] = 0;
        zero_size[11] = 0;
        assert!(aces(&zero_size).is_err());
    }
}
