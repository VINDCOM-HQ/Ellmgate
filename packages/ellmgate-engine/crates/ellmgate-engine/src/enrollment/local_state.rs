use ellmgate_local_storage::SecureStore;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::anchor::TrustAnchor;
use super::console::AdminConsole;
use super::console_scoped::{
    console_key, forget_console_scoped_unlocked, read_console_scoped_unlocked,
};
use super::protocol::DeviceSigningKey;
use super::record::USER_RECORD_NAMESPACE;
use super::schema::protocol::{decode_fixed, encode};
use super::schema::record::EnrollmentRecordV2;
use super::schema::wire::{Rfc3339Timestamp, Uuid};
use super::user_key_store::{BACKOFF_NAMESPACE, USER_KEY_NAMESPACE};
use crate::config_trust::ANCHOR_NAMESPACES;

const DEVICE_KEY_NAMESPACE: &str = "enrollment-device-key-v1";
const MACHINE_DEVICE_KEY_NAMESPACE: &str = "enrollment-machine-device-key-v1";
const REVOKED_NAMESPACE: &str = "enrollment-revoked-v1";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct StoredDeviceKey {
    enrollment_id: Uuid,
    seed: String,
}

pub(crate) struct DeviceKey {
    pub(crate) enrollment_id: String,
    pub(crate) key: DeviceSigningKey,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::enrollment) struct RevokedMarker {
    pub(in crate::enrollment) enrollment_id: Uuid,
    pub(in crate::enrollment) revoked_at: Rfc3339Timestamp,
}

fn scoped<'a>(namespace: &'a str, key: &'a str) -> [&'a str; 2] {
    [namespace, key]
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum KeyScope {
    User,
    Machine,
}

impl KeyScope {
    fn namespace(self) -> &'static str {
        match self {
            Self::User => DEVICE_KEY_NAMESPACE,
            Self::Machine => MACHINE_DEVICE_KEY_NAMESPACE,
        }
    }
}

pub(crate) fn save_device_key(
    store: &SecureStore,
    console: &AdminConsole,
    enrollment_id: &str,
    key: &DeviceSigningKey,
) -> anyhow::Result<()> {
    save_scoped_device_key(store, KeyScope::User, console, enrollment_id, key)
}

pub(crate) fn save_scoped_device_key(
    store: &SecureStore,
    scope: KeyScope,
    console: &AdminConsole,
    enrollment_id: &str,
    key: &DeviceSigningKey,
) -> anyhow::Result<()> {
    let seed = key.seed();
    let stored = StoredDeviceKey {
        enrollment_id: Uuid::try_from(enrollment_id.to_string())
            .map_err(|_| anyhow::anyhow!("an enrolment id is malformed"))?,
        seed: encode(seed.as_ref()),
    };
    let console_key = console_key(console);
    store.write_json(&scoped(scope.namespace(), &console_key), &stored)
}

pub(crate) fn load_device_key(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<Option<DeviceKey>> {
    load_scoped_device_key(store, KeyScope::User, console)
}

pub(crate) fn forget_scoped_device_key(
    store: &SecureStore,
    scope: KeyScope,
    console: &AdminConsole,
) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.remove(&scoped(scope.namespace(), &console_key))
}

pub(crate) fn load_scoped_device_key(
    store: &SecureStore,
    scope: KeyScope,
    console: &AdminConsole,
) -> anyhow::Result<Option<DeviceKey>> {
    let console_key = console_key(console);
    let Some(stored) =
        store.read_json::<StoredDeviceKey>(&scoped(scope.namespace(), &console_key))?
    else {
        return Ok(None);
    };
    let seed = Zeroizing::new(
        decode_fixed(&stored.seed, 32)
            .ok_or_else(|| anyhow::anyhow!("a stored device key is malformed"))?,
    );
    let mut bytes = Zeroizing::new([0u8; 32]);
    bytes.copy_from_slice(&seed);
    Ok(Some(DeviceKey {
        enrollment_id: String::from(stored.enrollment_id),
        key: DeviceSigningKey::from_seed(&bytes),
    }))
}

pub(in crate::enrollment) fn mark_revoked(
    store: &SecureStore,
    console: &AdminConsole,
    marker: &RevokedMarker,
) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.write_json(&scoped(REVOKED_NAMESPACE, &console_key), marker)
}

pub(in crate::enrollment) fn load_revoked(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<Option<RevokedMarker>> {
    let console_key = console_key(console);
    store.read_json(&scoped(REVOKED_NAMESPACE, &console_key))
}

pub(crate) fn clear_revoked(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.remove(&scoped(REVOKED_NAMESPACE, &console_key))
}

pub(in crate::enrollment) fn write_user_record(
    store: &SecureStore,
    console: &AdminConsole,
    record: &EnrollmentRecordV2,
) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.write_json(&scoped(USER_RECORD_NAMESPACE, &console_key), record)
}

struct UserScopeBefore {
    device: Option<DeviceKey>,
    revoked: Option<RevokedMarker>,
}

impl UserScopeBefore {
    fn read(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<Self> {
        Ok(Self {
            device: load_device_key(store, console)?,
            revoked: load_revoked(store, console)?,
        })
    }

    fn restore(&self, store: &SecureStore, console: &AdminConsole) -> anyhow::Result<()> {
        match &self.device {
            Some(device) => save_device_key(store, console, &device.enrollment_id, &device.key)?,
            None => forget_scoped_device_key(store, KeyScope::User, console)?,
        }
        match &self.revoked {
            Some(marker) => mark_revoked(store, console, marker),
            None => clear_revoked(store, console),
        }
    }
}

pub(in crate::enrollment) fn write_user_enrolment_unlocked(
    store: &SecureStore,
    console: &AdminConsole,
    record: &EnrollmentRecordV2,
    enrollment_id: &str,
    device: &DeviceSigningKey,
) -> anyhow::Result<()> {
    let before = UserScopeBefore::read(store, console)?;
    let written = save_device_key(store, console, enrollment_id, device)
        .and_then(|()| clear_revoked(store, console))
        .and_then(|()| write_user_record(store, console, record));
    if written.is_err() {
        before.restore(store, console)?;
    }
    written
}

pub(crate) fn read_anchor(
    store: &SecureStore,
    console: &AdminConsole,
) -> anyhow::Result<Option<TrustAnchor>> {
    store.with_exclusive_lock(|| {
        read_console_scoped_unlocked(store, ANCHOR_NAMESPACES, console, TrustAnchor::is_valid)
    })
}

pub(crate) fn forget_user_scope(store: &SecureStore, console: &AdminConsole) -> anyhow::Result<()> {
    let console_key = console_key(console);
    store.with_exclusive_lock(|| {
        store.remove(&scoped(USER_RECORD_NAMESPACE, &console_key))?;
        store.remove(&scoped(DEVICE_KEY_NAMESPACE, &console_key))?;
        store.remove(&scoped(REVOKED_NAMESPACE, &console_key))?;
        store.remove(&scoped(USER_KEY_NAMESPACE, &console_key))?;
        store.remove(&scoped(BACKOFF_NAMESPACE, &console_key))?;
        forget_console_scoped_unlocked(store, ANCHOR_NAMESPACES, console)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn console() -> AdminConsole {
        AdminConsole::parse("https://console.example.com").expect("console")
    }

    fn store() -> SecureStore {
        crate::test_store::thread_store("local-state", "local-state-test", [0x33; 32])
            .expect("store")
    }

    const ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";

    #[test]
    fn a_device_key_round_trips_through_the_encrypted_store() {
        let store = store();
        assert!(load_device_key(&store, &console()).expect("load").is_none());
        let key = DeviceSigningKey::from_test_seed([7; 32]);
        save_device_key(&store, &console(), ENROLLMENT, &key).expect("save");
        let loaded = load_device_key(&store, &console())
            .expect("load")
            .expect("present");
        assert_eq!(loaded.enrollment_id, ENROLLMENT);
        assert_eq!(loaded.key.public_key(), key.public_key());
        assert!(save_device_key(&store, &console(), "not-a-uuid", &key).is_err());
    }

    #[test]
    fn a_failed_record_write_restores_the_previous_device_key_and_revocation() {
        let store = store();
        let previous = DeviceSigningKey::from_test_seed([3; 32]);
        save_device_key(&store, &console(), ENROLLMENT, &previous).expect("save");
        let marker = RevokedMarker {
            enrollment_id: Uuid::try_from(ENROLLMENT.to_string()).expect("uuid"),
            revoked_at: Rfc3339Timestamp::try_from(String::from("2027-01-15T07:00:00.000Z"))
                .expect("timestamp"),
        };
        mark_revoked(&store, &console(), &marker).expect("mark");
        let blocked = store
            .root()
            .join(USER_RECORD_NAMESPACE)
            .join(format!("{}.json", console_key(&console())));
        std::fs::create_dir_all(blocked.join("occupied")).expect("block the record path");
        let record: EnrollmentRecordV2 = serde_json::from_value(serde_json::json!({
            "v": 2,
            "enrollmentId": "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
            "deploymentId": "11111111-1111-4111-8111-111111111111",
            "consoleUrl": "https://console.example.com",
            "signingKey": {
                "kid": crate::config_signature::derive_kid(&"A".repeat(43)).expect("kid"),
                "publicKey": "A".repeat(43)
            },
            "enrolledAt": "2027-01-16T00:00:00Z",
            "source": "user",
            "serverProof": "B".repeat(43),
        }))
        .expect("record");
        let next = DeviceSigningKey::from_test_seed([4; 32]);
        let written = store.with_exclusive_lock(|| {
            write_user_enrolment_unlocked(
                &store,
                &console(),
                &record,
                "7a1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f",
                &next,
            )
        });
        let _ = std::fs::remove_dir_all(&blocked);
        assert!(written.is_err());
        let kept = load_device_key(&store, &console())
            .expect("load")
            .expect("previous key");
        assert_eq!(kept.enrollment_id, ENROLLMENT);
        assert_eq!(kept.key.public_key(), previous.public_key());
        assert_eq!(
            load_revoked(&store, &console()).expect("load"),
            Some(marker)
        );
    }

    #[test]
    fn forgetting_the_user_scope_removes_every_entry_and_tombstones_the_anchor() {
        let store = store();
        let key = DeviceSigningKey::from_test_seed([9; 32]);
        save_device_key(&store, &console(), ENROLLMENT, &key).expect("save");
        let marker = RevokedMarker {
            enrollment_id: Uuid::try_from(ENROLLMENT.to_string()).expect("uuid"),
            revoked_at: Rfc3339Timestamp::try_from(String::from("2027-01-15T07:00:00.000Z"))
                .expect("timestamp"),
        };
        mark_revoked(&store, &console(), &marker).expect("mark");
        assert_eq!(
            load_revoked(&store, &console()).expect("load"),
            Some(marker)
        );
        let anchor = TrustAnchor::from_key(crate::config_signature::PublicKey {
            kid: crate::config_signature::derive_kid(&"A".repeat(43)).expect("kid"),
            public_key: "A".repeat(43),
        });
        crate::enrollment::console_scoped::write_console_scoped(
            &store,
            ANCHOR_NAMESPACES,
            &console(),
            &anchor,
        )
        .expect("anchor");
        assert_eq!(read_anchor(&store, &console()).expect("read"), Some(anchor));
        forget_user_scope(&store, &console()).expect("forget");
        assert!(load_device_key(&store, &console()).expect("load").is_none());
        assert!(load_revoked(&store, &console()).expect("load").is_none());
        assert_eq!(read_anchor(&store, &console()).expect("read"), None);
    }
}
