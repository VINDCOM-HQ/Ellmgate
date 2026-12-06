pub use crate::audit_sink_seam::{AuditRecord, AuditSinkHooks, CommunityAuditSinkHooks};

#[must_use]
pub fn licence_feature(name: &str) -> Option<bool> {
    crate::heartbeat::licence_feature(name)
}

#[must_use]
pub fn pseudonymous_subject() -> Option<String> {
    crate::audit::seal::pseudonymous_subject()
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
