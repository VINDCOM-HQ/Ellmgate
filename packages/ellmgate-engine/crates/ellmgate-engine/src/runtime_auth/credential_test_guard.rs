use super::{ActiveCredential, credential, credential_test_lock};

pub struct CredentialTestGuard {
    previous: Option<ActiveCredential>,
    _lock: std::sync::MutexGuard<'static, ()>,
}

impl CredentialTestGuard {
    #[must_use]
    pub fn new() -> Self {
        let lock = credential_test_lock();
        let previous = credential().write().ok().and_then(|mut slot| slot.take());
        Self {
            previous,
            _lock: lock,
        }
    }
}

impl Default for CredentialTestGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for CredentialTestGuard {
    fn drop(&mut self) {
        if let Ok(mut slot) = credential().write() {
            *slot = self.previous.take();
        }
    }
}
