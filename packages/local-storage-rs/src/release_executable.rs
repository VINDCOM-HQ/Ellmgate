use std::path::Path;

use anyhow::Result;

pub use ellmgate_keychain_helper_client::RELEASE_TEAM_ID;

const DEVELOPER_ID_LEAF_OID: &str = "1.2.840.113635.100.6.1.13";
#[cfg(target_os = "macos")]
const CODESIGN_PATH: &str = "/usr/bin/codesign";

pub fn release_team_requirement() -> String {
    format!(
        "anchor apple generic and certificate leaf[field.{DEVELOPER_ID_LEAF_OID}] /* exists */ and certificate leaf[subject.OU] = \"{RELEASE_TEAM_ID}\""
    )
}

pub fn verify_release_executable(path: &Path) -> Result<()> {
    crate::machine_trust::verify_protected_executable(path)?;
    verify_release_signature(path)
}

#[cfg(target_os = "macos")]
fn verify_release_signature(path: &Path) -> Result<()> {
    let verified = std::process::Command::new(CODESIGN_PATH)
        .env_clear()
        .arg("--verify")
        .arg("--strict")
        .arg(format!("-R={}", release_team_requirement()))
        .arg("--")
        .arg(path)
        .output()
        .map_err(|_| anyhow::anyhow!("the executable code signature could not be checked"))?;
    if !verified.status.success() {
        anyhow::bail!(
            "the executable is not signed by the Ellmgate release team; a managed Mac runs only engines signed by team {RELEASE_TEAM_ID}"
        );
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn verify_release_signature(_path: &Path) -> Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_requirement_pins_a_developer_id_leaf_from_the_release_team() {
        let requirement = release_team_requirement();
        assert!(requirement.starts_with("anchor apple generic"));
        assert!(requirement.contains("leaf[field.1.2.840.113635.100.6.1.13]"));
        assert!(requirement.contains("leaf[subject.OU] = \"5KNVDF7A39\""));
        assert_eq!(RELEASE_TEAM_ID, "5KNVDF7A39");
    }

    #[test]
    fn an_executable_in_a_user_folder_is_refused_before_any_signature_check() {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-release-executable-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        let candidate = dir.join("ellmgate-engine");
        std::fs::write(&candidate, b"engine").expect("file");
        let refused = verify_release_executable(&candidate);
        let _ = std::fs::remove_dir_all(&dir);
        assert!(refused.is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_system_binary_signed_by_apple_fails_the_release_team_requirement() {
        let message = format!(
            "{:#}",
            verify_release_executable(Path::new("/usr/bin/env")).expect_err("apple signed")
        );
        assert!(message.contains("release team"), "{message}");
    }
}
