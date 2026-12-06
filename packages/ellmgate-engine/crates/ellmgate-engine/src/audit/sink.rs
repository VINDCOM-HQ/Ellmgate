use serde_json::Value;

use super::{AuditIdentity, MachineInfo, host_identity, map_bus_event};
use crate::audit_sink_seam::{AuditRecord, AuditSinkHooks};
use crate::device_api::audit_batch::DeviceAuditEvent;

pub(crate) fn record_into(
    hooks: &dyn AuditSinkHooks,
    identity: &AuditIdentity,
    event: &DeviceAuditEvent,
) {
    let Ok(event_id) = u16::try_from(event.event_id()) else {
        return;
    };
    let Ok(record) = serde_json::to_string(event) else {
        return;
    };
    hooks.record(&AuditRecord {
        event_id,
        agent_type: &identity.agent_type,
        record: &record,
    });
}

pub(crate) fn forward(identity: &AuditIdentity, event: &DeviceAuditEvent) {
    record_into(crate::audit_sink_seam::hooks(), identity, event);
}

pub(crate) fn bus_record(
    payload: &Value,
    machine: &MachineInfo,
    identity: impl FnOnce() -> AuditIdentity,
) -> Option<(AuditIdentity, DeviceAuditEvent)> {
    let identity = identity();
    let event = map_bus_event(payload, machine, &identity.agent_type)?;
    Some((identity, DeviceAuditEvent::ToolCall(event)))
}

pub(crate) async fn watch() {
    let machine = MachineInfo::resolve();
    let mut receiver = crate::event_hub::subscribe();
    loop {
        match receiver.recv().await {
            Ok(event) => {
                if let Some((identity, record)) =
                    bus_record(&event.payload, &machine, host_identity)
                {
                    forward(&identity, &record);
                }
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(missed)) => {
                tracing::warn!(
                    missed,
                    "the audit sink fell behind the event bus; decisions were not passed to it"
                );
                super::report_dropped(super::seal::SINK_EVENTS_DROPPED, missed);
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
        }
    }
}

#[cfg(test)]
#[path = "sink_tests.rs"]
mod tests;
