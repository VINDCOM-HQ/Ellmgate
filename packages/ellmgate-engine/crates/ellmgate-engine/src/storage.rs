use std::path::PathBuf;
use std::sync::OnceLock;
use std::sync::{Arc, RwLock};

use anyhow::{Result, anyhow, bail};
use ellmgate_engine_store::{FaultLatch, FilesystemProbe, StoreError};
use ellmgate_local_storage::{Binding, SecureStore};
use serde::{Deserialize, Serialize};

use crate::store::sqlite::{self, OpenOptions, SqliteRepository};
use crate::store::{RepoError, RepoResult, Repository};

mod fault_log;
#[cfg(any(test, feature = "testing"))]
#[path = "storage/support_tests.rs"]
mod test_support;

pub(crate) use fault_log::{report_store_fault, report_store_refusal};

pub(crate) const STORAGE_DIR: &str = "storage";
pub(crate) const LOCAL_NAMESPACE: &str = "local";
pub(crate) const IDENTITIES_DIR: &str = "identities";
const TREE_CAPTURE_DIR: &str = "tree-capture";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct StorageBinding {
    pub tenant_id: String,
    pub issuer: String,
    pub subject: String,
}

struct Opened {
    repository: Arc<SqliteRepository>,
    namespace: String,
    fault: Arc<FaultLatch>,
    _secure: SecureStore,
}

enum StorageState {
    Local(Opened),
    Enterprise {
        opened: Option<Opened>,
        binding: Option<StorageBinding>,
        locked: bool,
    },
}

#[derive(Clone)]
pub struct Storage {
    root: PathBuf,
    state: Arc<RwLock<StorageState>>,
    probe: Option<FilesystemProbe>,
}

fn open_namespace(
    secure: &SecureStore,
    namespace: String,
    probe: Option<FilesystemProbe>,
) -> Result<Opened> {
    sqlite::check_compatible(secure)?;
    let fault = Arc::new(FaultLatch::new());
    let repository = sqlite::open(
        secure,
        OpenOptions {
            fault: fault.clone(),
            probe,
        },
    )?;
    Ok(Opened {
        repository: Arc::new(repository),
        namespace,
        fault,
        _secure: secure.clone(),
    })
}

impl Storage {
    pub fn requires_identity(&self) -> bool {
        self.state
            .read()
            .map(|state| matches!(*state, StorageState::Enterprise { .. }))
            .unwrap_or(true)
    }

    pub fn identity_conflicts(&self, candidate: &StorageBinding) -> Result<bool> {
        let state = self
            .state
            .read()
            .map_err(|_| anyhow!("local storage identity state is unavailable"))?;
        Ok(matches!(
            &*state,
            StorageState::Enterprise {
                binding: Some(current),
                ..
            } if current != candidate
        ))
    }

    pub fn resolve() -> Result<Self> {
        static PROCESS_STORAGE: OnceLock<Storage> = OnceLock::new();
        if let Some(storage) = PROCESS_STORAGE.get() {
            return Ok(storage.clone());
        }
        let storage = Self::process_storage()?;
        let _ = PROCESS_STORAGE.set(storage.clone());
        Ok(PROCESS_STORAGE.get().cloned().unwrap_or(storage))
    }

    #[cfg(not(any(test, feature = "testing")))]
    fn process_storage() -> Result<Self> {
        let data = data_dir();
        crate::storage_recovery::sweep_set_aside(&data);
        let root = data.join(STORAGE_DIR);
        if crate::bot_mode::current().is_bot() || configured_enterprise_mode() {
            Ok(Self::enterprise_at(root))
        } else {
            Self::local_at(root, local_os_user()?)
        }
    }

    #[cfg(all(feature = "testing", not(test)))]
    fn process_storage() -> Result<Self> {
        let data = crate::test_store::process_root("storage");
        crate::storage_recovery::sweep_set_aside(&data);
        let root = data.join(STORAGE_DIR);
        if crate::bot_mode::current().is_bot() || configured_enterprise_mode() {
            return Ok(Self::enterprise_at(root));
        }
        let secure = SecureStore::open_with_key(
            root.join(LOCAL_NAMESPACE),
            Binding::local(String::from("test-user"))?,
            [0x5d; 32],
        )?;
        Self::local_with(root, &secure, None)
    }

    #[cfg(test)]
    fn process_storage() -> Result<Self> {
        let root = std::env::temp_dir()
            .join(format!(
                "ellmgate-engine-test-storage-{}",
                std::process::id()
            ))
            .join(STORAGE_DIR);
        let secure = SecureStore::open_with_key(
            root.join(LOCAL_NAMESPACE),
            Binding::local(String::from("test-user"))?,
            [0x5d; 32],
        )?;
        Self::local_with(root, &secure, None)
    }

    #[cfg(test)]
    pub(crate) fn root(&self) -> &std::path::Path {
        &self.root
    }

    pub fn enterprise_at(root: PathBuf) -> Self {
        Self {
            root,
            state: Arc::new(RwLock::new(StorageState::Enterprise {
                opened: None,
                binding: None,
                locked: true,
            })),
            probe: None,
        }
    }

    pub fn local_at(root: PathBuf, os_user: String) -> Result<Self> {
        crate::storage_recovery::open_then(
            root.join(LOCAL_NAMESPACE),
            Binding::local(os_user)?,
            "sessions",
            |secure| Self::local_with(root.clone(), &secure, None),
        )
    }

    fn local_with(
        root: PathBuf,
        secure: &SecureStore,
        probe: Option<FilesystemProbe>,
    ) -> Result<Self> {
        let opened = open_namespace(secure, LOCAL_NAMESPACE.to_owned(), probe)?;
        Ok(Self {
            root,
            state: Arc::new(RwLock::new(StorageState::Local(opened))),
            probe,
        })
    }

    pub fn bind_identity(&self, binding: StorageBinding) -> Result<()> {
        let secure_binding = Binding::enterprise(
            binding.tenant_id.clone(),
            binding.issuer.clone(),
            binding.subject.clone(),
        )?;
        let mut state = self
            .state
            .write()
            .map_err(|_| anyhow!("local storage identity state is unavailable"))?;
        match &mut *state {
            StorageState::Local(_) => bail!(
                "cannot bind an enterprise identity to Community local storage; restart in configured enterprise mode"
            ),
            StorageState::Enterprise {
                opened,
                binding: current,
                locked,
            } => {
                if let Some(current) = current
                    && current != &binding
                {
                    bail!(
                        "local storage is already bound to a different enterprise identity; restart Ellmgate before changing identity"
                    )
                }
                if opened.is_none() {
                    let namespace = secure_binding.namespace()?;
                    *opened = Some(open_identity_namespace(
                        self.root.join(IDENTITIES_DIR).join(&namespace),
                        secure_binding,
                        namespace,
                        self.probe,
                    )?);
                }
                *current = Some(binding);
                *locked = false;
                Ok(())
            }
        }
    }

    pub fn bound_identity(&self) -> Option<StorageBinding> {
        let state = self.state.read().ok()?;
        match &*state {
            StorageState::Enterprise { binding, .. } => binding.clone(),
            StorageState::Local(_) => None,
        }
    }

    pub fn lock_identity(&self) -> Result<()> {
        let mut state = self
            .state
            .write()
            .map_err(|_| anyhow!("local storage identity state is unavailable"))?;
        if let StorageState::Enterprise { locked, .. } = &mut *state {
            *locked = true;
        }
        Ok(())
    }

    pub fn ensure_access(&self) -> Result<()> {
        self.repository().map(drop).map_err(anyhow::Error::from)
    }

    pub(crate) fn repository(&self) -> RepoResult<Arc<dyn Repository>> {
        self.opened(|opened| opened.repository.clone() as Arc<dyn Repository>)
    }

    pub fn tree_capture_root(&self) -> Result<PathBuf> {
        let namespace = self.opened(|opened| opened.namespace.clone())?;
        Ok(self.root.join(TREE_CAPTURE_DIR).join(namespace))
    }

    fn opened<T>(&self, read: impl FnOnce(&Opened) -> T) -> RepoResult<T> {
        let state = self.state.read().map_err(|_| RepoError::Unavailable)?;
        let current = match &*state {
            StorageState::Local(opened) => Some(opened),
            StorageState::Enterprise { opened, .. } => opened.as_ref(),
        };
        if let Some(fault) = current.map(|opened| &opened.fault)
            && fault.is_faulted()
        {
            report_store_refusal("access", fault);
            return Err(RepoError::Store(StoreError::Faulted {
                table: fault.table(),
            }));
        }
        match &*state {
            StorageState::Local(opened) => Ok(read(opened)),
            StorageState::Enterprise {
                opened: Some(opened),
                locked: false,
                ..
            } => Ok(read(opened)),
            StorageState::Enterprise { .. } => Err(RepoError::Locked),
        }
    }
}

#[cfg(any(test, feature = "testing"))]
fn open_identity_namespace(
    root: PathBuf,
    binding: Binding,
    namespace: String,
    probe: Option<FilesystemProbe>,
) -> Result<Opened> {
    let secure = SecureStore::open_with_key(root, binding, [0x5a; 32])?;
    open_namespace(&secure, namespace, probe)
}

#[cfg(not(any(test, feature = "testing")))]
fn open_identity_namespace(
    root: PathBuf,
    binding: Binding,
    namespace: String,
    probe: Option<FilesystemProbe>,
) -> Result<Opened> {
    crate::storage_recovery::open_then(root, binding, "identity-sessions", |secure| {
        open_namespace(&secure, namespace.clone(), probe)
    })
}

#[cfg(not(test))]
fn configured_enterprise_mode() -> bool {
    let configured_env = crate::config::development_env("ELLMGATE_ADMIN_CONSOLE_URL")
        .is_some_and(|value| !value.trim().is_empty());
    let enrolled = crate::enrollment::console::managed_dir().is_some_and(|dir| {
        dir.join(crate::enrollment::console::ENROLLMENT_CONFIG_FILE)
            .exists()
    });
    configured_env
        || enrolled
        || crate::enrollment::enrolled_console::managed_without_configuration()
}

#[cfg(not(any(test, feature = "testing")))]
fn local_os_user() -> Result<String> {
    crate::config::os_account_name().ok_or_else(|| {
        anyhow!("cannot establish the operating-system user for Community local storage")
    })
}

pub fn data_dir() -> PathBuf {
    crate::config::user_layout().root
}

#[cfg(test)]
#[path = "storage_tests.rs"]
mod tests;
