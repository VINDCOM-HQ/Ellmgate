use std::fmt;

use crate::error::{StoreError, StoreResult};

const SID_REVISION: u8 = 1;
const SID_HEADER_LEN: usize = 8;
const SID_SUB_AUTHORITY_LEN: usize = 4;
const SID_MAX_SUB_AUTHORITIES: usize = 15;
const DECIMAL_AUTHORITY_LIMIT: u64 = 1 << 32;
const NT_AUTHORITY: u64 = 5;
const LOCAL_SYSTEM_RID: u32 = 18;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Sid {
    bytes: Vec<u8>,
}

fn malformed() -> StoreError {
    StoreError::Io("a Windows security identifier is malformed".to_owned())
}

impl Sid {
    pub(crate) fn from_parts(authority: u64, sub_authorities: &[u32]) -> StoreResult<Self> {
        let count = u8::try_from(sub_authorities.len()).map_err(|_| malformed())?;
        if usize::from(count) > SID_MAX_SUB_AUTHORITIES || authority >= 1 << 48 {
            return Err(malformed());
        }
        let header = [SID_REVISION, count]
            .into_iter()
            .chain(authority.to_be_bytes().into_iter().skip(2));
        let body = sub_authorities.iter().flat_map(|value| value.to_le_bytes());
        Ok(Self {
            bytes: header.chain(body).collect(),
        })
    }

    pub(crate) fn local_system() -> StoreResult<Self> {
        Self::from_parts(NT_AUTHORITY, &[LOCAL_SYSTEM_RID])
    }

    pub(crate) fn parse(bytes: &[u8]) -> StoreResult<Self> {
        let header = bytes.get(..SID_HEADER_LEN).ok_or_else(malformed)?;
        let count = usize::from(header[1]);
        if header[0] != SID_REVISION || count > SID_MAX_SUB_AUTHORITIES {
            return Err(malformed());
        }
        let length = SID_HEADER_LEN + SID_SUB_AUTHORITY_LEN * count;
        let body = bytes.get(..length).ok_or_else(malformed)?;
        Ok(Self {
            bytes: body.to_vec(),
        })
    }

    pub(crate) fn as_bytes(&self) -> &[u8] {
        &self.bytes
    }

    fn authority(&self) -> u64 {
        self.bytes[2..SID_HEADER_LEN]
            .iter()
            .fold(0, |value, byte| (value << 8) | u64::from(*byte))
    }

    fn sub_authorities(&self) -> impl Iterator<Item = u32> + '_ {
        self.bytes[SID_HEADER_LEN..]
            .as_chunks::<SID_SUB_AUTHORITY_LEN>()
            .0
            .iter()
            .map(|chunk| u32::from_le_bytes(*chunk))
    }
}

impl fmt::Display for Sid {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let authority = self.authority();
        if authority < DECIMAL_AUTHORITY_LIMIT {
            write!(formatter, "S-{SID_REVISION}-{authority}")?;
        } else {
            write!(formatter, "S-{SID_REVISION}-0x{authority:012X}")?;
        }
        self.sub_authorities()
            .try_for_each(|value| write!(formatter, "-{value}"))
    }
}

pub(crate) fn user_sid_from_token_user(
    buffer: &[u8],
    buffer_address: usize,
    returned: usize,
    header_len: usize,
) -> StoreResult<Sid> {
    let filled = buffer.get(..returned).ok_or_else(malformed)?;
    let pointer_len = std::mem::size_of::<usize>();
    let pointer_bytes = filled.get(..pointer_len).ok_or_else(malformed)?;
    let mut pointer = [0u8; std::mem::size_of::<usize>()];
    pointer.copy_from_slice(pointer_bytes);
    let offset = usize::from_ne_bytes(pointer)
        .checked_sub(buffer_address)
        .ok_or_else(malformed)?;
    if offset < header_len {
        return Err(malformed());
    }
    Sid::parse(filled.get(offset..).ok_or_else(malformed)?)
}
