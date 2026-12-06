use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{Result, anyhow, bail};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use zeroize::{Zeroize, Zeroizing};

const WRAP_MAGIC: &[u8; 8] = b"ELMGDK01";
const KEK_ID_LABEL: &[u8] = b"ellmgate-kek-id-v1";
const WRAP_AAD_LABEL: &[u8] = b"ellmgate-dek-wrap-v1";
pub(crate) const KEK_ID_LEN: usize = 8;
const NONCE_LEN: usize = 12;
const HEADER_LEN: usize = WRAP_MAGIC.len() + KEK_ID_LEN;
const ENVELOPE_LEN: usize = HEADER_LEN + NONCE_LEN + 32 + 16;
const UNWRAP_FAILED: &str =
    "the wrapped storage key is corrupted or was not wrapped for this account; refusing to use it";

pub(crate) struct Kek {
    key: Zeroizing<[u8; 32]>,
    pub(crate) id: [u8; KEK_ID_LEN],
}

impl Kek {
    pub(crate) fn new(key: Zeroizing<[u8; 32]>) -> Self {
        let id = kek_id(&key);
        Self { key, id }
    }

    fn cipher(&self) -> Result<Aes256Gcm> {
        Aes256Gcm::new_from_slice(self.key.as_slice())
            .map_err(|_| anyhow!("invalid key-encryption key"))
    }
}

fn kek_id(key: &[u8; 32]) -> [u8; KEK_ID_LEN] {
    let mut id = [0u8; KEK_ID_LEN];
    if let Ok(mut mac) = <Hmac<Sha256> as Mac>::new_from_slice(key) {
        mac.update(KEK_ID_LABEL);
        let mut output = mac.finalize().into_bytes();
        id.copy_from_slice(&output[..KEK_ID_LEN]);
        output.as_mut_slice().zeroize();
    }
    id
}

pub(crate) fn validate_account(account: &str) -> Result<()> {
    if account.len() != 64 || !account.chars().all(|value| value.is_ascii_hexdigit()) {
        bail!("that is not an Ellmgate local storage key account")
    }
    Ok(())
}

fn aad(header: &[u8], account: &str) -> Vec<u8> {
    [header, WRAP_AAD_LABEL, b"\0".as_slice(), account.as_bytes()].concat()
}

pub(crate) fn wrap_dek(kek: &Kek, account: &str, dek: &[u8; 32]) -> Result<Vec<u8>> {
    validate_account(account)?;
    let header = [WRAP_MAGIC.as_slice(), kek.id.as_slice()].concat();
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut nonce)
        .map_err(|_| anyhow!("could not generate a key wrapping nonce"))?;
    let ciphertext = kek
        .cipher()?
        .encrypt(
            Nonce::from_slice(&nonce),
            Payload {
                msg: dek,
                aad: &aad(&header, account),
            },
        )
        .map_err(|_| anyhow!("could not wrap the storage key"))?;
    Ok([header.as_slice(), nonce.as_slice(), ciphertext.as_slice()].concat())
}

pub(crate) fn envelope_kek_id(envelope: &[u8]) -> Result<[u8; KEK_ID_LEN]> {
    if envelope.len() != ENVELOPE_LEN || !envelope.starts_with(WRAP_MAGIC) {
        bail!(UNWRAP_FAILED)
    }
    envelope[WRAP_MAGIC.len()..HEADER_LEN]
        .try_into()
        .map_err(|_| anyhow!(UNWRAP_FAILED))
}

pub(crate) fn unwrap_dek(kek: &Kek, account: &str, envelope: &[u8]) -> Result<Zeroizing<[u8; 32]>> {
    validate_account(account)?;
    if envelope_kek_id(envelope)? != kek.id {
        bail!("the storage key was wrapped under a different key-encryption key")
    }
    let (header, rest) = envelope.split_at(HEADER_LEN);
    let (nonce, ciphertext) = rest.split_at(NONCE_LEN);
    let plaintext = Zeroizing::new(
        kek.cipher()?
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ciphertext,
                    aad: &aad(header, account),
                },
            )
            .map_err(|_| anyhow!(UNWRAP_FAILED))?,
    );
    let mut dek = Zeroizing::new([0u8; 32]);
    if plaintext.len() != dek.len() {
        bail!(UNWRAP_FAILED)
    }
    dek.copy_from_slice(&plaintext);
    if *dek == [0u8; 32] {
        bail!(UNWRAP_FAILED)
    }
    Ok(dek)
}
