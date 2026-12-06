use anyhow::{Result, anyhow, bail};
use zeroize::Zeroizing;

const ACL_XATTR_VERSION: u32 = 2;
const ACL_HEADER_LEN: usize = 4;
const ACL_ENTRY_LEN: usize = 8;
const ACL_USER: u16 = 0x02;
const ACL_GROUP: u16 = 0x08;
const ACL_MASK: u16 = 0x10;
const ACL_WRITE: u16 = 0x02;
const STICKY: u32 = 0o1000;

pub(crate) fn parse_key_material(bytes: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    const MALFORMED: &str = "the key-encryption key file must hold exactly 64 hex characters and an optional trailing LF";
    let hex = bytes.strip_suffix(b"\n").unwrap_or(bytes);
    if hex.len() != 64 {
        bail!(MALFORMED)
    }
    let mut key = Zeroizing::new([0u8; 32]);
    hex::decode_to_slice(hex, key.as_mut_slice()).map_err(|_| anyhow!(MALFORMED))?;
    if *key == [0u8; 32] {
        bail!("refusing an all-zero key-encryption key")
    }
    Ok(key)
}

pub(crate) struct FileOwnership {
    pub(crate) uid: u32,
    pub(crate) gid: u32,
    pub(crate) mode: u32,
}

pub(crate) fn ownership_permitted(file: &FileOwnership, euid: u32, egid: u32) -> Result<()> {
    let permissions = file.mode & 0o7777;
    let owner_only = file.uid == euid && permissions & 0o7077 == 0;
    let root_group_read =
        file.uid == 0 && file.gid == egid && (permissions == 0o440 || permissions == 0o400);
    if owner_only || root_group_read {
        return Ok(());
    }
    bail!(
        "the key-encryption key file permissions are unsafe: it must be owned by this account with no group or other access, or owned by root and this group with mode 0440 or 0400"
    )
}

pub(crate) fn directory_permitted(directory: &FileOwnership, euid: u32) -> Result<()> {
    if directory.uid != 0 && directory.uid != euid {
        bail!(
            "every directory on the key-encryption key path must be owned by root or by this account"
        )
    }
    let writable_by_others = directory.mode & 0o022 != 0;
    let root_sticky = directory.uid == 0 && directory.mode & STICKY != 0;
    if writable_by_others && !root_sticky {
        bail!(
            "a directory on the key-encryption key path is group- or other-writable without being a root-owned sticky directory"
        )
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum AclScope {
    KeyFile,
    Directory,
}

pub(crate) fn acl_permitted(xattr: &[u8], scope: AclScope) -> Result<()> {
    const MALFORMED: &str = "the access control list on the key-encryption key path is malformed";
    let Some((header, entries)) = xattr.split_first_chunk::<ACL_HEADER_LEN>() else {
        bail!(MALFORMED)
    };
    if u32::from_le_bytes(*header) != ACL_XATTR_VERSION
        || entries.is_empty()
        || entries.len() % ACL_ENTRY_LEN != 0
    {
        bail!(MALFORMED)
    }
    for entry in entries.as_chunks::<ACL_ENTRY_LEN>().0 {
        let tag = u16::from_le_bytes([entry[0], entry[1]]);
        let permissions = u16::from_le_bytes([entry[2], entry[3]]);
        let named = tag == ACL_USER || tag == ACL_GROUP;
        let refused = match scope {
            AclScope::KeyFile => named || tag == ACL_MASK,
            AclScope::Directory => named && permissions & ACL_WRITE != 0,
        };
        if refused {
            bail!(
                "the key-encryption key path carries an extended access control list that grants access beyond its mode bits"
            )
        }
    }
    Ok(())
}
