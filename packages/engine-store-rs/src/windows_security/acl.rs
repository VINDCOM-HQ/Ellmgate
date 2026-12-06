use windows_sys::Win32::Security::{ACL, ACL_REVISION, CONTAINER_INHERIT_ACE, OBJECT_INHERIT_ACE};
use windows_sys::Win32::Storage::FileSystem::FILE_ALL_ACCESS;
use windows_sys::Win32::System::SystemServices::ACCESS_ALLOWED_ACE_TYPE;

use super::sid::Sid;
use crate::error::{StoreError, StoreResult};

const ACL_HEADER_LEN: usize = 8;
const ACE_HEADER_LEN: usize = 8;
const ACL_WORD_LEN: usize = 4;

#[derive(Debug)]
pub(crate) struct Dacl {
    words: Vec<u32>,
}

fn invalid() -> StoreError {
    StoreError::Io("could not build private store permissions".to_owned())
}

fn allow_full_access(sid: &Sid, flags: u8) -> StoreResult<Vec<u8>> {
    let size = u16::try_from(ACE_HEADER_LEN + sid.as_bytes().len()).map_err(|_| invalid())?;
    let ace_type = u8::try_from(ACCESS_ALLOWED_ACE_TYPE).map_err(|_| invalid())?;
    Ok([ace_type, flags]
        .into_iter()
        .chain(size.to_le_bytes())
        .chain(FILE_ALL_ACCESS.to_le_bytes())
        .chain(sid.as_bytes().iter().copied())
        .collect())
}

fn inheritance(directory: bool) -> StoreResult<u8> {
    if directory {
        u8::try_from(OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE).map_err(|_| invalid())
    } else {
        Ok(0)
    }
}

pub(crate) fn owner_only_bytes(owner: &Sid, system: &Sid, directory: bool) -> StoreResult<Vec<u8>> {
    let flags = inheritance(directory)?;
    let aces = [
        allow_full_access(owner, flags)?,
        allow_full_access(system, flags)?,
    ];
    let count = u16::try_from(aces.len()).map_err(|_| invalid())?;
    let total = ACL_HEADER_LEN + aces.iter().map(Vec::len).sum::<usize>();
    if !total.is_multiple_of(ACL_WORD_LEN) {
        return Err(invalid());
    }
    let size = u16::try_from(total).map_err(|_| invalid())?;
    let revision = u8::try_from(ACL_REVISION).map_err(|_| invalid())?;
    let header = [revision, 0]
        .into_iter()
        .chain(size.to_le_bytes())
        .chain(count.to_le_bytes())
        .chain([0, 0]);
    Ok(header.chain(aces.into_iter().flatten()).collect())
}

impl Dacl {
    pub(crate) fn owner_only(owner: &Sid, system: &Sid, directory: bool) -> StoreResult<Self> {
        let bytes = owner_only_bytes(owner, system, directory)?;
        let words = bytes
            .as_chunks::<ACL_WORD_LEN>()
            .0
            .iter()
            .map(|chunk| u32::from_ne_bytes(*chunk))
            .collect();
        Ok(Self { words })
    }

    pub(crate) fn as_ptr(&self) -> *const ACL {
        self.words.as_ptr().cast()
    }
}
