use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use anyhow::{Result, bail};

use super::{Recovered, RecoveryPolicy, Request, run};
use crate::os_key_source::{CredentialStore, OsKeySource};
use crate::{Binding, SecureStore};

#[derive(Default)]
pub struct FakeCredentials {
    items: Mutex<BTreeMap<String, Vec<u8>>>,
    locked: AtomicBool,
    hidden: AtomicBool,
    hidden_until_store: AtomicBool,
    refuse_store: AtomicBool,
    writes: AtomicUsize,
}

impl FakeCredentials {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn items(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, Vec<u8>>> {
        self.items.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn put(&self, account: &str, secret: &[u8]) {
        self.items().insert(account.to_string(), secret.to_vec());
    }

    pub fn get(&self, account: &str) -> Option<Vec<u8>> {
        self.items().get(account).cloned()
    }

    pub fn remove(&self, account: &str) {
        self.items().remove(account);
    }

    pub fn accounts(&self) -> Vec<String> {
        self.items().keys().cloned().collect()
    }

    pub fn set_locked(&self, locked: bool) {
        self.locked.store(locked, Ordering::SeqCst);
    }

    pub fn set_hidden(&self, hidden: bool) {
        self.hidden.store(hidden, Ordering::SeqCst);
    }

    pub fn set_hidden_until_store(&self, hidden: bool) {
        self.hidden_until_store.store(hidden, Ordering::SeqCst);
    }

    pub fn set_refuse_store(&self, refuse: bool) {
        self.refuse_store.store(refuse, Ordering::SeqCst);
    }

    pub fn writes(&self) -> usize {
        self.writes.load(Ordering::SeqCst)
    }

    fn source(self: &Arc<Self>) -> Arc<OsKeySource> {
        Arc::new(OsKeySource {
            helper: None,
            fallback: Arc::clone(self) as Arc<dyn CredentialStore>,
        })
    }

    pub fn sweep_set_aside(
        self: &Arc<Self>,
        policy: &RecoveryPolicy,
        now: u64,
        cap_days: &dyn Fn(&Path, &str) -> Option<u64>,
    ) -> usize {
        crate::recovery_sweep::sweep_with(policy, now, self.source().as_ref(), cap_days)
    }

    pub fn open_recovering_then<T>(
        self: &Arc<Self>,
        root: PathBuf,
        binding: Binding,
        policy: &RecoveryPolicy,
        now: u64,
        then: impl FnMut(SecureStore) -> Result<T>,
    ) -> Result<Recovered<T>> {
        let source = self.source();
        run(
            Request {
                root,
                binding,
                policy,
                source,
                now,
            },
            then,
        )
    }

    pub fn open_recovering(
        self: &Arc<Self>,
        root: PathBuf,
        binding: Binding,
        policy: &RecoveryPolicy,
        now: u64,
    ) -> Result<Recovered<SecureStore>> {
        self.open_recovering_then(root, binding, policy, now, Ok)
    }

    fn refuse_when_locked(&self) -> Result<()> {
        if self.locked.load(Ordering::SeqCst) {
            bail!("the fake operating-system credential store is locked")
        }
        Ok(())
    }
}

impl CredentialStore for FakeCredentials {
    fn load(&self, account: &str) -> Result<Option<Vec<u8>>> {
        self.refuse_when_locked()?;
        if self.hidden.load(Ordering::SeqCst) || self.hidden_until_store.load(Ordering::SeqCst) {
            return Ok(None);
        }
        Ok(self.get(account))
    }

    fn store(&self, account: &str, secret: &[u8]) -> Result<()> {
        self.refuse_when_locked()?;
        if self.refuse_store.load(Ordering::SeqCst) {
            bail!("the fake operating-system credential store refused the write")
        }
        self.writes.fetch_add(1, Ordering::SeqCst);
        self.hidden_until_store.store(false, Ordering::SeqCst);
        self.put(account, secret);
        Ok(())
    }

    fn delete(&self, account: &str) -> Result<()> {
        self.refuse_when_locked()?;
        self.writes.fetch_add(1, Ordering::SeqCst);
        self.remove(account);
        Ok(())
    }
}
