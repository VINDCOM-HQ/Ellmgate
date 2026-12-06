use serde_json::{Value, json};

use super::*;
use crate::enrollment::machine::machine_status;
use crate::enrollment::machine::tests::{FakeEnv, token_path, without_mak};
use crate::enrollment::machine_docs::{
    MACHINE_ATTESTATION_FILE, MACHINE_ATTESTATION_PENDING_FILE, MACHINE_USER_KEYS_FILE,
};
use crate::enrollment::machine_enroll::{EnrollOptions, enroll_machine};
use crate::enrollment::mak_keys::{MakFailure, MakProvider};
use crate::enrollment::report::render_text;
use crate::enrollment::schema::status::EnrollmentStatus;
use crate::enrollment::schema::user_key::{MakKeyName, MakKeyProvider};
use crate::enrollment::test_console::{self, ENROLLMENT, Mode};

const OTHER_ENROLLMENT: &str = "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a";

fn machine(status: &Value) -> Value {
    status["machine"].clone()
}

fn strict(status: &Value) -> EnrollmentStatus {
    serde_json::from_value(status.clone()).expect("the machine status matches the shared schema")
}

async fn enrolled(env: FakeEnv) -> FakeEnv {
    enroll_machine(&env, token_path(), EnrollOptions::default())
        .await
        .expect("enrolled");
    env
}

#[test]
fn an_unenrolled_machine_reports_an_empty_machine_block() {
    let env = FakeEnv {
        policy: None,
        ..FakeEnv::new("https://console.example.com")
    };
    let status = machine_status(&env);
    assert_eq!(
        status,
        json!({
            "state": "unenrolled",
            "machine": {
                "deviceKey": "absent",
                "attestation": { "state": "none" },
                "userKeys": "absent"
            }
        })
    );
    strict(&status);
    let other_platform = FakeEnv {
        policy: None,
        ..without_mak("https://console.example.com")
    };
    assert_eq!(
        machine(&machine_status(&other_platform))["attestation"],
        json!({ "state": "unsupported" })
    );
}

#[tokio::test]
async fn a_tpm_attested_machine_is_registered_without_signing_anything() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(FakeEnv::new(&mock.url)).await;
    let signed_before = env.mak.signatures();
    let status = machine_status(&env);
    assert_eq!(status["state"], "enrolled");
    assert_eq!(status["enrollmentId"], ENROLLMENT);
    assert_eq!(
        machine(&status),
        json!({
            "deviceKey": "present",
            "attestation": { "state": "registered", "protection": "tpm" },
            "userKeys": "present"
        })
    );
    assert_eq!(env.mak.signatures(), signed_before, "status never signs");
    let mut refusing = enrolled(FakeEnv::new(&mock.url)).await;
    refusing.mak.sign_failure = Some(MakFailure::Unavailable);
    assert_eq!(
        machine(&machine_status(&refusing))["attestation"]["state"],
        "registered",
        "the key is only opened to compare its thumbprint"
    );
    strict(&status);
}

#[tokio::test]
async fn a_software_key_is_registered_with_software_protection() {
    let mock = test_console::start(Mode::Accept).await;
    let mut software = FakeEnv::new(&mock.url);
    software.mak.tpm = false;
    let env = enrolled(software).await;
    assert_eq!(
        machine(&machine_status(&env))["attestation"],
        json!({ "state": "registered", "protection": "software" })
    );
}

#[tokio::test]
async fn a_windows_enrolment_without_a_mak_is_attestable() {
    let mock = test_console::start(Mode::Accept).await;
    let staging = enrolled(without_mak(&mock.url)).await;
    let env = FakeEnv::new(&mock.url);
    for file in [
        crate::enrollment::acl::MACHINE_RECORD_FILE,
        MACHINE_USER_KEYS_FILE,
    ] {
        env.put(file, staging.document(file).expect("document"));
    }
    if let (Ok(mut target), Ok(source)) = (env.device.lock(), staging.device.lock()) {
        *target = source.clone();
    }
    assert!(env.document(MACHINE_ATTESTATION_FILE).is_none());
    let status = machine_status(&env);
    assert_eq!(
        machine(&status),
        json!({
            "deviceKey": "present",
            "attestation": { "state": "none" },
            "userKeys": "present"
        })
    );
    strict(&status);
}

#[tokio::test]
async fn a_key_that_no_longer_opens_or_was_swapped_is_not_registered() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(FakeEnv::new(&mock.url)).await;
    let document = env.json(MACHINE_ATTESTATION_FILE).expect("document");
    let name = MakKeyName::try_from(document["keyName"].as_str().expect("name").to_string())
        .expect("name");
    env.mak.insert(&name, MakKeyProvider::Platform, 0x7f);
    assert_eq!(
        machine(&machine_status(&env))["attestation"],
        json!({ "state": "none" }),
        "a key of the same name with another public key is not the registered key"
    );
    assert_eq!(env.mak.delete(&name, MakKeyProvider::Platform), Ok(true));
    assert_eq!(
        machine(&machine_status(&env))["attestation"],
        json!({ "state": "none" })
    );
}

#[tokio::test]
async fn a_pending_registration_is_reported_even_beside_a_registered_key() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(FakeEnv::new(&mock.url)).await;
    let mut pending = env.json(MACHINE_ATTESTATION_FILE).expect("document");
    pending["provider"] = json!("software");
    env.put(
        MACHINE_ATTESTATION_PENDING_FILE,
        serde_json::to_vec(&pending).expect("bytes"),
    );
    assert_eq!(
        machine(&machine_status(&env))["attestation"],
        json!({ "state": "pending", "protection": "software" })
    );
    env.put(MACHINE_ATTESTATION_FILE, b"{}".to_vec());
    assert_eq!(
        machine(&machine_status(&env))["attestation"]["state"],
        "pending"
    );
}

#[tokio::test]
async fn documents_of_another_enrolment_are_ignored() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(FakeEnv::new(&mock.url)).await;
    for file in [MACHINE_ATTESTATION_FILE, MACHINE_USER_KEYS_FILE] {
        let mut document = env.json(file).expect("document");
        document["enrollmentId"] = json!(OTHER_ENROLLMENT);
        env.put(file, serde_json::to_vec(&document).expect("bytes"));
    }
    assert_eq!(
        machine(&machine_status(&env)),
        json!({
            "deviceKey": "present",
            "attestation": { "state": "none" },
            "userKeys": "absent"
        })
    );
}

#[tokio::test]
async fn a_missing_device_key_means_the_machine_must_be_enrolled_again() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(FakeEnv::new(&mock.url)).await;
    if let Ok(mut device) = env.device.lock() {
        *device = None;
    }
    assert_eq!(machine(&machine_status(&env))["deviceKey"], "absent");
    let foreign = enrolled(FakeEnv::new(&mock.url)).await;
    if let Ok(mut device) = foreign.device.lock()
        && let Some((enrollment_id, _)) = device.as_mut()
    {
        *enrollment_id = OTHER_ENROLLMENT.to_string();
    }
    assert_eq!(
        machine(&machine_status(&foreign))["deviceKey"],
        "absent",
        "a device key of another enrolment does not count"
    );
}

#[tokio::test]
async fn the_device_key_is_unavailable_without_elevation_or_a_readable_store() {
    let mock = test_console::start(Mode::Accept).await;
    let mut user = enrolled(FakeEnv::new(&mock.url)).await;
    user.elevated = false;
    let status = machine_status(&user);
    assert_eq!(
        machine(&status),
        json!({
            "deviceKey": "unavailable",
            "attestation": { "state": "registered", "protection": "tpm" },
            "userKeys": "present"
        })
    );
    strict(&status);
    let mut broken = enrolled(FakeEnv::new(&mock.url)).await;
    broken.device_store_fails = true;
    assert_eq!(
        machine(&machine_status(&broken))["deviceKey"],
        "unavailable"
    );
}

#[tokio::test]
async fn macos_and_linux_report_attestation_as_unsupported() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(without_mak(&mock.url)).await;
    let status = machine_status(&env);
    assert_eq!(
        machine(&status),
        json!({
            "deviceKey": "present",
            "attestation": { "state": "unsupported" },
            "userKeys": "present"
        })
    );
    strict(&status);
}

#[tokio::test]
async fn the_text_status_lists_the_machine_block() {
    let mock = test_console::start(Mode::Accept).await;
    let env = enrolled(FakeEnv::new(&mock.url)).await;
    let text = render_text(&machine_status(&env));
    assert!(text.contains("Machine device key: present"), "{text}");
    assert!(
        text.contains("Machine attestation: registered (tpm)"),
        "{text}"
    );
    assert!(text.contains("Machine user keys: present"), "{text}");
    let unsupported = render_text(&machine_status(&without_mak(&mock.url)));
    assert!(
        unsupported.contains("Machine attestation: unsupported"),
        "{unsupported}"
    );
}

#[test]
fn the_overview_without_a_record_reads_no_documents() {
    let env = FakeEnv::new("https://console.example.com");
    env.put(MACHINE_USER_KEYS_FILE, b"not json".to_vec());
    let overview = machine_overview(&env, None, None);
    assert_eq!(
        serde_json::to_value(overview).expect("json"),
        json!({
            "deviceKey": "absent",
            "attestation": { "state": "none" },
            "userKeys": "absent"
        })
    );
}
