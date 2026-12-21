use std::sync::Mutex;

use super::*;
use crate::enrollment::console_scoped::console_key;
use crate::enrollment::local_state::save_device_key;
use crate::enrollment::policy::PolicyInput;
use crate::enrollment::protocol::DeviceSigningKey;
use crate::enrollment::service::{PendingSlot, ServiceError, Target, prepare};
use crate::enrollment::test_console::{self, Mode, TOKEN};

const OLD_ENROLLMENT: &str = "6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f";
const NEW_ENROLLMENT: &str = "7a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const SESSION_RECORD: &str = "session-record-v1";
const SESSION_POLICY: &str = "session-policy-v1";
const UNRELATED: &str = "unrelated-v1";

fn clean_store() -> SecureStore {
    let store = crate::test_store::thread_store("enrollment-replace", "replace-test", [0x55; 32])
        .expect("store");
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
    store
}

fn console(url: &str) -> AdminConsole {
    AdminConsole::parse(url).expect("console")
}

fn pointer_dir(label: &str) -> std::path::PathBuf {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random).expect("random");
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-replace-{label}-{}-{}",
        std::process::id(),
        hex::encode(random)
    ));
    std::fs::create_dir_all(&dir).expect("dir");
    crate::enrollment::enrolled_console::use_test_pointer_dir(Some(dir.clone()));
    dir
}

#[derive(Default)]
struct RecordingEffects(Mutex<Vec<String>>);

impl RecordingEffects {
    fn push(&self, step: String) {
        if let Ok(mut steps) = self.0.lock() {
            steps.push(step);
        }
    }

    fn steps(&self) -> Vec<String> {
        self.0.lock().map(|steps| steps.clone()).unwrap_or_default()
    }
}

impl RerootEffects for RecordingEffects {
    fn drop_bearer(&self) {
        self.push(String::from("bearer"));
    }

    fn clear_config_etag(&self) {
        self.push(String::from("etag"));
    }

    fn forget_device_credential(&self, console: &AdminConsole) -> anyhow::Result<()> {
        self.push(format!("device_credential:{}", console.url()));
        Ok(())
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        self.push(String::from("identity_cache"));
        Ok(())
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        self.push(String::from("cached_config"));
        Ok(())
    }
}

fn seed_enrolment(store: &SecureStore, console: &AdminConsole, enrollment_id: &str, seed: u8) {
    save_device_key(
        store,
        console,
        enrollment_id,
        &DeviceSigningKey::from_test_seed([seed; 32]),
    )
    .expect("device key");
    let key = console_key(console);
    store
        .write_json(
            &[SESSION_RECORD, &key],
            &serde_json::json!({ "seeded": true }),
        )
        .expect("session record");
    store
        .write_json(
            &[SESSION_POLICY, &key],
            &serde_json::json!({ "seeded": true }),
        )
        .expect("session policy");
}

fn present(store: &SecureStore, namespace: &str, console: &AdminConsole) -> bool {
    store
        .read_bytes(&[namespace, &console_key(console)])
        .expect("read")
        .is_some()
}

const ALL_EFFECTS: [&str; 4] = ["cached_config", "bearer", "etag", "identity_cache"];

fn assert_wiped_derived_state(effects: &RecordingEffects, previous: &AdminConsole) {
    let steps = effects.steps();
    for effect in ALL_EFFECTS {
        assert!(
            steps.iter().any(|step| step == effect),
            "{effect}: {steps:?}"
        );
    }
    assert!(
        steps.contains(&format!("device_credential:{}", previous.url())),
        "{steps:?}"
    );
}

#[test]
fn nothing_is_replaced_on_a_first_enrolment() {
    let store = clean_store();
    let _pointer = pointer_dir("first");
    let current = console("https://new.example.com");
    assert!(previous_user_enrolment(&store, &current, None).is_none());
    assert!(previous_user_enrolment(&store, &current, Some(current.url())).is_none());
}

#[test]
fn re_enrolling_with_a_different_console_removes_the_old_console_state_and_keeps_the_rest() {
    let store = clean_store();
    let _pointer = pointer_dir("other-console");
    let old = console("https://old.example.com");
    let current = console("https://new.example.com");
    let unrelated = console("https://unrelated.example.com");
    seed_enrolment(&store, &old, OLD_ENROLLMENT, 1);
    store
        .write_json(
            &[UNRELATED, &console_key(&unrelated)],
            &serde_json::json!({ "keep": 1 }),
        )
        .expect("unrelated");
    save_device_key(
        &store,
        &unrelated,
        OLD_ENROLLMENT,
        &DeviceSigningKey::from_test_seed([9; 32]),
    )
    .expect("unrelated key");

    let previous =
        previous_user_enrolment(&store, &current, Some(old.url())).expect("previous enrolment");
    assert_eq!(previous.console().url(), old.url());
    let effects = RecordingEffects::default();
    let replaced =
        clear_previous(&store, previous, &current, NEW_ENROLLMENT, &effects).expect("replaced");

    assert!(replaced.other_console);
    assert!(replaced.complete);
    assert_eq!(
        replaced
            .device
            .as_ref()
            .map(|device| device.enrollment_id.as_str()),
        Some(OLD_ENROLLMENT)
    );
    assert!(load_device_key(&store, &old).expect("load").is_none());
    assert!(!present(&store, SESSION_RECORD, &old));
    assert!(!present(&store, SESSION_POLICY, &old));
    assert_wiped_derived_state(&effects, &old);
    assert!(
        present(&store, UNRELATED, &unrelated),
        "unrelated data stays"
    );
    assert!(
        load_device_key(&store, &unrelated).expect("load").is_some(),
        "another console's enrolment stays"
    );
}

#[test]
fn re_enrolling_with_the_same_console_clears_sessions_and_derived_state() {
    let store = clean_store();
    let _pointer = pointer_dir("same-console");
    let current = console("https://same.example.com");
    seed_enrolment(&store, &current, OLD_ENROLLMENT, 2);
    let previous =
        previous_user_enrolment(&store, &current, Some(current.url())).expect("previous enrolment");
    let effects = RecordingEffects::default();
    let replaced =
        clear_previous(&store, previous, &current, NEW_ENROLLMENT, &effects).expect("replaced");
    assert!(!replaced.other_console);
    assert!(!present(&store, SESSION_RECORD, &current));
    assert!(!present(&store, SESSION_POLICY, &current));
    assert_wiped_derived_state(&effects, &current);
}

#[test]
fn confirming_the_same_enrolment_again_replaces_nothing() {
    let store = clean_store();
    let _pointer = pointer_dir("same-enrolment");
    let current = console("https://same.example.com");
    seed_enrolment(&store, &current, OLD_ENROLLMENT, 3);
    let previous = previous_user_enrolment(&store, &current, None).expect("previous enrolment");
    let effects = RecordingEffects::default();
    assert!(clear_previous(&store, previous, &current, OLD_ENROLLMENT, &effects).is_none());
    assert!(effects.steps().is_empty());
    assert!(present(&store, SESSION_RECORD, &current));
}

#[tokio::test]
async fn a_failed_redemption_keeps_the_previous_enrolment() {
    let store = clean_store();
    let _pointer = pointer_dir("refused");
    let mock = test_console::start(Mode::Refuse).await;
    let current = console(&mock.url);
    seed_enrolment(&store, &current, OLD_ENROLLMENT, 4);
    let http = crate::enrollment::client::http_client().expect("client");
    let refused = prepare(
        &http,
        &PendingSlot::new(),
        None,
        |_| PolicyInput::Absent,
        Target::Token {
            console_url: mock.url.clone(),
            token: TOKEN.to_string(),
        },
    )
    .await
    .err()
    .expect("refused");
    assert_eq!(refused, ServiceError::Refused);
    assert_eq!(
        load_device_key(&store, &current)
            .expect("load")
            .map(|device| device.enrollment_id),
        Some(OLD_ENROLLMENT.to_string())
    );
    assert!(present(&store, SESSION_RECORD, &current));
}

#[tokio::test]
async fn the_replaced_console_is_told_with_the_old_device_key() {
    let store = clean_store();
    let _pointer = pointer_dir("notify");
    let mock = test_console::start(Mode::Accept).await;
    let old = console(&mock.url);
    let current = console("https://new.example.com");
    let http = crate::enrollment::client::http_client().expect("client");
    let device = DeviceSigningKey::from_test_seed([5; 32]);
    crate::enrollment::client::enroll(
        &http,
        &crate::enrollment::client::EnrollAttempt {
            console_url: &mock.url,
            token: &crate::enrollment::protocol::parse_token(TOKEN).expect("token"),
            device: &device,
            pinned_keys: &[],
            expected_deployment: None,
            reported: None,
        },
    )
    .await
    .expect("enrolled with the old console");
    save_device_key(&store, &old, test_console::ENROLLMENT, &device).expect("device key");
    let previous =
        previous_user_enrolment(&store, &current, Some(old.url())).expect("previous enrolment");
    let replaced = clear_previous(
        &store,
        previous,
        &current,
        NEW_ENROLLMENT,
        &RecordingEffects::default(),
    )
    .expect("replaced");
    assert!(notify_replaced(&http, &replaced).await);
    assert_eq!(
        mock.seen.lock().expect("seen").unenroll_proofs,
        vec![(String::from(test_console::ENROLLMENT), true)]
    );
}
