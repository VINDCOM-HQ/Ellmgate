use std::path::PathBuf;

use super::test_support::{sample_bootstrap, typed};
use super::write::{ConfigBinding, remove_cached_config_in};
use super::{
    CONFIG_FILE, CONFIG_META_FILE, Committed, TrustAnchor, config_signature, trusted_write,
    write_then_confirm,
};

struct WrittenDir(PathBuf, std::sync::MutexGuard<'static, ()>);

impl WrittenDir {
    fn new(label: &str) -> Self {
        let lock = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-provision-confirm-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        std::fs::write(
            dir.join(crate::local_integrity::TEST_KEY_FILE),
            "device-integrity-key-0000000000000000",
        )
        .expect("key");
        Self(dir, lock)
    }

    fn has_config(&self) -> bool {
        self.0.join(CONFIG_FILE).exists() && self.0.join(CONFIG_META_FILE).exists()
    }
}

impl Drop for WrittenDir {
    fn drop(&mut self) {
        let _serialised = &self.1;
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn enrolled_binding() -> ConfigBinding {
    ConfigBinding {
        deployment_id: String::from("tenant-1"),
        enrollment_id: Some(String::from("44444444-4444-4444-8444-444444444444")),
    }
}

#[test]
fn a_config_written_while_trust_is_unchanged_is_kept() {
    let dir = WrittenDir::new("kept");
    let data = sample_bootstrap();
    assert!(
        write_then_confirm(
            &dir.0,
            &data,
            &typed(&data["config"]),
            &enrolled_binding(),
            None,
            || Ok(true)
        )
        .is_ok()
    );
    assert!(dir.has_config());
}

#[test]
fn a_config_written_across_a_trust_change_is_refused_as_trust_changed() {
    let dir = WrittenDir::new("changed");
    let data = sample_bootstrap();
    let failure = write_then_confirm(
        &dir.0,
        &data,
        &typed(&data["config"]),
        &enrolled_binding(),
        None,
        || {
            remove_cached_config_in(&dir.0)?;
            Ok(false)
        },
    )
    .expect_err("refused");
    assert_eq!(failure.unwrap_err().reason, "trust-changed");
    assert!(!dir.has_config());
}

#[test]
fn a_trust_check_that_cannot_run_removes_the_written_config() {
    let dir = WrittenDir::new("unreadable");
    let data = sample_bootstrap();
    let failure = write_then_confirm(
        &dir.0,
        &data,
        &typed(&data["config"]),
        &enrolled_binding(),
        None,
        || anyhow::bail!("trust store locked"),
    )
    .expect_err("refused");
    assert_eq!(failure.unwrap_err().reason, "integrity");
    assert!(!dir.has_config());
}

#[test]
fn replacing_the_cache_invalidates_the_previous_response_validator() {
    let dir = WrittenDir::new("replace-validator");
    let data = sample_bootstrap();
    let binding = enrolled_binding();
    let config = typed(&data["config"]);
    write_then_confirm(&dir.0, &data, &config, &binding, Some("first"), || Ok(true))
        .expect("write signed config");
    let validator = super::ConfigValidator {
        etag: "\"etag-1\"".into(),
        nonce: "first".into(),
    };
    assert!(super::validator_is_current(
        &dir.0,
        Some(&binding),
        &validator
    ));
    let mut other_enrollment = enrolled_binding();
    other_enrollment.enrollment_id = None;
    assert!(!super::validator_is_current(
        &dir.0,
        Some(&other_enrollment),
        &validator
    ));
    let checkpoint = crate::clock::now_ms() + 3_600_000;
    write_then_confirm(
        &dir.0,
        &data,
        &config,
        &binding,
        Some("replacement"),
        || {
            super::write::record_clock(&dir.0, checkpoint).expect("overlapping clock checkpoint");
            Ok(true)
        },
    )
    .expect("replace signed config");
    assert!(!super::validator_is_current(
        &dir.0,
        Some(&binding),
        &validator
    ));
    let meta = super::write::read_config_meta(&dir.0).expect("replacement metadata");
    assert_eq!(meta["configNonce"], "replacement");
    assert!(meta[super::write::CLOCK_HIGH_WATER_FIELD].as_u64().unwrap() < checkpoint);
}

#[test]
fn a_trusted_write_carries_the_committed_enrolment_and_generation() {
    let committed = Committed {
        anchor: TrustAnchor {
            deployment_id: Some(String::from("tenant-1")),
            pinned_from: Some(crate::enrollment::anchor::PinnedFrom {
                enrollment_id: Some(String::from("44444444-4444-4444-8444-444444444444")),
                kid: String::from("k1_AAAAAAAAAAAAAAAA"),
                enrolled_at: Some(1),
            }),
            ..TrustAnchor::from_key(config_signature::PublicKey {
                kid: String::from("k1_AAAAAAAAAAAAAAAA"),
                public_key: "A".repeat(43),
            })
        },
        generation: 7,
    };
    let Ok(trusted) = trusted_write(&committed) else {
        panic!("a bound anchor yields a trusted write");
    };
    assert_eq!(trusted.binding, enrolled_binding());
    assert_eq!(trusted.expected, committed.bound());
    assert_eq!(trusted.generation, 7);
    let unbound = Committed {
        anchor: TrustAnchor {
            deployment_id: None,
            ..committed.anchor
        },
        generation: 7,
    };
    assert!(trusted_write(&unbound).is_err());
}
