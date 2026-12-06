use std::sync::Mutex;

use ellmgate_engine_api::Timestamp;
use ellmgate_engine_api::client_audit::{
    ClientAuditEvent, ClientAuditEventBatch, ClientAuditKind, ClientAuditReason,
};
use ellmgate_engine_config::ClientApp;
use serde_json::{Value, json};

use super::*;
use crate::audit::queue::QueueState;
use crate::audit::{QueueStore, UploadState, Uploader, enqueue_in};

const NOW_MS: u64 = 1_796_000_000_000;

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    }
}

fn event(kind: ClientAuditKind, offset_ms: i64, reason: Option<&str>) -> ClientAuditEvent {
    let millis = if offset_ms >= 0 {
        NOW_MS.saturating_add(offset_ms.unsigned_abs())
    } else {
        NOW_MS.saturating_sub(offset_ms.unsigned_abs())
    };
    ClientAuditEvent {
        kind,
        occurred_at: Timestamp::from_millis(millis),
        reason: reason.and_then(|code| ClientAuditReason::parse(code).ok()),
    }
}

fn batch(events: Vec<ClientAuditEvent>) -> ClientAuditEventBatch {
    ClientAuditEventBatch { events }
}

fn json_of(event: &DeviceAuditEvent) -> Value {
    serde_json::to_value(event).unwrap_or(Value::Null)
}

#[test]
fn a_desktop_sign_in_failure_becomes_an_auth_record_with_its_catalogue_id() {
    let accepted = accept(
        &batch(vec![event(
            ClientAuditKind::LoginFailure,
            -1_000,
            Some("sign_in_rejected"),
        )]),
        Some(ClientApp::Desktop),
        &machine(),
        NOW_MS,
    )
    .unwrap_or_default();
    assert_eq!(accepted.len(), 1);
    let (agent_type, record) = &accepted[0];
    assert_eq!(*agent_type, AuditAgentType::Desktop);
    let value = json_of(record);
    assert_eq!(value["eventId"], json!(1001));
    assert_eq!(value["category"], json!("auth"));
    assert_eq!(value["action"], json!("login_failure"));
    assert_eq!(value["details"], json!({ "reason": "sign_in_rejected" }));
    assert_eq!(value["machine"]["agentType"], json!("desktop"));
    assert_eq!(value["machine"]["hostname"], json!("redacted"));
    assert_eq!(value["actor"]["email"], json!("agent@ellmgate.invalid"));
    assert_eq!(value["tenantId"], json!(NIL_TENANT_ID));
    assert_eq!(
        value["timestamp"],
        json!(crate::clock::iso8601_millis(NOW_MS - 1_000))
    );
}

#[test]
fn security_kinds_carry_the_fixed_security_details() {
    let accepted = accept(
        &batch(vec![
            event(
                ClientAuditKind::PolicyViolation,
                0,
                Some("socket_peer_refused"),
            ),
            event(
                ClientAuditKind::IntegrityFailure,
                0,
                Some("sandbox_state_hmac_mismatch"),
            ),
        ]),
        Some(ClientApp::Desktop),
        &machine(),
        NOW_MS,
    )
    .unwrap_or_default();
    let policy = json_of(&accepted[0].1);
    assert_eq!(policy["eventId"], json!(9007));
    assert_eq!(policy["category"], json!("security"));
    assert_eq!(
        policy["details"],
        json!({ "reason": "socket_peer_refused", "matchType": "client_check", "severity": "high", "actionTaken": "block" })
    );
    let integrity = json_of(&accepted[1].1);
    assert_eq!(integrity["eventId"], json!(3004));
    assert_eq!(integrity["category"], json!("config"));
    assert_eq!(
        integrity["details"],
        json!({ "reason": "sandbox_state_hmac_mismatch" })
    );
}

#[test]
fn the_client_header_decides_the_agent_type_and_only_interfaces_may_record() {
    let one = batch(vec![event(ClientAuditKind::Logout, 0, None)]);
    for (client, expected) in [
        (ClientApp::Tui, AuditAgentType::Tui),
        (ClientApp::Desktop, AuditAgentType::Desktop),
        (ClientApp::Vscode, AuditAgentType::Vscode),
    ] {
        let accepted = accept(&one, Some(client), &machine(), NOW_MS).unwrap_or_default();
        assert_eq!(accepted.first().map(|(kind, _)| *kind), Some(expected));
        assert_eq!(
            accepted
                .first()
                .map(|(_, record)| record.machine().agent_type),
            Some(expected)
        );
    }
    assert_eq!(
        accept(&one, Some(ClientApp::Bots), &machine(), NOW_MS),
        Err(Refusal::Client)
    );
    assert_eq!(
        accept(&one, Some(ClientApp::Webui), &machine(), NOW_MS),
        Err(Refusal::Client)
    );
    assert_eq!(accept(&one, None, &machine(), NOW_MS), Err(Refusal::Client));
}

#[test]
fn batches_outside_the_size_and_time_window_are_refused() {
    assert_eq!(
        accept(
            &batch(Vec::new()),
            Some(ClientApp::Desktop),
            &machine(),
            NOW_MS
        ),
        Err(Refusal::Batch)
    );
    let too_many = batch(vec![event(ClientAuditKind::Logout, 0, None); 21]);
    assert_eq!(
        accept(&too_many, Some(ClientApp::Desktop), &machine(), NOW_MS),
        Err(Refusal::Batch)
    );
    let future = batch(vec![event(ClientAuditKind::Logout, 6 * 60 * 1_000, None)]);
    assert_eq!(
        accept(&future, Some(ClientApp::Desktop), &machine(), NOW_MS),
        Err(Refusal::OccurredAt)
    );
    let stale = batch(vec![event(
        ClientAuditKind::Logout,
        -(8 * 24 * 60 * 60 * 1_000),
        None,
    )]);
    assert_eq!(
        accept(&stale, Some(ClientApp::Desktop), &machine(), NOW_MS),
        Err(Refusal::OccurredAt)
    );
}

#[test]
fn a_slightly_fast_client_clock_is_clamped_to_the_engine_time() {
    let skewed = batch(vec![event(ClientAuditKind::LoginSuccess, 60_000, None)]);
    let accepted = accept(&skewed, Some(ClientApp::Vscode), &machine(), NOW_MS).unwrap_or_default();
    let value = accepted
        .first()
        .map(|(_, record)| json_of(record))
        .unwrap_or(Value::Null);
    assert_eq!(
        value["timestamp"],
        json!(crate::clock::iso8601_millis(NOW_MS))
    );
}

#[derive(Default)]
struct MemoryStore {
    state: Mutex<QueueState>,
}

impl QueueStore for MemoryStore {
    fn transact(&self, apply: &mut dyn FnMut(&mut QueueState)) -> bool {
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        apply(&mut guard);
        true
    }
}

fn client_record() -> (AuditIdentity, DeviceAuditEvent) {
    let accepted = accept(
        &batch(vec![event(
            ClientAuditKind::LoginSuccess,
            0,
            Some("interactive"),
        )]),
        Some(ClientApp::Desktop),
        &machine(),
        NOW_MS,
    )
    .unwrap_or_default();
    let record = accepted
        .into_iter()
        .next()
        .map(|(_, record)| record)
        .unwrap_or_else(|| {
            DeviceAuditEvent::Client(to_record(
                &event(ClientAuditKind::Logout, 0, None),
                &machine(),
                AuditAgentType::Desktop,
                NOW_MS,
            ))
        });
    (
        AuditIdentity {
            device_id: String::from("device-desktop"),
            agent_type: String::from("desktop"),
        },
        record,
    )
}

#[test]
fn events_that_arrive_before_the_upload_starts_are_handed_to_the_uploader() {
    let state = Mutex::new(UploadState::Waiting(Vec::new()));
    let (identity, record) = client_record();
    enqueue_in(&state, identity, record);
    let uploader = std::sync::Arc::new(Mutex::new(Uploader::open(
        Box::new(|| AuditIdentity {
            device_id: String::from("device-tui"),
            agent_type: String::from("tui"),
        }),
        Box::new(MemoryStore::default()),
    )));
    let held = state
        .lock()
        .map(|mut guard| guard.activate(Some(uploader.clone())))
        .unwrap_or_default();
    assert_eq!(held.len(), 1);
    for (identity, event) in held {
        if let Ok(mut guard) = uploader.lock() {
            guard.enqueue_as(identity, event);
        }
    }
    let (identity, record) = client_record();
    enqueue_in(&state, identity, record);
    let batch = uploader
        .lock()
        .ok()
        .and_then(|mut guard| guard.take_batch());
    let body: Value = batch
        .map(|batch| serde_json::from_str(&batch.body).unwrap_or(Value::Null))
        .unwrap_or(Value::Null);
    assert_eq!(body["deviceId"], json!("device-desktop"));
    assert_eq!(body["agentType"], json!("desktop"));
    assert_eq!(body["events"].as_array().map(Vec::len), Some(2));
    assert_eq!(body["events"][0]["event"]["action"], json!("login_success"));
}

#[test]
fn a_deployment_without_a_console_drops_held_events_and_keeps_none() {
    let state = Mutex::new(UploadState::Waiting(Vec::new()));
    let (identity, record) = client_record();
    enqueue_in(&state, identity, record);
    let held = state
        .lock()
        .map(|mut guard| guard.activate(None))
        .unwrap_or_default();
    assert!(held.is_empty());
    let (identity, record) = client_record();
    enqueue_in(&state, identity, record);
    assert!(matches!(state.lock().as_deref(), Ok(UploadState::Disabled)));
}

#[test]
fn queued_client_records_survive_the_queue_file_round_trip() {
    let (_, record) = client_record();
    let encoded = serde_json::to_string(&record).unwrap_or_default();
    let decoded: Option<DeviceAuditEvent> = serde_json::from_str(&encoded).ok();
    assert_eq!(decoded, Some(record));
}

#[test]
fn a_client_gets_a_burst_then_one_event_a_second() {
    let start = 1_796_457_600_000;
    let mut bucket = TokenBucket::full(start);
    for _ in 0..3 {
        assert_eq!(bucket.take(20, start), Ok(()));
    }
    assert_eq!(bucket.take(1, start), Err(1));
    assert_eq!(bucket.take(20, start + 5_000), Err(15));
    assert_eq!(bucket.take(5, start + 5_000), Ok(()));
    assert_eq!(bucket.take(1, start + 5_999), Err(1));
    assert_eq!(bucket.take(1, start + 6_000), Ok(()));
    assert_eq!(bucket.take(60, start + 3_600_000), Ok(()));
    assert!(bucket.take(61, start + 7_200_000).is_err());
}

#[test]
fn each_client_type_has_its_own_bucket() {
    let now = 1_796_457_600_000;
    assert_eq!(admit(AuditAgentType::Vscode, 60, now), Ok(()));
    assert!(admit(AuditAgentType::Vscode, 1, now).is_err());
    assert_eq!(admit(AuditAgentType::Tui, 20, now), Ok(()));
}
