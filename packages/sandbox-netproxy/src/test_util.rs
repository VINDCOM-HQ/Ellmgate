use crate::audit::AuditLog;
use std::path::PathBuf;

pub async fn audit_noop() -> AuditLog {
    #[cfg(unix)]
    let path = PathBuf::from("/dev/null");
    #[cfg(windows)]
    let path = PathBuf::from("NUL");
    AuditLog::open(&path)
        .await
        .expect("open null-device audit log")
}
