use super::policy::{SandboxEntry, SandboxSpec};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

const STATE_FILENAME: &str = ".sandbox-state.json";
const STATE_SCHEMA_VERSION: u32 = 1;
const MAX_STATE_FILE_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Default, Deserialize, Serialize, Clone)]
pub struct StoredState {
    #[serde(default)]
    pub entries: Vec<SandboxEntry>,
    #[serde(default, rename = "updatedAt")]
    pub updated_at: u64,
    #[serde(default, rename = "userId")]
    pub user_id: Option<String>,
    #[serde(default, rename = "groupIds")]
    pub group_ids: Vec<String>,
    #[serde(default)]
    pub hostname: Option<String>,
    #[serde(default, rename = "localPreference")]
    pub local_preference: Option<SandboxSpec>,
}

#[derive(Debug, Serialize, Deserialize)]
struct SignedEnvelope {
    #[serde(rename = "_version")]
    version: u32,
    #[serde(rename = "_state")]
    state: StoredState,
    #[serde(rename = "_sig")]
    sig: String,
}

#[derive(Debug, Serialize)]
struct SignedBody<'a> {
    version: u32,
    state: &'a StoredState,
}

pub enum StateLoad {
    Absent,
    Valid(StoredState),
    Unmigrated(StoredState),
    Tampered,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Signing {
    Optional,
    Required,
}

fn state_path(dir: &Path) -> PathBuf {
    dir.join(STATE_FILENAME)
}

fn ensure_not_symlink(path: &Path) -> Result<(), ()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err(()),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err(()),
    }
}

fn read_signing_key(dir: &Path) -> Option<String> {
    crate::local_integrity::key(dir)
}

fn compute_hmac(body: &str, key: &str) -> String {
    ellmgate_local_storage::device_key::purpose_mac_hex(
        key,
        ellmgate_local_storage::device_key::MacPurpose::SandboxState,
        body,
    )
    .unwrap_or_default()
}

fn compute_unlabelled_hmac(body: &str, key: &str) -> String {
    ellmgate_local_storage::device_key::unlabelled_mac_hex(key, body).unwrap_or_default()
}

fn timing_safe_eq(a: &str, b: &str) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.as_bytes().iter().zip(b.as_bytes().iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn serialise_body(state: &StoredState) -> Result<String, String> {
    serde_json::to_string(&SignedBody {
        version: STATE_SCHEMA_VERSION,
        state,
    })
    .map_err(|_| "failed to serialise sandbox state body".to_string())
}

pub fn load_state(dir: &Path, signing: Signing) -> StateLoad {
    let path = state_path(dir);
    if ensure_not_symlink(&path).is_err() {
        return StateLoad::Tampered;
    }
    let metadata = match fs::metadata(&path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return StateLoad::Absent,
        Err(_) => return StateLoad::Tampered,
    };
    if metadata.len() > MAX_STATE_FILE_BYTES {
        return StateLoad::Tampered;
    }
    let body = match fs::read_to_string(&path) {
        Ok(b) => b,
        Err(_) => return StateLoad::Tampered,
    };

    let envelope: SignedEnvelope = match serde_json::from_str(&body) {
        Ok(e) => e,
        Err(_) => return StateLoad::Tampered,
    };
    if envelope.version != STATE_SCHEMA_VERSION {
        return StateLoad::Tampered;
    }

    match (read_signing_key(dir), signing) {
        (None, Signing::Required) => StateLoad::Tampered,
        (None, Signing::Optional) if envelope.sig.is_empty() => StateLoad::Valid(envelope.state),
        (None, Signing::Optional) => StateLoad::Tampered,
        (Some(key), _) => verified(envelope, &key),
    }
}

fn verified(envelope: SignedEnvelope, key: &str) -> StateLoad {
    let Ok(body_text) = serialise_body(&envelope.state) else {
        return StateLoad::Tampered;
    };
    let matches =
        |expected: String| !expected.is_empty() && timing_safe_eq(&expected, &envelope.sig);
    if matches(compute_hmac(&body_text, key)) {
        StateLoad::Valid(envelope.state)
    } else if matches(compute_unlabelled_hmac(&body_text, key)) {
        StateLoad::Unmigrated(envelope.state)
    } else {
        StateLoad::Tampered
    }
}

pub fn write_state(
    dir: &Path,
    signing_key: Option<&str>,
    state: &StoredState,
) -> Result<(), String> {
    ensure_not_symlink(dir).map_err(|_| "managed dir is a symlink".to_string())?;
    fs::create_dir_all(dir).map_err(|_| "failed to create managed config dir".to_string())?;

    let final_path = state_path(dir);
    ensure_not_symlink(&final_path).map_err(|_| "state path is a symlink".to_string())?;
    let tmp_path = dir.join(format!(".{STATE_FILENAME}.tmp"));
    ensure_not_symlink(&tmp_path).map_err(|_| "temp state path is a symlink".to_string())?;

    let body_text = serialise_body(state)?;
    let sig = match signing_key {
        Some(k) => compute_hmac(&body_text, k),
        None => String::new(),
    };

    let envelope = SignedEnvelope {
        version: STATE_SCHEMA_VERSION,
        state: state.clone(),
        sig,
    };
    let envelope_text = serde_json::to_string(&envelope)
        .map_err(|_| "failed to serialise sandbox envelope".to_string())?;

    fs::write(&tmp_path, envelope_text.as_bytes())
        .map_err(|_| "failed to write sandbox state".to_string())?;
    fs::rename(&tmp_path, &final_path)
        .map_err(|_| "failed to persist sandbox state".to_string())?;
    Ok(())
}

#[cfg(test)]
pub(super) fn write_unlabelled_for_tests(dir: &Path, key: &str, state: &StoredState) {
    let body = serialise_body(state).unwrap_or_default();
    let envelope = SignedEnvelope {
        version: STATE_SCHEMA_VERSION,
        state: state.clone(),
        sig: compute_unlabelled_hmac(&body, key),
    };
    let text = serde_json::to_string(&envelope).unwrap_or_default();
    let _ = fs::write(state_path(dir), text);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sandbox::policy::SandboxEntry;

    fn temp_dir() -> PathBuf {
        let nanos = SystemTimeNanos::next();
        let dir = std::env::temp_dir().join(format!("ellmgate-sbx-state-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    struct SystemTimeNanos;
    impl SystemTimeNanos {
        fn next() -> u128 {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        }
    }

    fn strict_entry() -> SandboxEntry {
        serde_json::from_value(serde_json::json!({
            "scope": "user",
            "scopeId": "u1",
            "spec": { "mode": "strict", "allowNetwork": false, "allowHosts": [], "allowPaths": [] }
        }))
        .unwrap()
    }

    #[test]
    fn serialise_body_matches_typescript_canonical_form() {
        let body = serialise_body(&StoredState::default()).unwrap();
        let expected = r#"{"version":1,"state":{"entries":[],"updatedAt":0,"userId":null,"groupIds":[],"hostname":null,"localPreference":null}}"#;
        assert_eq!(body, expected);
    }

    #[test]
    fn the_unlabelled_hmac_still_matches_the_typescript_reference_for_migration() {
        let body = r#"{"version":1,"state":{"entries":[],"updatedAt":0,"userId":null,"groupIds":[],"hostname":null,"localPreference":null}}"#;
        let sig = compute_unlabelled_hmac(body, "test-key");
        assert_eq!(
            sig,
            "89f7029df77bfb002e8ba5287a3e5bb9ac4098c29d7f9a54b4568f027d38245b"
        );
    }

    #[test]
    fn the_state_mac_carries_its_purpose_label() {
        let body = r#"{"version":1,"state":{}}"#;
        assert_ne!(
            compute_hmac(body, "test-key"),
            compute_unlabelled_hmac(body, "test-key")
        );
        let managed_config = ellmgate_local_storage::device_key::purpose_mac_hex(
            "test-key",
            ellmgate_local_storage::device_key::MacPurpose::ManagedConfig,
            body,
        )
        .expect("mac");
        assert_ne!(compute_hmac(body, "test-key"), managed_config);
    }

    fn write_envelope(dir: &Path, state: &StoredState, sig: &str) {
        let envelope = SignedEnvelope {
            version: STATE_SCHEMA_VERSION,
            state: state.clone(),
            sig: sig.to_string(),
        };
        fs::write(state_path(dir), serde_json::to_string(&envelope).unwrap()).unwrap();
    }

    fn strict_state() -> StoredState {
        StoredState {
            entries: vec![strict_entry()],
            ..StoredState::default()
        }
    }

    #[test]
    fn an_unsigned_state_without_a_device_key_is_tampered_on_an_enrolled_device() {
        let dir = temp_dir();
        write_envelope(&dir, &strict_state(), "");
        assert!(matches!(
            load_state(&dir, Signing::Required),
            StateLoad::Tampered
        ));
        assert!(matches!(
            load_state(&dir, Signing::Optional),
            StateLoad::Valid(_)
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_state_signed_in_the_unlabelled_form_is_reported_unmigrated() {
        let dir = temp_dir();
        fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
        let state = strict_state();
        let body = serialise_body(&state).unwrap();
        write_envelope(&dir, &state, &compute_unlabelled_hmac(&body, "test-key"));
        assert!(matches!(
            load_state(&dir, Signing::Required),
            StateLoad::Unmigrated(_)
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_state_signed_under_another_purpose_is_tampered() {
        let dir = temp_dir();
        fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
        let state = strict_state();
        let body = serialise_body(&state).unwrap();
        let foreign = ellmgate_local_storage::device_key::purpose_mac_hex(
            "test-key",
            ellmgate_local_storage::device_key::MacPurpose::ConfigMeta,
            &body,
        )
        .unwrap();
        write_envelope(&dir, &state, &foreign);
        assert!(matches!(
            load_state(&dir, Signing::Required),
            StateLoad::Tampered
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn absent_state_is_absent() {
        let dir = temp_dir();
        assert!(matches!(
            load_state(&dir, Signing::Required),
            StateLoad::Absent
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_then_load_roundtrips_valid() {
        let dir = temp_dir();
        fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
        let state = StoredState {
            entries: vec![strict_entry()],
            ..StoredState::default()
        };
        write_state(&dir, Some("test-key"), &state).unwrap();
        match load_state(&dir, Signing::Required) {
            StateLoad::Valid(loaded) => {
                assert_eq!(loaded.entries.len(), 1);
                assert_eq!(loaded.entries[0].spec.mode, "strict");
            }
            _ => panic!("expected Valid"),
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn tampered_body_is_detected() {
        let dir = temp_dir();
        fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
        write_state(
            &dir,
            Some("test-key"),
            &StoredState {
                entries: vec![strict_entry()],
                ..StoredState::default()
            },
        )
        .unwrap();
        let path = state_path(&dir);
        let original = fs::read_to_string(&path).unwrap();
        let tampered = original.replace("strict", "off");
        assert_ne!(original, tampered);
        fs::write(&path, tampered).unwrap();
        assert!(matches!(
            load_state(&dir, Signing::Required),
            StateLoad::Tampered
        ));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn signed_state_without_key_is_tampered() {
        let dir = temp_dir();
        fs::write(dir.join(crate::local_integrity::TEST_KEY_FILE), "test-key").unwrap();
        write_state(
            &dir,
            Some("test-key"),
            &StoredState {
                entries: vec![strict_entry()],
                ..StoredState::default()
            },
        )
        .unwrap();
        fs::remove_file(dir.join(crate::local_integrity::TEST_KEY_FILE)).unwrap();
        assert!(matches!(
            load_state(&dir, Signing::Required),
            StateLoad::Tampered
        ));
        let _ = fs::remove_dir_all(&dir);
    }
}
