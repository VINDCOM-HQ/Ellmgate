use anyhow::{Result, anyhow};
use hmac::{Hmac, Mac};
use sha2::Sha256;

pub use ellmgate_keychain_helper_client::{DiscoveryFailure, TrustFailure};

pub const KEYSTORE_ID: &str = "device:local-key:v1";
pub const SUBKEY_DOMAIN: &str = "ellmgate-device-key:v1:";
pub const MACOS_SERVICE: &str = "ellmgate-cred";
pub const WINDOWS_TARGET: &str = "Ellmgate/Cred/device:local-key:v1";
pub const LINUX_SERVICE: &str = "ellmgate";
pub const LINUX_TYPE: &str = "cred";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Purpose {
    ManagedConfigIntegrity,
    LocalSecrets,
}

impl Purpose {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ManagedConfigIntegrity => "managed-config-integrity",
            Self::LocalSecrets => "local-secrets",
        }
    }
}

pub trait RootSource: Send + Sync {
    fn load(&self) -> Result<Option<String>>;
    fn store(&self, value: &str) -> Result<()>;
}

pub fn subkey_hex(root: &[u8; 32], purpose: Purpose) -> String {
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(root) else {
        return String::new();
    };
    mac.update(SUBKEY_DOMAIN.as_bytes());
    mac.update(purpose.as_str().as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

fn decode_root(value: &str) -> Option<[u8; 32]> {
    let normalised = value.trim().to_ascii_lowercase();
    if normalised.len() != 64 || !normalised.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    hex::decode(normalised).ok()?.try_into().ok()
}

pub fn load_or_create_root_with(source: &dyn RootSource) -> Result<[u8; 32]> {
    if let Some(root) = source.load()?.as_deref().and_then(decode_root) {
        return Ok(root);
    }
    let mut generated = [0u8; 32];
    getrandom::getrandom(&mut generated).map_err(|_| anyhow!("could not generate a device key"))?;
    source.store(&hex::encode(generated))?;
    source
        .load()?
        .as_deref()
        .and_then(decode_root)
        .ok_or_else(|| {
            anyhow!("could not verify the device key in the operating-system credential store")
        })
}

static ROOT: std::sync::OnceLock<[u8; 32]> = std::sync::OnceLock::new();

#[cfg(feature = "insecure-test-storage")]
fn root_source() -> Result<Box<dyn RootSource>> {
    match crate::insecure_test_storage::root_from_environment()? {
        Some(source) => Ok(source),
        None => Ok(Box::new(OsRootSource)),
    }
}

#[cfg(not(feature = "insecure-test-storage"))]
fn root_source() -> Result<Box<dyn RootSource>> {
    Ok(Box::new(OsRootSource))
}

pub fn load_or_create_root() -> Result<[u8; 32]> {
    if let Some(root) = ROOT.get() {
        return Ok(*root);
    }
    let root = load_or_create_root_with(root_source()?.as_ref())?;
    let _ = ROOT.set(root);
    Ok(ROOT.get().copied().unwrap_or(root))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MacPurpose {
    ManagedConfig,
    ConfigMeta,
    SandboxState,
    AgentsMd,
    AuditQueue,
    AuditSubject,
    OsLogSpool,
    OsLogEntitlement,
    AuditRecordSigning,
    ElevatedGrant,
    SessionDelegation,
}

impl MacPurpose {
    pub fn label(self) -> &'static str {
        match self {
            Self::ManagedConfig => "ellmgate-integrity-mac:v1:managed-config\n",
            Self::ConfigMeta => "ellmgate-integrity-mac:v1:config-meta\n",
            Self::SandboxState => "ellmgate-integrity-mac:v1:sandbox-state\n",
            Self::AgentsMd => "ellmgate-integrity-mac:v1:agents-md\n",
            Self::AuditQueue => "ellmgate-integrity-mac:v1:audit-queue\n",
            Self::AuditSubject => "ellmgate-integrity-mac:v1:audit-subject\n",
            Self::OsLogSpool => "ellmgate-integrity-mac:v1:os-log-spool\n",
            Self::OsLogEntitlement => "ellmgate-integrity-mac:v1:os-log-entitlement\n",
            Self::AuditRecordSigning => "ellmgate-integrity-mac:v1:audit-record-signing\n",
            Self::ElevatedGrant => "ellmgate-integrity-mac:v1:elevated-grant\n",
            Self::SessionDelegation => "ellmgate-integrity-mac:v1:session-delegation\n",
        }
    }
}

pub fn purpose_mac_hex(key: &str, purpose: MacPurpose, body: &str) -> Option<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).ok()?;
    mac.update(purpose.label().as_bytes());
    mac.update(body.as_bytes());
    Some(hex::encode(mac.finalize().into_bytes()))
}

pub fn unlabelled_mac_hex(key: &str, body: &str) -> Option<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).ok()?;
    mac.update(body.as_bytes());
    Some(hex::encode(mac.finalize().into_bytes()))
}

pub fn integrity_key() -> Result<String> {
    load_or_create_root().map(|root| subkey_hex(&root, Purpose::ManagedConfigIntegrity))
}

pub fn integrity_key_hex() -> Option<String> {
    integrity_key().ok()
}

#[cfg(any(target_os = "macos", test))]
fn helper_unavailable(failure: DiscoveryFailure) -> anyhow::Error {
    anyhow::Error::new(failure).context("the Ellmgate keychain helper is unavailable")
}

pub struct OsRootSource;

#[cfg(target_os = "macos")]
impl RootSource for OsRootSource {
    fn load(&self) -> Result<Option<String>> {
        let helper = ellmgate_keychain_helper_client::KeychainHelper::try_discover()
            .map_err(helper_unavailable)?;
        let secret = helper
            .load(MACOS_SERVICE, KEYSTORE_ID)
            .map_err(|error| anyhow!(error).context("could not read the device key"))?;
        Ok(secret.and_then(|bytes| String::from_utf8(bytes).ok()))
    }

    fn store(&self, value: &str) -> Result<()> {
        let helper = ellmgate_keychain_helper_client::KeychainHelper::try_discover()
            .map_err(helper_unavailable)?;
        helper
            .store(MACOS_SERVICE, KEYSTORE_ID, value.as_bytes())
            .map_err(|error| anyhow!(error).context("could not save the device key"))
    }
}

#[cfg(all(target_os = "windows", not(feature = "os-keystore")))]
impl RootSource for OsRootSource {
    fn load(&self) -> Result<Option<String>> {
        Err(anyhow!(crate::os_key_source::NO_OS_KEYSTORE))
    }

    fn store(&self, _: &str) -> Result<()> {
        Err(anyhow!(crate::os_key_source::NO_OS_KEYSTORE))
    }
}

#[cfg(all(target_os = "windows", feature = "os-keystore"))]
impl RootSource for OsRootSource {
    fn load(&self) -> Result<Option<String>> {
        let entry = keyring::Entry::new_with_target(WINDOWS_TARGET, LINUX_SERVICE, KEYSTORE_ID)
            .map_err(|error| anyhow!(error).context("the credential store is unavailable"))?;
        match entry.get_secret() {
            Ok(bytes) => Ok(String::from_utf8(bytes).ok()),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(anyhow!(error).context("could not read the device key")),
        }
    }

    fn store(&self, value: &str) -> Result<()> {
        let entry = keyring::Entry::new_with_target(WINDOWS_TARGET, LINUX_SERVICE, KEYSTORE_ID)
            .map_err(|error| anyhow!(error).context("the credential store is unavailable"))?;
        entry
            .set_secret(value.as_bytes())
            .map_err(|error| anyhow!(error).context("could not save the device key"))
    }
}

#[cfg(all(unix, not(target_os = "macos")))]
fn secret_tool(args: &[&str], stdin: Option<&str>) -> Result<std::process::Output> {
    use std::io::Write;
    use std::process::{Command, Stdio};
    let mut child = Command::new("secret-tool")
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| anyhow!(error).context("secret-tool is unavailable"))?;
    if let Some(mut handle) = child.stdin.take()
        && let Some(data) = stdin
    {
        handle
            .write_all(format!("{data}\n").as_bytes())
            .map_err(|error| anyhow!(error).context("could not write to secret-tool"))?;
    }
    child
        .wait_with_output()
        .map_err(|error| anyhow!(error).context("secret-tool failed"))
}

#[cfg(all(unix, not(target_os = "macos")))]
impl RootSource for OsRootSource {
    fn load(&self) -> Result<Option<String>> {
        let output = secret_tool(
            &[
                "lookup",
                "service",
                LINUX_SERVICE,
                "type",
                LINUX_TYPE,
                "id",
                KEYSTORE_ID,
            ],
            None,
        )?;
        if !output.status.success() {
            return Ok(None);
        }
        let value = String::from_utf8_lossy(&output.stdout).trim().to_string();
        Ok((!value.is_empty()).then_some(value))
    }

    fn store(&self, value: &str) -> Result<()> {
        let output = secret_tool(
            &[
                "store",
                "--label=Ellmgate Credential",
                "service",
                LINUX_SERVICE,
                "type",
                LINUX_TYPE,
                "id",
                KEYSTORE_ID,
            ],
            Some(value),
        )?;
        if !output.status.success() {
            anyhow::bail!("could not save the device key with secret-tool");
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct MemorySource {
        value: Mutex<Option<String>>,
        fail_store: bool,
    }

    impl RootSource for MemorySource {
        fn load(&self) -> Result<Option<String>> {
            Ok(self.value.lock().map_err(|_| anyhow!("poisoned"))?.clone())
        }

        fn store(&self, value: &str) -> Result<()> {
            if self.fail_store {
                anyhow::bail!("unavailable");
            }
            *self.value.lock().map_err(|_| anyhow!("poisoned"))? = Some(value.to_string());
            Ok(())
        }
    }

    fn vector_root() -> [u8; 32] {
        let mut root = [0u8; 32];
        for (index, byte) in root.iter_mut().enumerate() {
            *byte = index as u8;
        }
        root
    }

    #[test]
    fn subkeys_match_the_cross_language_vectors() {
        let root = vector_root();
        assert_eq!(
            subkey_hex(&root, Purpose::ManagedConfigIntegrity),
            "1bf7cbb45595eac5a796f62687ac01bd5c711b00c63d5898228c1acac3d96b26"
        );
        assert_eq!(
            subkey_hex(&root, Purpose::LocalSecrets),
            "523d2d44b8bffe34d45f557504d4c5668c2c7a22c7a6bb181412c0c985cec738"
        );
    }

    #[test]
    fn each_mac_purpose_gives_a_different_mac_for_the_same_body() {
        let body = r#"{"version":1}"#;
        let purposes = [
            MacPurpose::ManagedConfig,
            MacPurpose::ConfigMeta,
            MacPurpose::SandboxState,
            MacPurpose::AgentsMd,
            MacPurpose::AuditQueue,
            MacPurpose::AuditSubject,
            MacPurpose::OsLogSpool,
            MacPurpose::OsLogEntitlement,
            MacPurpose::AuditRecordSigning,
            MacPurpose::ElevatedGrant,
            MacPurpose::SessionDelegation,
        ];
        let macs: Vec<String> = purposes
            .iter()
            .map(|purpose| purpose_mac_hex("key", *purpose, body).expect("mac"))
            .collect();
        let unlabelled = unlabelled_mac_hex("key", body).expect("mac");
        for (index, mac) in macs.iter().enumerate() {
            assert_ne!(mac, &unlabelled);
            for other in &macs[index + 1..] {
                assert_ne!(mac, other);
            }
        }
        assert_eq!(
            purpose_mac_hex("key", MacPurpose::SandboxState, body),
            unlabelled_mac_hex(
                "key",
                &format!("{}{body}", MacPurpose::SandboxState.label())
            )
        );
    }

    #[test]
    fn creates_once_then_reuses_the_stored_root() {
        let source = MemorySource::default();
        let first = load_or_create_root_with(&source).expect("create");
        let stored = source.value.lock().expect("lock").clone().expect("stored");
        assert_eq!(stored, hex::encode(first));
        assert_eq!(load_or_create_root_with(&source).expect("reuse"), first);
    }

    #[test]
    fn honours_an_existing_typescript_written_root() {
        let source = MemorySource::default();
        *source.value.lock().expect("lock") =
            Some(format!("{}\n", hex::encode(vector_root()).to_uppercase()));
        assert_eq!(
            load_or_create_root_with(&source).expect("load"),
            vector_root()
        );
    }

    #[test]
    fn replaces_a_malformed_root() {
        let source = MemorySource::default();
        *source.value.lock().expect("lock") = Some("not-hex".into());
        let root = load_or_create_root_with(&source).expect("replace");
        assert_ne!(hex::encode(root), "not-hex");
    }

    struct RejectedHelperSource;

    impl RootSource for RejectedHelperSource {
        fn load(&self) -> Result<Option<String>> {
            Err(helper_unavailable(DiscoveryFailure::Rejected(
                TrustFailure::SignatureRejected,
            )))
        }

        fn store(&self, _: &str) -> Result<()> {
            Err(helper_unavailable(DiscoveryFailure::NotFound))
        }
    }

    #[test]
    fn a_rejected_helper_reaches_the_caller_with_its_specific_reason() {
        let error = load_or_create_root_with(&RejectedHelperSource).expect_err("fails closed");
        assert_eq!(
            error
                .downcast_ref::<DiscoveryFailure>()
                .map(|failure| failure.code()),
            Some("keychain_helper_signature_rejected")
        );
        assert!(format!("{error:#}").contains("code signature was rejected"));
    }

    #[test]
    fn a_missing_helper_is_distinguishable_from_a_rejected_one() {
        let error = helper_unavailable(DiscoveryFailure::NotFound);
        assert_eq!(
            error.downcast_ref::<DiscoveryFailure>().copied(),
            Some(DiscoveryFailure::NotFound)
        );
        assert!(format!("{error:#}").contains("not found"));
    }

    #[test]
    fn unavailable_store_is_an_error_not_a_weak_key() {
        let source = MemorySource {
            fail_store: true,
            ..MemorySource::default()
        };
        assert!(load_or_create_root_with(&source).is_err());
    }
}
