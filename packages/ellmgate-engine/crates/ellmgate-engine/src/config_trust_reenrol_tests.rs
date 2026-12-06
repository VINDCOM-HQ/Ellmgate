use ellmgate_engine_api::enrollment::EnrollmentState;
use serde_json::json;

use super::recovery_tests::recovered_device;
use super::tests::{CountingEffects, target};
use super::*;
use crate::enrollment::policy::PolicyInput;
use crate::enrollment::service::{
    PendingSlot, Target, UserStatusInputs, commit, committed_status, forget_user, prepare,
    take_confirmed, user_status,
};
use crate::enrollment::test_console::{
    self, DEPLOYMENT, Envelope, Mode, envelope_for, sign_envelope, signing_public_key,
};
use crate::sign_in_settings::{Failure, Verification, refusal_without_anchor, verify_document};

const NONCE: &str = "sLGys7S1tre4ubq7vL2-vwAAAAAAAAAA";

fn now() -> u64 {
    crate::clock::now_ms() / 1000
}

fn resolve_with(state: &TrustState, store: &SecureStore, console: &AdminConsole) -> Resolution {
    Resolver {
        state,
        store,
        console,
        effects: &CountingEffects::default(),
        now: now(),
    }
    .resolve(TrustInputs::default(), &mut |_| Ok(()))
    .expect("resolve")
}

fn resolve_fresh(store: &SecureStore, console: &AdminConsole) -> Resolution {
    resolve_with(&TrustState::default(), store, console)
}

async fn enrol(store: &SecureStore, console_url: &str) {
    let http = crate::enrollment::client::http_client().expect("client");
    let slot = PendingSlot::new();
    let prepared = prepare(
        &http,
        &slot,
        None,
        |_| PolicyInput::Absent,
        Target::Token {
            console_url: console_url.to_string(),
            token: test_console::TOKEN.to_string(),
        },
    )
    .await
    .expect("prepared");
    let fingerprint = prepared
        .reply
        .enrollment
        .deployment_fingerprint
        .clone()
        .expect("fingerprint");
    let pending = take_confirmed(&slot, &prepared.reply.flow_id, &fingerprint)
        .ok()
        .expect("confirmed");
    commit(store, &pending, false).expect("committed");
    let committed = committed_status(&pending, now()).expect("committed status");
    assert_eq!(committed.state, EnrollmentState::Enrolled);
    assert_eq!(
        committed.deployment_fingerprint.as_deref(),
        Some(fingerprint.as_str())
    );
}

fn status(
    store: &SecureStore,
    console: &AdminConsole,
    enrolled_console: Option<&str>,
) -> EnrollmentState {
    user_status(
        store,
        UserStatusInputs {
            console: Some(console),
            policy: &PolicyInput::Absent,
            machine_record: None,
            now_seconds: now(),
            enrolled_console,
        },
    )
    .expect("status")
    .state
}

fn signed_sign_in_settings(console: &AdminConsole) -> (String, String) {
    let body = json!({
        "consoleUrl": console.url(),
        "edition": "community",
        "provider": "local",
        "issuer": console.url(),
        "clientIds": {
            "desktop": "ellmgate-desktop",
            "tui": "ellmgate-tui",
            "vscode": "ellmgate-vscode"
        },
        "scopes": ["openid", "profile", "email"],
        "apiAudience": "ellmgate-gateway",
        "tokenExchange": null
    })
    .to_string();
    let header = sign_envelope(&envelope_for(
        &Envelope {
            typ: "sign_in_settings",
            version: "sign-in-settings-v1",
            user_id: "sign-in",
            nonce: Some(NONCE),
            audience: "unused",
            ttl: 300,
        },
        &body,
    ));
    (header, body)
}

fn accepts_signed_settings(anchor: &TrustAnchor, console: &AdminConsole) -> bool {
    let (header, body) = signed_sign_in_settings(console);
    verify_document(&Verification {
        header: Some(&header),
        raw_body: &body,
        anchor,
        nonce: NONCE,
        console,
        now_seconds: now(),
        allow_loopback_http: true,
    })
    .is_ok()
}

fn other_spelling(console: &AdminConsole) -> AdminConsole {
    AdminConsole::parse(&console.url().replace("127.0.0.1", "localhost")).expect("alias")
}

fn console_signing_key() -> PublicKey {
    let (kid, public_key) = signing_public_key();
    PublicKey { kid, public_key }
}

#[tokio::test]
async fn a_set_aside_device_enrolled_with_a_new_console_trusts_exactly_that_console() {
    let (_device, store) = recovered_device("new-console");
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");

    let before = resolve_fresh(&store, &console);
    assert_eq!(before.anchor, None);
    assert!(!before.first_use_allowed);
    assert!(before.trust_set_aside);

    enrol(&store, &mock.url).await;

    let after = resolve_fresh(&store, &console);
    let anchor = after.anchor.expect("the enrolment pins the console key");
    assert_eq!(anchor.keys, vec![console_signing_key()]);
    assert_eq!(anchor.deployment_id.as_deref(), Some(DEPLOYMENT));
    assert!(!after.trust_set_aside);
    assert!(accepts_signed_settings(&anchor, &console));
    assert_eq!(
        status(&store, &console, Some(console.url())),
        EnrollmentState::Enrolled
    );

    let foreign = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(super::tests::key('F'))
    };
    assert!(!accepts_signed_settings(&foreign, &console));
    assert!(!resolve_fresh(&store, &target()).first_use_allowed);
}

#[tokio::test]
async fn an_engine_using_another_spelling_of_the_console_reports_the_split_not_unenrolled() {
    let (_device, store) = recovered_device("console-split");
    let mock = test_console::start(Mode::Accept).await;
    let enrolled = AdminConsole::parse(&mock.url).expect("console");
    let configured = other_spelling(&enrolled);
    assert_ne!(configured.url(), enrolled.url());
    enrol(&store, &mock.url).await;

    let resolution = resolve_fresh(&store, &configured);
    assert_eq!(resolution.anchor, None);
    assert!(resolution.trust_set_aside);
    assert_eq!(
        refusal_without_anchor(
            resolution.trust_set_aside,
            &configured,
            Some(enrolled.url())
        ),
        Failure::EnrolledElsewhere
    );
    assert_eq!(
        status(&store, &configured, Some(enrolled.url())),
        EnrollmentState::Mismatch
    );
    assert_eq!(
        refusal_without_anchor(resolution.trust_set_aside, &configured, None),
        Failure::TrustSetAside
    );
    assert_eq!(
        status(&store, &enrolled, Some(enrolled.url())),
        EnrollmentState::Enrolled
    );
}

#[tokio::test]
async fn a_running_engine_sees_an_enrolment_written_by_another_engine() {
    let (device, running_store) = recovered_device("out-of-band");
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    let running = TrustState::default();

    let refused = resolve_with(&running, &running_store, &console);
    assert_eq!(refused.anchor, None);
    assert!(refused.trust_set_aside);
    assert_eq!(
        bound_trust_in(&running, &running_store, &console),
        Bound::default()
    );

    let (enrolling_store, recovered_again) = device.open();
    assert!(!recovered_again);
    enrol(&enrolling_store, &mock.url).await;

    let accepted = resolve_with(&running, &running_store, &console);
    assert_eq!(
        accepted.anchor.map(|anchor| anchor.keys),
        Some(vec![console_signing_key()])
    );
    assert_eq!(
        bound_trust_in(&running, &running_store, &console).deployment,
        Some(String::from(DEPLOYMENT))
    );
    let fresh = resolve_fresh(&running_store, &console);
    assert_eq!(
        fresh.anchor.map(|anchor| anchor.keys),
        Some(vec![console_signing_key()])
    );
}

#[tokio::test]
async fn unenrolling_and_enrolling_again_after_a_set_aside_always_works() {
    let (_device, store) = recovered_device("unenrol-enrol");
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    enrol(&store, &mock.url).await;
    assert!(resolve_fresh(&store, &console).anchor.is_some());

    forget_user(&store, &console, &CountingEffects::default()).expect("unenrolled");
    let unenrolled = resolve_fresh(&store, &console);
    assert_eq!(unenrolled.anchor, None);
    assert!(unenrolled.trust_set_aside);
    assert!(!unenrolled.first_use_allowed);
    assert_eq!(status(&store, &console, None), EnrollmentState::Unenrolled);
    let never_enrolled = resolve_fresh(&store, &target());
    assert!(never_enrolled.trust_set_aside);
    assert!(!never_enrolled.first_use_allowed);

    enrol(&store, &mock.url).await;
    let again = resolve_fresh(&store, &console);
    assert_eq!(
        again.anchor.map(|anchor| anchor.keys),
        Some(vec![console_signing_key()])
    );
    assert_eq!(
        status(&store, &console, Some(console.url())),
        EnrollmentState::Enrolled
    );
}

#[tokio::test]
async fn a_second_set_aside_brings_the_first_use_refusal_back() {
    let (device, store) = recovered_device("second-set-aside");
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    enrol(&store, &mock.url).await;
    assert!(resolve_fresh(&store, &console).anchor.is_some());

    device.corrupt_key(&store);
    drop(store);
    let (again, recovered) = device.open();
    assert!(recovered);
    let refused = resolve_fresh(&again, &console);
    assert_eq!(refused.anchor, None);
    assert!(refused.trust_set_aside);
    assert!(!refused.first_use_allowed);
    assert_eq!(status(&again, &console, None), EnrollmentState::Unenrolled);
}

#[test]
fn the_set_aside_note_applies_without_a_console_and_until_this_console_holds_trust() {
    let store = super::tests::clean_store();
    let not_machine_enrolled = |_: &AdminConsole| false;
    assert!(!set_aside_without_enrolment(
        &store,
        None,
        &not_machine_enrolled
    ));
    let marker = store.root().join(".recovered");
    std::fs::write(&marker, b"{}").expect("marker");
    assert!(set_aside_without_enrolment(
        &store,
        None,
        &not_machine_enrolled
    ));
    assert!(set_aside_without_enrolment(
        &store,
        Some(&target()),
        &not_machine_enrolled
    ));
    assert!(!set_aside_without_enrolment(
        &store,
        Some(&target()),
        &|_: &AdminConsole| true
    ));
    super::tests::seed(&store, &super::tests::bound(super::tests::DEPLOYMENT_A));
    assert!(!set_aside_without_enrolment(
        &store,
        Some(&target()),
        &not_machine_enrolled
    ));
    std::fs::remove_file(&marker).expect("remove marker");
}
