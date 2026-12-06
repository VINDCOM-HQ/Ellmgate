use anyhow::{Result, anyhow, bail};

use super::{ActiveCredential, credential, drop_credential};
use crate::storage::{Storage, StorageBinding};

pub fn install_bound_credential(
    storage: &Storage,
    bearer: &str,
    binding: StorageBinding,
    expires_at_ms: u64,
) -> Result<()> {
    if !super::valid_bearer(bearer) {
        drop_credential();
        bail!("the credential is malformed")
    }
    if storage.identity_conflicts(&binding)? {
        drop_credential();
        bail!("this worker serves one user only")
    }
    storage.bind_identity(binding)?;
    let mut slot = credential()
        .write()
        .map_err(|_| anyhow!("the credential store is unavailable"))?;
    *slot = Some(ActiveCredential {
        bearer: bearer.to_string(),
        expires_at_ms,
    });
    Ok(())
}

#[cfg(test)]
#[path = "bound_credential_tests.rs"]
mod tests;
