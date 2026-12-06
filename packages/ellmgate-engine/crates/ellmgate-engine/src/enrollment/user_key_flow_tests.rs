use std::sync::Mutex;

use serde_json::{Value, json};

use super::*;
use crate::config_signature::PublicKey;
use crate::config_trust::ANCHOR_NAMESPACES;
use crate::enrollment::console_scoped::write_console_scoped;
use crate::enrollment::local_state::save_device_key;
use crate::enrollment::machine_docs::Document;
use crate::enrollment::mak_keys::MakProvider;
use crate::enrollment::mak_keys::fake::FakeMakProvider;
use crate::enrollment::record::MachineRecord;
use crate::enrollment::schema::protocol::Version1;
use crate::enrollment::schema::user_key::{
    MachineAttestationDocument, MachineUserKeysDocument, MakKeyName, MakKeyProvider, OsAccountSalt,
    Thumbprint,
};
use crate::enrollment::schema::wire::Rfc3339Timestamp;
use crate::enrollment::test_console::user_key::{SUBJECT, UserKeyMode};
use crate::enrollment::test_console::{self, Console, DEPLOYMENT, ENROLLMENT, Mode};
use crate::enrollment::user_key_store::{BackoffState, load};

const MAK_NAME: &str = "Ellmgate-MAK-0123456789abcdef-89abcdef";
const SALT: &str = "4OHi4-Tl5ufo6err7O3u7_Dx8vP09fb3-Pn6-_z9_v8";

struct FakeUserKeyEnv {
    store: SecureStore,
    record: MachineRecord,
    attestation: Document<MachineAttestationDocument>,
    user_keys: Document<MachineUserKeysDocument>,
    mak: FakeMakProvider,
    principal: Option<String>,
}

impl UserKeyEnv for FakeUserKeyEnv {
    fn store(&self) -> anyhow::Result<SecureStore> {
        Ok(self.store.clone())
    }

    fn machine_record(&self, _: &AdminConsole) -> MachineRecord {
        self.record.clone()
    }

    fn attestation(&self, _: &str) -> Document<MachineAttestationDocument> {
        self.attestation.clone()
    }

    fn user_keys(&self, _: &str) -> Document<MachineUserKeysDocument> {
        self.user_keys.clone()
    }

    fn mak(&self) -> &dyn MakProvider {
        &self.mak
    }

    fn os_principal(&self) -> Option<String> {
        self.principal.clone()
    }

    fn now_seconds(&self) -> u64 {
        crate::clock::now_ms() / 1000
    }
}

#[derive(Default)]
struct Effects(Mutex<Vec<&'static str>>);

impl RerootEffects for Effects {
    fn drop_bearer(&self) {
        if let Ok(mut steps) = self.0.lock() {
            steps.push("bearer");
        }
    }

    fn clear_config_etag(&self) {
        if let Ok(mut steps) = self.0.lock() {
            steps.push("etag");
        }
    }

    fn forget_device_credential(&self, _: &AdminConsole) -> anyhow::Result<()> {
        anyhow::bail!("never")
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        anyhow::bail!("never")
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        if let Ok(mut steps) = self.0.lock() {
            steps.push("cached_config");
        }
        Ok(())
    }
}

fn signing_key() -> PublicKey {
    let (kid, public_key) = test_console::signing_public_key();
    PublicKey { kid, public_key }
}

fn clean_store() -> SecureStore {
    let store = crate::test_store::thread_store("user-key-flow", "user-key-flow", [0x48; 32])
        .expect("store");
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
    store
}

fn record() -> VerifiedRecord {
    VerifiedRecord {
        enrollment_id: String::from(ENROLLMENT),
        deployment_id: String::from(DEPLOYMENT),
        key: signing_key(),
        enrolled_at: 1_800_000_000,
        source: RecordSource::Machine,
    }
}

fn salt() -> Document<MachineUserKeysDocument> {
    Document::Valid(MachineUserKeysDocument {
        v: Version1,
        enrollment_id: Uuid::try_from(String::from(ENROLLMENT)).expect("uuid"),
        os_account_salt: OsAccountSalt::try_from(String::from(SALT)).expect("salt"),
    })
}

struct Setup {
    mock: Console,
    console: AdminConsole,
    env: Arc<FakeUserKeyEnv>,
    effects: Arc<Effects>,
}

async fn setup(attested: bool) -> Setup {
    let mock = test_console::start(Mode::Accept).await;
    let console = AdminConsole::parse(&mock.url).expect("console");
    let store = clean_store();
    let anchor = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(signing_key())
    };
    write_console_scoped(&store, ANCHOR_NAMESPACES, &console, &anchor).expect("anchor");
    let mak = FakeMakProvider::new();
    let name = MakKeyName::try_from(String::from(MAK_NAME)).expect("name");
    let public = mak.insert(&name, MakKeyProvider::Platform, 0x61);
    let attestation = if attested {
        if let Ok(mut seen) = mock.seen.lock() {
            seen.user_key.mak = Some(public.clone());
        }
        Document::Valid(MachineAttestationDocument {
            v: Version1,
            enrollment_id: Uuid::try_from(String::from(ENROLLMENT)).expect("uuid"),
            key_name: name,
            provider: MakKeyProvider::Platform,
            mak_thumbprint: Thumbprint::from_computed(public.thumbprint()).expect("thumbprint"),
            created_at: Rfc3339Timestamp::try_from(String::from("2027-01-15T08:00:00Z"))
                .expect("time"),
        })
    } else {
        Document::Absent
    };
    Setup {
        mock,
        console,
        env: Arc::new(FakeUserKeyEnv {
            store,
            record: MachineRecord::Verified(record()),
            attestation,
            user_keys: salt(),
            mak,
            principal: Some(String::from(
                "S-1-5-21-1004336348-1177238915-682003330-1001",
            )),
        }),
        effects: Arc::new(Effects::default()),
    }
}

fn bearer(subject: &str) -> String {
    let payload = crate::enrollment::schema::protocol::encode(
        json!({ "iss": "https://idp.example.com", "sub": subject, "exp": 4_102_444_800_u64 })
            .to_string()
            .as_bytes(),
    );
    format!("eyJhbGciOiJub25lIn0.{payload}.c2ln")
}

fn identity(setup: &Setup, subject: &str) -> crate::storage::StorageBinding {
    crate::storage::StorageBinding {
        subject: subject.to_string(),
        ..identity_of_console_cert(setup)
    }
}

fn identity_of_console_cert(setup: &Setup) -> crate::storage::StorageBinding {
    crate::storage::StorageBinding {
        tenant_id: String::from(DEPLOYMENT),
        issuer: setup.console.url().to_string(),
        subject: String::from(SUBJECT),
    }
}

fn verified_subject(user: &str) -> &str {
    if user == "user-a" { SUBJECT } else { user }
}

async fn run(setup: &Setup, user: &str) -> Registration {
    present(
        setup,
        &bearer(user),
        Some(&identity(setup, verified_subject(user))),
    )
    .await
}

async fn present(
    setup: &Setup,
    bearer: &str,
    identity: Option<&crate::storage::StorageBinding>,
) -> Registration {
    let http = crate::enrollment::client::http_client().expect("client");
    ensure_with(
        setup.env.clone(),
        setup.effects.clone(),
        &http,
        EnsureRequest {
            console: &setup.console,
            bearer,
            identity,
        },
    )
    .await
}

fn registrations(setup: &Setup) -> Vec<Value> {
    setup
        .mock
        .seen
        .lock()
        .map(|seen| seen.user_key.registrations.clone())
        .unwrap_or_default()
}

fn set_mode(setup: &Setup, mode: UserKeyMode) {
    if let Ok(mut seen) = setup.mock.seen.lock() {
        seen.user_key.mode = mode;
    }
}

#[tokio::test]
async fn a_machine_attested_key_is_registered_verified_stored_and_certified() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    let user = bearer("user-a");
    assert_eq!(run(&setup, "user-a").await, Registration::Registered);
    let sent = registrations(&setup);
    assert_eq!(sent.len(), 1);
    assert!(sent[0]["makCosign"].is_string());
    assert_eq!(sent[0]["enrollmentId"], ENROLLMENT);
    assert!(sent[0]["reported"]["platform"].is_string());
    let stored = load(&setup.env.store, &setup.console)
        .expect("load")
        .expect("stored");
    assert_eq!(stored.binding, Binding::MachineAttested);
    assert_eq!(
        stored.user_key_id,
        test_console::user_key::REGISTERED_KEY_ID
    );
    assert!(
        super::super::device_cert::assertion_headers(
            "POST",
            "https://gateway.example.com/api/v1/chat",
            &user,
            crate::clock::now_ms() / 1000
        )
        .is_some(),
        "the verified device certificate is cached for the gateway"
    );
    assert_eq!(run(&setup, "user-a").await, Registration::Present);
    assert_eq!(registrations(&setup).len(), 1);
    let status = serde_json::to_value(
        status_with(setup.env.as_ref(), &setup.env.store, &setup.console).expect("status"),
    )
    .expect("encodes");
    assert_eq!(status["state"], "active");
    assert_eq!(status["binding"], "machine_attested");
    assert!(status["attestedAgeSeconds"].is_u64());
    assert_eq!(run(&setup, "user-b").await, Registration::Registered);
    assert_eq!(registrations(&setup).len(), 2);
}

#[tokio::test]
async fn without_a_usable_mak_the_key_is_registered_as_asserted() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(false).await;
    assert_eq!(run(&setup, "user-a").await, Registration::Registered);
    assert!(registrations(&setup)[0].get("makCosign").is_none());
    let stored = load(&setup.env.store, &setup.console)
        .expect("load")
        .expect("stored");
    assert_eq!(stored.binding, Binding::Asserted);
    let status = serde_json::to_value(
        status_with(setup.env.as_ref(), &setup.env.store, &setup.console).expect("status"),
    )
    .expect("encodes");
    assert_eq!(status, json!({"state": "active", "binding": "asserted"}));

    let failing = setup_with_failing_mak().await;
    assert_eq!(run(&failing, "user-a").await, Registration::Registered);
    assert!(registrations(&failing)[0].get("makCosign").is_none());
}

async fn setup_with_failing_mak() -> Setup {
    let mut setup = setup(true).await;
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.mak.sign_failure = Some(super::super::mak_keys::MakFailure::Unavailable);
    }
    setup
}

#[tokio::test]
async fn registration_waits_for_the_salt_the_os_account_and_a_usable_bearer() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let mut setup = setup(true).await;
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.user_keys = Document::Rejected;
    }
    assert_eq!(
        run(&setup, "user-a").await,
        Registration::Deferred("no_salt")
    );
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.user_keys = salt();
        env.principal = None;
    }
    assert_eq!(
        run(&setup, "user-a").await,
        Registration::Deferred("os_account")
    );
    assert_eq!(
        present(&setup, "", Some(&identity(&setup, "user-a"))).await,
        Registration::Deferred("bearer")
    );
    assert!(registrations(&setup).is_empty());
}

#[tokio::test]
async fn user_enrolments_other_deployments_and_missing_records_are_not_applicable() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let mut setup = setup(true).await;
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.record = MachineRecord::Absent;
    }
    assert_eq!(run(&setup, "user-a").await, Registration::NotApplicable);
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.record = MachineRecord::Verified(VerifiedRecord {
            source: RecordSource::User,
            ..record()
        });
    }
    assert_eq!(run(&setup, "user-a").await, Registration::NotApplicable);
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.record = MachineRecord::Verified(VerifiedRecord {
            deployment_id: String::from("22222222-2222-4222-8222-222222222222"),
            ..record()
        });
    }
    assert_eq!(run(&setup, "user-a").await, Registration::NotApplicable);
    if let Some(env) = Arc::get_mut(&mut setup.env) {
        env.record = MachineRecord::Verified(record());
    }
    save_device_key(
        &setup.env.store,
        &setup.console,
        ENROLLMENT,
        &DeviceSigningKey::from_test_seed([9; 32]),
    )
    .expect("user enrolment");
    assert_eq!(run(&setup, "user-a").await, Registration::NotApplicable);
    assert!(registrations(&setup).is_empty());
    assert!(status_with(setup.env.as_ref(), &setup.env.store, &setup.console).is_none());
}

#[tokio::test]
async fn a_missing_registration_route_is_an_ordinary_refusal_without_back_off() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    let _ = clear_backoff(&setup.env.store, &setup.console);
    set_mode(&setup, UserKeyMode::NotFound);
    let before = registrations(&setup).len();
    assert_eq!(run(&setup, "user-a").await, Registration::Failed("refused"));
    assert_eq!(run(&setup, "user-a").await, Registration::Failed("refused"));
    assert_eq!(registrations(&setup).len(), before + 2);
}

#[tokio::test]
async fn blocked_and_capped_consoles_back_off_without_contacting_the_console() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    for (mode, state, label) in [
        (UserKeyMode::Blocked, BackoffState::Blocked, "blocked"),
        (
            UserKeyMode::CapReached,
            BackoffState::CapReached,
            "cap_reached",
        ),
    ] {
        let _ = clear_backoff(&setup.env.store, &setup.console);
        set_mode(&setup, mode);
        let before = registrations(&setup).len();
        assert_eq!(run(&setup, "user-a").await, Registration::Backoff(state));
        assert_eq!(run(&setup, "user-a").await, Registration::Backoff(state));
        assert_eq!(registrations(&setup).len(), before + 1, "{label}");
        let status = serde_json::to_value(
            status_with(setup.env.as_ref(), &setup.env.store, &setup.console).expect("status"),
        )
        .expect("encodes");
        assert_eq!(status, json!({ "state": label }));
    }
    set_mode(&setup, UserKeyMode::Accept);
    assert_eq!(
        run(&setup, "user-b").await,
        Registration::Registered,
        "another subject is not held back by the first subject's back-off"
    );
    set_mode(&setup, UserKeyMode::Unavailable);
    let fresh = setup_fresh_key(&setup).await;
    assert_eq!(fresh, Registration::Failed("unavailable"));
}

async fn setup_fresh_key(setup: &Setup) -> Registration {
    let _ = super::super::user_key_store::forget(&setup.env.store, &setup.console);
    run(setup, "user-c").await
}

#[tokio::test]
async fn a_revoked_machine_answers_registration_with_a_verified_machine_notice() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    set_mode(&setup, UserKeyMode::MachineRevoked);
    assert_eq!(run(&setup, "user-a").await, Registration::MachineRevoked);
    assert_eq!(
        *setup.effects.0.lock().expect("steps"),
        vec!["bearer", "etag", "cached_config"]
    );
    assert!(
        load(&setup.env.store, &setup.console)
            .expect("load")
            .is_none()
    );
    assert_eq!(
        run(&setup, "user-a").await,
        Registration::MachineRevoked,
        "the stored marker short-circuits the next attempt"
    );
    assert_eq!(registrations(&setup).len(), 1);
}

#[tokio::test]
async fn a_response_that_does_not_verify_against_the_stored_anchor_stores_nothing() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    let other_key = DeviceSigningKey::from_test_seed([0x78; 32]).public_key();
    let other = PublicKey {
        kid: crate::config_signature::derive_kid(&other_key).expect("kid"),
        public_key: other_key,
    };
    let anchor = TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(other)
    };
    write_console_scoped(&setup.env.store, ANCHOR_NAMESPACES, &setup.console, &anchor)
        .expect("anchor");
    assert_eq!(
        run(&setup, "user-a").await,
        Registration::Failed("unverified")
    );
    assert!(
        load(&setup.env.store, &setup.console)
            .expect("load")
            .is_none()
    );
}

async fn run_as(setup: &Setup, bearer: &str, subject: Option<&str>) -> Registration {
    let identity = subject.map(|subject| identity(setup, subject));
    present(setup, bearer, identity.as_ref()).await
}

fn gateway_headers(bearer: &str) -> bool {
    super::super::device_cert::assertion_headers(
        "POST",
        "https://gateway.example.com/api/v1/chat",
        bearer,
        crate::clock::now_ms() / 1000,
    )
    .is_some()
}

#[tokio::test]
async fn concurrent_sign_ins_for_one_console_register_a_single_key() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    set_mode(&setup, UserKeyMode::Slow);
    let (first, second) = tokio::join!(run(&setup, "user-a"), run(&setup, "user-a"));
    let mut outcomes = [first, second];
    outcomes.sort_by_key(|outcome| format!("{outcome:?}"));
    assert_eq!(outcomes, [Registration::Present, Registration::Registered]);
    assert_eq!(registrations(&setup).len(), 1);
}

#[tokio::test]
async fn a_dropped_sign_in_still_stores_the_key_the_console_registered() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    set_mode(&setup, UserKeyMode::Slow);
    let abandoned =
        tokio::time::timeout(std::time::Duration::from_millis(50), run(&setup, "user-a")).await;
    assert!(
        abandoned.is_err(),
        "the caller gave up before the console answered"
    );
    let mut stored = None;
    for _ in 0..100 {
        stored = load(&setup.env.store, &setup.console).expect("load");
        if stored.is_some() {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(
        stored.map(|key| key.user_key_id),
        Some(String::from(test_console::user_key::REGISTERED_KEY_ID))
    );
    assert_eq!(run(&setup, "user-a").await, Registration::Present);
    assert_eq!(registrations(&setup).len(), 1);
}

#[tokio::test]
async fn a_key_registered_before_the_identity_is_verified_gets_its_certificate_once_it_is() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    let user = bearer("user-a");
    assert_eq!(run_as(&setup, &user, None).await, Registration::Registered);
    assert!(!gateway_headers(&user), "no subject, no certificate yet");
    let stored = load(&setup.env.store, &setup.console)
        .expect("load")
        .expect("stored");
    assert_eq!(
        Some(stored.subject_hash),
        crate::enrollment::user_key_store::subject_hash(&identity_of_console_cert(&setup)),
        "the subject hash comes from the identity the console signed into the certificate"
    );
    assert_eq!(
        run_as(&setup, &user, Some(SUBJECT)).await,
        Registration::Present
    );
    assert!(
        gateway_headers(&user),
        "the registration certificate is cached"
    );
    assert_eq!(registrations(&setup).len(), 1);
}

#[tokio::test]
async fn a_registration_certificate_is_never_accepted_for_another_subject() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    let user = bearer("user-a");
    assert_eq!(run_as(&setup, &user, None).await, Registration::Registered);
    assert_eq!(
        run_as(&setup, &user, Some("b1b2c3d4-0000-4000-8000-00000000b002")).await,
        Registration::Registered
    );
    assert!(!gateway_headers(&user));
}

fn spawn_registration(
    setup: &Setup,
    bearer: String,
    subject: Option<&'static str>,
) -> tokio::task::JoinHandle<Registration> {
    let env = setup.env.clone();
    let effects = setup.effects.clone();
    let console = setup.console.clone();
    let identity = subject.map(|subject| identity(setup, subject));
    tokio::spawn(async move {
        let http = crate::enrollment::client::http_client().expect("client");
        ensure_with(
            env,
            effects,
            &http,
            EnsureRequest {
                console: &console,
                bearer: &bearer,
                identity: identity.as_ref(),
            },
        )
        .await
    })
}

async fn until_registration_sent(setup: &Setup) {
    for _ in 0..200 {
        if setup
            .mock
            .seen
            .lock()
            .is_ok_and(|seen| seen.user_key.arrived > 0)
        {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    panic!("the registration never reached the console");
}

#[tokio::test]
async fn a_relinquish_during_registration_relinquishes_and_forgets_the_key_it_saved() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    set_mode(&setup, UserKeyMode::Slow);
    let registering = spawn_registration(&setup, bearer("user-a"), Some(SUBJECT));
    until_registration_sent(&setup).await;
    super::super::device_cert::forget();
    let forgotten = super::super::user_key_session::relinquish_with(
        setup.env.store.clone(),
        crate::enrollment::client::http_client(),
        &setup.console,
        true,
        crate::clock::now_ms() / 1000,
    )
    .await;
    assert!(forgotten);
    assert_eq!(registering.await.expect("joined"), Registration::Registered);
    assert!(
        load(&setup.env.store, &setup.console)
            .expect("load")
            .is_none()
    );
    assert!(!gateway_headers(&bearer("user-a")));
    let relinquished = setup
        .mock
        .seen
        .lock()
        .map(|seen| seen.user_key.relinquished.clone())
        .expect("seen");
    assert_eq!(
        relinquished.len(),
        1,
        "the key saved mid-flight is relinquished"
    );
}

#[tokio::test]
async fn a_session_that_ended_mid_registration_never_gets_its_certificate() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    set_mode(&setup, UserKeyMode::Slow);
    let first = spawn_registration(&setup, bearer("user-a"), Some(SUBJECT));
    until_registration_sent(&setup).await;
    super::super::device_cert::forget();
    assert_eq!(first.await.expect("joined"), Registration::Registered);
    assert!(
        !gateway_headers(&bearer("user-a")),
        "the ended session gets no certificate"
    );
    let held = spawn_registration(&setup, bearer("user-b"), None);
    assert_eq!(held.await.expect("joined"), Registration::Present);
    super::super::device_cert::forget();
    assert_eq!(
        run_as(&setup, &bearer("user-b"), Some(SUBJECT)).await,
        Registration::Present
    );
    assert!(
        !gateway_headers(&bearer("user-b")),
        "a held certificate does not survive the session"
    );
}

#[tokio::test]
async fn an_unenrolment_during_registration_forgets_the_key_after_it_is_saved() {
    let _lock = super::super::managed_user_key::state_test_lock();
    let setup = setup(true).await;
    set_mode(&setup, UserKeyMode::Slow);
    let registering = spawn_registration(&setup, bearer("user-a"), Some(SUBJECT));
    until_registration_sent(&setup).await;
    let store = setup.env.store.clone();
    let console = setup.console.clone();
    super::super::user_key_session::under_flight(&setup.console, async move {
        super::super::user_key_store::forget(&store, &console).expect("forget");
    })
    .await;
    assert_eq!(registering.await.expect("joined"), Registration::Registered);
    assert!(
        load(&setup.env.store, &setup.console)
            .expect("load")
            .is_none()
    );
}
