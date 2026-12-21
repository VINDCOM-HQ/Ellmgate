use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub(crate) const ISOLATED_MACHINE: bool =
    cfg!(any(test, all(debug_assertions, ellmgate_test_machine)));
pub(crate) const MAX_MACHINE_DOCUMENT_BYTES: u64 = 64 * 1024;
pub(crate) const MACHINE_RECORD_FILE: &str = "enrollment-record.json";
#[cfg(not(target_os = "windows"))]
pub(crate) const MACHINE_POLICY_FILE: &str = "enrollment.json";
#[cfg(target_os = "windows")]
pub(crate) const MACHINE_POLICY_KEY: &str = r"SOFTWARE\Policies\Ellmgate";
#[cfg(target_os = "macos")]
pub(crate) const MACHINE_POLICY_DOMAIN: &str = "com.ellmgate.enrollment";

#[cfg(target_os = "windows")]
fn machine_dir() -> Result<PathBuf, Rejected> {
    ellmgate_local_storage::machine_trust::program_data_dir()
        .map(|dir| dir.join("ellmgate").join("Machine"))
        .map_err(|error| Rejected(format!("{error:#}")))
}

#[cfg(target_os = "macos")]
fn machine_dir() -> Result<PathBuf, Rejected> {
    Ok(PathBuf::from("/Library/Application Support/ellmgate"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn machine_dir() -> Result<PathBuf, Rejected> {
    Ok(PathBuf::from("/etc/ellmgate"))
}

#[cfg(not(any(unix, target_os = "windows")))]
fn machine_dir() -> Result<PathBuf, Rejected> {
    Err(Rejected(String::from(
        "machine-scope documents are unavailable on this operating system",
    )))
}

pub(crate) fn machine_path(name: &str) -> Result<PathBuf, Rejected> {
    machine_dir().map(|dir| dir.join(name))
}

pub(crate) fn read_machine_document(name: &str) -> Result<Option<Vec<u8>>, Rejected> {
    if ISOLATED_MACHINE {
        return Ok(None);
    }
    read_protected(&machine_path(name)?)
}

#[derive(Debug)]
pub(crate) struct Rejected(String);

#[cfg(test)]
impl Rejected {
    pub(crate) fn from_reason(reason: &str) -> Self {
        Self(reason.to_string())
    }
}

impl std::fmt::Display for Rejected {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Rejected {}

pub(crate) fn read_protected(path: &Path) -> Result<Option<Vec<u8>>, Rejected> {
    ellmgate_local_storage::machine_trust::read_protected_file(path, MAX_MACHINE_DOCUMENT_BYTES)
        .map_err(|error| Rejected(format!("{error:#}")))
}

#[cfg(target_os = "windows")]
pub(crate) fn read_policy_values(
    names: &[&str],
) -> Result<Option<ellmgate_local_storage::machine_trust::PolicyValues>, Rejected> {
    ellmgate_local_storage::machine_trust::read_protected_policy(MACHINE_POLICY_KEY, names)
        .map_err(|error| Rejected(format!("{error:#}")))
}

#[derive(Default)]
pub(crate) struct ReportedOnce(HashSet<String>);

impl ReportedOnce {
    pub(crate) fn first(&mut self, key: String) -> bool {
        self.0.insert(key)
    }
}

pub(crate) fn first_report(key: String) -> bool {
    static REPORTED: OnceLock<Mutex<ReportedOnce>> = OnceLock::new();
    REPORTED
        .get_or_init(|| Mutex::new(ReportedOnce::default()))
        .lock()
        .map(|mut reported| reported.first(key))
        .unwrap_or(true)
}

#[cfg(target_os = "macos")]
pub(crate) fn read_policy_values(
    names: &[&str],
) -> Result<Option<ellmgate_local_storage::machine_trust::PolicyValues>, Rejected> {
    ellmgate_local_storage::machine_trust::read_forced_preferences(MACHINE_POLICY_DOMAIN, names)
        .map_err(|error| Rejected(format!("{error:#}")))
}

pub(crate) fn log_rejection(document: &'static str, rejected: &Rejected) {
    if first_report(format!("acl:{document}:{rejected}")) {
        tracing::warn!(
            event = "enrollment_policy_acl",
            outcome = "rejected",
            document,
            reason = %rejected,
            "a machine-scope enrolment document was ignored because its ownership or permissions are not administrator-only"
        );
    } else {
        tracing::debug!(
            event = "enrollment_policy_acl",
            outcome = "rejected",
            document,
            "a machine-scope enrolment document is still ignored"
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_engines_do_not_inherit_host_enrolment() {
        assert!(matches!(
            crate::enrollment::policy::read_unscoped_machine_policy(),
            Ok(None)
        ));
        assert!(matches!(
            read_machine_document(MACHINE_RECORD_FILE),
            Ok(None)
        ));
    }

    #[test]
    fn machine_documents_live_in_an_administrator_location() {
        let record = machine_path(MACHINE_RECORD_FILE).expect("machine path");
        assert!(record.is_absolute());
        assert!(record.ends_with(MACHINE_RECORD_FILE));
        #[cfg(target_os = "windows")]
        assert_eq!(
            record,
            ellmgate_local_storage::machine_trust::program_data_dir()
                .expect("known folder")
                .join(r"ellmgate\Machine\enrollment-record.json")
        );
        #[cfg(target_os = "macos")]
        assert_eq!(
            record,
            PathBuf::from("/Library/Application Support/ellmgate/enrollment-record.json")
        );
        #[cfg(all(unix, not(target_os = "macos")))]
        assert_eq!(
            record,
            PathBuf::from("/etc/ellmgate/enrollment-record.json")
        );
    }

    #[test]
    fn a_repeated_rejection_is_reported_once() {
        let mut reported = ReportedOnce::default();
        assert!(reported.first(String::from("acl:record:writable")));
        assert!(!reported.first(String::from("acl:record:writable")));
        assert!(reported.first(String::from("acl:record:owner")));
    }

    #[test]
    fn a_record_the_user_could_have_written_is_rejected_with_a_reason() {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-acl-user-record-{}-{}",
            std::process::id(),
            crate::clock::now_ms()
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        let path = dir.join(MACHINE_RECORD_FILE);
        std::fs::write(&path, "{}").expect("record");
        let rejected = read_protected(&path).expect_err("user-owned record");
        assert!(!rejected.to_string().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
