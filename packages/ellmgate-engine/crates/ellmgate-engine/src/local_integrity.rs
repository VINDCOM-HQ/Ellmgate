use std::path::Path;

#[cfg(test)]
pub(crate) const TEST_KEY_FILE: &str = ".test-integrity-key";

const KEY_UNAVAILABLE: &str = "integrity_key_unavailable";

#[cfg(not(test))]
fn device_key(_dir: &Path) -> anyhow::Result<String> {
    ellmgate_local_storage::device_key::integrity_key()
}

#[cfg(test)]
fn device_key(dir: &Path) -> anyhow::Result<String> {
    let raw = std::fs::read_to_string(dir.join(TEST_KEY_FILE))?;
    let trimmed = raw.trim();
    anyhow::ensure!(!trimmed.is_empty(), "the test integrity key is empty");
    Ok(trimmed.to_string())
}

fn unavailable_reason(error: &anyhow::Error) -> &'static str {
    error
        .downcast_ref::<ellmgate_local_storage::device_key::DiscoveryFailure>()
        .map_or(KEY_UNAVAILABLE, |failure| failure.code())
}

fn report_unavailable(error: &anyhow::Error) -> &'static str {
    let reason = unavailable_reason(error);
    if crate::enrollment::acl::first_report(format!("device_key:{reason}")) {
        tracing::warn!(
            event = "device_key",
            outcome = "unavailable",
            reason,
            detail = %format!("{error:#}"),
            "the device integrity key is unavailable, so managed configuration cannot be verified"
        );
    }
    reason
}

pub(crate) fn key_or_reason(dir: &Path) -> Result<String, &'static str> {
    device_key(dir).map_err(|error| report_unavailable(&error))
}

pub(crate) fn key(dir: &Path) -> Option<String> {
    key_or_reason(dir).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-local-integrity-{label}-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        dir
    }

    #[test]
    fn a_rejected_keychain_helper_is_reported_by_its_specific_reason() {
        use ellmgate_local_storage::device_key::DiscoveryFailure;
        let rejected = anyhow::Error::new(DiscoveryFailure::Rejected(
            ellmgate_local_storage::device_key::TrustFailure::SignatureRejected,
        ))
        .context("the Ellmgate keychain helper is unavailable");
        assert_eq!(
            unavailable_reason(&rejected),
            "keychain_helper_signature_rejected"
        );
        let missing = anyhow::Error::new(DiscoveryFailure::NotFound);
        assert_eq!(unavailable_reason(&missing), "keychain_helper_not_found");
        assert_eq!(
            unavailable_reason(&anyhow::anyhow!("the credential store is unavailable")),
            "integrity_key_unavailable"
        );
    }

    #[test]
    fn a_missing_device_key_yields_a_reason_rather_than_a_key() {
        let dir = temp_dir("reason");
        assert_eq!(key_or_reason(&dir), Err("integrity_key_unavailable"));
        std::fs::write(dir.join(TEST_KEY_FILE), "device-key").expect("device");
        assert_eq!(key_or_reason(&dir).as_deref(), Ok("device-key"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_planted_earlier_key_file_is_never_used_to_verify_or_resign() {
        let dir = temp_dir("planted-key");
        let content = "{\"provider\":{}}";
        let planted = crate::provision::hmac_sign(
            crate::provision::MacPurpose::ManagedConfig,
            content,
            "planted-key",
        )
        .expect("sign");
        std::fs::write(dir.join("ellmgate.json"), content).expect("config");
        std::fs::write(dir.join("ellmgate.json.sig"), &planted).expect("sig");
        std::fs::write(dir.join(".config-key"), "planted-key").expect("plant");
        assert_eq!(key(&dir), None);
        std::fs::write(dir.join(TEST_KEY_FILE), "device-key").expect("device");
        assert_eq!(key(&dir).as_deref(), Some("device-key"));
        let signature = std::fs::read_to_string(dir.join("ellmgate.json.sig")).expect("sig");
        assert_eq!(signature, planted);
        assert!(!crate::provision::hmac_verify(
            crate::provision::MacPurpose::ManagedConfig,
            content,
            signature.trim(),
            "device-key"
        ));
        assert!(dir.join(".config-key").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
