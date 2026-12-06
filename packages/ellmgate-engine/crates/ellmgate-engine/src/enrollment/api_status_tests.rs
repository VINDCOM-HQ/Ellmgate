use serde_json::json;

use super::*;

fn internal(value: serde_json::Value) -> EnrollmentStatus {
    serde_json::from_value(value).expect("internal status")
}

#[test]
fn an_enrolled_status_maps_every_field_to_the_api_contract() {
    let status = internal(json!({
        "state": "enrolled",
        "consoleHost": "console.example.com",
        "consoleUrl": "https://console.example.com",
        "deploymentFingerprint": "0123456789abcdef0123456789abcdef",
        "enrollmentId": "0190f3b2-7c1e-7a3d-8b2a-1f2e3d4c5b6a",
        "enrolledAt": "2026-11-18T01:30:00Z",
        "source": "mdm",
        "userKey": { "state": "active", "binding": "machine_attested", "attestedAgeSeconds": 12 }
    }));
    let mapped = api_status(status);
    assert_eq!(mapped.state, api::EnrollmentState::Enrolled);
    assert_eq!(mapped.source, Some(api::EnrollmentSource::Mdm));
    assert_eq!(
        mapped.user_key,
        Some(api::EnrollmentUserKeyStatus {
            state: api::UserKeyState::Active,
            binding: Some(api::UserKeyBinding::MachineAttested),
            attested_age_seconds: Some(12),
        })
    );
    assert_eq!(
        serde_json::to_value(&mapped).expect("encodes"),
        json!({
            "state": "enrolled",
            "consoleHost": "console.example.com",
            "consoleUrl": "https://console.example.com",
            "deploymentFingerprint": "0123456789abcdef0123456789abcdef",
            "enrollmentId": "0190f3b2-7c1e-7a3d-8b2a-1f2e3d4c5b6a",
            "enrolledAt": "2026-11-18T01:30:00.000Z",
            "source": "mdm",
            "userKey": { "state": "active", "binding": "machine_attested", "attestedAgeSeconds": 12 }
        })
    );
}

#[test]
fn the_machine_overview_stays_out_of_the_api_status() {
    let status = internal(json!({
        "state": "unenrolled",
        "machine": {
            "deviceKey": "absent",
            "attestation": { "state": "none" },
            "userKeys": "absent"
        }
    }));
    assert_eq!(
        serde_json::to_value(api_status(status)).expect("encodes"),
        json!({ "state": "unenrolled" })
    );
}

#[test]
fn every_state_and_user_key_state_keeps_its_wire_name() {
    for name in ["unenrolled", "enrolled", "mismatch", "revoked", "pending"] {
        let mapped = api_status(internal(json!({ "state": name })));
        assert_eq!(
            serde_json::to_value(mapped.state).expect("encodes"),
            json!(name)
        );
    }
    for name in ["none", "blocked", "cap_reached"] {
        let key: UserKeyStatus = serde_json::from_value(json!({ "state": name })).expect("key");
        assert_eq!(
            serde_json::to_value(api_user_key(key)).expect("encodes"),
            json!({ "state": name })
        );
    }
}

#[test]
fn the_enrolment_time_is_a_typed_utc_timestamp_with_millisecond_precision() {
    let status = internal(json!({
        "state": "enrolled",
        "enrolledAt": "2026-11-18T01:30:00.5Z"
    }));
    let mapped = api_status(status);
    assert_eq!(
        mapped.enrolled_at,
        Timestamp::parse("2026-11-18T01:30:00.500Z").ok()
    );
    assert_eq!(
        serde_json::to_value(mapped).expect("encodes"),
        json!({ "state": "enrolled", "enrolledAt": "2026-11-18T01:30:00.500Z" })
    );
}
