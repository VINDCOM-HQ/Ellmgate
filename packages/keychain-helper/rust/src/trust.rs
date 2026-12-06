use std::path::Path;

pub const HELPER_SIGN_IDENTIFIER: &str = "com.vindcom.ellmgate.keychain-helper";
pub const RELEASE_TEAM_ID: &str = "5KNVDF7A39";

#[cfg(target_os = "macos")]
const CODESIGN_PATH: &str = "/usr/bin/codesign";
const DEVELOPER_ID_LEAF_OID: &str = "1.2.840.113635.100.6.1.13";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TrustFailure {
    Unreadable,
    NotRegularFile,
    NotExecutable,
    GroupOrWorldWritable,
    ForeignOwner,
    SignatureRejected,
}

impl TrustFailure {
    pub fn reason(self) -> &'static str {
        match self {
            Self::Unreadable => "the keychain helper could not be inspected",
            Self::NotRegularFile => "the keychain helper is not a regular file",
            Self::NotExecutable => "the keychain helper is not executable",
            Self::GroupOrWorldWritable => "the keychain helper is group or world writable",
            Self::ForeignOwner => "the keychain helper is not owned by a trusted user",
            Self::SignatureRejected => {
                "the keychain helper code signature was rejected; a managed Mac accepts only a helper signed by the Ellmgate release team"
            }
        }
    }

    pub fn code(self) -> &'static str {
        match self {
            Self::Unreadable => "keychain_helper_unreadable",
            Self::NotRegularFile => "keychain_helper_not_regular_file",
            Self::NotExecutable => "keychain_helper_not_executable",
            Self::GroupOrWorldWritable => "keychain_helper_writable",
            Self::ForeignOwner => "keychain_helper_foreign_owner",
            Self::SignatureRejected => "keychain_helper_signature_rejected",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DiscoveryFailure {
    NotFound,
    Rejected(TrustFailure),
}

impl DiscoveryFailure {
    pub fn code(self) -> &'static str {
        match self {
            Self::NotFound => "keychain_helper_not_found",
            Self::Rejected(failure) => failure.code(),
        }
    }

    pub fn reason(self) -> &'static str {
        match self {
            Self::NotFound => {
                "the Ellmgate keychain helper was not found; install the Ellmgate package from your administrator"
            }
            Self::Rejected(failure) => failure.reason(),
        }
    }
}

impl std::fmt::Display for DiscoveryFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.reason())
    }
}

impl std::error::Error for DiscoveryFailure {}

#[cfg(unix)]
pub fn check_file_trust(path: &Path, current_uid: u32) -> Result<(), TrustFailure> {
    use std::os::unix::fs::MetadataExt;
    use std::os::unix::fs::PermissionsExt;

    let metadata = std::fs::metadata(path).map_err(|_| TrustFailure::Unreadable)?;
    if !metadata.is_file() {
        return Err(TrustFailure::NotRegularFile);
    }
    let mode = metadata.permissions().mode();
    if mode & 0o111 == 0 {
        return Err(TrustFailure::NotExecutable);
    }
    if mode & 0o022 != 0 {
        return Err(TrustFailure::GroupOrWorldWritable);
    }
    let owner = metadata.uid();
    if owner != 0 && owner != current_uid {
        return Err(TrustFailure::ForeignOwner);
    }
    Ok(())
}

#[cfg(not(unix))]
pub fn check_file_trust(path: &Path, _current_uid: u32) -> Result<(), TrustFailure> {
    let metadata = std::fs::metadata(path).map_err(|_| TrustFailure::Unreadable)?;
    if !metadata.is_file() {
        return Err(TrustFailure::NotRegularFile);
    }
    Ok(())
}

pub fn designated_requirement() -> String {
    format!(
        "identifier \"{HELPER_SIGN_IDENTIFIER}\" and anchor apple generic and certificate leaf[field.{DEVELOPER_ID_LEAF_OID}] /* exists */ and certificate leaf[subject.OU] = \"{RELEASE_TEAM_ID}\""
    )
}

#[cfg(target_os = "macos")]
pub fn check_code_signature(path: &Path) -> Result<(), TrustFailure> {
    use std::process::Command;

    if !Path::new(CODESIGN_PATH).exists() {
        return Err(TrustFailure::SignatureRejected);
    }
    let strict = Command::new(CODESIGN_PATH)
        .arg("--verify")
        .arg("--strict")
        .arg("--deep")
        .arg("--")
        .arg(path)
        .output()
        .map_err(|_| TrustFailure::SignatureRejected)?;
    if !strict.status.success() {
        return Err(TrustFailure::SignatureRejected);
    }
    let requirement = designated_requirement();
    let matched = Command::new(CODESIGN_PATH)
        .arg("--verify")
        .arg(format!("-R={requirement}"))
        .arg("--")
        .arg(path)
        .output()
        .map_err(|_| TrustFailure::SignatureRejected)?;
    if !matched.status.success() {
        return Err(TrustFailure::SignatureRejected);
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
pub fn check_code_signature(_path: &Path) -> Result<(), TrustFailure> {
    Err(TrustFailure::SignatureRejected)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::path::PathBuf;

    #[cfg(unix)]
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-helper-trust-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("scratch directory");
        dir
    }

    #[cfg(unix)]
    fn write_binary(dir: &Path, name: &str, mode: u32) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let path = dir.join(name);
        std::fs::write(&path, "#!/bin/sh\nexit 0\n").expect("write candidate");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(mode))
            .expect("set candidate mode");
        path
    }

    #[cfg(unix)]
    fn current_uid() -> u32 {
        unsafe { libc::getuid() }
    }

    #[cfg(unix)]
    #[test]
    fn an_owned_non_writable_executable_is_trusted() {
        let dir = scratch("accepts");
        let path = write_binary(&dir, "helper", 0o755);
        assert_eq!(check_file_trust(&path, current_uid()), Ok(()));
    }

    #[cfg(unix)]
    #[test]
    fn a_group_or_world_writable_helper_is_rejected() {
        let dir = scratch("writable");
        for mode in [0o775, 0o757, 0o777] {
            let path = write_binary(&dir, &format!("helper-{mode:o}"), mode);
            assert_eq!(
                check_file_trust(&path, current_uid()),
                Err(TrustFailure::GroupOrWorldWritable),
                "mode {mode:o} must be rejected"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_owned_by_another_user_is_rejected() {
        let dir = scratch("foreign");
        let path = write_binary(&dir, "helper", 0o755);
        let foreign = current_uid().wrapping_add(1);
        assert_eq!(
            check_file_trust(&path, foreign),
            Err(TrustFailure::ForeignOwner)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_root_owned_helper_is_trusted_for_a_system_install() {
        let system_binary = Path::new("/bin/sh");
        assert_eq!(check_file_trust(system_binary, current_uid()), Ok(()));
        assert_ne!(current_uid(), 0, "this test must run as a non-root user");
    }

    #[cfg(unix)]
    #[test]
    fn a_non_executable_or_missing_candidate_is_rejected() {
        let dir = scratch("not-executable");
        let path = write_binary(&dir, "helper", 0o644);
        assert_eq!(
            check_file_trust(&path, current_uid()),
            Err(TrustFailure::NotExecutable)
        );
        assert_eq!(
            check_file_trust(&dir.join("absent"), current_uid()),
            Err(TrustFailure::Unreadable)
        );
        assert_eq!(
            check_file_trust(&dir, current_uid()),
            Err(TrustFailure::NotRegularFile)
        );
    }

    const PARITY_FIXTURE: &str = include_str!(
        "../../../platform-core/test/fixtures/keychain-helper/designated-requirement.json"
    );

    fn fixture_field(name: &str) -> String {
        let fixture: serde_json::Value =
            serde_json::from_str(PARITY_FIXTURE).expect("parity fixture parses");
        fixture[name]
            .as_str()
            .expect("parity fixture field is a string")
            .to_string()
    }

    #[test]
    fn the_release_team_and_identifier_match_the_shared_fixture() {
        assert_eq!(RELEASE_TEAM_ID, fixture_field("releaseTeamId"));
        assert_eq!(HELPER_SIGN_IDENTIFIER, fixture_field("helperIdentifier"));
    }

    #[test]
    fn the_requirement_always_pins_the_release_team_developer_id() {
        assert_eq!(
            designated_requirement(),
            fixture_field("designatedRequirement")
        );
        assert!(designated_requirement().contains("leaf[subject.OU] = \"5KNVDF7A39\""));
        assert!(designated_requirement().contains("leaf[field.1.2.840.113635.100.6.1.13]"));
    }

    #[test]
    fn every_trust_failure_has_a_distinct_stable_code() {
        let failures = [
            TrustFailure::Unreadable,
            TrustFailure::NotRegularFile,
            TrustFailure::NotExecutable,
            TrustFailure::GroupOrWorldWritable,
            TrustFailure::ForeignOwner,
            TrustFailure::SignatureRejected,
        ];
        let codes: std::collections::HashSet<&str> =
            failures.iter().map(|failure| failure.code()).collect();
        assert_eq!(codes.len(), failures.len());
        assert_eq!(
            TrustFailure::SignatureRejected.code(),
            "keychain_helper_signature_rejected"
        );
    }

    #[test]
    fn a_discovery_failure_distinguishes_a_rejected_signature_from_a_missing_helper() {
        let rejected = DiscoveryFailure::Rejected(TrustFailure::SignatureRejected);
        assert_eq!(rejected.code(), "keychain_helper_signature_rejected");
        assert!(rejected.to_string().contains("code signature was rejected"));
        assert_eq!(
            DiscoveryFailure::NotFound.code(),
            "keychain_helper_not_found"
        );
        assert!(DiscoveryFailure::NotFound.to_string().contains("not found"));
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn the_code_signature_gate_fails_closed_off_macos() {
        assert_eq!(
            check_code_signature(Path::new("helper")),
            Err(TrustFailure::SignatureRejected)
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn an_unsigned_binary_fails_the_code_signature_gate() {
        let dir = scratch("unsigned");
        let path = write_binary(&dir, "helper", 0o755);
        assert_eq!(
            check_code_signature(&path),
            Err(TrustFailure::SignatureRejected)
        );
    }
}
