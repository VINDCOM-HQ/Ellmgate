use std::path::Path;

use serde_json::{Value, json};

use super::*;
use crate::audit::queue::{FileQueueStore, Finding, LOCK_FILE, QUEUE_FILE, QueueStore};
use crate::device_api::audit_batch::{
    AuditActor, AuditMachine, RuleSource, ToolCallAction, ToolCallAuditEvent, ToolCallCategory,
    ToolCallDetails,
};

const KEY: &str = "audit-queue-test-key";

fn sealer() -> Sealer {
    Sealer::new(KEY.to_string()).unwrap_or_else(|| unreachable!())
}

fn decision(session: &str, action: ToolCallAction) -> DeviceAuditEvent {
    DeviceAuditEvent::ToolCall(ToolCallAuditEvent {
        event_id: 2001,
        timestamp: String::from("2026-12-05T01:02:03.000Z"),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: AuditActor {
            entra_object_id: String::from("engine"),
            email: String::from("agent@ellmgate.invalid"),
            display_name: String::from("Ellmgate Engine"),
            roles: Vec::new(),
        },
        machine: AuditMachine {
            hostname: String::from("redacted"),
            os_version: String::from("testos x86_64"),
            agent_version: String::from("0.0.0-test"),
            agent_type: AuditAgentType::Desktop,
        },
        category: ToolCallCategory::ToolCall,
        action,
        details: ToolCallDetails {
            session_id: session.to_string(),
            tool_name: String::from("bash"),
            rule_source: RuleSource::Admin,
            pattern: None,
            outcome: None,
            latency_ms: None,
            class: None,
            blocks: None,
            limit: None,
            index: None,
            cost_micro_usd: None,
            tokens: None,
        },
    })
}

fn sealed_state(count: u64) -> QueueState {
    let mut state = QueueState::default();
    for index in 0..count {
        let sequence = state.claim_sequence("device-a");
        state.pending.push(Entry {
            device_id: String::from("device-a"),
            agent_type: String::from("desktop"),
            owner: String::from("owner"),
            sequence,
            event: decision(&format!("s-{index}"), ToolCallAction::Denied),
            record: None,
            routed: false,
            seal: None,
        });
    }
    sealer().seal(&mut state);
    state
}

fn only(tampers: &[Tamper]) -> (u64, u64) {
    assert_eq!(tampers.len(), 1, "{tampers:?}");
    (tampers[0].first_sequence, tampers[0].last_sequence)
}

#[test]
fn an_untouched_sealed_queue_verifies() {
    assert!(sealer().verify(&sealed_state(4)).is_empty());
    assert!(sealer().verify(&QueueState::default()).is_empty());
}

#[test]
fn an_edited_event_is_reported_with_its_sequence() {
    let mut state = sealed_state(4);
    if let Some(entry) = state.pending.get_mut(2) {
        entry.event = decision("s-2", ToolCallAction::Allowed);
    }
    assert_eq!(only(&sealer().verify(&state)), (2, 2));
}

#[test]
fn a_deleted_event_breaks_the_queue_seal() {
    let mut state = sealed_state(4);
    state.pending.remove(1);
    assert_eq!(only(&sealer().verify(&state)), (0, 3));
}

#[test]
fn reordered_events_break_the_queue_seal() {
    let mut state = sealed_state(4);
    state.pending.swap(0, 3);
    assert_eq!(only(&sealer().verify(&state)), (0, 3));
}

#[test]
fn a_truncated_queue_breaks_the_queue_seal() {
    let mut state = sealed_state(4);
    state.pending.truncate(1);
    assert_eq!(only(&sealer().verify(&state)), (0, 3));
}

#[test]
fn a_rewound_sequence_counter_breaks_the_queue_seal() {
    let mut state = sealed_state(4);
    state.devices.insert(String::from("device-a"), 1);
    assert!(!sealer().verify(&state).is_empty());
}

#[test]
fn stripped_seals_are_reported_as_tampering() {
    let mut state = sealed_state(2);
    state.seal = None;
    for entry in &mut state.pending {
        entry.seal = None;
    }
    assert_eq!(only(&sealer().verify(&state)), (0, 1));
}

#[test]
fn a_different_device_key_cannot_reseal_the_queue() {
    let mut state = sealed_state(2);
    state.pending.remove(0);
    let forger = Sealer::new(String::from("another-key")).unwrap_or_else(|| unreachable!());
    forger.seal(&mut state);
    assert!(!sealer().verify(&state).is_empty());
}

#[test]
fn the_integrity_record_names_the_reason_and_the_affected_range() {
    let fallback = AuditIdentity {
        device_id: String::from("device-host"),
        agent_type: String::from("tui"),
    };
    let tamper = Tamper {
        device_id: String::from("device-a"),
        agent_type: String::from("desktop"),
        first_sequence: 3,
        last_sequence: 9,
    };
    let machine = MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    };
    let reports = tamper_reports(
        &[tamper],
        QUEUE_TAMPERED,
        &fallback,
        &machine,
        1_796_000_000_000,
    );
    let (identity, record) = reports.first().cloned().unwrap_or_else(|| unreachable!());
    assert_eq!(identity.device_id, "device-a");
    let value = serde_json::to_value(&record).unwrap_or(Value::Null);
    assert_eq!(value["eventId"], json!(3004));
    assert_eq!(value["category"], json!("config"));
    assert_eq!(value["action"], json!("integrity_failure"));
    assert_eq!(
        value["details"],
        json!({ "reason": "audit_queue_tampered", "firstSequence": 3, "lastSequence": 9 })
    );
    assert_eq!(value["machine"]["agentType"], json!("desktop"));
}

#[test]
fn the_pseudonym_is_keyed_and_stable() {
    let first = pseudonym("device-key", "subject-hash");
    assert_eq!(first, pseudonym("device-key", "subject-hash"));
    assert_ne!(first, pseudonym("other-key", "subject-hash"));
    assert_ne!(first, pseudonym("device-key", "other-subject"));
    assert_eq!(first.map(|value| value.len()), Some(32));
}

fn scratch() -> ellmgate_safe_remove::ScratchDir {
    ellmgate_safe_remove::ScratchDir::new("audit-seal-").unwrap_or_else(|_| unreachable!())
}

fn store(dir: &Path) -> FileQueueStore {
    FileQueueStore::with_sealer(dir, Sealer::new(KEY.to_string()))
}

fn write_pending(dir: &Path, count: usize) {
    let store = store(dir);
    store.transact(&mut |state: &mut QueueState| {
        for index in 0..count {
            let sequence = state.claim_sequence("device-a");
            state.pending.push(Entry {
                device_id: String::from("device-a"),
                agent_type: String::from("desktop"),
                owner: String::from("owner"),
                sequence,
                event: decision(&format!("s-{index}"), ToolCallAction::Denied),
                record: None,
                routed: false,
                seal: None,
            });
        }
    });
}

fn edit_file(dir: &Path, change: impl FnOnce(&mut Value)) {
    let path = dir.join(QUEUE_FILE);
    let mut value: Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_default())
            .unwrap_or(Value::Null);
    change(&mut value);
    let written = std::fs::write(&path, serde_json::to_vec(&value).unwrap_or_default());
    assert!(written.is_ok());
}

fn findings(dir: &Path) -> Finding {
    store(dir)
        .read_state(dir.join(LOCK_FILE).exists())
        .map(|(_, finding)| finding)
        .unwrap_or(Finding::Unreadable)
}

fn integrity_reasons(dir: &Path) -> Vec<String> {
    let mut reasons = Vec::new();
    let persisted = store(dir).transact(&mut |state: &mut QueueState| {
        reasons = state
            .pending
            .iter()
            .filter_map(|entry| match &entry.event {
                DeviceAuditEvent::Client(record) => record
                    .details
                    .reason
                    .as_ref()
                    .map(|reason| reason.as_str().to_string()),
                DeviceAuditEvent::ToolCall(_) => None,
            })
            .collect();
    });
    assert!(persisted);
    reasons
}

#[test]
fn a_queue_file_edited_on_disk_is_reported_once_and_keeps_every_event() {
    let dir = scratch();
    write_pending(dir.path(), 3);
    assert_eq!(findings(dir.path()), Finding::Intact);
    edit_file(dir.path(), |value| {
        value["pending"][1]["event"]["action"] = json!("allowed");
    });
    assert!(matches!(findings(dir.path()), Finding::Tampered(_)));
    assert_eq!(
        integrity_reasons(dir.path()),
        vec![String::from(QUEUE_TAMPERED)]
    );
    let mut kept = 0;
    store(dir.path()).transact(&mut |state: &mut QueueState| kept = state.pending.len());
    assert_eq!(kept, 4);
    assert_eq!(findings(dir.path()), Finding::Intact);
    assert!(dir.remove().is_ok());
}

#[test]
fn an_entry_deleted_on_disk_is_reported() {
    let dir = scratch();
    write_pending(dir.path(), 3);
    edit_file(dir.path(), |value| {
        if let Some(pending) = value["pending"].as_array_mut() {
            pending.remove(1);
        }
    });
    assert!(matches!(findings(dir.path()), Finding::Tampered(_)));
    assert!(dir.remove().is_ok());
}

#[test]
fn a_failed_startup_lock_does_not_publish_a_queue_marker() {
    let dir = scratch();
    assert!(std::fs::create_dir(dir.path().join(crate::audit::queue::INIT_LOCK_FILE)).is_ok());
    let mut called = false;
    assert!(!store(dir.path()).transact(&mut |_| called = true));
    assert!(!called);
    assert!(!dir.path().join(LOCK_FILE).exists());
    assert!(!dir.path().join(QUEUE_FILE).exists());
    assert!(dir.remove().is_ok());
}

#[test]
fn a_legacy_empty_lock_still_reports_a_missing_queue_once() {
    let dir = scratch();
    assert!(std::fs::write(dir.path().join(LOCK_FILE), []).is_ok());
    assert_eq!(integrity_reasons(dir.path()), vec![QUEUE_MISSING]);
    assert_eq!(integrity_reasons(dir.path()), vec![QUEUE_MISSING]);
    assert!(dir.remove().is_ok());
}

#[test]
fn a_deleted_queue_file_is_reported_and_sequences_restart_above_a_floor() {
    let dir = scratch();
    write_pending(dir.path(), 2);
    assert!(std::fs::remove_file(dir.path().join(QUEUE_FILE)).is_ok());
    assert_eq!(findings(dir.path()), Finding::Missing);
    let mut sequences = Vec::new();
    store(dir.path()).transact(&mut |state: &mut QueueState| {
        sequences = state.pending.iter().map(|entry| entry.sequence).collect();
    });
    assert_eq!(sequences.len(), 1);
    assert!(sequences.iter().all(|sequence| *sequence > 2));
    assert!(dir.remove().is_ok());
}

#[test]
fn a_new_queue_is_not_reported() {
    let dir = scratch();
    assert_eq!(findings(dir.path()), Finding::Intact);
    write_pending(dir.path(), 1);
    assert_eq!(findings(dir.path()), Finding::Intact);
    assert!(dir.remove().is_ok());
}

fn unsealed_reports(state: &QueueState) -> usize {
    state
        .pending
        .iter()
        .filter(|entry| {
            serde_json::to_value(&entry.event)
                .ok()
                .and_then(|event| event.pointer("/details/reason").cloned())
                == Some(Value::from(QUEUE_UNSEALED))
        })
        .count()
}

#[test]
fn an_unsealed_queue_tells_the_console_once_per_process() {
    let dir = scratch();
    let unsealed = FileQueueStore::with_sealer(dir.path(), None);
    let mut seen = Vec::new();
    for _ in 0..2 {
        unsealed.transact(&mut |state: &mut QueueState| seen.push(unsealed_reports(state)));
    }
    assert_eq!(seen, vec![1, 1]);
    let sealed_dir = scratch();
    let sealed = store(sealed_dir.path());
    let mut sealed_seen = 0;
    sealed.transact(&mut |state: &mut QueueState| sealed_seen = unsealed_reports(state));
    assert_eq!(sealed_seen, 0);
}

#[test]
fn os_log_and_log_folder_reasons_are_valid_reason_codes() {
    let machine = MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    };
    let reasons = [
        OS_LOG_UNREACHABLE,
        OS_LOG_SPOOL_TAMPERED,
        OS_LOG_SPOOL_UNVERIFIABLE,
        OS_LOG_SPOOL_UNREADABLE,
        OS_LOG_CALLER_REJECTED,
        OS_LOG_ENTITLEMENT_TAMPERED,
        OS_LOG_ENTITLEMENT_UNVERIFIABLE,
        OS_LOG_ENTITLEMENT_UNREADABLE,
        ellmgate_local_storage::layout::LogFallback::MachineFolderMissing.reason(),
        ellmgate_local_storage::layout::LogFallback::OwnFolderUnavailable.reason(),
        ellmgate_local_storage::layout::LogFallback::OwnFolderForeign.reason(),
    ];
    for reason in reasons {
        let report = IntegrityReport {
            reason,
            first_sequence: None,
            last_sequence: None,
            dropped_count: None,
        };
        let record = integrity_record(&report, &machine, AuditAgentType::Tui, 1_796_000_000_000);
        let value = serde_json::to_value(&record).unwrap_or(Value::Null);
        assert_eq!(value["eventId"], json!(3004));
        assert_eq!(value["details"], json!({ "reason": reason }), "{reason}");
    }
}
