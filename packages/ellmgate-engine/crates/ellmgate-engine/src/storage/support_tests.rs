use std::path::PathBuf;
use std::sync::{Arc, RwLock};

use ellmgate_engine_store::{FilesystemKind, StoreResult};
use ellmgate_local_storage::recovery::testing::FakeCredentials;
use ellmgate_local_storage::{Binding, Recovered, RecoveryPolicy, SecureStore};

use super::{
    IDENTITIES_DIR, LOCAL_NAMESPACE, Storage, StorageBinding, StorageState, open_namespace,
};

fn local_probe(_: &std::path::Path) -> StoreResult<FilesystemKind> {
    Ok(FilesystemKind::Local)
}

impl Storage {
    pub fn at(root: PathBuf) -> Self {
        let binding = Binding::local(String::from("ellmgate-test-user")).unwrap();
        let secure =
            SecureStore::open_with_key(root.join(LOCAL_NAMESPACE), binding, [0x5a; 32]).unwrap();
        Self::local_with(root, &secure, Some(local_probe)).unwrap()
    }

    pub fn recovering_at(
        root: PathBuf,
        user_root: PathBuf,
        credentials: &Arc<FakeCredentials>,
        now: u64,
    ) -> anyhow::Result<Recovered<Self>> {
        let binding = Binding::local(String::from("ellmgate-test-user"))?;
        let policy = RecoveryPolicy::user_scope(user_root).with_machine_roots(Vec::new());
        credentials.open_recovering_then(
            root.join(LOCAL_NAMESPACE),
            binding,
            &policy,
            now,
            |secure| Self::local_with(root.clone(), &secure, Some(local_probe)),
        )
    }

    pub fn recovering_identity_at(
        root: PathBuf,
        user_root: PathBuf,
        credentials: &Arc<FakeCredentials>,
        now: u64,
        identity: StorageBinding,
    ) -> anyhow::Result<Recovered<Self>> {
        let binding = Binding::enterprise(
            identity.tenant_id.clone(),
            identity.issuer.clone(),
            identity.subject.clone(),
        )?;
        let namespace = binding.namespace()?;
        let policy = RecoveryPolicy::user_scope(user_root).with_machine_roots(Vec::new());
        let opened = credentials.open_recovering_then(
            root.join(IDENTITIES_DIR).join(&namespace),
            binding,
            &policy,
            now,
            |secure| open_namespace(&secure, namespace.clone(), Some(local_probe)),
        )?;
        let storage = Self {
            root,
            state: Arc::new(RwLock::new(StorageState::Enterprise {
                opened: Some(opened.value),
                binding: Some(identity),
                locked: false,
            })),
            probe: Some(local_probe),
        };
        Ok(Recovered {
            value: storage,
            recovery: opened.recovery,
        })
    }
}
