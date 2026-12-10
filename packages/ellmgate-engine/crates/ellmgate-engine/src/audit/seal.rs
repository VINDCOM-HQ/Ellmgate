use std::collections::BTreeMap;

use ellmgate_engine_api::client_audit::{ClientAuditKind, ClientAuditReason};
use ellmgate_local_storage::device_key::{MacPurpose, purpose_mac_hex};

use super::queue::{Entry, QueueState};
use super::{AuditIdentity, MachineInfo, NIL_TENANT_ID, unattributed_actor, withheld_machine};
use crate::device_api::audit_batch::{
    AuditAgentType, ClientAuditRecord, ClientRecordCategory, ClientRecordDetails, DeviceAuditEvent,
};

pub(crate) const QUEUE_TAMPERED: &str = "audit_queue_tampered";
pub(crate) const QUEUE_MISSING: &str = "audit_queue_missing";
pub(crate) const QUEUE_UNREADABLE: &str = "audit_queue_unreadable";
pub(crate) const QUEUE_UNSEALED: &str = "audit_queue_unsealed";
pub(crate) const EVENTS_DROPPED: &str = "audit_events_dropped";
pub(crate) const OS_LOG_RECORDS_DROPPED: &str = "os_log_records_dropped";
pub(crate) const OS_LOG_UNREACHABLE: &str = "os_log_unreachable";
pub(crate) const OS_LOG_SPOOL_TAMPERED: &str = "os_log_spool_tampered";
pub(crate) const OS_LOG_SPOOL_UNVERIFIABLE: &str = "os_log_spool_unverifiable";
pub(crate) const OS_LOG_SPOOL_UNREADABLE: &str = "os_log_spool_unreadable";
pub(crate) const OS_LOG_CALLER_REJECTED: &str = "os_log_caller_rejected";
pub(crate) const OS_LOG_ENTITLEMENT_TAMPERED: &str = "os_log_entitlement_tampered";
pub(crate) const OS_LOG_ENTITLEMENT_UNVERIFIABLE: &str = "os_log_entitlement_unverifiable";
pub(crate) const OS_LOG_ENTITLEMENT_UNREADABLE: &str = "os_log_entitlement_unreadable";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Tamper {
    pub device_id: String,
    pub agent_type: String,
    pub first_sequence: u64,
    pub last_sequence: u64,
}

pub(crate) struct Sealer {
    key: String,
}

fn mac(key: &str, body: &str) -> String {
    purpose_mac_hex(key, MacPurpose::AuditQueue, body).unwrap_or_default()
}

fn constant_time_eq(left: &str, right: &str) -> bool {
    left.len() == right.len()
        && left
            .bytes()
            .zip(right.bytes())
            .fold(0u8, |diff, (a, b)| diff | (a ^ b))
            == 0
}

impl Sealer {
    pub(crate) fn new(key: String) -> Option<Self> {
        (!key.is_empty()).then_some(Self { key })
    }

    pub(crate) fn entry_mac(&self, entry: &Entry) -> String {
        let event = serde_json::to_string(&entry.event).unwrap_or_default();
        let record = entry
            .record
            .as_deref()
            .map(|line| {
                format!(
                    "
record
{line}"
                )
            })
            .unwrap_or_default();
        let routed = if entry.routed {
            "
routed"
        } else {
            ""
        };
        mac(
            &self.key,
            &format!(
                "entry\n{}\n{}\n{}\n{event}{record}{routed}",
                entry.device_id, entry.agent_type, entry.sequence
            ),
        )
    }

    pub(crate) fn state_mac(&self, state: &QueueState) -> String {
        let devices: String = state
            .devices
            .iter()
            .map(|(device, next)| format!("{device}={next}\n"))
            .collect();
        let pending: String = state
            .pending
            .iter()
            .map(|entry| {
                format!(
                    "{}:{}:{}\n",
                    entry.device_id,
                    entry.sequence,
                    entry.seal.as_deref().unwrap_or_default()
                )
            })
            .collect();
        let heads: String = state
            .heads
            .iter()
            .map(|(device, hash)| format!("{device}={hash}\n"))
            .collect();
        let heads = if heads.is_empty() {
            heads
        } else {
            format!("--heads\n{heads}")
        };
        let reports = if state.reports.is_empty() {
            String::new()
        } else {
            format!(
                "--reports\n{}\n",
                serde_json::to_string(&state.reports).unwrap_or_default()
            )
        };
        mac(
            &self.key,
            &format!(
                "state\n{}\n{devices}--\n{pending}{heads}{reports}",
                state.sequence_floor
            ),
        )
    }

    pub(crate) fn seal(&self, state: &mut QueueState) {
        for index in 0..state.pending.len() {
            let sealed = state.pending.get(index).map(|entry| self.entry_mac(entry));
            if let Some(entry) = state.pending.get_mut(index) {
                entry.seal = sealed;
            }
        }
        state.seal = Some(self.state_mac(state));
    }

    pub(crate) fn verify(&self, state: &QueueState) -> Vec<Tamper> {
        let fresh = state.seal.is_none() && state.pending.is_empty() && state.devices.is_empty();
        if fresh {
            return Vec::new();
        }
        let state_intact = state
            .seal
            .as_deref()
            .is_some_and(|seal| constant_time_eq(seal, &self.state_mac(state)));
        let broken: Vec<&Entry> = state
            .pending
            .iter()
            .filter(|entry| {
                !entry
                    .seal
                    .as_deref()
                    .is_some_and(|seal| constant_time_eq(seal, &self.entry_mac(entry)))
            })
            .collect();
        if state_intact && broken.is_empty() {
            return Vec::new();
        }
        if state_intact {
            return ranges(broken.into_iter(), &BTreeMap::new());
        }
        ranges(state.pending.iter(), &state.devices)
    }
}

fn ranges<'a>(
    entries: impl Iterator<Item = &'a Entry>,
    devices: &BTreeMap<String, u64>,
) -> Vec<Tamper> {
    let mut found: BTreeMap<String, Tamper> = BTreeMap::new();
    for entry in entries {
        let slot = found
            .entry(entry.device_id.clone())
            .or_insert_with(|| Tamper {
                device_id: entry.device_id.clone(),
                agent_type: entry.agent_type.clone(),
                first_sequence: entry.sequence,
                last_sequence: entry.sequence,
            });
        slot.first_sequence = slot.first_sequence.min(entry.sequence);
        slot.last_sequence = slot.last_sequence.max(entry.sequence);
    }
    for (device, next) in devices {
        let last = next.saturating_sub(1);
        let slot = found.entry(device.clone()).or_insert_with(|| Tamper {
            device_id: device.clone(),
            agent_type: String::new(),
            first_sequence: last,
            last_sequence: last,
        });
        slot.last_sequence = slot.last_sequence.max(last);
    }
    found.into_values().collect()
}

pub(crate) struct IntegrityReport<'a> {
    pub reason: &'a str,
    pub first_sequence: Option<u64>,
    pub last_sequence: Option<u64>,
    pub dropped_count: Option<u64>,
}

pub(crate) fn integrity_record(
    report: &IntegrityReport<'_>,
    machine: &MachineInfo,
    agent_type: AuditAgentType,
    now_ms: u64,
) -> DeviceAuditEvent {
    DeviceAuditEvent::Client(ClientAuditRecord {
        event_id: u64::from(ClientAuditKind::IntegrityFailure.event_id()),
        timestamp: crate::clock::iso8601_millis(now_ms),
        tenant_id: NIL_TENANT_ID.to_string(),
        actor: unattributed_actor(),
        machine: withheld_machine(machine, agent_type),
        category: ClientRecordCategory::Config,
        action: ClientAuditKind::IntegrityFailure,
        details: ClientRecordDetails {
            reason: ClientAuditReason::parse(report.reason).ok(),
            first_sequence: report.first_sequence,
            last_sequence: report.last_sequence,
            dropped_count: report.dropped_count,
            ..ClientRecordDetails::default()
        },
    })
}

pub(crate) fn tamper_reports(
    tampers: &[Tamper],
    reason: &str,
    fallback: &AuditIdentity,
    machine: &MachineInfo,
    now_ms: u64,
) -> Vec<(AuditIdentity, DeviceAuditEvent)> {
    tampers
        .iter()
        .map(|tamper| {
            let agent_type = AuditAgentType::from_name(&tamper.agent_type)
                .or_else(|| AuditAgentType::from_name(&fallback.agent_type))
                .unwrap_or(AuditAgentType::Tui);
            let identity = AuditIdentity {
                device_id: tamper.device_id.clone(),
                agent_type: agent_type.as_str().to_string(),
            };
            let report = IntegrityReport {
                reason,
                first_sequence: Some(tamper.first_sequence),
                last_sequence: Some(tamper.last_sequence),
                dropped_count: None,
            };
            (
                identity,
                integrity_record(&report, machine, agent_type, now_ms),
            )
        })
        .collect()
}

const SUBJECT_REFRESH_MS: u64 = 60_000;
const PSEUDONYM_HEX_CHARS: usize = 32;

pub(crate) fn pseudonym(key: &str, subject_hash: &str) -> Option<String> {
    purpose_mac_hex(key, MacPurpose::AuditSubject, subject_hash)
        .map(|mac| mac.chars().take(PSEUDONYM_HEX_CHARS).collect())
}

fn resolve_pseudonymous_subject() -> Option<String> {
    let subject = crate::enrollment::user_key_store::bound_subject_hash()?;
    let key = crate::local_integrity::key(&crate::config::state_dir())?;
    pseudonym(&key, &subject)
}

pub(crate) fn pseudonymous_subject() -> Option<String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<(u64, Option<String>)>> =
        std::sync::OnceLock::new();
    let slot = CACHE.get_or_init(|| std::sync::Mutex::new((0, None)));
    let now = crate::clock::now_ms();
    let mut guard = slot.lock().ok()?;
    if guard.0 == 0 || now.saturating_sub(guard.0) >= SUBJECT_REFRESH_MS {
        *guard = (now.max(1), resolve_pseudonymous_subject());
    }
    guard.1.clone()
}

#[cfg(test)]
#[path = "seal_tests.rs"]
mod tests;
