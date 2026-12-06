use anyhow::Result;

pub const MAK_KEY_NAME_PREFIX: &str = "Ellmgate-MAK-";
pub const MAK_SECURITY_SDDL: &str = "O:BAD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGX;;;IU)(A;;RC;;;OW)";
pub const COORDINATE_BYTES: usize = 32;
pub const SIGNATURE_BYTES: usize = 64;

const SYSTEM_SID: &str = "S-1-5-18";
const ADMINISTRATORS_SID: &str = "S-1-5-32-544";
const INTERACTIVE_SID: &str = "S-1-5-4";
const OWNER_RIGHTS_SID: &str = "S-1-3-4";
const DELETE: u32 = 0x0001_0000;
const READ_CONTROL: u32 = 0x0002_0000;
const ACCESS_SYSTEM_SECURITY: u32 = 0x0100_0000;
const FILE_ALL_ACCESS: u32 = 0x001F_01FF;
const WRITE_DAC: u32 = 0x0004_0000;
const WRITE_OWNER: u32 = 0x0008_0000;
const MAXIMUM_ALLOWED: u32 = 0x0200_0000;
const GENERIC_ALL: u32 = 0x1000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_EXECUTE: u32 = 0x2000_0000;
const RESIDUAL_GENERIC: u32 = GENERIC_READ | GENERIC_WRITE | GENERIC_EXECUTE;
const FULL_CONTROL_MAPPED: u32 = GENERIC_ALL | FILE_ALL_ACCESS;
const FILE_READ_DATA: u32 = 0x0001;
const FILE_WRITE_DATA: u32 = 0x0002;
const FILE_APPEND_DATA: u32 = 0x0004;
const FILE_WRITE_EA: u32 = 0x0010;
const FILE_DELETE_CHILD: u32 = 0x0040;
const FILE_WRITE_ATTRIBUTES: u32 = 0x0100;
const USER_FORBIDDEN: u32 = DELETE
    | WRITE_DAC
    | WRITE_OWNER
    | MAXIMUM_ALLOWED
    | GENERIC_ALL
    | GENERIC_WRITE
    | FILE_WRITE_DATA
    | FILE_APPEND_DATA
    | FILE_WRITE_EA
    | FILE_DELETE_CHILD
    | FILE_WRITE_ATTRIBUTES
    | ACCESS_SYSTEM_SECURITY;
const USER_READ: u32 = GENERIC_READ | FILE_READ_DATA;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MakStore {
    Platform,
    Software,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MakError {
    Unsupported,
    InvalidName,
    TpmUnavailable,
    Exists,
    NotFound,
    AccessMismatch,
    KeyMismatch,
    Os {
        operation: &'static str,
        status: i32,
    },
}

impl std::fmt::Display for MakError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unsupported => f.write_str("machine attestation keys are not supported here"),
            Self::InvalidName => f.write_str("the machine attestation key name is not valid"),
            Self::TpmUnavailable => f.write_str("no usable TPM is available for the key"),
            Self::Exists => f.write_str("a machine attestation key with this name already exists"),
            Self::NotFound => f.write_str("the machine attestation key was not found"),
            Self::AccessMismatch => {
                f.write_str("the machine attestation key access rules are not as required")
            }
            Self::KeyMismatch => {
                f.write_str("the machine attestation key is not the registered key")
            }
            Self::Os { operation, status } => {
                write!(f, "{operation} failed with status {status:#010x}")
            }
        }
    }
}

impl std::error::Error for MakError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MakPublicPoint {
    pub x: [u8; COORDINATE_BYTES],
    pub y: [u8; COORDINATE_BYTES],
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CreatedMak {
    pub store: MakStore,
    pub public: MakPublicPoint,
    pub platform_failure: Option<MakError>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MakAce {
    pub allow: bool,
    pub inherit_only: bool,
    pub mask: u32,
    pub sid: String,
}

fn is_lower_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

pub fn valid_key_name(name: &str) -> bool {
    name.strip_prefix(MAK_KEY_NAME_PREFIX)
        .and_then(|rest| rest.split_once('-'))
        .is_some_and(|(deployment, random)| is_lower_hex(deployment, 16) && is_lower_hex(random, 8))
}

fn full_control(mask: u32) -> bool {
    matches!(
        mask & !RESIDUAL_GENERIC,
        GENERIC_ALL | FILE_ALL_ACCESS | FULL_CONTROL_MAPPED
    )
}

pub fn owner_is_expected(owner: &str) -> bool {
    owner == SYSTEM_SID || owner == ADMINISTRATORS_SID
}

pub fn dacl_is_expected(protected: bool, aces: &[MakAce]) -> bool {
    if !protected || aces.len() != 4 {
        return false;
    }
    let mut seen = [false; 4];
    for ace in aces {
        if !ace.allow || ace.inherit_only {
            return false;
        }
        let slot = match ace.sid.as_str() {
            SYSTEM_SID if full_control(ace.mask) => 0,
            ADMINISTRATORS_SID if full_control(ace.mask) => 1,
            INTERACTIVE_SID if ace.mask & USER_FORBIDDEN == 0 && ace.mask & USER_READ != 0 => 2,
            OWNER_RIGHTS_SID if ace.mask == READ_CONTROL => 3,
            _ => return false,
        };
        if seen[slot] {
            return false;
        }
        seen[slot] = true;
    }
    seen.iter().all(|present| *present)
}

pub fn create_machine_key(name: &str, require_tpm: bool) -> Result<CreatedMak, MakError> {
    if !valid_key_name(name) {
        return Err(MakError::InvalidName);
    }
    platform::create(name, require_tpm)
}

pub fn machine_key_public(name: &str, store: MakStore) -> Result<MakPublicPoint, MakError> {
    if !valid_key_name(name) {
        return Err(MakError::InvalidName);
    }
    platform::public(name, store)
}

pub fn sign_with_machine_key(
    name: &str,
    store: MakStore,
    accept: &dyn Fn(&MakPublicPoint) -> bool,
    message: &[u8],
) -> Result<[u8; SIGNATURE_BYTES], MakError> {
    use sha2::{Digest, Sha256};

    if !valid_key_name(name) {
        return Err(MakError::InvalidName);
    }
    let digest: [u8; 32] = Sha256::digest(message).into();
    platform::sign(name, store, accept, &digest)
}

pub fn delete_machine_key(name: &str, store: MakStore) -> Result<bool, MakError> {
    if !valid_key_name(name) {
        return Err(MakError::InvalidName);
    }
    platform::delete(name, store)
}

pub fn os_principal() -> Result<String> {
    platform::os_principal()
}

#[cfg(target_os = "windows")]
#[path = "machine_attestation_windows.rs"]
mod platform;

#[cfg(not(target_os = "windows"))]
mod platform {
    use anyhow::Result;

    use super::{CreatedMak, MakError, MakPublicPoint, MakStore, SIGNATURE_BYTES};

    pub(super) fn create(_: &str, _: bool) -> Result<CreatedMak, MakError> {
        Err(MakError::Unsupported)
    }

    pub(super) fn public(_: &str, _: MakStore) -> Result<MakPublicPoint, MakError> {
        Err(MakError::Unsupported)
    }

    pub(super) fn sign(
        _: &str,
        _: MakStore,
        _: &dyn Fn(&MakPublicPoint) -> bool,
        _: &[u8; 32],
    ) -> Result<[u8; SIGNATURE_BYTES], MakError> {
        Err(MakError::Unsupported)
    }

    pub(super) fn delete(_: &str, _: MakStore) -> Result<bool, MakError> {
        Err(MakError::Unsupported)
    }

    #[cfg(unix)]
    pub(super) fn os_principal() -> Result<String> {
        Ok(unsafe { libc::getuid() }.to_string())
    }

    #[cfg(not(unix))]
    pub(super) fn os_principal() -> Result<String> {
        anyhow::bail!("the operating-system account cannot be identified on this platform")
    }
}

#[cfg(test)]
#[path = "machine_attestation_tests.rs"]
mod tests;
