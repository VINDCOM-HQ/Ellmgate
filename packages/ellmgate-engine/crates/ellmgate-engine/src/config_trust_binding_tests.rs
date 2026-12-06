use std::cell::Cell;
use std::path::PathBuf;

use ellmgate_local_storage::Binding;

use super::tests::{
    CountingEffects, DEPLOYMENT_A, DEPLOYMENT_B, ENROLMENT_1, NOW, bound, clean_store, key, record,
    seed, stored, target, with_record,
};
use super::*;

struct SharedRoot(PathBuf);

impl Drop for SharedRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn open_sibling(root: &SharedRoot) -> SecureStore {
    SecureStore::open_with_key(
        root.0.clone(),
        Binding::local(String::from(STORE_BINDING)).expect("binding"),
        [0x4d; 32],
    )
    .expect("store")
}

fn two_engines(label: &str) -> (SharedRoot, SecureStore, SecureStore) {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random).expect("random");
    let root = SharedRoot(std::env::temp_dir().join(format!(
        "ellmgate-trust-siblings-{label}-{}-{}",
        std::process::id(),
        hex::encode(random)
    )));
    let first = open_sibling(&root);
    let second = open_sibling(&root);
    (root, first, second)
}

fn resolve_in(
    state: &TrustState,
    store: &SecureStore,
    inputs: TrustInputs,
) -> anyhow::Result<Resolution> {
    let console = target();
    Resolver {
        state,
        store,
        console: &console,
        effects: &CountingEffects::default(),
        now: NOW,
    }
    .resolve(inputs, &mut |_| Ok(()))
}

fn enrolled(deployment: &str) -> Bound {
    Bound {
        deployment: Some(deployment.to_string()),
        enrollment: Some(ENROLMENT_1.to_string()),
    }
}

fn unenrolled(deployment: &str) -> Bound {
    Bound {
        deployment: Some(deployment.to_string()),
        enrollment: None,
    }
}

#[test]
fn a_re_root_by_another_engine_process_is_caught_after_the_config_is_written() {
    let (_root, engine_a, engine_b) = two_engines("confirm");
    let (state_a, state_b) = (TrustState::default(), TrustState::default());
    let console = target();
    let committed =
        commit_in(&state_a, &engine_a, &console, None, bound(DEPLOYMENT_A)).expect("commit");
    assert_eq!(committed.bound(), unenrolled(DEPLOYMENT_A));
    assert_eq!(committed.generation, state_a.generation());
    let removed = Cell::new(0);
    let remove = || {
        removed.set(removed.get() + 1);
        Ok(())
    };
    assert!(
        confirm_in(
            &state_a,
            &engine_a,
            &console,
            &committed.bound(),
            committed.generation,
            &remove
        )
        .expect("confirm")
    );
    assert_eq!(removed.get(), 0);

    resolve_in(
        &state_b,
        &engine_b,
        with_record(record(ENROLMENT_1, DEPLOYMENT_A, 100)),
    )
    .expect("re-root in the other engine");

    assert_eq!(state_a.generation(), committed.generation);
    assert!(
        !confirm_in(
            &state_a,
            &engine_a,
            &console,
            &committed.bound(),
            committed.generation,
            &remove
        )
        .expect("confirm")
    );
    assert_eq!(removed.get(), 1);
}

#[test]
fn a_change_of_this_process_trust_generation_also_fails_the_confirmation() {
    let store = clean_store();
    let state = TrustState::default();
    let console = target();
    let committed = commit_in(&state, &store, &console, None, bound(DEPLOYMENT_A)).expect("commit");
    let other = AdminConsole::parse("https://other.example.com").expect("console");
    state.remember(&store, &other, None);
    let removed = Cell::new(false);
    let confirmed = confirm_in(
        &state,
        &store,
        &console,
        &committed.bound(),
        committed.generation,
        &|| {
            removed.set(true);
            Ok(())
        },
    )
    .expect("confirm");
    assert!(!confirmed);
    assert!(removed.get());
}

#[test]
fn a_cleanup_failure_after_a_trust_change_is_reported() {
    let store = clean_store();
    let state = TrustState::default();
    let console = target();
    let committed = commit_in(&state, &store, &console, None, bound(DEPLOYMENT_A)).expect("commit");
    let elsewhere = unenrolled(DEPLOYMENT_B);
    assert!(
        confirm_in(
            &state,
            &store,
            &console,
            &elsewhere,
            committed.generation,
            &|| anyhow::bail!("cannot remove")
        )
        .is_err()
    );
}

#[test]
fn a_same_deployment_re_root_bumps_the_trust_generation_inside_the_lock() {
    let store = clean_store();
    seed(&store, &bound(DEPLOYMENT_A));
    let state = TrustState::default();
    resolve_in(&state, &store, TrustInputs::default()).expect("resolve");
    let before = state.generation();
    resolve_in(&state, &store, TrustInputs::default()).expect("again");
    assert_eq!(state.generation(), before);
    let rerooted = resolve_in(
        &state,
        &store,
        with_record(record(ENROLMENT_1, DEPLOYMENT_A, 100)),
    )
    .expect("re-root");
    assert_eq!(
        rerooted.anchor.and_then(|anchor| anchor.deployment_id),
        Some(DEPLOYMENT_A.to_string())
    );
    assert!(state.generation() > before);
    let committed = commit_in(
        &state,
        &store,
        &target(),
        stored(&store).as_ref(),
        TrustAnchor {
            keys: vec![key('N')],
            issued_at: 20,
            ..bound(DEPLOYMENT_A)
        },
    )
    .expect("key rotation");
    assert_eq!(committed.bound(), enrolled(DEPLOYMENT_A));
    assert_eq!(committed.generation, state.generation());
}

#[test]
fn a_sibling_engine_picks_up_another_process_re_root_without_restarting() {
    let (_root, engine_a, engine_b) = two_engines("bound");
    let (state_a, state_b) = (TrustState::default(), TrustState::default());
    let console = target();
    seed(&engine_b, &bound(DEPLOYMENT_A));
    assert_eq!(
        bound_trust_in(&state_a, &engine_a, &console),
        unenrolled(DEPLOYMENT_A)
    );
    let generation = state_a.generation();
    assert_eq!(
        bound_trust_in(&state_a, &engine_a, &console),
        unenrolled(DEPLOYMENT_A)
    );
    assert_eq!(state_a.generation(), generation);

    resolve_in(
        &state_b,
        &engine_b,
        with_record(record(ENROLMENT_1, DEPLOYMENT_B, 100)),
    )
    .expect("re-root in the other engine");

    assert_eq!(
        bound_trust_in(&state_a, &engine_a, &console),
        enrolled(DEPLOYMENT_B)
    );
    assert!(state_a.generation() > generation);
}

#[test]
fn an_unreadable_stored_anchor_is_reported_as_unbound() {
    let (_root, engine_a, engine_b) = two_engines("unreadable");
    let state = TrustState::default();
    let console = target();
    seed(&engine_b, &bound(DEPLOYMENT_A));
    assert_eq!(
        bound_trust_in(&state, &engine_a, &console),
        unenrolled(DEPLOYMENT_A)
    );
    engine_b
        .write_json(
            &[ANCHOR_NAMESPACES.current, &console_key(&console)],
            &serde_json::json!({ "value": { "v": 9, "keys": [] } }),
        )
        .expect("corrupt the anchor");
    assert_eq!(
        bound_trust_in(&state, &engine_a, &console),
        Bound::default()
    );
}

#[test]
fn a_rejected_machine_record_refuses_first_use_trust_but_lets_other_pins_apply() {
    let store = clean_store();
    let state = TrustState::default();
    let rejected = TrustInputs {
        machine_record: MachineRecord::Rejected,
        ..TrustInputs::default()
    };
    let resolved = resolve_in(&state, &store, rejected.clone()).expect("resolve");
    assert_eq!(resolved.anchor, None);
    assert!(!resolved.first_use_allowed);
    let with_pin = TrustInputs {
        enrollment_key: Some(key('E')),
        ..rejected
    };
    let resolved = resolve_in(&state, &store, with_pin).expect("resolve");
    assert_eq!(resolved.anchor.expect("pin").keys, vec![key('E')]);
    assert!(!resolved.first_use_allowed);
    let absent = resolve_in(&state, &store, TrustInputs::default()).expect("resolve");
    assert!(absent.first_use_allowed);
}
