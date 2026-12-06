use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;

use super::DataBody;
use super::audit_batch::{AuditBatch, AuditBatchAccepted, MAX_BATCH_SIZE};
use super::bootstrap::BootstrapRequest;
use super::config_event::ConfigChangedEvent;
use super::heartbeat::{HeartbeatRequest, HeartbeatResponse};

const HEARTBEAT_REQUEST: &str =
    include_str!("../../../../../platform-core/test/fixtures/device-api/heartbeat-request.json");
const BOOTSTRAP_REQUEST: &str =
    include_str!("../../../../../platform-core/test/fixtures/device-api/bootstrap-request.json");
const HEARTBEAT_RESPONSE: &str =
    include_str!("../../../../../platform-core/test/fixtures/device-api/heartbeat-response.json");
const AUDIT_BATCH: &str =
    include_str!("../../../../../platform-core/test/fixtures/device-api/audit-batch.json");
const AUDIT_ACCEPTED: &str =
    include_str!("../../../../../platform-core/test/fixtures/device-api/audit-batch-accepted.json");
const CONFIG_CHANGED: &str =
    include_str!("../../../../../platform-core/test/fixtures/device-api/config-changed-event.json");

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Case {
    name: String,
    value: Value,
}

#[derive(serde::Deserialize)]
struct FixtureFile {
    valid: Vec<Case>,
    invalid: Vec<Case>,
}

fn cases(raw: &str) -> FixtureFile {
    let fixtures: FixtureFile = serde_json::from_str(raw).expect("fixture file parses");
    assert!(!fixtures.valid.is_empty() && !fixtures.invalid.is_empty());
    fixtures
}

fn assert_golden<T: DeserializeOwned + Serialize>(raw: &str, accept: impl Fn(&T) -> bool) {
    let fixtures = cases(raw);
    for case in fixtures.valid {
        let parsed: T = serde_json::from_value(case.value.clone())
            .unwrap_or_else(|error| panic!("{} should parse: {error}", case.name));
        assert!(accept(&parsed), "{} should be accepted", case.name);
        let round_trip = serde_json::to_value(&parsed).expect("serialises");
        assert_eq!(round_trip, case.value, "{}", case.name);
    }
    for case in fixtures.invalid {
        let refused = serde_json::from_value::<T>(case.value)
            .map(|parsed| !accept(&parsed))
            .unwrap_or(true);
        assert!(refused, "{} should be rejected", case.name);
    }
}

#[test]
fn bootstrap_request_matches_the_platform_core_fixture() {
    assert_golden::<BootstrapRequest>(BOOTSTRAP_REQUEST, |_| true);
    assert_eq!(
        serde_json::to_value(BootstrapRequest::new(false)).expect("serialises"),
        serde_json::json!({})
    );
    assert_eq!(
        serde_json::to_value(BootstrapRequest::new(true)).expect("serialises"),
        serde_json::json!({ "freshSignIn": true })
    );
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value.char_indices().all(|(index, character)| match index {
            8 | 13 | 18 | 23 => character == '-',
            _ => character.is_ascii_hexdigit(),
        })
}

#[test]
fn heartbeat_request_matches_the_platform_core_fixture() {
    assert_golden::<HeartbeatRequest>(HEARTBEAT_REQUEST, |request| {
        request.device.as_ref().is_none_or(|device| {
            is_uuid(&device.id)
                && device.secret.len() == 43
                && device
                    .secret
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        })
    });
}

#[test]
fn heartbeat_response_matches_the_platform_core_fixture() {
    assert_golden::<DataBody<HeartbeatResponse>>(HEARTBEAT_RESPONSE, |_| true);
}

#[test]
fn audit_batch_matches_the_platform_core_fixture() {
    assert_golden::<AuditBatch>(AUDIT_BATCH, AuditBatch::is_valid);
    let fixture: Value = serde_json::from_str(AUDIT_BATCH).expect("fixture parses");
    assert_eq!(fixture["maxBatchSize"], MAX_BATCH_SIZE);
}

#[test]
fn audit_batch_accepted_matches_the_platform_core_fixture() {
    assert_golden::<DataBody<AuditBatchAccepted>>(AUDIT_ACCEPTED, |_| true);
}

#[test]
fn config_changed_event_matches_the_platform_core_fixture() {
    let fixtures = cases(CONFIG_CHANGED);
    for case in fixtures.valid {
        let event = ConfigChangedEvent::decode(&case.value.to_string())
            .unwrap_or_else(|| panic!("{} should parse", case.name));
        assert_eq!(
            serde_json::to_value(&event).expect("serialises"),
            case.value
        );
    }
    for case in fixtures.invalid {
        assert!(
            ConfigChangedEvent::decode(&case.value.to_string()).is_none(),
            "{} should be rejected",
            case.name
        );
    }
}
