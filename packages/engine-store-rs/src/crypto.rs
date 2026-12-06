use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use hkdf::Hkdf;
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::error::{StoreError, StoreResult};

pub const ROW_MAGIC: &[u8; 8] = b"ELMGROW1";
pub const ROW_KEY_INFO: &[u8] = b"ellmgate.store1.row";
pub const NONCE_LEN: usize = 12;
pub const ROOT_ID_LEN: usize = 32;

pub struct StoreKey(Zeroizing<[u8; 32]>);

impl StoreKey {
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self(Zeroizing::new(bytes))
    }

    pub fn from_slice(bytes: &[u8]) -> StoreResult<Self> {
        let array: [u8; 32] = bytes
            .try_into()
            .map_err(|_| StoreError::InvalidInput("the store key must be 32 bytes"))?;
        Ok(Self::from_bytes(array))
    }
}

pub struct RowCipher {
    key: StoreKey,
    root_id: [u8; ROOT_ID_LEN],
    binding: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RowContext<'a> {
    pub table: &'a str,
    pub id: &'a str,
    pub rv: u64,
    pub body_version: u16,
}

impl RowCipher {
    pub fn new(key: StoreKey, root_id: [u8; ROOT_ID_LEN], binding: Vec<u8>) -> Self {
        Self {
            key,
            root_id,
            binding,
        }
    }

    pub fn row_key(&self, table: &str, id: &str) -> StoreResult<Zeroizing<[u8; 32]>> {
        let info = row_key_info(table, id);
        let hkdf = Hkdf::<Sha256>::new(Some(&self.root_id), self.key.0.as_slice());
        let mut output = Zeroizing::new([0u8; 32]);
        hkdf.expand(&info, output.as_mut_slice())
            .map_err(|_| StoreError::InvalidInput("row key derivation failed"))?;
        Ok(output)
    }

    pub fn row_aad(&self, row: RowContext<'_>) -> Vec<u8> {
        let mut aad = Vec::with_capacity(
            ROW_MAGIC.len()
                + ROOT_ID_LEN
                + self.binding.len()
                + row.table.len()
                + row.id.len()
                + 32,
        );
        aad.extend_from_slice(ROW_MAGIC);
        aad.extend_from_slice(&self.root_id);
        push_prefixed(&mut aad, &self.binding);
        push_prefixed(&mut aad, row.table.as_bytes());
        push_prefixed(&mut aad, row.id.as_bytes());
        aad.extend_from_slice(&row.rv.to_be_bytes());
        aad.extend_from_slice(&row.body_version.to_be_bytes());
        aad
    }

    pub fn seal_row(&self, row: RowContext<'_>, plaintext: &[u8]) -> StoreResult<Vec<u8>> {
        let cipher = self.cipher(row)?;
        let mut nonce = [0u8; NONCE_LEN];
        getrandom::getrandom(&mut nonce)
            .map_err(|_| StoreError::Io("the random source is unavailable".to_owned()))?;
        let aad = self.row_aad(row);
        let ciphertext = cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext,
                    aad: &aad,
                },
            )
            .map_err(|_| StoreError::InvalidInput("row encryption failed"))?;
        let mut sealed = Vec::with_capacity(ROW_MAGIC.len() + NONCE_LEN + ciphertext.len());
        sealed.extend_from_slice(ROW_MAGIC);
        sealed.extend_from_slice(&nonce);
        sealed.extend_from_slice(&ciphertext);
        Ok(sealed)
    }

    pub fn open_row(&self, row: RowContext<'_>, sealed: &[u8]) -> StoreResult<Zeroizing<Vec<u8>>> {
        let header = ROW_MAGIC.len() + NONCE_LEN;
        if sealed.len() < header || &sealed[..ROW_MAGIC.len()] != ROW_MAGIC {
            return Err(faulted(row.table));
        }
        let cipher = self.cipher(row)?;
        let aad = self.row_aad(row);
        cipher
            .decrypt(
                Nonce::from_slice(&sealed[ROW_MAGIC.len()..header]),
                Payload {
                    msg: &sealed[header..],
                    aad: &aad,
                },
            )
            .map(Zeroizing::new)
            .map_err(|_| faulted(row.table))
    }

    fn cipher(&self, row: RowContext<'_>) -> StoreResult<Aes256Gcm> {
        let key = self.row_key(row.table, row.id)?;
        Aes256Gcm::new_from_slice(key.as_slice())
            .map_err(|_| StoreError::InvalidInput("row key length is invalid"))
    }
}

fn faulted(table: &str) -> StoreError {
    StoreError::Faulted {
        table: Some(table.to_owned()),
    }
}

fn row_key_info(table: &str, id: &str) -> Zeroizing<Vec<u8>> {
    let mut info = Zeroizing::new(Vec::with_capacity(
        ROW_KEY_INFO.len() + table.len() + id.len() + 2,
    ));
    info.extend_from_slice(ROW_KEY_INFO);
    info.push(0);
    info.extend_from_slice(table.as_bytes());
    info.push(0);
    info.extend_from_slice(id.as_bytes());
    info
}

fn push_prefixed(target: &mut Vec<u8>, bytes: &[u8]) {
    let length = u32::try_from(bytes.len()).unwrap_or(u32::MAX);
    target.extend_from_slice(&length.to_be_bytes());
    target.extend_from_slice(bytes);
}
