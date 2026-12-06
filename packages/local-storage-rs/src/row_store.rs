use anyhow::{Result, anyhow};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::SecureStore;

const ROW_STORE_KEY_INFO: &[u8] = b"ellmgate.store1.key";

pub struct RowStoreMaterial {
    pub key: Zeroizing<[u8; 32]>,
    pub root_id: [u8; 32],
    pub binding: Vec<u8>,
}

impl SecureStore {
    pub fn row_store_material(&self) -> Result<RowStoreMaterial> {
        Ok(RowStoreMaterial {
            key: derive(&self.root_id, self.key.as_slice(), ROW_STORE_KEY_INFO)?,
            root_id: self.root_id,
            binding: self.binding.stable_bytes()?,
        })
    }

    pub fn root(&self) -> &std::path::Path {
        &self.root
    }
}

fn derive(salt: &[u8], ikm: &[u8], info: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    let unavailable = || anyhow!("could not derive the session store key");
    let mut extract = <Hmac<Sha256> as Mac>::new_from_slice(salt).map_err(|_| unavailable())?;
    extract.update(ikm);
    let mut prk = Zeroizing::new([0u8; 32]);
    prk.copy_from_slice(&extract.finalize().into_bytes());
    let mut expand =
        <Hmac<Sha256> as Mac>::new_from_slice(prk.as_slice()).map_err(|_| unavailable())?;
    expand.update(info);
    expand.update(&[1]);
    let mut key = Zeroizing::new([0u8; 32]);
    key.copy_from_slice(&expand.finalize().into_bytes());
    Ok(key)
}

#[cfg(test)]
#[path = "row_store_tests.rs"]
mod tests;
