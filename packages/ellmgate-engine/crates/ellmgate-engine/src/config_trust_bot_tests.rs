use super::bot::BotTrustUnpinned;
use super::tests::{
    CountingEffects, DEPLOYMENT_A, DEPLOYMENT_B, ENROLMENT_1, NOW, bound, clean_store, key, record,
    seed, stored, target,
};
use super::*;
use crate::bot_mode::BotMode;
use crate::enrollment::policy::MachinePolicy;
use crate::enrollment::record::USER_RECORD_NAMESPACE;
use crate::enrollment::reroot::{Reroot, RerootStep};

fn bot_policy(expected: Option<&str>, keys: Vec<PublicKey>, allow_user: bool) -> MachinePolicy {
    MachinePolicy {
        console_url: target().url().to_string(),
        expected_deployment_id: expected.map(str::to_string),
        pinned_keys: keys,
        allow_user_enrollment: allow_user,
        allow_user_unenroll: false,
        proxy_url: None,
        proxy_bypass: Vec::new(),
        trusted_ca_certificates: Vec::new(),
    }
}

fn pinned() -> PolicyInput {
    PolicyInput::Usable(bot_policy(Some(DEPLOYMENT_A), vec![key('P')], false))
}

fn pinned_with_record_key() -> PolicyInput {
    PolicyInput::Usable(bot_policy(
        Some(DEPLOYMENT_A),
        vec![key('P'), key('R')],
        false,
    ))
}

fn is_bot_trust_unpinned(error: &anyhow::Error) -> bool {
    error.downcast_ref::<BotTrustUnpinned>().is_some()
}

fn bot(policy: PolicyInput) -> TrustInputs {
    TrustInputs {
        bot_mode: BotMode::Worker,
        policy,
        ..TrustInputs::default()
    }
}

fn resolve(store: &SecureStore, inputs: TrustInputs) -> anyhow::Result<Resolution> {
    let console = target();
    Resolver {
        state: &TrustState::default(),
        store,
        console: &console,
        effects: &CountingEffects::default(),
        now: NOW,
    }
    .resolve(inputs, &mut |_| Ok(()))
}

fn refused(store: &SecureStore, inputs: TrustInputs) -> String {
    match resolve(store, inputs) {
        Ok(resolution) => format!("resolved {resolution:?}"),
        Err(error) => {
            assert!(is_bot_trust_unpinned(&error), "unexpected error {error:#}");
            format!("{error:#}")
        }
    }
}

#[test]
fn bot_modes_never_allow_first_use_trust_without_a_policy() {
    for mode in [BotMode::Supervisor, BotMode::Worker] {
        let store = clean_store();
        let inputs = TrustInputs {
            bot_mode: mode,
            ..TrustInputs::default()
        };
        assert!(refused(&store, inputs).contains("missing"));
        assert_eq!(stored(&store), None);
    }
}

#[test]
fn installer_enrolment_and_development_pins_never_stand_in_for_the_policy() {
    let store = clean_store();
    let inputs = TrustInputs {
        installer: InstallerPin::Present(key('I')),
        enrollment_key: Some(key('E')),
        development_key: Some(key('D')),
        ..bot(PolicyInput::Absent)
    };
    assert!(refused(&store, inputs).contains("missing"));
}

#[test]
fn an_unusable_policy_is_refused() {
    let store = clean_store();
    assert!(refused(&store, bot(PolicyInput::Rejected)).contains("cannot be used"));
}

#[test]
fn a_policy_must_pin_keys_name_the_deployment_and_forbid_user_enrolment() {
    let store = clean_store();
    let cases = [
        (bot_policy(Some(DEPLOYMENT_A), Vec::new(), false), "pins no"),
        (bot_policy(None, vec![key('P')], false), "deployment"),
        (
            bot_policy(Some(DEPLOYMENT_A), vec![key('P')], true),
            "user enrolment",
        ),
    ];
    for (policy, reason) in cases {
        let message = refused(&store, bot(PolicyInput::Usable(policy)));
        assert!(message.contains(reason), "{message}");
    }
}

#[test]
fn a_pinned_policy_yields_its_keys_bound_to_the_expected_deployment() {
    let store = clean_store();
    let inputs = TrustInputs {
        installer: InstallerPin::Present(key('I')),
        enrollment_key: Some(key('E')),
        development_key: Some(key('D')),
        ..bot(pinned())
    };
    let resolved = resolve(&store, inputs).expect("resolve");
    let anchor = resolved.anchor.expect("anchor");
    assert_eq!(anchor.keys, vec![key('P')]);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_A));
    assert_eq!(resolved.expected_deployment.as_deref(), Some(DEPLOYMENT_A));
    assert!(!resolved.first_use_allowed);
}

#[test]
fn user_enrolment_records_are_ignored_in_bot_modes() {
    let store = clean_store();
    let public_key = "A".repeat(43);
    let document = serde_json::json!({
        "v": 2,
        "enrollmentId": ENROLMENT_1,
        "deploymentId": DEPLOYMENT_A,
        "consoleUrl": target().url(),
        "signingKey": { "kid": config_signature::derive_kid(&public_key), "publicKey": public_key },
        "enrolledAt": "2026-10-17T00:00:00Z",
        "source": "user",
        "serverProof": "B".repeat(43),
    });
    store
        .write_json(&[USER_RECORD_NAMESPACE, &console_key(&target())], &document)
        .expect("user record");
    let resolved = resolve(&store, bot(pinned())).expect("resolve");
    assert_eq!(resolved.anchor.expect("anchor").keys, vec![key('P')]);
}

#[test]
fn a_machine_record_for_another_deployment_is_ignored_in_bot_modes() {
    let store = clean_store();
    let inputs = TrustInputs {
        machine_record: MachineRecord::Verified(record(ENROLMENT_1, DEPLOYMENT_B, NOW - 10)),
        ..bot(pinned())
    };
    let resolved = resolve(&store, inputs).expect("resolve");
    assert_eq!(resolved.anchor.expect("anchor").keys, vec![key('P')]);
}

#[test]
fn a_machine_record_for_the_expected_deployment_with_a_pinned_key_is_honoured() {
    let store = clean_store();
    let inputs = TrustInputs {
        machine_record: MachineRecord::Verified(record(ENROLMENT_1, DEPLOYMENT_A, NOW - 10)),
        ..bot(pinned_with_record_key())
    };
    let resolved = resolve(&store, inputs).expect("resolve");
    assert_eq!(resolved.anchor.expect("anchor").keys, vec![key('R')]);
    assert!(!resolved.first_use_allowed);
}

#[test]
fn a_stored_anchor_for_another_deployment_is_refused() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_B));
    assert!(refused(&store, bot(pinned())).contains("different deployment"));
}

#[test]
fn a_stored_anchor_for_the_expected_deployment_is_used() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let resolved = resolve(&store, bot(pinned())).expect("resolve");
    assert_eq!(resolved.anchor, Some(bound(DEPLOYMENT_A)));
    assert!(!resolved.first_use_allowed);
}

#[test]
fn desktops_keep_their_existing_first_use_behaviour() {
    let store = clean_store();
    let resolved = resolve(&store, TrustInputs::default()).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(resolved.first_use_allowed);
    let pinned_by_installer = TrustInputs {
        installer: InstallerPin::Present(key('I')),
        ..TrustInputs::default()
    };
    let resolved = resolve(&store, pinned_by_installer).expect("resolve");
    assert_eq!(resolved.anchor.expect("anchor").keys, vec![key('I')]);
}

#[test]
fn a_machine_record_whose_key_is_not_pinned_is_ignored() {
    let store = clean_store();
    let inputs = TrustInputs {
        machine_record: MachineRecord::Verified(record(ENROLMENT_1, DEPLOYMENT_A, NOW - 10)),
        ..bot(pinned())
    };
    let resolved = resolve(&store, inputs).expect("resolve");
    assert_eq!(resolved.anchor.expect("anchor").keys, vec![key('P')]);
}

#[test]
fn a_newer_machine_record_re_roots_a_stored_anchor_only_with_a_pinned_key() {
    let newer = || MachineRecord::Verified(record(ENROLMENT_1, DEPLOYMENT_A, 100));
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let unpinned = TrustInputs {
        machine_record: newer(),
        ..bot(pinned())
    };
    let kept = resolve(&store, unpinned).expect("resolve");
    assert_eq!(kept.anchor, Some(bound(DEPLOYMENT_A)));
    assert_eq!(stored(&store), Some(bound(DEPLOYMENT_A)));
    let pinned = TrustInputs {
        machine_record: newer(),
        ..bot(pinned_with_record_key())
    };
    let rerooted = resolve(&store, pinned).expect("resolve");
    let anchor = rerooted.anchor.expect("anchor");
    assert_eq!(anchor.keys, vec![key('R')]);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_A));
    assert_eq!(stored(&store), Some(anchor));
}

fn leave_pending(store: &SecureStore, deployment: &str) {
    let console = target();
    let target_anchor = TrustAnchor::from_record(&record(ENROLMENT_1, deployment, 100), None);
    let interrupted = Reroot {
        store,
        namespaces: ANCHOR_NAMESPACES,
        console: &console,
        effects: &CountingEffects::default(),
    }
    .begin(target_anchor, &mut |step| {
        if step == RerootStep::Pending {
            anyhow::bail!("simulated crash after the re-root was recorded");
        }
        Ok(())
    });
    assert!(interrupted.is_err());
}

#[test]
fn a_pending_re_root_to_another_deployment_is_discarded_in_bot_modes() {
    let store = clean_store();
    leave_pending(&store, DEPLOYMENT_B);
    let resolved = resolve(&store, bot(pinned_with_record_key())).expect("resolve");
    let anchor = resolved.anchor.expect("anchor");
    assert_eq!(anchor.keys, vec![key('P'), key('R')]);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT_A));
    assert_eq!(stored(&store), None);
    let later = resolve(&store, TrustInputs::default()).expect("resolve");
    assert_eq!(later.anchor, None);
}

#[test]
fn a_pending_re_root_to_an_unpinned_key_is_discarded_in_bot_modes() {
    let store = clean_store();
    leave_pending(&store, DEPLOYMENT_A);
    let resolved = resolve(&store, bot(pinned())).expect("resolve");
    assert_eq!(resolved.anchor.expect("anchor").keys, vec![key('P')]);
    assert_eq!(stored(&store), None);
}

#[test]
fn a_pending_re_root_to_a_pinned_key_is_finished_in_bot_modes() {
    let store = clean_store();
    leave_pending(&store, DEPLOYMENT_A);
    let resolved = resolve(&store, bot(pinned_with_record_key())).expect("resolve");
    let anchor = resolved.anchor.expect("anchor");
    assert_eq!(anchor.keys, vec![key('R')]);
    assert_eq!(stored(&store), Some(anchor));
}

#[test]
fn an_unpinned_bot_host_never_resumes_a_pending_re_root() {
    let store = clean_store();
    leave_pending(&store, DEPLOYMENT_A);
    assert!(refused(&store, bot(PolicyInput::Absent)).contains("missing"));
    assert_eq!(stored(&store), None);
}
