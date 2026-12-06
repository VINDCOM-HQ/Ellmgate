use ellmgate_local_storage::SecureStore;

use super::console::AdminConsole;
use super::machine_docs::{Document, read_attestation, read_user_keys};
use super::mak_keys::{MakProvider, SystemMakProvider};
use super::record::MachineRecord;
use super::schema::user_key::{
    EcdsaSignature, MachineAttestationDocument, MachineUserKeysDocument,
};
use super::user_key_headers::UnsignedUserKeyProof;
use super::user_key_sign::sign_heartbeat_attestation;

pub(in crate::enrollment) trait UserKeyEnv: Send + Sync {
    fn store(&self) -> anyhow::Result<SecureStore>;
    fn machine_record(&self, console: &AdminConsole) -> MachineRecord;
    fn attestation(&self, enrollment_id: &str) -> Document<MachineAttestationDocument>;
    fn user_keys(&self, enrollment_id: &str) -> Document<MachineUserKeysDocument>;
    fn mak(&self) -> &dyn MakProvider;
    fn os_principal(&self) -> Option<String>;
    fn now_seconds(&self) -> u64;
}

pub(in crate::enrollment) struct SystemUserKeyEnv;

#[cfg(not(test))]
pub(in crate::enrollment) fn system_env() -> std::sync::Arc<dyn UserKeyEnv> {
    std::sync::Arc::new(SystemUserKeyEnv)
}

#[cfg(test)]
pub(in crate::enrollment) fn system_env() -> std::sync::Arc<dyn UserKeyEnv> {
    std::sync::Arc::new(UnenrolledEnv::default())
}

#[cfg(test)]
struct UnenrolledEnv {
    mak: super::mak_keys::fake::FakeMakProvider,
}

#[cfg(test)]
impl Default for UnenrolledEnv {
    fn default() -> Self {
        let mut mak = super::mak_keys::fake::FakeMakProvider::new();
        mak.supported = false;
        Self { mak }
    }
}

#[cfg(test)]
impl UserKeyEnv for UnenrolledEnv {
    fn store(&self) -> anyhow::Result<SecureStore> {
        crate::config_trust::trust_store()
    }

    fn machine_record(&self, _: &AdminConsole) -> MachineRecord {
        MachineRecord::Absent
    }

    fn attestation(&self, _: &str) -> Document<MachineAttestationDocument> {
        Document::Absent
    }

    fn user_keys(&self, _: &str) -> Document<MachineUserKeysDocument> {
        Document::Absent
    }

    fn mak(&self) -> &dyn MakProvider {
        &self.mak
    }

    fn os_principal(&self) -> Option<String> {
        None
    }

    fn now_seconds(&self) -> u64 {
        crate::clock::now_ms() / 1000
    }
}

impl UserKeyEnv for SystemUserKeyEnv {
    fn store(&self) -> anyhow::Result<SecureStore> {
        crate::config_trust::trust_store()
    }

    fn machine_record(&self, console: &AdminConsole) -> MachineRecord {
        super::record::load_machine_record(console, self.now_seconds())
    }

    fn attestation(&self, enrollment_id: &str) -> Document<MachineAttestationDocument> {
        read_attestation(enrollment_id)
    }

    fn user_keys(&self, enrollment_id: &str) -> Document<MachineUserKeysDocument> {
        read_user_keys(enrollment_id)
    }

    fn mak(&self) -> &dyn MakProvider {
        &SystemMakProvider
    }

    fn os_principal(&self) -> Option<String> {
        ellmgate_local_storage::machine_attestation::os_principal().ok()
    }

    fn now_seconds(&self) -> u64 {
        crate::clock::now_ms() / 1000
    }
}

pub(in crate::enrollment) fn heartbeat_attestation(
    env: &dyn UserKeyEnv,
    enrollment_id: &str,
    unsigned: &UnsignedUserKeyProof<'_>,
    bearer_hash: &str,
) -> Option<EcdsaSignature> {
    let document = env.attestation(enrollment_id).valid()?;
    let sign = |message: &[u8]| {
        env.mak()
            .sign(
                &document.key_name,
                document.provider,
                document.mak_thumbprint.as_ref(),
                message,
            )
            .ok()
    };
    sign_heartbeat_attestation(unsigned, bearer_hash, &sign)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_system_environment_uses_the_platform_mak_provider_and_the_engine_clock() {
        let env = SystemUserKeyEnv;
        assert_eq!(env.mak().supported(), cfg!(target_os = "windows"));
        assert!(env.now_seconds().abs_diff(crate::clock::now_ms() / 1000) <= 1);
    }

    #[test]
    fn tests_never_see_the_real_machine_record_or_documents() {
        let env = system_env();
        let console = AdminConsole::parse("https://console.example.com").expect("console");
        assert!(matches!(
            env.machine_record(&console),
            MachineRecord::Absent
        ));
        assert!(
            env.attestation("6f1c2d3e-4b5a-4c6d-9e7f-8a9b0c1d2e3f")
                .valid()
                .is_none()
        );
        assert!(!env.mak().supported());
    }
}
