use ellmgate_local_storage::machine_attestation as cng;
use sha2::{Digest, Sha256};

use super::schema::protocol::encode;
use super::schema::user_key::{EcdsaSignature, MakKeyName, MakKeyProvider, MakPublicKey};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(in crate::enrollment) enum MakFailure {
    Unsupported,
    TpmUnavailable,
    AccessMismatch,
    Exists,
    NotFound,
    KeyMismatch,
    Unavailable,
}

impl MakFailure {
    pub(in crate::enrollment) fn reason(self) -> &'static str {
        match self {
            Self::Unsupported => "platform",
            Self::TpmUnavailable => "tpm_unavailable",
            Self::AccessMismatch => "access_mismatch",
            Self::Exists => "exists",
            Self::NotFound => "not_found",
            Self::KeyMismatch => "key_mismatch",
            Self::Unavailable => "mak_unavailable",
        }
    }

    fn from_cng(error: cng::MakError) -> Self {
        match error {
            cng::MakError::Unsupported => Self::Unsupported,
            cng::MakError::TpmUnavailable => Self::TpmUnavailable,
            cng::MakError::AccessMismatch => Self::AccessMismatch,
            cng::MakError::Exists => Self::Exists,
            cng::MakError::NotFound => Self::NotFound,
            cng::MakError::KeyMismatch => Self::KeyMismatch,
            cng::MakError::InvalidName | cng::MakError::Os { .. } => Self::Unavailable,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(in crate::enrollment) struct CreatedMak {
    pub(in crate::enrollment) provider: MakKeyProvider,
    pub(in crate::enrollment) public: MakPublicKey,
}

pub(in crate::enrollment) trait MakProvider: Send + Sync {
    fn supported(&self) -> bool;
    fn create(&self, name: &MakKeyName, require_tpm: bool) -> Result<CreatedMak, MakFailure>;
    fn public(
        &self,
        name: &MakKeyName,
        provider: MakKeyProvider,
    ) -> Result<MakPublicKey, MakFailure>;
    fn sign(
        &self,
        name: &MakKeyName,
        provider: MakKeyProvider,
        expected_thumbprint: &str,
        message: &[u8],
    ) -> Result<EcdsaSignature, MakFailure>;
    fn delete(&self, name: &MakKeyName, provider: MakKeyProvider) -> Result<bool, MakFailure>;
}

pub(in crate::enrollment) fn new_key_name(expected_deployment: &str) -> Option<MakKeyName> {
    let digest = Sha256::digest(expected_deployment.as_bytes());
    let mut random = [0u8; 4];
    getrandom::getrandom(&mut random).ok()?;
    MakKeyName::try_from(format!(
        "Ellmgate-MAK-{}-{}",
        hex::encode(&digest[..8]),
        hex::encode(random)
    ))
    .ok()
}

fn store(provider: MakKeyProvider) -> cng::MakStore {
    match provider {
        MakKeyProvider::Platform => cng::MakStore::Platform,
        MakKeyProvider::Software => cng::MakStore::Software,
    }
}

fn public_key(point: &cng::MakPublicPoint) -> Option<MakPublicKey> {
    MakPublicKey::from_coordinates(encode(&point.x), encode(&point.y))
}

fn thumbprint_of(point: &cng::MakPublicPoint) -> Option<String> {
    public_key(point).map(|key| key.thumbprint())
}

pub(in crate::enrollment) struct SystemMakProvider;

impl MakProvider for SystemMakProvider {
    fn supported(&self) -> bool {
        cfg!(target_os = "windows")
    }

    fn create(&self, name: &MakKeyName, require_tpm: bool) -> Result<CreatedMak, MakFailure> {
        let created =
            cng::create_machine_key(name.as_ref(), require_tpm).map_err(MakFailure::from_cng)?;
        if let Some(failure) = created.platform_failure {
            tracing::warn!(
                event = "machine_attestation",
                outcome = "software_fallback",
                reason = %failure,
                "the Platform Crypto Provider could not create the machine attestation key; it was created in the software key storage provider"
            );
        }
        let provider = match created.store {
            cng::MakStore::Platform => MakKeyProvider::Platform,
            cng::MakStore::Software => MakKeyProvider::Software,
        };
        let Some(public) = public_key(&created.public) else {
            if let Err(error) = cng::delete_machine_key(name.as_ref(), created.store) {
                tracing::warn!(
                    event = "machine_attestation",
                    outcome = "orphaned_key",
                    reason = %error,
                    "a machine attestation key with an unusable public key could not be deleted"
                );
            }
            return Err(MakFailure::KeyMismatch);
        };
        Ok(CreatedMak { provider, public })
    }

    fn public(
        &self,
        name: &MakKeyName,
        provider: MakKeyProvider,
    ) -> Result<MakPublicKey, MakFailure> {
        let point = cng::machine_key_public(name.as_ref(), store(provider))
            .map_err(MakFailure::from_cng)?;
        public_key(&point).ok_or(MakFailure::KeyMismatch)
    }

    fn sign(
        &self,
        name: &MakKeyName,
        provider: MakKeyProvider,
        expected_thumbprint: &str,
        message: &[u8],
    ) -> Result<EcdsaSignature, MakFailure> {
        let accept = |point: &cng::MakPublicPoint| {
            thumbprint_of(point).as_deref() == Some(expected_thumbprint)
        };
        cng::sign_with_machine_key(name.as_ref(), store(provider), &accept, message)
            .map(|signature| EcdsaSignature::from_bytes(&signature))
            .map_err(MakFailure::from_cng)
    }

    fn delete(&self, name: &MakKeyName, provider: MakKeyProvider) -> Result<bool, MakFailure> {
        cng::delete_machine_key(name.as_ref(), store(provider)).map_err(MakFailure::from_cng)
    }
}

#[cfg(test)]
pub(in crate::enrollment) mod fake {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;
    use crate::enrollment::mak::MakSigner;

    pub(in crate::enrollment) struct FakeMakProvider {
        pub(in crate::enrollment) supported: bool,
        pub(in crate::enrollment) tpm: bool,
        pub(in crate::enrollment) create_failure: Option<MakFailure>,
        pub(in crate::enrollment) sign_failure: Option<MakFailure>,
        keys: Mutex<HashMap<String, (MakKeyProvider, u8)>>,
        next_scalar: Mutex<u8>,
        signatures: AtomicUsize,
    }

    impl FakeMakProvider {
        pub(in crate::enrollment) fn new() -> Self {
            Self {
                supported: true,
                tpm: true,
                create_failure: None,
                sign_failure: None,
                keys: Mutex::new(HashMap::new()),
                next_scalar: Mutex::new(0x41),
                signatures: AtomicUsize::new(0),
            }
        }

        fn signer(scalar: u8) -> MakSigner {
            MakSigner::from_test_scalar([scalar; 32])
        }

        fn stored(&self, name: &MakKeyName) -> Result<(MakKeyProvider, u8), MakFailure> {
            self.keys
                .lock()
                .ok()
                .and_then(|keys| keys.get(name.as_ref()).copied())
                .ok_or(MakFailure::NotFound)
        }

        pub(in crate::enrollment) fn signatures(&self) -> usize {
            self.signatures.load(Ordering::SeqCst)
        }

        pub(in crate::enrollment) fn names(&self) -> Vec<String> {
            let mut names: Vec<String> = self
                .keys
                .lock()
                .map(|keys| keys.keys().cloned().collect())
                .unwrap_or_default();
            names.sort();
            names
        }

        pub(in crate::enrollment) fn insert(
            &self,
            name: &MakKeyName,
            provider: MakKeyProvider,
            scalar: u8,
        ) -> MakPublicKey {
            if let Ok(mut keys) = self.keys.lock() {
                keys.insert(name.as_ref().to_string(), (provider, scalar));
            }
            Self::signer(scalar).public_key().unwrap_or_else(|| {
                panic!("the fake MAK scalar {scalar} does not give a public key")
            })
        }
    }

    impl MakProvider for FakeMakProvider {
        fn supported(&self) -> bool {
            self.supported
        }

        fn create(&self, name: &MakKeyName, require_tpm: bool) -> Result<CreatedMak, MakFailure> {
            if !self.supported {
                return Err(MakFailure::Unsupported);
            }
            if let Some(failure) = self.create_failure {
                return Err(failure);
            }
            if require_tpm && !self.tpm {
                return Err(MakFailure::TpmUnavailable);
            }
            if self
                .keys
                .lock()
                .map(|keys| keys.contains_key(name.as_ref()))
                .unwrap_or(true)
            {
                return Err(MakFailure::Exists);
            }
            let scalar = {
                let mut next = self
                    .next_scalar
                    .lock()
                    .map_err(|_| MakFailure::Unavailable)?;
                *next = next.wrapping_add(1);
                *next
            };
            let provider = if self.tpm {
                MakKeyProvider::Platform
            } else {
                MakKeyProvider::Software
            };
            let public = self.insert(name, provider, scalar);
            Ok(CreatedMak { provider, public })
        }

        fn public(
            &self,
            name: &MakKeyName,
            provider: MakKeyProvider,
        ) -> Result<MakPublicKey, MakFailure> {
            let (stored, scalar) = self.stored(name)?;
            if stored != provider {
                return Err(MakFailure::NotFound);
            }
            Self::signer(scalar)
                .public_key()
                .ok_or(MakFailure::KeyMismatch)
        }

        fn sign(
            &self,
            name: &MakKeyName,
            provider: MakKeyProvider,
            expected_thumbprint: &str,
            message: &[u8],
        ) -> Result<EcdsaSignature, MakFailure> {
            self.signatures.fetch_add(1, Ordering::SeqCst);
            if let Some(failure) = self.sign_failure {
                return Err(failure);
            }
            let public = self.public(name, provider)?;
            if public.thumbprint() != expected_thumbprint {
                return Err(MakFailure::KeyMismatch);
            }
            let (_, scalar) = self.stored(name)?;
            Ok(Self::signer(scalar).sign_signature(message))
        }

        fn delete(&self, name: &MakKeyName, provider: MakKeyProvider) -> Result<bool, MakFailure> {
            let mut keys = self.keys.lock().map_err(|_| MakFailure::Unavailable)?;
            match keys.get(name.as_ref()) {
                Some((stored, _)) if *stored == provider => {
                    keys.remove(name.as_ref());
                    Ok(true)
                }
                Some(_) | None => Ok(false),
            }
        }
    }
}

#[cfg(all(test, target_os = "windows"))]
mod cng_tests {
    use super::*;

    struct DeleteOnDrop(MakKeyName, MakKeyProvider);

    impl Drop for DeleteOnDrop {
        fn drop(&mut self) {
            let _ = SystemMakProvider.delete(&self.0, self.1);
        }
    }

    #[test]
    #[ignore = "creates and deletes a real machine attestation key; run on an elevated Windows CI runner"]
    fn mak_cng_engine_round_trip_signs_verifiable_es256() {
        let Some(name) = new_key_name("7e570000-0000-4000-8000-000000000000") else {
            panic!("a key name could not be generated");
        };
        let provider = SystemMakProvider;
        let created = provider.create(&name, false).expect("create");
        let _cleanup = DeleteOnDrop(name.clone(), created.provider);
        let message = b"ellmgate-mak-cng-integration";
        let thumbprint = created.public.thumbprint();
        let signature = provider
            .sign(&name, created.provider, &thumbprint, message)
            .expect("sign");
        assert!(created.public.verify(signature.as_ref(), message));
        assert!(
            !created
                .public
                .verify(signature.as_ref(), b"another message")
        );
        assert_eq!(provider.delete(&name, created.provider), Ok(true));
        assert_eq!(
            provider
                .sign(&name, created.provider, &thumbprint, message)
                .err(),
            Some(MakFailure::NotFound)
        );
    }
}
