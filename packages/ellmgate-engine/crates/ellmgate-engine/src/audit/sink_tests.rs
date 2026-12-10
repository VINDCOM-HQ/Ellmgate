use std::sync::Mutex;

use super::*;
use crate::audit_sink_seam::{AuditDestination, AuditRecord, CommunityAuditSinkHooks};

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

fn item(event_id: u16, agent_type: &str, record: &str) -> Forward {
    Forward {
        event_id,
        agent_type: agent_type.to_string(),
        record: record.to_string(),
    }
}

#[test]
fn a_routed_record_reaches_the_sink_unchanged() {
    let sink = RecordingSink::default();
    forward_into(&sink, &item(2001, "tui", "{\"v\":1}"));
    forward_into(&sink, &item(3004, "desktop", "{\"v\":1,\"x\":2}"));
    let seen = sink
        .seen
        .lock()
        .map(|seen| seen.clone())
        .unwrap_or_default();
    assert_eq!(
        seen,
        vec![
            (2001, String::from("tui"), String::from("{\"v\":1}")),
            (
                3004,
                String::from("desktop"),
                String::from("{\"v\":1,\"x\":2}")
            ),
        ]
    );
}

#[test]
fn the_community_sink_accepts_records_and_records_to_the_console_only() {
    let hooks = CommunityAuditSinkHooks;
    forward_into(&hooks, &item(2001, "tui", "{}"));
    assert_eq!(hooks.destination(), AuditDestination::Console);
    assert!(!hooks.full_detail());
    assert!(!AuditDestination::Console.writes_os_log());
    assert!(AuditDestination::Both.writes_os_log() && AuditDestination::Both.uploads_records());
    assert!(AuditDestination::OsLog.writes_os_log() && !AuditDestination::OsLog.uploads_records());
}
