use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, OnceLock};

use ellmgate_engine_api::client_audit::ClientAuditKind;
use serde_json::{Value, json};

use super::queue::{Entry, QueueState, ReportWindow};
use super::record::{GENESIS, RecordFields, RecordSigner};
use crate::audit_sink_seam::{AuditDestination, AuditRecord};
use crate::device_api::audit_batch::{AuditMachine, DeviceAuditEvent, ToolCallAction};

pub(crate) const REPORT_INTERVAL_MS: u64 = 5 * 60 * 1_000;
pub(crate) const LIVENESS_INTERVAL_MS: u64 = 15 * 60 * 1_000;
pub(crate) const MAX_REPORT_WINDOWS: usize = 256;
pub(crate) const MAX_WINDOW_RECORDS: u64 = 100_000;
const REPORT_TEXT_DOMAIN: &str = "ellmgate-audit-report:v1";

#[derive(Clone)]
pub(crate) struct Routing {
    pub destination: AuditDestination,
    pub full_detail: bool,
    pub signer: Option<Arc<RecordSigner>>,
    pub subject: Option<String>,
}

impl Routing {
    pub(crate) fn effective_destination(&self) -> AuditDestination {
        match (self.destination, self.signer.is_some()) {
            (AuditDestination::OsLog, false) => AuditDestination::Both,
            (destination, _) => destination,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Forward {
    pub event_id: u16,
    pub agent_type: String,
    pub record: String,
}

impl Forward {
    pub(crate) fn as_record(&self) -> AuditRecord<'_> {
        AuditRecord {
            event_id: self.event_id,
            agent_type: &self.agent_type,
            record: &self.record,
        }
    }
}

fn live_signer() -> Option<Arc<RecordSigner>> {
    static SIGNER: OnceLock<Option<Arc<RecordSigner>>> = OnceLock::new();
    SIGNER
        .get_or_init(|| {
            crate::local_integrity::key(&crate::config::state_dir())
                .and_then(|key| RecordSigner::from_integrity_key(&key))
                .map(Arc::new)
        })
        .clone()
}

pub(crate) fn live_routing() -> Routing {
    let hooks = crate::audit_sink_seam::hooks();
    Routing {
        destination: hooks.destination(),
        full_detail: hooks.full_detail(),
        signer: live_signer(),
        subject: super::seal::pseudonymous_subject(),
    }
}

#[cfg(test)]
pub(crate) fn unsigned_full_detail() -> Routing {
    Routing {
        destination: AuditDestination::Console,
        full_detail: true,
        signer: None,
        subject: None,
    }
}

fn reduced_machine(machine: &AuditMachine) -> AuditMachine {
    AuditMachine {
        hostname: machine.hostname.clone(),
        os_version: String::new(),
        agent_version: String::new(),
        agent_type: machine.agent_type,
    }
}

pub(crate) fn for_edition(event: DeviceAuditEvent, full_detail: bool) -> Option<DeviceAuditEvent> {
    if full_detail {
        return Some(event);
    }
    match event {
        DeviceAuditEvent::ToolCall(mut tool) => {
            if matches!(
                tool.action,
                ToolCallAction::Allowed | ToolCallAction::Executed
            ) || super::harness::needs_full_detail(tool.action)
            {
                return None;
            }
            tool.machine = reduced_machine(&tool.machine);
            tool.details.pattern = None;
            tool.details.outcome = None;
            tool.details.latency_ms = None;
            tool.details.cost_micro_usd = None;
            tool.details.tokens = None;
            Some(DeviceAuditEvent::ToolCall(tool))
        }
        DeviceAuditEvent::Client(mut record) => {
            record.machine = reduced_machine(&record.machine);
            Some(DeviceAuditEvent::Client(record))
        }
    }
}

fn is_integrity_alert(event: &DeviceAuditEvent) -> bool {
    matches!(event, DeviceAuditEvent::Client(record) if record.action == ClientAuditKind::IntegrityFailure)
}

struct Signed {
    line: Option<String>,
    hash: Option<String>,
    prev: String,
    event_json: Option<String>,
}

fn sign_entry(
    entry: &mut Entry,
    heads: &mut BTreeMap<String, String>,
    routing: &Routing,
) -> Signed {
    let event_json = serde_json::to_string(&entry.event).ok();
    let prev = heads
        .get(&entry.device_id)
        .cloned()
        .unwrap_or_else(|| GENESIS.to_string());
    let signed = routing.signer.as_deref().and_then(|signer| {
        signer.sign(&RecordFields {
            device_id: &entry.device_id,
            agent_type: &entry.agent_type,
            sequence: entry.sequence,
            prev: &prev,
            subject: routing.subject.as_deref(),
            event: event_json.as_deref()?,
        })
    });
    entry.routed = true;
    match signed {
        Some(signed) => {
            heads.insert(entry.device_id.clone(), signed.hash.clone());
            entry.record = Some(signed.line.clone());
            Signed {
                line: Some(signed.line),
                hash: Some(signed.hash),
                prev,
                event_json,
            }
        }
        None => Signed {
            line: None,
            hash: None,
            prev,
            event_json,
        },
    }
}

struct Link<'a> {
    prev: &'a str,
    head: &'a str,
    alert: u64,
}

fn add_to_report(
    reports: &mut Vec<ReportWindow>,
    entry: &Entry,
    link: &Link<'_>,
    key: &str,
    now_ms: u64,
) {
    let (prev, hash, alert) = (link.prev, link.head, link.alert);
    let open = reports
        .iter_mut()
        .rev()
        .find(|window| window.device_id == entry.device_id)
        .filter(|window| {
            window.last_sequence.checked_add(1) == Some(entry.sequence)
                && window.key == key
                && window.records < MAX_WINDOW_RECORDS
        });
    if let Some(window) = open {
        window.last_sequence = entry.sequence;
        window.records = window.records.saturating_add(1);
        window.integrity_alerts = window.integrity_alerts.saturating_add(alert);
        window.head = hash.to_string();
        return;
    }
    reports.push(ReportWindow {
        device_id: entry.device_id.clone(),
        agent_type: entry.agent_type.clone(),
        first_sequence: entry.sequence,
        last_sequence: entry.sequence,
        records: 1,
        integrity_alerts: alert,
        prev: prev.to_string(),
        head: hash.to_string(),
        key: key.to_string(),
        opened_ms: now_ms,
    });
}

fn unrouted_order(pending: &[Entry]) -> Vec<usize> {
    let mut order: Vec<usize> = pending
        .iter()
        .enumerate()
        .filter(|(_, entry)| !entry.routed)
        .map(|(index, _)| index)
        .collect();
    order.sort_by(|left, right| {
        let (a, b) = (&pending[*left], &pending[*right]);
        (&a.device_id, a.sequence).cmp(&(&b.device_id, b.sequence))
    });
    order
}

pub(crate) fn route_records(
    state: &mut QueueState,
    routing: &Routing,
    now_ms: u64,
) -> Vec<Forward> {
    let destination = routing.effective_destination();
    let key = routing
        .signer
        .as_deref()
        .map(|signer| signer.public_key().to_string());
    let QueueState {
        pending,
        heads,
        reports,
        ..
    } = state;
    let mut forwards = Vec::new();
    let mut reported = BTreeSet::new();
    for index in unrouted_order(pending) {
        let Some(entry) = pending.get_mut(index) else {
            continue;
        };
        let signed = sign_entry(entry, heads, routing);
        let signing_failed = routing.signer.is_some() && signed.hash.is_none();
        if signing_failed {
            tracing::error!(
                event = "audit_signing_failed",
                sequence = entry.sequence,
                "an audit record could not be signed; it is not written unsigned and counts as an integrity alert"
            );
        }
        let os_line = if routing.signer.is_some() {
            signed.line.clone()
        } else {
            signed.event_json.clone()
        };
        if destination.writes_os_log()
            && let Ok(event_id) = u16::try_from(entry.event.event_id())
            && let Some(record) = os_line
        {
            forwards.push(Forward {
                event_id,
                agent_type: entry.agent_type.clone(),
                record,
            });
        }
        if destination == AuditDestination::OsLog
            && let Some(key) = key.as_deref()
        {
            let link = match signed.hash.as_deref() {
                Some(hash) => Link {
                    prev: &signed.prev,
                    head: hash,
                    alert: u64::from(is_integrity_alert(&entry.event)),
                },
                None => Link {
                    prev: &signed.prev,
                    head: &signed.prev,
                    alert: 1,
                },
            };
            add_to_report(reports, entry, &link, key, now_ms);
            reported.insert(index);
        }
    }
    if !reported.is_empty() {
        let mut index = 0usize;
        pending.retain(|_| {
            let keep = !reported.contains(&index);
            index += 1;
            keep
        });
    }
    let excess = reports.len().saturating_sub(MAX_REPORT_WINDOWS);
    if excess > 0 {
        reports.drain(..excess);
        tracing::warn!(
            windows = excess,
            "audit report windows overflowed; the console will see a reporting gap for these records"
        );
    }
    forwards
}

pub(crate) fn due_report(state: &QueueState, now_ms: u64) -> Option<ReportWindow> {
    state
        .reports
        .iter()
        .enumerate()
        .find(|(index, window)| {
            let closed = state
                .reports
                .iter()
                .skip(index + 1)
                .any(|later| later.device_id == window.device_id);
            closed
                || now_ms.saturating_sub(window.opened_ms) >= REPORT_INTERVAL_MS
                || window.records >= MAX_WINDOW_RECORDS
        })
        .map(|(_, window)| window.clone())
}

pub(crate) fn remove_report(state: &mut QueueState, delivered: &ReportWindow) {
    state.reports = std::mem::take(&mut state.reports)
        .into_iter()
        .filter_map(|window| {
            let same = window.device_id == delivered.device_id
                && window.first_sequence == delivered.first_sequence;
            if !same {
                return Some(window);
            }
            if window.last_sequence <= delivered.last_sequence {
                return None;
            }
            Some(ReportWindow {
                first_sequence: delivered.last_sequence.saturating_add(1),
                records: window.records.saturating_sub(delivered.records),
                integrity_alerts: window
                    .integrity_alerts
                    .saturating_sub(delivered.integrity_alerts),
                prev: delivered.head.clone(),
                ..window
            })
        })
        .collect();
}

pub(crate) fn report_text(window: &ReportWindow) -> String {
    [
        REPORT_TEXT_DOMAIN,
        &window.device_id,
        &window.agent_type,
        &window.first_sequence.to_string(),
        &window.last_sequence.to_string(),
        &window.records.to_string(),
        &window.integrity_alerts.to_string(),
        &window.prev,
        &window.head,
        &window.key,
    ]
    .join("\n")
}

pub(crate) fn report_body(window: &ReportWindow, signer: Option<&RecordSigner>) -> Value {
    let mut body = json!({
        "deviceId": window.device_id,
        "agentType": window.agent_type,
        "firstSequence": window.first_sequence,
        "lastSequence": window.last_sequence,
        "records": window.records,
        "integrityAlerts": window.integrity_alerts,
        "prev": window.prev,
        "head": window.head,
        "key": window.key,
    });
    let signature = signer
        .filter(|signer| signer.public_key() == window.key)
        .map(|signer| signer.sign_text(&report_text(window)));
    if let (Some(signature), Some(fields)) = (signature, body.as_object_mut()) {
        fields.insert(String::from("signature"), Value::String(signature));
    }
    body
}

pub(crate) fn liveness_body(
    state: &QueueState,
    device_id: &str,
    agent_type: &str,
    key: Option<&str>,
) -> Value {
    let head = state.heads.get(device_id);
    let last = head
        .and(state.devices.get(device_id))
        .map(|next| next.saturating_sub(1));
    json!({
        "deviceId": device_id,
        "agentType": agent_type,
        "firstSequence": Value::Null,
        "lastSequence": last,
        "records": 0,
        "integrityAlerts": 0,
        "prev": Value::Null,
        "head": head,
        "key": key,
    })
}

#[cfg(test)]
#[path = "routing_tests.rs"]
mod tests;
