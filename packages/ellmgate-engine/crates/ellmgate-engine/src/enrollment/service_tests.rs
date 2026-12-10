use std::sync::Mutex;

use ellmgate_engine_api::enrollment::{EnrollmentSource as ApiEnrollmentSource, EnrollmentState};

use super::*;
use crate::enrollment::policy::{MachinePolicy, PolicyInput};
use crate::enrollment::test_console::{self, DEPLOYMENT, ENROLLMENT, Mode, TOKEN};

fn store() -> SecureStore {
    crate::test_store::thread_store("enrollment-service", "service-test", [0x44; 32])
        .expect("store")
}

fn clean_store() -> SecureStore {
    let store = store();
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
    store
}

fn policy(console: &AdminConsole, edit: impl FnOnce(&mut MachinePolicy)) -> PolicyInput {
    let mut policy = MachinePolicy {
        console_url: console.url().to_string(),
        expected_deployment_id: None,
        pinned_keys: Vec::new(),
        allow_user_enrollment: true,
        proxy_url: None,
        proxy_bypass: Vec::new(),
        trusted_ca_certificates: Vec::new(),
    };
    edit(&mut policy);
    PolicyInput::Usable(policy)
}

fn token_target(console: &str) -> Target {
    Target::Token {
        console_url: console.to_string(),
        token: TOKEN.to_string(),
    }
}

#[derive(Default)]
struct RecordingEffects(Mutex<Vec<&'static str>>);

impl RecordingEffects {
    fn push(&self, step: &'static str) {
        if let Ok(mut steps) = self.0.lock() {
            steps.push(step);
        }
    }

    fn steps(&self) -> Vec<&'static str> {
        self.0.lock().map(|steps| steps.clone()).unwrap_or_default()
    }
}

impl RerootEffects for RecordingEffects {
    fn drop_bearer(&self) {
        self.push("bearer");
    }

    fn clear_config_etag(&self) {
        self.push("etag");
    }

    fn forget_device_credential(&self, _: &AdminConsole) -> anyhow::Result<()> {
        self.push("device_credential");
        Ok(())
    }

    fn clear_identity_cache(&self) -> anyhow::Result<()> {
        self.push("identity_cache");
        Ok(())
    }

    fn remove_cached_config(&self) -> anyhow::Result<()> {
        self.push("cached_config");
        Ok(())
    }
}

fn temp_dir(label: &str) -> std::path::PathBuf {
    let mut random = [0u8; 8];
    getrandom::getrandom(&mut random).expect("random");
    std::env::temp_dir().join(format!(
        "ellmgate-service-{label}-{}-{}",
        std::process::id(),
        hex::encode(random)
    ))
}

async fn prepare_pending(
    http: &reqwest::Client,
    slot: &PendingSlot,
    url: &str,
) -> (String, String) {
    let prepared = prepare(http, slot, None, |_| PolicyInput::Absent, token_target(url))
        .await
        .expect("prepared");
    (
        prepared.reply.flow_id,
        prepared
            .reply
            .enrollment
            .deployment_fingerprint
            .expect("fingerprint"),
    )
}

#[tokio::test]
async fn nothing_is_written_until_the_user_confirms_the_fingerprint() {
    let store = clean_store();
    let pointer = temp_dir("confirm");
    crate::enrollment::enrolled_console::use_test_pointer_dir(Some(pointer.clone()));
    let mock = test_console::start(Mode::Accept).await;
    let http = super::super::client::http_client().expect("client");
    let slot = PendingSlot::new();
    let prepared = prepare(
        &http,
        &slot,
        None,
        |_| PolicyInput::Absent,
        token_target(&mock.url),
    )
    .await
    .expect("prepared");
    assert!(prepared.replaced.is_none());
    let enrollment = serde_json::to_value(&prepared.reply.enrollment).expect("encodes");
    assert_eq!(enrollment["state"], "pending");
    assert_eq!(enrollment["enrollmentId"], ENROLLMENT);
    assert_eq!(
        enrollment["consoleHost"],
        mock.url.trim_start_matches("http://")
    );
    let fingerprint = enrollment["deploymentFingerprint"]
        .as_str()
        .expect("fingerprint")
        .to_string();
    let pending_id = prepared.reply.flow_id.clone();
    assert_eq!(
        slot.status().expect("pending").state,
        EnrollmentState::Pending
    );
    let console = AdminConsole::parse(&mock.url).expect("console");
    assert!(load_device_key(&store, &console).expect("load").is_none());
    let unconfirmed = user_status(
        &store,
        UserStatusInputs {
            console: Some(&console),
            policy: &PolicyInput::Absent,
            machine_record: None,
            now_seconds: crate::clock::now_ms() / 1000,
            enrolled_console: None,
        },
    )
    .expect("status");
    assert_eq!(unconfirmed.state, EnrollmentState::Unenrolled);

    let mismatch = take_confirmed(&slot, &pending_id, &"0".repeat(32))
        .err()
        .expect("refused");
    assert_eq!(mismatch.error, ServiceError::FingerprintMismatch);
    assert!(
        slot.status().is_none(),
        "a mismatched fingerprint withdraws the enrolment"
    );
    discard(&http, *mismatch.withdraw.expect("withdrawn")).await;
    let (pending_id, _) = prepare_pending(&http, &slot, &mock.url).await;
    let wrong_id = take_confirmed(&slot, "other", &fingerprint)
        .err()
        .expect("refused");
    assert_eq!(wrong_id.error, ServiceError::NoPending);
    assert!(
        slot.status().is_none(),
        "a wrong pending id withdraws the enrolment"
    );
    discard(&http, *wrong_id.withdraw.expect("withdrawn")).await;
    assert!(take_confirmed(&slot, &pending_id, &fingerprint).is_err());
    let (pending_id, fingerprint) = prepare_pending(&http, &slot, &mock.url).await;
    let pending = take_confirmed(&slot, &pending_id, &fingerprint)
        .ok()
        .expect("confirmed");
    assert_eq!(recheck(&pending, None, &PolicyInput::Absent), Ok(()));
    assert_eq!(
        recheck(
            &pending,
            Some(&AdminConsole::parse("https://other.example.com").expect("console")),
            &PolicyInput::Absent
        ),
        Err(ServiceError::ConsoleMismatch)
    );
    assert_eq!(
        recheck(
            &pending,
            None,
            &policy(&console, |policy| {
                policy.expected_deployment_id = Some(String::from(DEPLOYMENT))
            })
        ),
        Err(ServiceError::PolicyMismatch)
    );
    assert_eq!(
        recheck(&pending, None, &PolicyInput::Rejected),
        Err(ServiceError::UserEnrollmentDisabled)
    );
    commit(&store, &pending, true).expect("committed");
    assert!(slot.status().is_none());
    let status = user_status(
        &store,
        UserStatusInputs {
            console: Some(&console),
            policy: &PolicyInput::Absent,
            machine_record: None,
            now_seconds: crate::clock::now_ms() / 1000,
            enrolled_console: None,
        },
    )
    .expect("status");
    assert_eq!(status.state, EnrollmentState::Enrolled);
    assert_eq!(status.source, Some(ApiEnrollmentSource::User));
    assert_eq!(
        status.deployment_fingerprint.as_deref(),
        Some(fingerprint.as_str())
    );
    let device = load_device_key(&store, &console)
        .expect("load")
        .expect("device key");
    assert_eq!(device.enrollment_id, ENROLLMENT);
    assert_eq!(
        crate::enrollment::enrolled_console::user_enrolled_console().as_deref(),
        Some(console.url())
    );

    let effects = RecordingEffects::default();
    let forgotten = forget_user(&store, &console, &effects).expect("forgotten");
    assert_eq!(
        effects.steps(),
        vec![
            "cached_config",
            "bearer",
            "etag",
            "device_credential",
            "identity_cache"
        ]
    );
    assert!(notify_forgotten(&http, &console, forgotten).await);
    assert_eq!(
        crate::enrollment::enrolled_console::user_enrolled_console(),
        None
    );
    let after = user_status(
        &store,
        UserStatusInputs {
            console: Some(&console),
            policy: &PolicyInput::Absent,
            machine_record: None,
            now_seconds: crate::clock::now_ms() / 1000,
            enrolled_console: None,
        },
    )
    .expect("status");
    assert_eq!(after.state, EnrollmentState::Unenrolled);
    assert_eq!(
        mock.seen.lock().expect("seen").unenroll_proofs,
        vec![(String::from(ENROLLMENT), true); 3]
    );
    crate::enrollment::enrolled_console::use_test_pointer_dir(None);
    let _ = std::fs::remove_dir_all(&pointer);
}

#[tokio::test]
async fn policy_and_console_rules_are_checked_before_the_console_is_contacted() {
    let mock = test_console::start(Mode::Accept).await;
    let http = super::super::client::http_client().expect("client");
    let slot = PendingSlot::new();
    let other = AdminConsole::parse("https://other.example.com").expect("console");
    assert_eq!(
        prepare(
            &http,
            &slot,
            Some(&other),
            |_| PolicyInput::Absent,
            token_target(&mock.url)
        )
        .await
        .err(),
        Some(ServiceError::ConsoleMismatch)
    );
    assert_eq!(
        prepare(
            &http,
            &slot,
            None,
            |console| policy(console, |policy| policy.allow_user_enrollment = false),
            token_target(&mock.url)
        )
        .await
        .err(),
        Some(ServiceError::UserEnrollmentDisabled)
    );
    assert_eq!(
        prepare(
            &http,
            &slot,
            None,
            |_| PolicyInput::Rejected,
            token_target(&mock.url)
        )
        .await
        .err(),
        Some(ServiceError::UserEnrollmentDisabled)
    );
    assert_eq!(
        prepare(
            &http,
            &slot,
            None,
            |_| PolicyInput::Absent,
            Target::Token {
                console_url: mock.url.clone(),
                token: String::from("egt_not-a-token"),
            }
        )
        .await
        .err(),
        Some(ServiceError::InvalidToken)
    );
    assert_eq!(
        prepare(
            &http,
            &slot,
            None,
            |_| PolicyInput::Absent,
            token_target("http://console.example.com")
        )
        .await
        .err(),
        Some(ServiceError::InsecureConsole)
    );
    assert!(mock.seen.lock().expect("seen").enroll_bodies.is_empty());
    assert_eq!(
        prepare(
            &http,
            &slot,
            None,
            |console| policy(console, |policy| {
                policy.expected_deployment_id =
                    Some(String::from("22222222-2222-4222-8222-222222222222"))
            }),
            token_target(&mock.url)
        )
        .await
        .err(),
        Some(ServiceError::PolicyMismatch)
    );
    let link = format!(
        "ellmgate://enroll?console={}#token={TOKEN}",
        url::form_urlencoded::byte_serialize(mock.url.as_bytes()).collect::<String>()
    );
    let prepared = prepare(
        &http,
        &slot,
        None,
        |console| {
            policy(console, |policy| {
                policy.expected_deployment_id = Some(String::from(DEPLOYMENT))
            })
        },
        Target::Link(link),
    )
    .await
    .expect("link enrolment");
    assert_eq!(prepared.reply.enrollment.state, EnrollmentState::Pending);
}

#[tokio::test]
async fn a_cancelled_or_replaced_enrolment_is_withdrawn_at_the_console() {
    let mock = test_console::start(Mode::Accept).await;
    let http = super::super::client::http_client().expect("client");
    let slot = PendingSlot::new();
    let first = prepare(
        &http,
        &slot,
        None,
        |_| PolicyInput::Absent,
        token_target(&mock.url),
    )
    .await
    .expect("first");
    let second = prepare(
        &http,
        &slot,
        None,
        |_| PolicyInput::Absent,
        token_target(&mock.url),
    )
    .await
    .expect("second");
    let replaced = second.replaced.expect("first pending was replaced");
    discard(&http, replaced).await;
    let cancelled = take_cancelled(&slot, &second.reply.flow_id)
        .ok()
        .expect("cancelled");
    assert_eq!(cancelled.console().url(), mock.url);
    assert_eq!(
        take_cancelled(&slot, &first.reply.flow_id)
            .err()
            .map(|refusal| (refusal.error, refusal.withdraw.is_some())),
        Some((ServiceError::NoPending, false))
    );
    discard(&http, cancelled).await;
    let proofs = mock.seen.lock().expect("seen").unenroll_proofs.clone();
    assert_eq!(proofs.len(), 2);
    assert!(proofs.last().is_some_and(|(_, valid)| *valid));
    assert!(slot.status().is_none());
}

#[tokio::test]
async fn an_expired_enrolment_can_no_longer_be_confirmed() {
    let mock = test_console::start(Mode::Accept).await;
    let http = super::super::client::http_client().expect("client");
    let slot = PendingSlot::new();
    let prepared = prepare(
        &http,
        &slot,
        None,
        |_| PolicyInput::Absent,
        token_target(&mock.url),
    )
    .await
    .expect("prepared");
    if let Ok(mut pending) = slot.0.lock()
        && let Some(pending) = pending.as_mut()
    {
        pending.expires = Instant::now() - Duration::from_secs(1);
    }
    assert!(slot.status().is_none());
    let fingerprint = prepared
        .reply
        .enrollment
        .deployment_fingerprint
        .as_deref()
        .expect("fingerprint");
    assert!(slot.take_expired().is_some());
    assert_eq!(
        take_confirmed(&slot, &prepared.reply.flow_id, fingerprint)
            .err()
            .map(|refusal| refusal.error),
        Some(ServiceError::NoPending)
    );
}

#[test]
fn administrator_refusals_are_coded_and_tell_the_person_to_ask_it() {
    for (error, code, message) in [
        (
            ServiceError::EnrollmentNeedsAdministrator,
            "elevation_required",
            "Enrolment needs administrator rights. Ask your IT administrator to enrol this device.",
        ),
        (
            ServiceError::UnenrollForbidden,
            "unenroll_forbidden",
            "Unenrolling this device needs administrator rights. Ask your IT administrator.",
        ),
    ] {
        assert_eq!(error.status(), 403);
        assert_eq!(error.code(), code);
        assert_eq!(error.message(), message);
    }
    assert_eq!(ServiceError::ElevationRequired.code(), "elevation_required");
}

#[test]
fn errors_carry_no_detail() {
    let unavailable = ServiceError::Unavailable {
        retry_after: Some(42),
    };
    assert_eq!(unavailable.code(), "console_unavailable");
    assert_eq!(unavailable.retry_after(), Some(42));
    assert_eq!(ServiceError::Refused.status(), 422);
    assert_eq!(
        ServiceError::from_enroll(EnrollError::Verification(
            super::super::verify::VerifyFailure::PinnedKeyMismatch
        )),
        ServiceError::PolicyMismatch
    );
}
