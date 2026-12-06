use serde::Serialize;

pub const DEVICE_AUDIT_REPORTING_VERSION: u32 = 2;
pub const MAX_HEARTBEAT_COUNTER: u64 = 1_000_000_000;
pub const MAX_INSTANCE_ID_LEN: usize = 128;
pub const MAX_HEARTBEAT_WINDOW_SECONDS: u64 = 30 * 86_400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct HeartbeatEvaluated {
    pub enforce: u64,
    pub report: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatDropped {
    pub queue_full: u64,
    pub window_cap: u64,
    pub delivery_failed: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceAuditHeartbeat {
    pub instance_id: String,
    pub gateway_version: String,
    pub reporting_version: u32,
    pub window_start: String,
    pub window_end: String,
    pub evaluated: HeartbeatEvaluated,
    pub refused: u64,
    pub would_refuse: u64,
    pub dropped: HeartbeatDropped,
    pub dropped_requests: u64,
}

impl DeviceAuditHeartbeat {
    #[must_use]
    pub fn instance_id_reportable(instance_id: &str) -> bool {
        (1..=MAX_INSTANCE_ID_LEN).contains(&instance_id.len())
            && instance_id
                .bytes()
                .all(|byte| (0x21..=0x7e).contains(&byte))
    }
}

#[cfg(test)]
#[path = "device_heartbeat_tests.rs"]
mod tests;
