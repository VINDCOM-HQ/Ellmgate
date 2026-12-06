use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, ZeroizeOnDrop, Zeroizing};

use super::console::AdminConsole;
use super::console_scoped::console_key;
use super::protocol::DeviceSigningKey;
use super::schema::protocol::{decode_fixed, encode};
use super::schema::user_key::{Binding, OsAccount};
use super::schema::wire::{Rfc3339Timestamp, Uuid};

pub(in crate::enrollment) const USER_KEY_NAMESPACE: &str = "enrollment-user-key-v1";
pub(in crate::enrollment) const BACKOFF_NAMESPACE: &str = "enrollment-user-key-backoff-v1";
const MAX_SUBJECT_CLAIM: usize = 512;
const STORED_KEY_CAPACITY: usize = 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StoredUserKey {
    enrollment_id: Uuid,
    user_key_id: Uuid,
    subject_hash: String,
    os_account: OsAccount,
    binding: Binding,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    attested_at: Option<Rfc3339Timestamp>,
    seed: SeedText,
}

#[derive(Deserialize, Serialize)]
#[serde(transparent)]
struct SeedText(String);

impl Drop for SeedText {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

impl ZeroizeOnDrop for SeedText {}

pub(crate) struct UserKey {
    pub(crate) enrollment_id: String,
    pub(crate) user_key_id: String,
    pub(crate) subject_hash: String,
    pub(in crate::enrollment) os_account: OsAccount,
    pub(in crate::enrollment) binding: Binding,
    pub(in crate::enrollment) attested_at: Option<Rfc3339Timestamp>,
    pub(crate) key: DeviceSigningKey,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum BackoffState {
    Blocked,
    CapReached,
}

impl BackoffState {
    pub(in crate::enrollment) fn seconds(self) -> u64 {
        match self {
            Self::Blocked => 24 * 60 * 60,
            Self::CapReached => 60 * 60,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct Backoff {
    pub(in crate::enrollment) state: BackoffState,
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) subject_hash: String,
    pub(in crate::enrollment) until: u64,
}

impl Backoff {
    pub(in crate::enrollment) fn applies(
        &self,
        enrollment_id: &str,
        subject_hash: &str,
        now: u64,
    ) -> bool {
        self.enrollment_id.as_ref() == enrollment_id
            && self.subject_hash == subject_hash
            && now < self.until
    }
}

fn scoped<'a>(namespace: &'a str, key: &'a str) -> [&'a str; 2] {
    [namespace, key]
}

fn identity_field(value: &str) -> Option<&str> {
    let trimmed = value.trim();
    (!trimmed.is_empty() && trimmed.len() <= MAX_SUBJECT_CLAIM).then_some(trimmed)
}

pub(crate) fn subject_hash(identity: &crate::storage::StorageBinding) -> Option<String> {
    let field = identity_field;
    let tenant = field(&identity.tenant_id)?;
    let issuer = field(&identity.issuer)?;
    let subject = field(&identity.subject)?;
    let selector = super::protocol::join_fields(&[tenant, issuer, subject])?;
    Some(encode(&Sha256::digest(selector.as_bytes())))
}

pub(crate) fn bound_subject_hash() -> Option<String> {
    crate::storage::Storage::resolve()
        .ok()?
        .bound_identity()
        .as_ref()
        .and_then(subject_hash)
}

pub(crate) fn load(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<Option<UserKey>> {
    let console_key = console_key(console);
    let Some(bytes) = store
        .read_bytes(&scoped(USER_KEY_NAMESPACE, &console_key))?
        .map(Zeroizing::new)
    else {
        return Ok(None);
    };
    let stored: StoredUserKey = serde_json::from_slice(&bytes)
        .map_err(|_| anyhow::anyhow!("a stored user key is malformed"))?;
    let decoded = Zeroizing::new(
        decode_fixed(&stored.seed.0, 32)
            .ok_or_else(|| anyhow::anyhow!("a stored user key is malformed"))?,
    );
    let mut seed = Zeroizing::new([0u8; 32]);
    seed.copy_from_slice(&decoded);
    if decode_fixed(&stored.subject_hash, 32).is_none() {
        anyhow::bail!("a stored user key is malformed");
    }
    Ok(Some(UserKey {
        enrollment_id: String::from(stored.enrollment_id),
        user_key_id: String::from(stored.user_key_id),
        subject_hash: stored.subject_hash,
        os_account: stored.os_account,
        binding: stored.binding,
        attested_at: stored.attested_at,
        key: DeviceSigningKey::from_seed(&seed),
    }))
}

pub(crate) fn save(
    store: &SecureStore,
    console: &AdminConsole,
    key: &UserKey,
) -> anyhow::Result<()> {
    let seed = key.key.seed();
    let stored = StoredUserKey {
        enrollment_id: Uuid::try_from(key.enrollment_id.clone())
            .map_err(|_| anyhow::anyhow!("an enrolment id is malformed"))?,
        user_key_id: Uuid::try_from(key.user_key_id.clone())
            .map_err(|_| anyhow::anyhow!("a user key id is malformed"))?,
        subject_hash: key.subject_hash.clone(),
        os_account: key.os_account.clone(),
        binding: key.binding,
        attested_at: key.attested_at.clone(),
        seed: SeedText(encode(seed.as_ref())),
    };
    let mut bytes = Zeroizing::new(Vec::with_capacity(STORED_KEY_CAPACITY));
    serde_json::to_writer(&mut *bytes, &stored)
        .map_err(|_| anyhow::anyhow!("a user key could not be encoded"))?;
    let console_key = console_key(console);
    store.write_bytes(&scoped(USER_KEY_NAMESPACE, &console_key), &bytes)
}

pub(crate) fn forget(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.remove(&scoped(USER_KEY_NAMESPACE, &console_key))
}

pub(in crate::enrollment) fn load_backoff(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<Option<Backoff>> {
    let console_key = console_key(console);
    store.read_json(&scoped(BACKOFF_NAMESPACE, &console_key))
}

pub(in crate::enrollment) fn save_backoff(
    store: &SecureStore,
    console: &AdminConsole,
    backoff: &Backoff,
) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.write_json(&scoped(BACKOFF_NAMESPACE, &console_key), backoff)
}

pub(crate) fn clear_backoff(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.remove(&scoped(BACKOFF_NAMESPACE, &console_key))
}

#[cfg(test)]
mod tests {
    #[test]
    fn back_off_lasts_an_hour_for_a_cap_and_a_day_for_a_block() {
        assert_eq!(BackoffState::CapReached.seconds(), 60 * 60);
        assert_eq!(BackoffState::Blocked.seconds(), 24 * 60 * 60);
    }

    #[test]
    fn every_copy_of_a_user_key_seed_is_wiped_on_drop() {
        fn wiped_on_drop<T: zeroize::ZeroizeOnDrop>() {}
        wiped_on_drop::<SeedText>();
        wiped_on_drop::<DeviceSigningKey>();
        let key = DeviceSigningKey::from_test_seed([9; 32]);
        assert_eq!(key.duplicate().public_key(), key.public_key());
    }

    use super::*;

    const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
    const USER_KEY: &str = "7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
    const OS_ACCOUNT: &str = "NmCc1lqna059FA8dJkG5VaH_7A9UtQbt_RDIu8e6ePE";

    fn console() -> AdminConsole {
        AdminConsole::parse("https://console.example.com").expect("console")
    }

    fn store() -> SecureStore {
        crate::test_store::thread_store("user-key-store", "user-key-store-test", [0x44; 32])
            .expect("store")
    }

    pub(in crate::enrollment) fn identity(
        issuer: &str,
        subject: &str,
    ) -> crate::storage::StorageBinding {
        crate::storage::StorageBinding {
            tenant_id: String::from("tenant-1"),
            issuer: issuer.to_string(),
            subject: subject.to_string(),
        }
    }

    fn key(subject: &str) -> UserKey {
        UserKey {
            enrollment_id: String::from(ENROLLMENT),
            user_key_id: String::from(USER_KEY),
            subject_hash: subject_hash(&identity("https://idp.example.com", subject))
                .expect("hash"),
            os_account: OsAccount::try_from(String::from(OS_ACCOUNT)).expect("os account"),
            binding: Binding::MachineAttested,
            attested_at: None,
            key: DeviceSigningKey::from_test_seed([5; 32]),
        }
    }

    #[test]
    fn a_stored_user_key_fits_its_wiped_buffer_without_reallocating() {
        let store = store();
        save(&store, &console(), &key("user-a")).expect("save");
        let console_key = console_key(&console());
        let stored = store
            .read_bytes(&scoped(USER_KEY_NAMESPACE, &console_key))
            .expect("read")
            .expect("stored");
        assert!(stored.len() < STORED_KEY_CAPACITY, "{}", stored.len());
    }

    #[test]
    fn a_user_key_round_trips_and_is_forgotten() {
        let store = store();
        assert!(load(&store, &console()).expect("load").is_none());
        save(&store, &console(), &key("user-a")).expect("save");
        let loaded = load(&store, &console()).expect("load").expect("present");
        assert_eq!(loaded.user_key_id, USER_KEY);
        assert_eq!(loaded.enrollment_id, ENROLLMENT);
        assert_eq!(loaded.binding, Binding::MachineAttested);
        assert_eq!(
            loaded.key.public_key(),
            DeviceSigningKey::from_test_seed([5; 32]).public_key()
        );
        forget(&store, &console()).expect("forget");
        assert!(load(&store, &console()).expect("load").is_none());
    }

    #[test]
    fn subject_hashes_separate_subjects_and_issuers() {
        let a = subject_hash(&identity("https://idp.example.com", "user-a")).expect("a");
        let b = subject_hash(&identity("https://idp.example.com", "user-b")).expect("b");
        let other = subject_hash(&identity("https://other.example.com", "user-a")).expect("other");
        let other_tenant = subject_hash(&crate::storage::StorageBinding {
            tenant_id: String::from("tenant-2"),
            ..identity("https://idp.example.com", "user-a")
        })
        .expect("other tenant");
        assert_eq!(a.len(), 43);
        assert_ne!(a, b);
        assert_ne!(a, other);
        assert_ne!(a, other_tenant);
        assert_eq!(
            subject_hash(&identity("https://idp.example.com", "  ")),
            None
        );
    }

    #[test]
    fn a_backoff_applies_only_to_its_enrolment_subject_and_window() {
        let store = store();
        let backoff = Backoff {
            state: BackoffState::Blocked,
            enrollment_id: Uuid::try_from(String::from(ENROLLMENT)).expect("uuid"),
            subject_hash: String::from("hash"),
            until: 100,
        };
        save_backoff(&store, &console(), &backoff).expect("save");
        let loaded = load_backoff(&store, &console())
            .expect("load")
            .expect("present");
        assert!(loaded.applies(ENROLLMENT, "hash", 99));
        assert!(!loaded.applies(ENROLLMENT, "hash", 100));
        assert!(!loaded.applies(ENROLLMENT, "other", 1));
        assert!(!loaded.applies(USER_KEY, "hash", 1));
        clear_backoff(&store, &console()).expect("clear");
        assert!(load_backoff(&store, &console()).expect("load").is_none());
        assert_eq!(BackoffState::Blocked.seconds(), 86_400);
        assert_eq!(BackoffState::CapReached.seconds(), 3_600);
    }
}
