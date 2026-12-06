use aes_gcm::aead::{Aead, Payload};
use aes_gcm::{Aes256Gcm, KeyInit, Nonce};
use anyhow::{Context, Result, anyhow};
use hkdf::Hkdf;
use rand::RngCore;
use secrecy::{ExposeSecret, SecretString};
use sha2::Sha256;
use zeroize::{Zeroize, ZeroizeOnDrop};

use crate::ids::{TenantId, UserId};

const AES_KEY_LEN: usize = 32;
const NONCE_LEN: usize = 12;
const TENANT_INFO: &[u8] = b"ibgw-tenant-dek-v1";
const USER_INFO: &[u8] = b"ibgw-user-content-v1";
const SUBJECT_WRAP_INFO: &[u8] = b"ibgw-subject-dek-wrap-v1";

pub mod aad {
    pub const SESSION_TITLE: &[u8] = b"ibgw/session/title/v1";
    pub const SESSION_TAGS: &[u8] = b"ibgw/session/tags/v1";
    pub const FOLDER_NAME: &[u8] = b"ibgw/folder/name/v1";
    pub const MESSAGE_CONTENT: &[u8] = b"ibgw/message/content/v1";
    pub const TURN_PARAMETERS: &[u8] = b"ibgw/message/turn-parameters/v1";
    pub const ATTACHMENT: &[u8] = b"ibgw/attachment/v1";
    pub const TOOL_EVENT: &[u8] = b"ibgw/tool_event/v1";
    pub const RETRIEVAL_QUERY: &[u8] = b"ibgw/retrieval/query/v1";
    pub const DEK_WRAP: &[u8] = b"ibgw/keystore/dek-wrap/v1";
}

#[derive(Debug, Clone)]
pub struct Sealed {
    pub ciphertext: Vec<u8>,
    pub nonce: [u8; NONCE_LEN],
}

#[derive(ZeroizeOnDrop)]
pub struct RootKek {
    bytes: [u8; 32],
}

impl RootKek {
    pub fn from_secret(secret: &SecretString) -> Result<Self> {
        let raw = secret.expose_secret();
        if raw.len() < 32 {
            return Err(anyhow!("root KEK must be at least 32 bytes"));
        }
        let hk = Hkdf::<Sha256>::new(Some(b"ibgw-root-kek-v1"), raw.as_bytes());
        let mut bytes = [0u8; 32];
        hk.expand(b"root", &mut bytes)
            .map_err(|e| anyhow!("root KEK expand failed: {e}"))?;
        Ok(Self { bytes })
    }
}

#[derive(ZeroizeOnDrop)]
struct UserKey {
    bytes: [u8; AES_KEY_LEN],
}

fn derive_tenant_dek(root: &RootKek, tenant: TenantId) -> Result<[u8; AES_KEY_LEN]> {
    let hk = Hkdf::<Sha256>::new(Some(tenant.as_uuid().as_bytes()), &root.bytes);
    let mut out = [0u8; AES_KEY_LEN];
    hk.expand(TENANT_INFO, &mut out)
        .map_err(|e| anyhow!("tenant DEK derive: {e}"))?;
    Ok(out)
}

fn derive_user_key(root: &RootKek, tenant: TenantId, user: UserId) -> Result<UserKey> {
    let mut tenant_dek = derive_tenant_dek(root, tenant)?;
    let hk = Hkdf::<Sha256>::new(Some(user.as_uuid().as_bytes()), &tenant_dek);
    let mut bytes = [0u8; AES_KEY_LEN];
    hk.expand(USER_INFO, &mut bytes)
        .map_err(|e| anyhow!("user key derive: {e}"))?;
    tenant_dek.zeroize();
    Ok(UserKey { bytes })
}

pub fn seal(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    aad: &[u8],
    plaintext: &[u8],
) -> Result<Sealed> {
    let key = derive_user_key(root, tenant, user)?;
    let cipher = Aes256Gcm::new_from_slice(&key.bytes).map_err(|e| anyhow!("cipher init: {e}"))?;

    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| anyhow!("encryption failed"))?;

    Ok(Sealed {
        ciphertext,
        nonce: nonce_bytes,
    })
}

pub fn open(
    root: &RootKek,
    tenant: TenantId,
    user: UserId,
    aad: &[u8],
    sealed: &Sealed,
) -> Result<Vec<u8>> {
    let key = derive_user_key(root, tenant, user)?;
    let cipher = Aes256Gcm::new_from_slice(&key.bytes).map_err(|e| anyhow!("cipher init: {e}"))?;
    let nonce = Nonce::from_slice(&sealed.nonce);
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: sealed.ciphertext.as_ref(),
                aad,
            },
        )
        .map_err(|_| anyhow!("decryption failed"))
        .context("decrypt")
}

#[derive(ZeroizeOnDrop)]
pub struct Dek {
    bytes: [u8; AES_KEY_LEN],
}

impl Dek {
    pub fn generate() -> Self {
        let mut bytes = [0u8; AES_KEY_LEN];
        rand::thread_rng().fill_bytes(&mut bytes);
        Self { bytes }
    }

    pub fn from_bytes(bytes: [u8; AES_KEY_LEN]) -> Self {
        Self { bytes }
    }
}

fn derive_subject_wrap_key(
    root: &RootKek,
    tenant: TenantId,
    subject: uuid::Uuid,
) -> Result<[u8; AES_KEY_LEN]> {
    let mut tenant_dek = derive_tenant_dek(root, tenant)?;
    let hk = Hkdf::<Sha256>::new(Some(subject.as_bytes()), &tenant_dek);
    let mut bytes = [0u8; AES_KEY_LEN];
    hk.expand(SUBJECT_WRAP_INFO, &mut bytes)
        .map_err(|e| anyhow!("subject wrap key derive: {e}"))?;
    tenant_dek.zeroize();
    Ok(bytes)
}

pub fn wrap_dek(
    root: &RootKek,
    tenant: TenantId,
    subject: uuid::Uuid,
    dek: &Dek,
) -> Result<Sealed> {
    let mut wrap_key = derive_subject_wrap_key(root, tenant, subject)?;
    let cipher = Aes256Gcm::new_from_slice(&wrap_key).map_err(|e| anyhow!("cipher init: {e}"))?;
    wrap_key.zeroize();

    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: &dek.bytes,
                aad: aad::DEK_WRAP,
            },
        )
        .map_err(|_| anyhow!("dek wrap failed"))?;
    Ok(Sealed {
        ciphertext,
        nonce: nonce_bytes,
    })
}

pub fn unwrap_dek(
    root: &RootKek,
    tenant: TenantId,
    subject: uuid::Uuid,
    sealed: &Sealed,
) -> Result<Dek> {
    let mut wrap_key = derive_subject_wrap_key(root, tenant, subject)?;
    let cipher = Aes256Gcm::new_from_slice(&wrap_key).map_err(|e| anyhow!("cipher init: {e}"))?;
    wrap_key.zeroize();
    let nonce = Nonce::from_slice(&sealed.nonce);
    let plaintext = cipher
        .decrypt(
            nonce,
            Payload {
                msg: sealed.ciphertext.as_ref(),
                aad: aad::DEK_WRAP,
            },
        )
        .map_err(|_| anyhow!("dek unwrap failed"))?;
    if plaintext.len() != AES_KEY_LEN {
        return Err(anyhow!("unwrapped dek has wrong length"));
    }
    let mut bytes = [0u8; AES_KEY_LEN];
    bytes.copy_from_slice(&plaintext);
    Ok(Dek::from_bytes(bytes))
}

pub fn seal_with_dek(dek: &Dek, aad: &[u8], plaintext: &[u8]) -> Result<Sealed> {
    let cipher = Aes256Gcm::new_from_slice(&dek.bytes).map_err(|e| anyhow!("cipher init: {e}"))?;
    let mut nonce_bytes = [0u8; NONCE_LEN];
    rand::thread_rng().fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(
            nonce,
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|_| anyhow!("encryption failed"))?;
    Ok(Sealed {
        ciphertext,
        nonce: nonce_bytes,
    })
}

pub fn open_with_dek(dek: &Dek, aad: &[u8], sealed: &Sealed) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(&dek.bytes).map_err(|e| anyhow!("cipher init: {e}"))?;
    let nonce = Nonce::from_slice(&sealed.nonce);
    cipher
        .decrypt(
            nonce,
            Payload {
                msg: sealed.ciphertext.as_ref(),
                aad,
            },
        )
        .map_err(|_| anyhow!("decryption failed"))
        .context("decrypt")
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn root() -> RootKek {
        RootKek::from_secret(&SecretString::from("x".repeat(32))).expect("root kek")
    }

    #[test]
    fn dek_wrap_unwrap_and_seal_roundtrip() {
        let k = root();
        let t = TenantId::new(Uuid::new_v4());
        let subject = Uuid::new_v4();
        let dek = Dek::generate();
        let wrapped = wrap_dek(&k, t, subject, &dek).unwrap();
        let unwrapped = unwrap_dek(&k, t, subject, &wrapped).unwrap();
        let sealed = seal_with_dek(&dek, aad::MESSAGE_CONTENT, b"secret payload").unwrap();
        let opened = open_with_dek(&unwrapped, aad::MESSAGE_CONTENT, &sealed).unwrap();
        assert_eq!(opened, b"secret payload");
    }

    #[test]
    fn crypto_shred_makes_content_unrecoverable() {
        let dek = Dek::generate();
        let sealed = seal_with_dek(&dek, aad::MESSAGE_CONTENT, b"top secret").unwrap();
        let replacement = Dek::generate();
        assert!(open_with_dek(&replacement, aad::MESSAGE_CONTENT, &sealed).is_err());
    }

    #[test]
    fn kek_rotation_rewraps_dek_without_changing_content_key() {
        let old_root = root();
        let new_root =
            RootKek::from_secret(&SecretString::from("y".repeat(32))).expect("new root kek");
        let t = TenantId::new(Uuid::new_v4());
        let subject = Uuid::new_v4();

        let dek = Dek::generate();
        let content = seal_with_dek(&dek, aad::MESSAGE_CONTENT, b"long lived secret").unwrap();

        let wrapped_old = wrap_dek(&old_root, t, subject, &dek).unwrap();
        let unwrapped = unwrap_dek(&old_root, t, subject, &wrapped_old).unwrap();
        let wrapped_new = wrap_dek(&new_root, t, subject, &unwrapped).unwrap();

        let dek_after = unwrap_dek(&new_root, t, subject, &wrapped_new).unwrap();
        assert_eq!(
            open_with_dek(&dek_after, aad::MESSAGE_CONTENT, &content).unwrap(),
            b"long lived secret"
        );
        assert!(unwrap_dek(&old_root, t, subject, &wrapped_new).is_err());
    }

    #[test]
    fn dek_unwrap_rejects_wrong_subject() {
        let k = root();
        let t = TenantId::new(Uuid::new_v4());
        let dek = Dek::generate();
        let wrapped = wrap_dek(&k, t, Uuid::new_v4(), &dek).unwrap();
        assert!(unwrap_dek(&k, t, Uuid::new_v4(), &wrapped).is_err());
    }

    #[test]
    fn roundtrip_same_user() {
        let k = root();
        let t = TenantId::new(Uuid::new_v4());
        let u = UserId::new(Uuid::new_v4());
        let sealed = seal(&k, t, u, aad::MESSAGE_CONTENT, b"hello world").unwrap();
        let opened = open(&k, t, u, aad::MESSAGE_CONTENT, &sealed).unwrap();
        assert_eq!(opened, b"hello world");
    }

    #[test]
    fn different_user_cannot_decrypt() {
        let k = root();
        let t = TenantId::new(Uuid::new_v4());
        let u1 = UserId::new(Uuid::new_v4());
        let u2 = UserId::new(Uuid::new_v4());
        let sealed = seal(&k, t, u1, aad::MESSAGE_CONTENT, b"secret").unwrap();
        assert!(open(&k, t, u2, aad::MESSAGE_CONTENT, &sealed).is_err());
    }

    #[test]
    fn different_tenant_cannot_decrypt() {
        let k = root();
        let t1 = TenantId::new(Uuid::new_v4());
        let t2 = TenantId::new(Uuid::new_v4());
        let u = UserId::new(Uuid::new_v4());
        let sealed = seal(&k, t1, u, aad::MESSAGE_CONTENT, b"secret").unwrap();
        assert!(open(&k, t2, u, aad::MESSAGE_CONTENT, &sealed).is_err());
    }

    #[test]
    fn wrong_aad_cannot_decrypt() {
        let k = root();
        let t = TenantId::new(Uuid::new_v4());
        let u = UserId::new(Uuid::new_v4());
        let sealed = seal(&k, t, u, aad::SESSION_TITLE, b"a session title").unwrap();
        assert!(open(&k, t, u, aad::MESSAGE_CONTENT, &sealed).is_err());
    }

    #[test]
    fn nonce_is_unique_across_encryptions() {
        let k = root();
        let t = TenantId::new(Uuid::new_v4());
        let u = UserId::new(Uuid::new_v4());
        let a = seal(&k, t, u, aad::MESSAGE_CONTENT, b"same").unwrap();
        let b = seal(&k, t, u, aad::MESSAGE_CONTENT, b"same").unwrap();
        assert_ne!(a.nonce, b.nonce);
        assert_ne!(a.ciphertext, b.ciphertext);
    }
}
