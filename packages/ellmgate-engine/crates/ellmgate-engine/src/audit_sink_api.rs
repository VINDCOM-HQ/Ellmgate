pub use crate::audit_sink_seam::{
    AuditDestination, AuditRecord, AuditSinkHooks, CommunityAuditSinkHooks,
};
pub use crate::heartbeat::LicenceGrant;
pub use ellmgate_engine_config::{AuditDetail, AuditRecording};

#[must_use]
pub fn licence_feature(name: &str) -> Option<bool> {
    crate::heartbeat::licence_feature(name)
}

#[must_use]
pub fn licence_grant(name: &str) -> Option<LicenceGrant> {
    crate::heartbeat::licence_grant(name)
}

#[must_use]
pub fn recording_policy() -> Option<AuditRecording> {
    crate::config_get::managed_only_section(crate::audit::RECORDING_KEY)
        .and_then(|section| serde_json::from_value(section).ok())
}

#[must_use]
pub fn managed_destination(policy: Option<AuditRecording>) -> Option<AuditDestination> {
    policy
        .and_then(|policy| policy.destination)
        .map(|destination| match destination {
            ellmgate_engine_config::AuditDestination::Both => AuditDestination::Both,
            ellmgate_engine_config::AuditDestination::OsLog => AuditDestination::OsLog,
            ellmgate_engine_config::AuditDestination::Console => AuditDestination::Console,
        })
}

pub fn report_dropped_os_log_records(count: u64) {
    crate::audit::report_dropped(crate::audit::seal::OS_LOG_RECORDS_DROPPED, count);
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum OsLogIntegrity {
    Unreachable,
    SpoolTampered,
    SpoolUnverifiable,
    SpoolUnreadable,
    CallerRejected,
    EntitlementTampered,
    EntitlementUnverifiable,
    EntitlementUnreadable,
}

impl OsLogIntegrity {
    #[must_use]
    pub const fn reason(self) -> &'static str {
        use crate::audit::seal;
        match self {
            Self::Unreachable => seal::OS_LOG_UNREACHABLE,
            Self::SpoolTampered => seal::OS_LOG_SPOOL_TAMPERED,
            Self::SpoolUnverifiable => seal::OS_LOG_SPOOL_UNVERIFIABLE,
            Self::SpoolUnreadable => seal::OS_LOG_SPOOL_UNREADABLE,
            Self::CallerRejected => seal::OS_LOG_CALLER_REJECTED,
            Self::EntitlementTampered => seal::OS_LOG_ENTITLEMENT_TAMPERED,
            Self::EntitlementUnverifiable => seal::OS_LOG_ENTITLEMENT_UNVERIFIABLE,
            Self::EntitlementUnreadable => seal::OS_LOG_ENTITLEMENT_UNREADABLE,
        }
    }
}

pub fn report_os_log_integrity(problem: OsLogIntegrity) {
    crate::audit::report_integrity(problem.reason());
}

#[must_use]
pub fn os_log_spool_dir() -> std::path::PathBuf {
    crate::config::state_dir()
}

#[must_use]
pub fn seal_os_log_spool(body: &str) -> Option<String> {
    let key = crate::local_integrity::key(&crate::config::state_dir())?;
    ellmgate_local_storage::device_key::purpose_mac_hex(
        &key,
        ellmgate_local_storage::device_key::MacPurpose::OsLogSpool,
        body,
    )
}

const OS_LOG_ENTITLEMENT_DOMAIN: &str = "os-log-entitlement:v1
";

#[must_use]
pub fn seal_os_log_entitlement(body: &str) -> Option<String> {
    let key = crate::local_integrity::key(&crate::config::state_dir())?;
    ellmgate_local_storage::device_key::purpose_mac_hex(
        &key,
        ellmgate_local_storage::device_key::MacPurpose::OsLogEntitlement,
        body,
    )
}

#[must_use]
pub fn seal_os_log_entitlement_legacy(body: &str) -> Option<String> {
    seal_os_log_spool(&format!("{OS_LOG_ENTITLEMENT_DOMAIN}{body}"))
}
