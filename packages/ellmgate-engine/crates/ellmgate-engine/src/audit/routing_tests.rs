use std::sync::Arc;

use serde_json::json;

use super::*;
use crate::audit::record::tests::verify_line;
use crate::audit::{MachineInfo, map_bus_event_keyed, seal};
use crate::device_api::audit_batch::{AuditAgentType, ToolCallOutcome};

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("1.2.3"),
    }
}

fn tool(kind: &str) -> DeviceAuditEvent {
    let payload = json!({
        "type": kind,
        "properties": {
            "sessionId": "ses_1",
            "toolName": "bash",
            "patterns": ["ls"],
            "outcome": "error",
            "latencyMs": 12,
        }
    });
    let key = crate::audit::fingerprint::FingerprintKey::from_wire(
        &ellmgate_engine_config::AuditFingerprintKey {
            scheme: ellmgate_engine_config::AUDIT_FINGERPRINT_SCHEME,
            version: 3,
            key: String::from("AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"),
        },
    )
    .expect("a valid key");
    DeviceAuditEvent::ToolCall(
        map_bus_event_keyed(&payload, &machine(), "tui", Some(&key)).expect("mapped"),
    )
}

fn alert() -> DeviceAuditEvent {
    seal::integrity_record(
        &seal::IntegrityReport {
            reason: seal::EVENTS_DROPPED,
            first_sequence: None,
            last_sequence: None,
            dropped_count: Some(2),
        },
        &machine(),
        AuditAgentType::Tui,
        1_000,
    )
}

fn device(tag: char) -> String {
    tag.to_string().repeat(64)
}

fn entry(device_id: &str, sequence: u64, event: DeviceAuditEvent) -> Entry {
    Entry {
        device_id: device_id.to_string(),
        agent_type: String::from("tui"),
        owner: String::from("owner"),
        sequence,
        event,
        record: None,
        routed: false,
        seal: None,
    }
}

fn routing(destination: AuditDestination, signed: bool) -> Routing {
    Routing {
        destination,
        full_detail: true,
        signer: signed.then(|| Arc::new(RecordSigner::from_seed(&[5u8; 32]))),
        subject: Some(String::from("0123456789abcdef0123456789abcdef")),
    }
}

fn state_with(entries: Vec<Entry>) -> QueueState {
    QueueState {
        pending: entries,
        ..QueueState::default()
    }
}

#[test]
fn community_detail_drops_allowed_and_executed_tool_calls() {
    assert!(for_edition(tool("enterprise.permission.allowed"), false).is_none());
    assert!(for_edition(tool("enterprise.tool_call.executed"), false).is_none());
    assert!(for_edition(tool("enterprise.permission.allowed"), true).is_some());
}

#[test]
fn community_detail_keeps_the_decision_without_enterprise_fields() {
    let Some(DeviceAuditEvent::ToolCall(denied)) =
        for_edition(tool("enterprise.permission.denied"), false)
    else {
        panic!("a denial is kept");
    };
    assert_eq!(denied.details.tool_name, "bash");
    assert_eq!(denied.details.pattern, None);
    assert_eq!(denied.details.latency_ms, None);
    assert_eq!(denied.machine.os_version, "");
    assert_eq!(denied.machine.agent_version, "");
    let Some(DeviceAuditEvent::ToolCall(full)) =
        for_edition(tool("enterprise.tool_call.executed"), true)
    else {
        panic!("full detail keeps a run");
    };
    assert_eq!(full.details.outcome, Some(ToolCallOutcome::Error));
    assert!(full.details.pattern.is_some());
    assert_eq!(full.machine.agent_version, "1.2.3");
    let Some(DeviceAuditEvent::Client(record)) = for_edition(alert(), false) else {
        panic!("an integrity alert is kept");
    };
    assert_eq!(record.machine.os_version, "");
}

#[test]
fn console_only_signs_and_chains_records_without_writing_the_os_log() {
    let first = device('a');
    let mut state = state_with(vec![
        entry(&first, 8, tool("enterprise.permission.denied")),
        entry(&first, 7, alert()),
    ]);
    let forwards = route_records(&mut state, &routing(AuditDestination::Console, true), 10);
    assert!(forwards.is_empty());
    assert_eq!(state.pending.len(), 2);
    assert!(state.pending.iter().all(|entry| entry.routed));
    let seventh = state
        .pending
        .iter()
        .find(|entry| entry.sequence == 7)
        .expect("seventh");
    let eighth = state
        .pending
        .iter()
        .find(|entry| entry.sequence == 8)
        .expect("eighth");
    let (first_hash, first_prev) =
        verify_line(seventh.record.as_deref().expect("signed")).expect("verifies");
    let (second_hash, second_prev) =
        verify_line(eighth.record.as_deref().expect("signed")).expect("verifies");
    assert_eq!(first_prev, GENESIS);
    assert_eq!(second_prev, first_hash);
    assert_eq!(state.heads.get(&first), Some(&second_hash));
    let again = route_records(&mut state, &routing(AuditDestination::Both, true), 20);
    assert!(again.is_empty());
}

#[test]
fn both_writes_the_exact_uploaded_line_to_the_os_log() {
    let id = device('b');
    let mut state = state_with(vec![entry(&id, 1, tool("enterprise.permission.denied"))]);
    let forwards = route_records(&mut state, &routing(AuditDestination::Both, true), 10);
    assert_eq!(forwards.len(), 1);
    assert_eq!(forwards[0].event_id, 2001);
    assert_eq!(Some(forwards[0].record.clone()), state.pending[0].record);
}

#[test]
fn os_log_only_moves_records_into_contiguous_report_windows() {
    let id = device('c');
    let other = device('d');
    let mut state = state_with(vec![
        entry(&id, 3, tool("enterprise.permission.denied")),
        entry(&id, 4, alert()),
        entry(&other, 1, tool("enterprise.permission.denied")),
        entry(&id, 6, tool("enterprise.permission.denied")),
    ]);
    let forwards = route_records(&mut state, &routing(AuditDestination::OsLog, true), 1_000);
    assert_eq!(forwards.len(), 4);
    assert!(state.pending.is_empty());
    let windows: Vec<(String, u64, u64, u64, u64)> = state
        .reports
        .iter()
        .map(|w| {
            (
                w.device_id.clone(),
                w.first_sequence,
                w.last_sequence,
                w.records,
                w.integrity_alerts,
            )
        })
        .collect();
    assert_eq!(
        windows,
        vec![
            (id.clone(), 3, 4, 2, 1),
            (id.clone(), 6, 6, 1, 0),
            (other.clone(), 1, 1, 1, 0),
        ]
    );
    let first = &state.reports[0];
    assert_eq!(first.prev, GENESIS);
    assert_eq!(state.reports[1].prev, first.head);
    let due = due_report(&state, 1_001).expect("a closed window is due");
    assert_eq!(due.first_sequence, 3);
    let signer = RecordSigner::from_seed(&[5u8; 32]);
    let body = report_body(&due, Some(&signer));
    assert_eq!(body["records"], 2);
    assert_eq!(body["integrityAlerts"], 1);
    assert_eq!(body["key"], json!(signer.public_key()));
    let signature = body["signature"].as_str().expect("a signed report");
    assert!(signature_holds(
        &report_text(&due),
        signature,
        signer.public_key()
    ));
    assert!(report_body(&due, None).get("signature").is_none());
    let other = RecordSigner::from_seed(&[6u8; 32]);
    assert!(report_body(&due, Some(&other)).get("signature").is_none());
}

fn signature_holds(text: &str, signature: &str, key: &str) -> bool {
    use base64::Engine;
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    let Some(key) = URL_SAFE_NO_PAD
        .decode(key)
        .ok()
        .and_then(|bytes| <[u8; 32]>::try_from(bytes).ok())
    else {
        return false;
    };
    let Some(signature) = URL_SAFE_NO_PAD
        .decode(signature)
        .ok()
        .and_then(|bytes| <[u8; 64]>::try_from(bytes).ok())
    else {
        return false;
    };
    VerifyingKey::from_bytes(&key).is_ok_and(|key| {
        key.verify(text.as_bytes(), &Signature::from_bytes(&signature))
            .is_ok()
    })
}

#[test]
fn the_report_signature_reproduces_the_shared_vector() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../platform-core/src/security/device-audit-record.vectors.json");
    let vectors: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("vectors present"))
            .expect("vectors parse");
    let signer = RecordSigner::from_seed(&[7u8; 32]);
    let reports = vectors["reports"].as_array().expect("report vectors");
    assert!(!reports.is_empty());
    for vector in reports {
        let text_of = |key: &str| vector[key].as_str().expect("text field").to_string();
        let number_of = |key: &str| vector[key].as_u64().expect("number field");
        let window = ReportWindow {
            device_id: text_of("deviceId"),
            agent_type: text_of("agentType"),
            first_sequence: number_of("firstSequence"),
            last_sequence: number_of("lastSequence"),
            records: number_of("records"),
            integrity_alerts: number_of("integrityAlerts"),
            prev: text_of("prev"),
            head: text_of("head"),
            key: text_of("text")
                .rsplit('\n')
                .next()
                .unwrap_or_default()
                .to_string(),
            opened_ms: 0,
        };
        assert_eq!(report_text(&window), text_of("text"));
        let body = report_body(&window, Some(&signer));
        assert_eq!(body["signature"], json!(text_of("signature")));
    }
}

#[test]
fn an_open_window_is_due_only_after_the_report_interval() {
    let id = device('e');
    let mut state = state_with(vec![entry(&id, 1, tool("enterprise.permission.denied"))]);
    route_records(&mut state, &routing(AuditDestination::OsLog, true), 1_000);
    assert!(due_report(&state, 1_000 + REPORT_INTERVAL_MS - 1).is_none());
    assert!(due_report(&state, 1_000 + REPORT_INTERVAL_MS).is_some());
}

#[test]
fn a_delivered_window_that_grew_meanwhile_keeps_only_its_new_records() {
    let id = device('f');
    let mut state = state_with(vec![entry(&id, 1, tool("enterprise.permission.denied"))]);
    route_records(&mut state, &routing(AuditDestination::OsLog, true), 1);
    let delivered = state.reports[0].clone();
    state
        .pending
        .push(entry(&id, 2, tool("enterprise.permission.denied")));
    route_records(&mut state, &routing(AuditDestination::OsLog, true), 2);
    assert_eq!(state.reports[0].records, 2);
    remove_report(&mut state, &delivered);
    assert_eq!(state.reports.len(), 1);
    assert_eq!(state.reports[0].first_sequence, 2);
    assert_eq!(state.reports[0].records, 1);
    assert_eq!(state.reports[0].prev, delivered.head);
    let rest = state.reports[0].clone();
    remove_report(&mut state, &rest);
    assert!(state.reports.is_empty());
}

#[test]
fn without_a_device_key_os_log_only_falls_back_to_uploading_records() {
    let id = device('a');
    let mut state = state_with(vec![entry(&id, 1, tool("enterprise.permission.denied"))]);
    let forwards = route_records(&mut state, &routing(AuditDestination::OsLog, false), 1);
    assert_eq!(state.pending.len(), 1);
    assert!(state.pending[0].record.is_none());
    assert!(state.reports.is_empty());
    assert_eq!(forwards.len(), 1);
    assert!(forwards[0].record.starts_with("{\"eventId\":2001"));
}

#[test]
fn a_liveness_report_names_the_chain_head_without_records() {
    let id = device('b');
    let mut state = state_with(vec![entry(&id, 9, tool("enterprise.permission.denied"))]);
    state.devices.insert(id.clone(), 10);
    route_records(&mut state, &routing(AuditDestination::Console, true), 1);
    let body = liveness_body(&state, &id, "tui", Some("k"));
    assert_eq!(body["records"], 0);
    assert_eq!(body["lastSequence"], 9);
    assert_eq!(body["head"], json!(state.heads.get(&id)));
    assert!(body["firstSequence"].is_null());
    let unknown = liveness_body(&state, &device('z'), "tui", None);
    assert!(unknown["lastSequence"].is_null() && unknown["head"].is_null());
}

#[test]
fn a_community_engine_records_decisions_only_to_the_console() {
    let live = live_routing();
    assert_eq!(live.destination, AuditDestination::Console);
    assert!(!live.full_detail);
    assert_eq!(live.effective_destination(), AuditDestination::Console);
}

fn failing_routing(destination: AuditDestination) -> Routing {
    Routing {
        subject: Some(String::from("NOT-A-PSEUDONYM")),
        ..routing(destination, true)
    }
}

#[test]
fn a_record_that_cannot_be_signed_under_os_log_is_an_integrity_alert_and_never_forwarded() {
    let id = device('a');
    let mut state = state_with(vec![
        entry(&id, 1, tool("enterprise.permission.denied")),
        entry(&id, 2, tool("enterprise.permission.denied")),
    ]);
    let forwards = route_records(&mut state, &failing_routing(AuditDestination::OsLog), 1_000);
    assert!(forwards.is_empty(), "{forwards:?}");
    assert!(state.pending.is_empty());
    assert_eq!(state.reports.len(), 1);
    let window = &state.reports[0];
    assert_eq!((window.first_sequence, window.last_sequence), (1, 2));
    assert_eq!(window.records, 2);
    assert_eq!(window.integrity_alerts, 2);
    assert_eq!(window.prev, GENESIS);
    assert_eq!(window.head, GENESIS);
    assert!(!state.heads.contains_key(&id));
}

#[test]
fn a_record_that_cannot_be_signed_is_not_written_unsigned_to_the_os_log() {
    let id = device('b');
    let mut state = state_with(vec![entry(&id, 1, tool("enterprise.permission.denied"))]);
    let forwards = route_records(&mut state, &failing_routing(AuditDestination::Both), 1_000);
    assert!(forwards.is_empty(), "{forwards:?}");
    assert_eq!(state.pending.len(), 1);
    assert!(state.pending[0].record.is_none());
}
