use std::sync::Arc;

use anyhow::Result;

use super::testing::FakeCredentials;
use super::tests::{
    NOW, Scratch, assert_unchanged, binding, expect_refused, failed, recovered, reopen, seeded,
};
use super::*;
use crate::recovery_quarantine::GENERATION_FILE;
use crate::{ACCOUNT_MARKER, is_unavailable};

fn raw_key_of(credentials: &FakeCredentials, account: &str) -> Vec<u8> {
    let stored = credentials.get(account).expect("stored key");
    hex::decode(stored.trim_ascii()).expect("hex key")
}

fn legacy_store(scratch: &Scratch, credentials: &Arc<FakeCredentials>) -> String {
    let account = seeded(scratch, credentials);
    let raw = raw_key_of(credentials, &account);
    let canonical = scratch.root().canonicalize().expect("canonical");
    std::fs::remove_file(canonical.join(GENERATION_FILE)).expect("no generation");
    let legacy = account_for(&root_id_of(&canonical), &binding(), None).expect("account");
    credentials.remove(&account);
    credentials.put(&legacy, &raw);
    std::fs::write(canonical.join(ACCOUNT_MARKER), &legacy).expect("marker");
    legacy
}

#[test]
fn a_store_from_an_earlier_build_with_its_raw_key_opens_without_being_set_aside() {
    let scratch = Scratch::new("legacy-raw");
    let credentials = FakeCredentials::new();
    let legacy = legacy_store(&scratch, &credentials);
    let stored = credentials.get(&legacy).expect("raw key");
    let writes = credentials.writes();

    let opened = reopen(&scratch, &credentials).expect("the raw key still opens the data");
    assert!(opened.recovery.is_none());
    assert_eq!(opened.value.account_id(), legacy);
    assert_eq!(
        opened
            .value
            .read_json::<String>(&["anchor-v2", "console"])
            .expect("read"),
        Some(String::from("pinned-anchor"))
    );
    assert!(scratch.quarantines().is_empty());
    assert_eq!(credentials.get(&legacy), Some(stored));
    assert_eq!(credentials.writes(), writes);
}

#[test]
fn a_raw_key_that_does_not_open_the_data_is_rejected_not_malformed() {
    let scratch = Scratch::new("legacy-wrong");
    let credentials = FakeCredentials::new();
    let legacy = legacy_store(&scratch, &credentials);
    credentials.put(&legacy, &[0x42; 32]);

    let (_, recovery) = recovered(reopen(&scratch, &credentials));
    assert_eq!(recovery.reason, UnreadableReason::KeyRejected);
    assert_eq!(credentials.get(&legacy), Some(vec![0x42; 32]));
}

#[test]
fn an_all_zero_key_fails_closed_and_nothing_is_set_aside() {
    for zero in [vec![0u8; 32], b"0".repeat(64)] {
        let scratch = Scratch::new("zero-key");
        let credentials = FakeCredentials::new();
        let account = seeded(&scratch, &credentials);
        credentials.put(&account, &zero);

        let error = failed(reopen(&scratch, &credentials), "an all-zero key");
        assert!(is_unavailable(&error), "{error:#}");
        assert_eq!(crate::unreadable_reason(&error), None);
        assert_unchanged(&scratch);
        assert_eq!(credentials.get(&account), Some(zero));
    }
}

struct Vouchless;

impl KeySource for Vouchless {
    fn load_or_create(&self, _: &str, _: bool) -> Result<zeroize::Zeroizing<[u8; 32]>> {
        Err(unreadable(UnreadableReason::KeyMalformed))
    }

    fn forget(&self, _: &str) -> Result<()> {
        Ok(())
    }

    fn exists(&self, _: &str) -> Result<bool> {
        Ok(true)
    }
}

#[test]
fn a_malformed_key_from_a_source_that_cannot_vouch_for_it_is_never_set_aside() {
    let scratch = Scratch::new("vouchless");
    let credentials = FakeCredentials::new();
    seeded(&scratch, &credentials);
    let policy = scratch.policy();

    let error = failed(
        run(
            Request {
                root: scratch.root(),
                binding: binding(),
                policy: &policy,
                source: Arc::new(Vouchless),
                now: NOW,
            },
            Ok,
        ),
        "a key source that cannot vouch for a malformed key",
    );
    assert!(is_unavailable(&error), "{error:#}");
    assert_eq!(
        expect_refused(Err(error)),
        RecoveryRefused::KeySourceNotDefinitive
    );
    assert_unchanged(&scratch);
}
