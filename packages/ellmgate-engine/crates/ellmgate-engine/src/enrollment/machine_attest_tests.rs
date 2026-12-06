use super::*;
use crate::enrollment::acl::MACHINE_RECORD_FILE;
use crate::enrollment::machine::tests::{FakeEnv, token_path, without_mak};
use crate::enrollment::machine_docs::MACHINE_ATTESTATION_PENDING_FILE;
use crate::enrollment::machine_enroll::{EnrollOptions, enroll_machine};
use crate::enrollment::mak_keys::MakProvider;
use crate::enrollment::test_console::{self, ENROLLMENT, Mode};

async fn enrolled_without_mak(console_url: &str) -> FakeEnv {
    let env = FakeEnv::new(console_url);
    let staging = without_mak(console_url);
    enroll_machine(&staging, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    for file in [MACHINE_RECORD_FILE, MACHINE_USER_KEYS_FILE] {
        env.put(file, staging.document(file).expect("document"));
    }
    if let (Ok(mut target), Ok(source)) = (env.device.lock(), staging.device.lock()) {
        *target = source.clone();
    }
    env
}

#[tokio::test]
async fn an_enrolment_without_a_key_is_attested_and_the_document_is_written() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled_without_mak(&mock.url).await;
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
    let status = attest_machine(&env, AttestOptions::default())
        .await
        .expect("attested");
    assert_eq!(status["attestation"], "tpm");
    assert_eq!(status["enrollmentId"], ENROLLMENT);
    let document = env.json(MACHINE_ATTESTATION_FILE).expect("document");
    assert_eq!(document["enrollmentId"], ENROLLMENT);
    assert_eq!(
        Some(document["makThumbprint"].clone()),
        mock.seen
            .lock()
            .expect("seen")
            .mak_thumbprint
            .clone()
            .map(Value::from)
    );
    let again = attest_machine(&env, AttestOptions::default())
        .await
        .expect("idempotent");
    assert_eq!(again["attestation"], "already");
    assert_eq!(mock.seen.lock().expect("seen").attest_bodies.len(), 1);
}

#[tokio::test]
async fn replace_registers_a_new_key_and_deletes_the_old_one_only_after_acceptance() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv::new(&mock.url);
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled with a MAK");
    let first = env.mak.names();
    assert_eq!(first.len(), 1);
    let replaced = attest_machine(
        &env,
        AttestOptions {
            replace: true,
            ..AttestOptions::default()
        },
    )
    .await
    .expect("replaced");
    assert_eq!(replaced["attestation"], "tpm");
    let second = env.mak.names();
    assert_eq!(second.len(), 1);
    assert_ne!(first, second);
    assert_eq!(
        env.json(MACHINE_ATTESTATION_FILE).expect("doc")["keyName"],
        second[0].as_str()
    );
    let body = mock.seen.lock().expect("seen").attest_bodies[0].clone();
    assert_eq!(body["replace"], true);
}

#[tokio::test]
async fn a_conflicting_console_mak_without_replace_keeps_the_local_state() {
    let mock = test_console::start(Mode::Accept).await;
    let env = FakeEnv::new(&mock.url);
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled with a MAK");
    let before = env.mak.names();
    let lost = env
        .documents
        .lock()
        .map(|mut documents| documents.remove(MACHINE_ATTESTATION_FILE))
        .expect("documents");
    assert!(lost.is_some());
    let error = attest_machine(&env, AttestOptions::default())
        .await
        .expect_err("conflict");
    assert_eq!(error, MachineError::MakAlreadyRegistered);
    assert_eq!(error.exit_code(), 5);
    assert_eq!(env.mak.names(), before, "the new key was deleted");
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
}

#[tokio::test]
async fn attestation_preconditions_map_to_exit_codes_10_11_and_12() {
    let mock = test_console::start(Mode::Accept).await;
    let unsupported = without_mak(&mock.url);
    assert_eq!(
        attest_machine(&unsupported, AttestOptions::default())
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(10)
    );
    let not_enrolled = FakeEnv::new(&mock.url);
    assert_eq!(
        attest_machine(&not_enrolled, AttestOptions::default())
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(12)
    );
    let predates = enrolled_without_mak(&mock.url).await;
    if let Ok(mut device) = predates.device.lock() {
        *device = None;
    }
    assert_eq!(
        attest_machine(&predates, AttestOptions::default())
            .await
            .err(),
        Some(MachineError::NoDeviceKey)
    );
    let mut no_tpm = enrolled_without_mak(&mock.url).await;
    no_tpm.mak.tpm = false;
    assert_eq!(
        attest_machine(
            &no_tpm,
            AttestOptions {
                require_tpm: true,
                ..AttestOptions::default()
            }
        )
        .await
        .map_err(MachineError::exit_code)
        .err(),
        Some(11)
    );
    assert!(no_tpm.mak.names().is_empty());
    let not_elevated = FakeEnv {
        elevated: false,
        ..FakeEnv::new(&mock.url)
    };
    assert_eq!(
        attest_machine(&not_elevated, AttestOptions::default())
            .await
            .map_err(MachineError::exit_code)
            .err(),
        Some(77)
    );
}

#[tokio::test]
async fn an_unverifiable_attestation_response_keeps_the_key_pending() {
    let mock = test_console::start(Mode::Accept).await;
    let mut env = enrolled_without_mak(&mock.url).await;
    if let Some(policy) = env.policy.as_mut() {
        policy.pinned_keys = vec![crate::config_signature::PublicKey {
            kid: String::from("k1_AAAAAAAAAAAAAAAA"),
            public_key: "B".repeat(43),
        }];
    }
    let other_key =
        crate::enrollment::protocol::DeviceSigningKey::from_test_seed([0x77; 32]).public_key();
    let other_record = {
        let mut record = env.json(MACHINE_RECORD_FILE).expect("record");
        record["signingKey"] = serde_json::json!({
            "kid": crate::config_signature::derive_kid(&other_key).expect("kid"),
            "publicKey": other_key,
        });
        serde_json::to_vec(&record).expect("bytes")
    };
    env.put(MACHINE_RECORD_FILE, other_record);
    let result = attest_machine(&env, AttestOptions::default()).await;
    assert_eq!(result.err(), Some(MachineError::AttestationPending));
    assert_eq!(MachineError::AttestationPending.exit_code(), 14);
    assert_eq!(
        env.mak.names().len(),
        1,
        "an ambiguous outcome keeps the key"
    );
    let pending = env.json(MACHINE_ATTESTATION_PENDING_FILE).expect("pending");
    assert_eq!(pending["keyName"], env.mak.names()[0].as_str());
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
}

#[tokio::test]
async fn the_user_keys_command_writes_a_salt_once_on_every_platform() {
    let mock = test_console::start(Mode::Accept).await;
    let env = without_mak(&mock.url);
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    let original = env.document(MACHINE_USER_KEYS_FILE).expect("document");
    let status = write_machine_user_keys(&env).expect("already");
    assert_eq!(status["userKeys"], "already");
    assert_eq!(env.document(MACHINE_USER_KEYS_FILE), Some(original));
    env.documents
        .lock()
        .map(|mut documents| documents.remove(MACHINE_USER_KEYS_FILE))
        .expect("documents");
    let status = write_machine_user_keys(&env).expect("written");
    assert_eq!(status["userKeys"], "written");
    assert_eq!(
        env.json(MACHINE_USER_KEYS_FILE).expect("doc")["enrollmentId"],
        ENROLLMENT
    );
    let not_enrolled = without_mak(&mock.url);
    assert_eq!(
        write_machine_user_keys(&not_enrolled).err(),
        Some(MachineError::NotEnrolled)
    );
    let not_elevated = FakeEnv {
        elevated: false,
        ..without_mak(&mock.url)
    };
    assert_eq!(
        write_machine_user_keys(&not_elevated).err(),
        Some(MachineError::NotElevated)
    );
}

#[test]
fn the_machine_anchor_adds_pinned_keys_to_the_record_key() {
    let record = VerifiedRecord {
        enrollment_id: String::from(ENROLLMENT),
        deployment_id: String::from(test_console::DEPLOYMENT),
        key: crate::enrollment::machine::tests::pinned_console_key(),
        enrolled_at: 0,
        source: RecordSource::Machine,
    };
    let extra = PublicKey {
        kid: String::from("k1_BBBBBBBBBBBBBBBB"),
        public_key: "B".repeat(43),
    };
    let anchor = machine_anchor(&record, &[record.key.clone(), extra.clone()]);
    assert_eq!(anchor.keys, vec![record.key.clone(), extra]);
    assert_eq!(
        anchor.deployment_id.as_deref(),
        Some(test_console::DEPLOYMENT)
    );
}

#[tokio::test]
async fn attesting_an_enrolment_without_a_key_also_writes_the_missing_salt_document() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled_without_mak(&mock.url).await;
    env.documents
        .lock()
        .map(|mut documents| documents.remove(MACHINE_USER_KEYS_FILE))
        .expect("documents");
    attest_machine(&env, AttestOptions::default())
        .await
        .expect("attested");
    assert_eq!(
        env.json(MACHINE_USER_KEYS_FILE).expect("salt document")["enrollmentId"],
        ENROLLMENT
    );
    let salt = env.document(MACHINE_USER_KEYS_FILE);
    attest_machine(&env, AttestOptions::default())
        .await
        .expect("already attested");
    assert_eq!(
        env.document(MACHINE_USER_KEYS_FILE),
        salt,
        "an existing salt is kept"
    );
}

#[tokio::test]
async fn an_accepted_attestation_that_cannot_be_recorded_deletes_the_new_key() {
    let mock = test_console::start(Mode::Accept).await;
    let mut env = enrolled_without_mak(&mock.url).await;
    env.write_fails_for = Some(MACHINE_ATTESTATION_FILE);
    let error = attest_machine(&env, AttestOptions::default())
        .await
        .expect_err("not recorded");
    assert_eq!(error, MachineError::AttestationIncomplete);
    assert_eq!(error.exit_code(), 13);
    assert_eq!(mock.seen.lock().expect("seen").attest_bodies.len(), 1);
    assert!(
        env.mak.names().is_empty(),
        "the accepted MAK is not orphaned"
    );
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
}

fn attest_fault(mock: &test_console::Console, status: axum::http::StatusCode) {
    if let Ok(mut seen) = mock.seen.lock() {
        seen.attest_fault = Some(status);
    }
}

#[tokio::test]
async fn definite_console_refusals_delete_the_new_key() {
    for status in [400, 401, 403, 409, 429] {
        let mock = test_console::start(Mode::Accept).await;
        let env = enrolled_without_mak(&mock.url).await;
        attest_fault(
            &mock,
            axum::http::StatusCode::from_u16(status).expect("status"),
        );
        let error = attest_machine(&env, AttestOptions::default())
            .await
            .expect_err("refused");
        assert_ne!(error, MachineError::AttestationPending, "{status}");
        assert!(env.mak.names().is_empty(), "{status}");
        assert!(env.document(MACHINE_ATTESTATION_PENDING_FILE).is_none());
    }
}

#[tokio::test]
async fn a_server_error_keeps_the_key_pending_and_the_next_run_finishes_with_replace() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled_without_mak(&mock.url).await;
    attest_fault(&mock, axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(
        attest_machine(&env, AttestOptions::default()).await.err(),
        Some(MachineError::AttestationPending)
    );
    let kept = env.mak.names();
    assert_eq!(kept.len(), 1);
    let status = attest_machine(&env, AttestOptions::default())
        .await
        .expect("finished");
    assert_eq!(status["attestation"], "tpm");
    assert_eq!(
        env.mak.names(),
        kept,
        "the pending key is reused, not replaced"
    );
    assert!(env.document(MACHINE_ATTESTATION_PENDING_FILE).is_none());
    assert_eq!(
        env.json(MACHINE_ATTESTATION_FILE).expect("document")["keyName"],
        kept[0].as_str()
    );
    let bodies = mock.seen.lock().expect("seen").attest_bodies.clone();
    assert_eq!(bodies.last().expect("body")["replace"], true);
}

#[tokio::test]
async fn a_lost_answer_after_the_console_committed_self_heals_on_the_next_run() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled_without_mak(&mock.url).await;
    if let Ok(mut seen) = mock.seen.lock() {
        seen.attest_answer_lost = true;
    }
    assert_eq!(
        attest_machine(&env, AttestOptions::default()).await.err(),
        Some(MachineError::AttestationPending)
    );
    let status = attest_machine(&env, AttestOptions::default())
        .await
        .expect("self-healed");
    assert_eq!(status["attestation"], "tpm");
    assert_eq!(env.mak.names().len(), 1);
    assert!(env.document(MACHINE_ATTESTATION_PENDING_FILE).is_none());
}

#[tokio::test]
async fn a_pending_key_that_no_longer_opens_is_replaced_with_replace_semantics() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled_without_mak(&mock.url).await;
    if let Ok(mut seen) = mock.seen.lock() {
        seen.attest_answer_lost = true;
    }
    attest_machine(&env, AttestOptions::default())
        .await
        .expect_err("pending");
    for name in env.mak.names() {
        let name = crate::enrollment::schema::user_key::MakKeyName::try_from(name).expect("name");
        env.mak
            .delete(
                &name,
                crate::enrollment::schema::user_key::MakKeyProvider::Platform,
            )
            .expect("delete");
    }
    let status = attest_machine(&env, AttestOptions::default())
        .await
        .expect("replaced");
    assert_eq!(status["attestation"], "tpm");
    let bodies = mock.seen.lock().expect("seen").attest_bodies.clone();
    assert_eq!(bodies.last().expect("body")["replace"], true);
    assert!(env.document(MACHINE_ATTESTATION_PENDING_FILE).is_none());
}

#[tokio::test]
async fn unenrolment_deletes_a_pending_key_too() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled_without_mak(&mock.url).await;
    attest_fault(&mock, axum::http::StatusCode::BAD_GATEWAY);
    attest_machine(&env, AttestOptions::default())
        .await
        .expect_err("pending");
    crate::enrollment::machine::unenroll_machine(&env)
        .await
        .expect("unenrolled");
    assert!(env.mak.names().is_empty());
    assert!(env.document(MACHINE_ATTESTATION_PENDING_FILE).is_none());
}
