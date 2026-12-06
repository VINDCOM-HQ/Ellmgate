use std::cell::Cell;

use super::*;
use crate::enrollment::console::ENROLLMENT_CONFIG_FILE;
use crate::enrollment::console_scoped::console_key;
use crate::enrollment::policy::MachinePolicy;
use crate::enrollment::record::{MachineRecord, RecordSource, USER_RECORD_NAMESPACE};
use crate::enrollment::reroot::RerootStep;

pub(super) const DEPLOYMENT_A: &str = "11111111-1111-4111-8111-111111111111";
pub(super) const DEPLOYMENT_B: &str = "33333333-3333-4333-8333-333333333333";
pub(super) const ENROLMENT_1: &str = "44444444-4444-4444-8444-444444444444";
const ENROLMENT_2: &str = "55555555-5555-4555-8555-555555555555";
pub(super) const NOW: u64 = 1_800_000_000;

#[derive(Default)]
pub(super) struct CountingEffects {
    invalidations: Cell<usize>,
}

impl RerootEffects for CountingEffects {
    fn drop_bearer(&self) {
        self.invalidations.set(self.invalidations.get() + 1);
    }

    fn clear_config_etag(&self) {}

    fn forget_device_credential(&self, _: &AdminConsole) -> anyhow::Result<()> {
        Ok(())
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        Ok(())
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        Ok(())
    }
}

fn console(raw: &str) -> AdminConsole {
    AdminConsole::parse(raw).expect("console")
}

pub(super) fn target() -> AdminConsole {
    console("https://console.example.com")
}

pub(super) fn key(letter: char) -> PublicKey {
    PublicKey {
        kid: format!("k1_{}", letter.to_string().repeat(16)),
        public_key: letter.to_string().repeat(43),
    }
}

pub(super) fn bound(deployment: &str) -> TrustAnchor {
    TrustAnchor {
        deployment_id: Some(deployment.to_string()),
        user_id: Some(String::from("user-1")),
        issued_at: 10,
        ..TrustAnchor::from_key(key('S'))
    }
}

pub(super) fn record(enrollment_id: &str, deployment_id: &str, enrolled_at: u64) -> VerifiedRecord {
    VerifiedRecord {
        enrollment_id: enrollment_id.to_string(),
        deployment_id: deployment_id.to_string(),
        key: key('R'),
        enrolled_at,
        source: RecordSource::Machine,
    }
}

fn policy(expected: Option<&str>, keys: Vec<PublicKey>, allow_user: bool) -> MachinePolicy {
    MachinePolicy {
        console_url: target().url().to_string(),
        expected_deployment_id: expected.map(str::to_string),
        pinned_keys: keys,
        allow_user_enrollment: allow_user,
        allow_user_unenroll: true,
        proxy_url: None,
        proxy_bypass: Vec::new(),
        trusted_ca_certificates: Vec::new(),
    }
}

pub(super) fn clean_store() -> SecureStore {
    let store = store().expect("store");
    for entry in store.list_all().expect("list") {
        let parts: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&parts).expect("clear");
    }
    store
}

pub(super) fn seed_user_record(store: &SecureStore, deployment: &str) {
    let public_key = "A".repeat(43);
    let document = serde_json::json!({
        "v": 2,
        "enrollmentId": ENROLMENT_1,
        "deploymentId": deployment,
        "consoleUrl": target().url(),
        "signingKey": { "kid": config_signature::derive_kid(&public_key), "publicKey": public_key },
        "enrolledAt": "2026-10-17T00:00:00Z",
        "source": "user",
        "serverProof": "B".repeat(43),
    });
    store
        .write_json(&[USER_RECORD_NAMESPACE, &console_key(&target())], &document)
        .expect("user record");
}

pub(super) fn seed(store: &SecureStore, anchor: &TrustAnchor) {
    write_console_scoped_unlocked(store, ANCHOR_NAMESPACES, &target(), anchor).expect("seed");
}

pub(super) fn stored(store: &SecureStore) -> Option<TrustAnchor> {
    read_console_scoped_unlocked(store, ANCHOR_NAMESPACES, &target(), TrustAnchor::is_valid)
        .expect("read")
}

pub(super) fn resolve(
    store: &SecureStore,
    inputs: TrustInputs,
    effects: &CountingEffects,
) -> anyhow::Result<Resolution> {
    let console = target();
    Resolver {
        state: &TrustState::default(),
        store,
        console: &console,
        effects,
        now: NOW,
    }
    .resolve(inputs, &mut |_| Ok(()))
}

fn commit_with(
    store: &SecureStore,
    console: &AdminConsole,
    basis: Option<&TrustAnchor>,
    verified: TrustAnchor,
) -> Result<TrustAnchor, CommitError> {
    commit_in(&TrustState::default(), store, console, basis, verified)
        .map(|committed| committed.anchor)
}

pub(super) fn with_record(record: VerifiedRecord) -> TrustInputs {
    TrustInputs {
        machine_record: MachineRecord::Verified(record),
        ..TrustInputs::default()
    }
}

#[test]
fn a_new_verified_enrolment_re_roots_a_device_bound_to_another_deployment() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let effects = CountingEffects::default();
    let resolved = resolve(
        &store,
        with_record(record(ENROLMENT_1, DEPLOYMENT_B, 100)),
        &effects,
    )
    .expect("resolve");
    let anchor = resolved.anchor.expect("anchor");
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_B));
    assert_eq!(anchor.keys, vec![key('R')]);
    assert_eq!(stored(&store), Some(anchor));
    assert_eq!(effects.invalidations.get(), 1);
}

#[test]
fn replaying_the_applied_record_or_an_older_or_retired_one_never_re_roots() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let effects = CountingEffects::default();
    resolve(
        &store,
        with_record(record(ENROLMENT_1, DEPLOYMENT_B, 100)),
        &effects,
    )
    .expect("first");
    resolve(
        &store,
        with_record(record(ENROLMENT_2, DEPLOYMENT_A, 200)),
        &effects,
    )
    .expect("second");
    assert_eq!(effects.invalidations.get(), 2);
    let current = stored(&store).expect("anchor");
    assert_eq!(current.retired_enrollments, vec![ENROLMENT_1.to_string()]);
    for replay in [
        record(ENROLMENT_2, DEPLOYMENT_A, 200),
        record(ENROLMENT_1, DEPLOYMENT_B, 900),
        record("66666666-6666-4666-8666-666666666666", DEPLOYMENT_B, 150),
    ] {
        let resolved = resolve(&store, with_record(replay), &effects).expect("resolve");
        assert_eq!(resolved.anchor, Some(current.clone()));
    }
    assert_eq!(effects.invalidations.get(), 2);
}

#[test]
fn the_stored_anchor_beats_policy_and_pins_which_never_change_a_bound_deployment() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let effects = CountingEffects::default();
    let inputs = TrustInputs {
        policy: PolicyInput::Usable(policy(Some(DEPLOYMENT_B), vec![key('P')], true)),
        enrollment_key: Some(key('E')),
        development_key: Some(key('D')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, inputs, &effects).expect("resolve");
    assert_eq!(resolved.anchor, Some(bound(DEPLOYMENT_A)));
    assert_eq!(resolved.expected_deployment, None);
    assert_eq!(effects.invalidations.get(), 0);
}

#[test]
fn pinned_policy_applies_only_at_first_use_and_names_the_expected_deployment() {
    let store = clean_store();
    let effects = CountingEffects::default();
    let inputs = TrustInputs {
        policy: PolicyInput::Usable(policy(Some(DEPLOYMENT_B), vec![key('P')], true)),
        enrollment_key: Some(key('E')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, inputs, &effects).expect("resolve");
    let anchor = resolved.anchor.expect("policy anchor");
    assert_eq!(anchor.keys, vec![key('P')]);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_B));
    assert_eq!(resolved.expected_deployment.as_deref(), Some(DEPLOYMENT_B));
    assert_eq!(stored(&store), None);

    let expected_only = TrustInputs {
        policy: PolicyInput::Usable(policy(Some(DEPLOYMENT_B), vec![], true)),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, expected_only, &effects).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert_eq!(resolved.expected_deployment.as_deref(), Some(DEPLOYMENT_B));

    let enrollment_pin = TrustInputs {
        enrollment_key: Some(key('E')),
        development_key: Some(key('D')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, enrollment_pin, &effects).expect("resolve");
    assert_eq!(resolved.anchor.expect("pin").keys, vec![key('E')]);
    let nothing = resolve(&store, TrustInputs::default(), &effects).expect("none");
    assert_eq!(nothing.anchor, None);
    assert!(nothing.first_use_allowed);
}

#[test]
fn a_user_record_is_honoured_unless_policy_forbids_user_enrolment() {
    let store = clean_store();
    seed_user_record(&store, DEPLOYMENT_B);
    let effects = CountingEffects::default();
    let forbidden = TrustInputs {
        policy: PolicyInput::Usable(policy(None, vec![], false)),
        ..TrustInputs::default()
    };
    assert_eq!(
        resolve(&store, forbidden, &effects)
            .expect("resolve")
            .anchor,
        None
    );
    let allowed = resolve(&store, TrustInputs::default(), &effects).expect("resolve");
    assert_eq!(
        allowed.anchor.expect("anchor").deployment_id.as_deref(),
        Some(DEPLOYMENT_B)
    );
}

#[test]
fn an_interrupted_reroot_is_finished_before_the_anchor_is_used() {
    let steps = [
        RerootStep::Pending,
        RerootStep::BearerDropped,
        RerootStep::CachedConfigRemoved,
        RerootStep::AnchorSaved,
    ];
    for failing in steps {
        let store = clean_store();
        seed(&store, &bound(DEPLOYMENT_A));
        let effects = CountingEffects::default();
        let console = target();
        let state = TrustState::default();
        let resolver = Resolver {
            state: &state,
            store: &store,
            console: &console,
            effects: &effects,
            now: NOW,
        };
        let mut crash = |step: RerootStep| -> anyhow::Result<()> {
            if step == failing {
                anyhow::bail!("simulated crash at {step:?}");
            }
            Ok(())
        };
        assert!(
            resolver
                .resolve(
                    with_record(record(ENROLMENT_1, DEPLOYMENT_B, 100)),
                    &mut crash
                )
                .is_err()
        );
        let resolved = resolver
            .resolve(TrustInputs::default(), &mut |_| Ok(()))
            .expect("resume");
        assert_eq!(
            resolved.anchor.expect("anchor").deployment_id.as_deref(),
            Some(DEPLOYMENT_B),
            "{failing:?}"
        );
        assert_eq!(
            stored(&store).expect("stored").deployment_id.as_deref(),
            Some(DEPLOYMENT_B)
        );
    }
}

#[test]
fn a_planted_version_one_anchor_fails_closed() {
    let store = clean_store();
    let earlier: serde_json::Value =
        serde_json::from_str(include_str!("enrollment/fixtures/trust-anchor-v1.json")).expect("v1");
    store
        .write_json(
            &[ANCHOR_NAMESPACES.current, &console_key(&target())],
            &serde_json::json!({ "value": earlier }),
        )
        .expect("plant");
    let effects = CountingEffects::default();
    assert!(resolve(&store, TrustInputs::default(), &effects).is_err());
}

#[test]
fn committing_never_rolls_back_or_changes_the_bound_deployment() {
    let store = clean_store();
    let console = target();
    let first = commit_with(&store, &console, None, bound(DEPLOYMENT_A)).expect("first");
    assert_eq!(first.issued_at, 10);
    let newer = TrustAnchor {
        keys: vec![key('N')],
        issued_at: 20,
        ..bound(DEPLOYMENT_A)
    };
    commit_with(&store, &console, None, newer.clone()).expect("newer");
    let older = TrustAnchor {
        keys: vec![key('O')],
        issued_at: 15,
        ..bound(DEPLOYMENT_A)
    };
    let kept = commit_with(&store, &console, None, older).expect("older");
    assert_eq!(kept.keys, vec![key('N')]);
    assert_eq!(stored(&store).expect("stored").keys, vec![key('N')]);
    assert!(matches!(
        commit_with(&store, &console, None, bound(DEPLOYMENT_B)),
        Err(CommitError::Refused(
            anchor::CommitRefused::DeploymentChanged
        ))
    ));
    assert_eq!(stored(&store).expect("stored").keys, vec![key('N')]);
}

#[test]
fn anchors_round_trip_per_console() {
    let store = clean_store();
    let saved = commit_with(&store, &target(), None, bound(DEPLOYMENT_A)).expect("save");
    let lookup = |raw: &str| {
        read_console_scoped_unlocked(
            &store,
            ANCHOR_NAMESPACES,
            &console(raw),
            TrustAnchor::is_valid,
        )
        .expect("load")
    };
    assert_eq!(lookup("https://console.example.com/"), Some(saved));
    assert_eq!(lookup("https://other.example"), None);
}

#[test]
fn enrolment_config_key_is_read_from_the_managed_dir() {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-config-trust-enrol-{}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("dir");
    let pinned = key('e');
    std::fs::write(
        dir.join(ENROLLMENT_CONFIG_FILE),
        serde_json::json!({ "adminConsoleUrl": "https://console.example", "configSigningPublicKey": pinned })
            .to_string(),
    )
    .expect("write");
    assert_eq!(enrollment_pinned(&dir), Some(pinned));
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn an_anchor_planted_under_an_earlier_namespace_or_spelling_is_never_trusted() {
    let store = clean_store();
    let upper = console("https://Planted-Anchor.example:443/");
    let spelling = hex::encode(<sha2::Sha256 as sha2::Digest>::digest(
        "https://Planted-Anchor.example:443".as_bytes(),
    ));
    store
        .write_json(&["anchor", &spelling], &bound(DEPLOYMENT_A))
        .expect("plant earlier namespace");
    store
        .write_json(&["anchor", &console_key(&upper)], &bound(DEPLOYMENT_A))
        .expect("plant earlier namespace canonical key");
    let effects = CountingEffects::default();
    let resolved = Resolver {
        state: &TrustState::default(),
        store: &store,
        console: &upper,
        effects: &effects,
        now: NOW,
    }
    .resolve(TrustInputs::default(), &mut |_| Ok(()))
    .expect("resolve");
    assert_eq!(resolved.anchor, None);
}

#[test]
fn an_unreadable_stored_anchor_fails_closed_instead_of_allowing_first_use_trust() {
    let store = clean_store();
    let malformed = TrustAnchor {
        v: 9,
        ..bound(DEPLOYMENT_A)
    };
    store
        .write_json(
            &[ANCHOR_NAMESPACES.current, &console_key(&target())],
            &serde_json::json!({ "value": malformed }),
        )
        .expect("seed malformed anchor");
    let inputs = TrustInputs {
        enrollment_key: Some(key('E')),
        ..TrustInputs::default()
    };
    assert!(resolve(&store, inputs, &CountingEffects::default()).is_err());
}

fn development_pin_text() -> String {
    let pinned = key('D');
    format!("{}:{}", pinned.kid, pinned.public_key)
}

#[cfg(debug_assertions)]
#[test]
fn development_builds_honour_the_environment_pin_at_first_use() {
    assert_eq!(
        development_pin_from(Some(development_pin_text())),
        Some(key('D'))
    );
    assert_eq!(development_pin_from(Some(String::from("garbage"))), None);
    assert_eq!(development_pin_from(None), None);
}

#[cfg(not(debug_assertions))]
#[test]
fn release_builds_ignore_the_environment_pin() {
    assert_eq!(development_pin_from(Some(development_pin_text())), None);
    assert_eq!(development_pin_source(), None);
    assert_eq!(development_pin(), None);
    let console = target();
    let gathered = TrustInputs::gather_with(&console, None, NOW, || Ok(None));
    assert_eq!(gathered.development_key, None);
}

#[test]
fn the_installer_keystore_pin_is_used_at_first_use_below_policy_and_above_the_enrollment_pin() {
    let store = clean_store();
    let effects = CountingEffects::default();
    let installer = TrustInputs {
        installer: InstallerPin::Present(key('I')),
        enrollment_key: Some(key('E')),
        development_key: Some(key('D')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, installer.clone(), &effects).expect("resolve");
    let anchor = resolved.anchor.expect("installer anchor");
    assert_eq!(anchor.keys, vec![key('I')]);
    assert_eq!(anchor.deployment_id, None);
    assert_eq!(stored(&store), None);

    let with_policy = TrustInputs {
        policy: PolicyInput::Usable(policy(Some(DEPLOYMENT_B), vec![key('P')], true)),
        ..installer.clone()
    };
    let resolved = resolve(&store, with_policy, &effects).expect("resolve");
    assert_eq!(resolved.anchor.expect("policy anchor").keys, vec![key('P')]);

    let expected_only = TrustInputs {
        policy: PolicyInput::Usable(policy(Some(DEPLOYMENT_B), vec![], true)),
        ..installer.clone()
    };
    let resolved = resolve(&store, expected_only, &effects).expect("resolve");
    let anchor = resolved.anchor.expect("installer anchor bound to policy");
    assert_eq!(anchor.keys, vec![key('I')]);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_B));
}

#[test]
fn the_installer_keystore_pin_never_overrides_a_bound_deployment_or_a_record() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let effects = CountingEffects::default();
    let installer = TrustInputs {
        installer: InstallerPin::Present(key('I')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, installer.clone(), &effects).expect("resolve");
    assert_eq!(resolved.anchor, Some(bound(DEPLOYMENT_A)));
    assert_eq!(effects.invalidations.get(), 0);

    let with_record = TrustInputs {
        machine_record: MachineRecord::Verified(record(ENROLMENT_1, DEPLOYMENT_B, 100)),
        ..installer
    };
    let resolved = resolve(&store, with_record, &effects).expect("resolve");
    assert_eq!(resolved.anchor.expect("record").keys, vec![key('R')]);
}

#[test]
fn an_installer_pin_is_parsed_strictly_and_an_unusable_one_is_never_skipped() {
    let pinned = key('I');
    assert_eq!(
        installer_pin_from(Ok(Some(format!("{}:{}", pinned.kid, pinned.public_key)))),
        InstallerPin::Present(pinned.clone())
    );
    assert_eq!(
        installer_pin_from(Ok(Some(serde_json::to_string(&pinned).expect("json")))),
        InstallerPin::Present(pinned)
    );
    assert_eq!(
        installer_pin_from(Ok(Some(String::from("not-a-key")))),
        InstallerPin::Unusable
    );
    assert_eq!(installer_pin_from(Ok(None)), InstallerPin::Absent);
    assert_eq!(
        installer_pin_from(Err(anyhow::anyhow!("credential store locked"))),
        InstallerPin::Unusable
    );
}

#[test]
fn an_unusable_installer_pin_refuses_first_use_trust_but_lets_other_pins_apply() {
    let store = clean_store();
    let effects = CountingEffects::default();
    let unusable = TrustInputs {
        installer: InstallerPin::Unusable,
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, unusable.clone(), &effects).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(!resolved.first_use_allowed);
    let with_enrolment_pin = TrustInputs {
        enrollment_key: Some(key('E')),
        ..unusable
    };
    let resolved = resolve(&store, with_enrolment_pin, &effects).expect("resolve");
    assert_eq!(resolved.anchor.expect("pin").keys, vec![key('E')]);
    assert!(!resolved.first_use_allowed);
}

#[test]
fn a_present_but_rejected_policy_refuses_user_records_and_first_use_trust() {
    let store = clean_store();
    seed_user_record(&store, DEPLOYMENT_B);
    let effects = CountingEffects::default();
    let rejected = TrustInputs {
        policy: PolicyInput::Rejected,
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, rejected, &effects).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(!resolved.first_use_allowed);
    assert_eq!(effects.invalidations.get(), 0);
}

#[test]
fn a_rejected_policy_never_lets_a_stored_anchor_be_used() {
    let store = clean_store();
    let anchor = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT_A)),
        ..TrustAnchor::from_key(key('A'))
    };
    crate::enrollment::console_scoped::write_console_scoped(
        &store,
        ANCHOR_NAMESPACES,
        &target(),
        &anchor,
    )
    .expect("seed anchor");
    let effects = CountingEffects::default();
    let rejected = TrustInputs {
        policy: PolicyInput::Rejected,
        ..TrustInputs::default()
    };
    let error = resolve(&store, rejected, &effects).expect_err("refused");
    assert!(is_policy_unusable(&error));
    assert_eq!(effects.invalidations.get(), 0);
}

#[test]
fn policy_expected_deployment_constrains_user_records_and_unbound_anchors() {
    let store = clean_store();
    seed_user_record(&store, DEPLOYMENT_B);
    let effects = CountingEffects::default();
    let expecting_a = TrustInputs {
        policy: PolicyInput::Usable(policy(Some(DEPLOYMENT_A), vec![], true)),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, expecting_a.clone(), &effects).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert_eq!(resolved.expected_deployment.as_deref(), Some(DEPLOYMENT_A));
    assert_eq!(effects.invalidations.get(), 0);

    let store = clean_store();
    let unbound = TrustAnchor {
        deployment_id: None,
        ..bound(DEPLOYMENT_A)
    };
    seed(&store, &unbound);
    let resolved = resolve(&store, expecting_a.clone(), &effects).expect("resolve");
    assert_eq!(resolved.expected_deployment.as_deref(), Some(DEPLOYMENT_A));
    seed(&store, &bound(DEPLOYMENT_B));
    let resolved = resolve(&store, expecting_a, &effects).expect("resolve");
    assert_eq!(resolved.expected_deployment, None);
}

#[test]
fn the_installer_pin_is_gathered_from_the_injected_keystore_backend() {
    let console = target();
    let pinned = key('I');
    let raw = format!("{}:{}", pinned.kid, pinned.public_key);
    let gathered = TrustInputs::gather_with(&console, None, NOW, || Ok(Some(raw.clone())));
    assert_eq!(gathered.installer, InstallerPin::Present(pinned));
    let missing = TrustInputs::gather_with(&console, None, NOW, || Ok(None));
    assert_eq!(missing.installer, InstallerPin::Absent);
    let locked = TrustInputs::gather_with(&console, None, NOW, || Err(anyhow::anyhow!("locked")));
    assert_eq!(locked.installer, InstallerPin::Unusable);
}

#[test]
fn trust_on_first_use_never_happens_when_an_installer_pin_exists() {
    let vectors: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../platform-core/src/security/config-signature-fixtures/vectors.json"
    ))
    .expect("vectors");
    let vector_key = |name: &str| -> PublicKey {
        serde_json::from_value(vectors["keys"][name].clone()).expect("key")
    };
    let store = clean_store();
    let effects = CountingEffects::default();
    let raw = vectors["bootstrapBody"].as_str().expect("body").to_string();
    let mut data: serde_json::Value = serde_json::from_str(&raw).expect("json");
    data["tenant"]["configSigningPublicKey"] = vectors["keys"]["k1"].clone();
    let header = vectors["headers"]["bootstrap"].as_str().expect("header");
    let nonce = vectors["nonce"].as_str().expect("nonce");
    let now = vectors["iat"].as_u64().expect("iat") + 5;
    let check = |anchor: Option<&TrustAnchor>| {
        crate::provision::verify::check_bootstrap(crate::provision::verify::BootstrapCheck {
            anchor,
            expected_deployment: None,
            allow_first_use: true,
            header: Some(header),
            raw: &raw,
            data: &data,
            nonce,
            now,
        })
    };
    let other_installer = TrustInputs {
        installer: InstallerPin::Present(vector_key("k3")),
        ..TrustInputs::default()
    };
    let resolution = resolve(&store, other_installer, &effects).expect("resolve");
    assert!(check(resolution.anchor.as_ref()).is_err());
    let matching_installer = TrustInputs {
        installer: InstallerPin::Present(vector_key("k1")),
        ..TrustInputs::default()
    };
    let resolution = resolve(&store, matching_installer, &effects).expect("resolve");
    let verified = check(resolution.anchor.as_ref()).expect("installer pin verifies");
    assert!(!verified.pinned_now);
    assert!(check(None).expect("no pin").pinned_now);
}

#[test]
fn a_response_verified_before_a_re_root_can_never_be_committed_after_it() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let effects = CountingEffects::default();
    let before = resolve(&store, TrustInputs::default(), &effects)
        .expect("resolve")
        .anchor
        .expect("anchor");
    let rerooted = resolve(
        &store,
        with_record(record(ENROLMENT_1, DEPLOYMENT_A, 100)),
        &effects,
    )
    .expect("re-root")
    .anchor
    .expect("anchor");
    let in_flight = TrustAnchor {
        keys: vec![key('O')],
        issued_at: 5,
        ..bound(DEPLOYMENT_A)
    };
    assert!(matches!(
        commit_with(&store, &target(), Some(&before), in_flight),
        Err(CommitError::Refused(anchor::CommitRefused::Superseded))
    ));
    assert_eq!(stored(&store), Some(rerooted));
}
