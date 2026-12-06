use std::sync::Mutex;

use serde_json::{Value, json};

use super::*;
use crate::audit_sink_seam::CommunityAuditSinkHooks;

#[derive(Default)]
struct RecordingSink {
    seen: Mutex<Vec<(u16, String, String)>>,
}

impl AuditSinkHooks for RecordingSink {
    fn record(&self, record: &AuditRecord<'_>) {
        if let Ok(mut seen) = self.seen.lock() {
            seen.push((
                record.event_id,
                record.agent_type.to_string(),
                record.record.to_string(),
            ));
        }
    }
}

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    }
}

fn identity(agent_type: &str) -> AuditIdentity {
    AuditIdentity {
        device_id: format!("device-{agent_type}"),
        agent_type: agent_type.to_string(),
    }
}

fn permission(kind: &str) -> Value {
    json!({
        "type": kind,
        "properties": {
            "sessionId": "ses_1",
            "toolName": "bash",
            "patterns": ["cat /srv/private/payroll-ledger.csv"],
        }
    })
}

#[test]
fn each_tool_call_decision_reaches_the_sink_with_its_catalogue_id() {
    let sink = RecordingSink::default();
    let cases = [
        ("enterprise.permission.allowed", 2000),
        ("enterprise.permission.denied", 2001),
        ("agent.permission.denied", 2001),
        ("enterprise.permission.approved", 2002),
        ("enterprise.permission.rejected", 2003),
    ];
    for (kind, _) in cases {
        if let Some((identity, record)) =
            bus_record(&permission(kind), &machine(), || identity("tui"))
        {
            record_into(&sink, &identity, &record);
        }
    }
    let seen = sink
        .seen
        .lock()
        .map(|seen| seen.clone())
        .unwrap_or_default();
    let ids: Vec<u16> = seen.iter().map(|(id, _, _)| *id).collect();
    assert_eq!(ids, cases.iter().map(|(_, id)| *id).collect::<Vec<u16>>());
    for (_, _, record) in &seen {
        assert!(
            !record.contains("payroll-ledger"),
            "the raw command must never reach the sink"
        );
        assert!(!record.contains('\n'));
    }
}

#[test]
fn the_agent_type_is_resolved_for_every_event_not_once_at_startup() {
    let sink = RecordingSink::default();
    for agent_type in ["tui", "desktop", "vscode"] {
        if let Some((identity, record)) = bus_record(
            &permission("enterprise.permission.denied"),
            &machine(),
            || identity(agent_type),
        ) {
            record_into(&sink, &identity, &record);
        }
    }
    let seen = sink
        .seen
        .lock()
        .map(|seen| seen.clone())
        .unwrap_or_default();
    let labels: Vec<&str> = seen.iter().map(|(_, label, _)| label.as_str()).collect();
    assert_eq!(labels, vec!["tui", "desktop", "vscode"]);
    for (_, label, record) in &seen {
        let value: Value = serde_json::from_str(record).unwrap_or(Value::Null);
        assert_eq!(value["machine"]["agentType"], json!(label));
    }
}

#[test]
fn unrelated_bus_events_never_reach_the_sink() {
    assert!(
        bus_record(
            &json!({ "type": "session.updated", "properties": {} }),
            &machine(),
            || identity("tui")
        )
        .is_none()
    );
}

#[test]
fn the_community_sink_accepts_records_and_does_nothing() {
    let record = AuditRecord {
        event_id: 1000,
        agent_type: "desktop",
        record: "{}",
    };
    CommunityAuditSinkHooks.record(&record);
    crate::audit_sink_seam::hooks().record(&record);
}
