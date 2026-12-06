use serde::Serialize;
use serde::de::DeserializeOwned;

use super::acl::{MACHINE_RECORD_FILE, read_machine_document};
use super::schema::protocol::{Version1, encode};
use super::schema::user_key::{
    MachineAttestationDocument, MachineUserKeysDocument, MakKeyName, MakKeyProvider, OsAccountSalt,
    Thumbprint,
};
use super::schema::wire::{Rfc3339Timestamp, Uuid};

pub(in crate::enrollment) const MACHINE_ATTESTATION_FILE: &str = "machine-attestation.json";
pub(in crate::enrollment) const MACHINE_ATTESTATION_PENDING_FILE: &str =
    "machine-attestation-pending.json";
pub(in crate::enrollment) const MACHINE_USER_KEYS_FILE: &str = "machine-user-keys.json";
const SALT_BYTES: usize = 32;

#[derive(Clone, Debug, Eq, PartialEq)]
pub(in crate::enrollment) enum Document<T> {
    Absent,
    Rejected,
    Valid(T),
}

impl<T> Document<T> {
    pub(in crate::enrollment) fn valid(self) -> Option<T> {
        match self {
            Self::Valid(value) => Some(value),
            Self::Absent | Self::Rejected => None,
        }
    }
}

pub(in crate::enrollment) fn document_bytes<T: Serialize>(document: &T) -> Option<Vec<u8>> {
    let mut bytes = serde_json::to_vec(document).ok()?;
    bytes.push(b'\n');
    Some(bytes)
}

fn parse<T: DeserializeOwned>(bytes: &[u8]) -> Option<T> {
    serde_json::from_slice(bytes).ok()
}

pub(in crate::enrollment) fn parse_attestation(
    bytes: &[u8],
    enrollment_id: &str,
) -> Option<MachineAttestationDocument> {
    parse::<MachineAttestationDocument>(bytes)
        .filter(|document| document.enrollment_id.as_ref() == enrollment_id)
}

pub(in crate::enrollment) fn parse_user_keys(
    bytes: &[u8],
    enrollment_id: &str,
) -> Option<MachineUserKeysDocument> {
    parse::<MachineUserKeysDocument>(bytes)
        .filter(|document| document.enrollment_id.as_ref() == enrollment_id)
}

pub(in crate::enrollment) fn new_attestation(
    enrollment_id: &str,
    key_name: &MakKeyName,
    provider: MakKeyProvider,
    mak_thumbprint: &str,
    created_at: &str,
) -> Option<MachineAttestationDocument> {
    Some(MachineAttestationDocument {
        v: Version1,
        enrollment_id: Uuid::try_from(enrollment_id.to_string()).ok()?,
        key_name: key_name.clone(),
        provider,
        mak_thumbprint: Thumbprint::from_computed(mak_thumbprint.to_string())?,
        created_at: Rfc3339Timestamp::try_from(created_at.to_string()).ok()?,
    })
}

pub(in crate::enrollment) fn new_user_keys(enrollment_id: &str) -> Option<MachineUserKeysDocument> {
    let mut salt = zeroize::Zeroizing::new([0u8; SALT_BYTES]);
    getrandom::getrandom(salt.as_mut()).ok()?;
    Some(MachineUserKeysDocument {
        v: Version1,
        enrollment_id: Uuid::try_from(enrollment_id.to_string()).ok()?,
        os_account_salt: OsAccountSalt::try_from(encode(salt.as_ref())).ok()?,
    })
}

fn read_document<T>(file: &str, parse: impl FnOnce(&[u8]) -> Option<T>) -> Document<T> {
    match read_machine_document(file) {
        Ok(None) => Document::Absent,
        Ok(Some(bytes)) => parse(&bytes).map_or(Document::Rejected, Document::Valid),
        Err(rejected) => {
            super::acl::log_rejection(document_label(file), &rejected);
            Document::Rejected
        }
    }
}

fn document_label(file: &str) -> &'static str {
    match file {
        MACHINE_ATTESTATION_FILE => "machine_attestation",
        MACHINE_USER_KEYS_FILE => "machine_user_keys",
        MACHINE_RECORD_FILE => "machine_record",
        _ => "machine_document",
    }
}

pub(in crate::enrollment) fn read_attestation(
    enrollment_id: &str,
) -> Document<MachineAttestationDocument> {
    read_document(MACHINE_ATTESTATION_FILE, |bytes| {
        parse_attestation(bytes, enrollment_id)
    })
}

pub(in crate::enrollment) fn read_user_keys(
    enrollment_id: &str,
) -> Document<MachineUserKeysDocument> {
    read_document(MACHINE_USER_KEYS_FILE, |bytes| {
        parse_user_keys(bytes, enrollment_id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
    const OTHER: &str = "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a";
    const THUMBPRINT: &str = "KBdOy6PDqvn7WY3Se6l5XJdiASVPSrLehSpZS0gh6sg";

    fn name() -> MakKeyName {
        MakKeyName::try_from(String::from("Ellmgate-MAK-0123456789abcdef-89abcdef")).expect("name")
    }

    #[test]
    fn an_attestation_document_round_trips_only_for_its_own_enrolment() {
        let document = new_attestation(
            ENROLLMENT,
            &name(),
            MakKeyProvider::Platform,
            THUMBPRINT,
            "2027-01-15T08:00:00.000Z",
        )
        .expect("document");
        let bytes = document_bytes(&document).expect("bytes");
        assert!(bytes.ends_with(b"\n"));
        assert_eq!(parse_attestation(&bytes, ENROLLMENT), Some(document));
        assert_eq!(parse_attestation(&bytes, OTHER), None);
        assert_eq!(parse_attestation(b"{}", ENROLLMENT), None);
        assert!(
            new_attestation(
                ENROLLMENT,
                &name(),
                MakKeyProvider::Software,
                "short",
                "2027-01-15T08:00:00.000Z"
            )
            .is_none()
        );
    }

    #[test]
    fn every_user_keys_document_has_a_fresh_32_byte_salt() {
        let first = new_user_keys(ENROLLMENT).expect("first");
        let second = new_user_keys(ENROLLMENT).expect("second");
        assert_ne!(first.os_account_salt, second.os_account_salt);
        let bytes = document_bytes(&first).expect("bytes");
        assert_eq!(parse_user_keys(&bytes, ENROLLMENT), Some(first));
        assert_eq!(parse_user_keys(&bytes, OTHER), None);
        assert!(new_user_keys("not-a-uuid").is_none());
    }

    #[test]
    fn document_reads_distinguish_absent_rejected_and_valid() {
        assert_eq!(Document::<u8>::Absent.valid(), None);
        assert_eq!(Document::<u8>::Rejected.valid(), None);
        assert_eq!(Document::Valid(7u8).valid(), Some(7));
        assert_eq!(document_label(MACHINE_USER_KEYS_FILE), "machine_user_keys");
        assert_eq!(document_label("x"), "machine_document");
    }
}
