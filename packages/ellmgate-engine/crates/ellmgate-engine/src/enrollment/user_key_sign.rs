use sha2::{Digest, Sha256};

use super::protocol::{DeviceSigningKey, ProofPurpose, thumbprint};
use super::schema::protocol::{Nonce, ProofTimestamp, Signature, Version1};
use super::schema::user_key::{
    AttestedMak, EcdsaSignature, Ed25519PublicKey, MachineAttestationRequest, MakOffer,
    MakProtection, MakPublicKey, OsAccount, RegisterReported, RegisterRequest, UserKeyProof,
};
use super::schema::wire::{CanonicalConsoleUrl, Uuid};
use super::user_key_headers::{
    AssertionInput, UnsignedUserKeyProof, assertion_message, mak_heartbeat_message,
    user_key_proof_message,
};
use super::user_key_protocol::{
    MakAttestAuthorisationInput, MakAttestInput, MakPossessionInput, RegisterFields,
    mak_attest_authorisation_message, mak_attest_message, mak_cosign_message,
    mak_possession_message, register_proof_message,
};

pub(in crate::enrollment) type MakSign<'a> = &'a dyn Fn(&[u8]) -> Option<EcdsaSignature>;

pub(crate) fn registration_notice_key_id(thumbprint: &str) -> String {
    let digest = Sha256::digest(thumbprint.as_bytes());
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x80;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = hex::encode(bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

pub(in crate::enrollment) fn sign_user_key_proof(
    key: &DeviceSigningKey,
    purpose: ProofPurpose,
    unsigned: &UnsignedUserKeyProof<'_>,
    ath: &str,
) -> Option<UserKeyProof> {
    let message = user_key_proof_message(purpose, unsigned, ath)?;
    Some(UserKeyProof {
        enrollment_id: Uuid::try_from(unsigned.enrollment_id.to_string()).ok()?,
        user_key_id: Uuid::try_from(unsigned.user_key_id.to_string()).ok()?,
        ts: ProofTimestamp::try_from(unsigned.ts).ok()?,
        nonce: Nonce::try_from(unsigned.nonce.to_string()).ok()?,
        signature: key.sign_message(&message),
    })
}

pub(in crate::enrollment) fn sign_heartbeat_attestation(
    unsigned: &UnsignedUserKeyProof<'_>,
    ath: &str,
    mak_sign: MakSign<'_>,
) -> Option<EcdsaSignature> {
    let message = mak_heartbeat_message(unsigned, ath)?;
    mak_sign(message.as_bytes())
}

pub(in crate::enrollment) fn build_register_request(
    key: &DeviceSigningKey,
    fields: &RegisterFields<'_>,
    ath: &str,
    mak_sign: Option<MakSign<'_>>,
    reported: Option<RegisterReported>,
) -> Option<RegisterRequest> {
    if key.public_key() != fields.user_key_pub {
        return None;
    }
    let proof = key.sign_message(&register_proof_message(fields, ath)?);
    let mak_cosign = match mak_sign {
        Some(sign) => Some(sign(mak_cosign_message(fields, ath)?.as_bytes())?),
        None => None,
    };
    Some(RegisterRequest {
        v: Version1,
        console_url: CanonicalConsoleUrl::try_from(fields.console_url.to_string()).ok()?,
        enrollment_id: Uuid::try_from(fields.enrollment_id.to_string()).ok()?,
        user_key_pub: Ed25519PublicKey::try_from(fields.user_key_pub.to_string()).ok()?,
        os_account: OsAccount::try_from(fields.os_account.to_string()).ok()?,
        ts: ProofTimestamp::try_from(fields.ts).ok()?,
        nonce: Nonce::try_from(fields.nonce.to_string()).ok()?,
        proof,
        mak_cosign,
        reported,
    })
}

pub(in crate::enrollment) fn device_assertion_header(
    key: &DeviceSigningKey,
    input: &AssertionInput<'_>,
    ts: u64,
    nonce: &str,
) -> Option<String> {
    let nonce = Nonce::try_from(nonce.to_string()).ok()?;
    let message = assertion_message(input, ts, nonce.as_ref())?;
    let signature: Signature = key.sign_message(&message);
    Some(format!("{ts}.{}.{}", nonce.as_ref(), signature.as_ref()))
}

pub(in crate::enrollment) fn build_mak_offer(
    input: &MakPossessionInput<'_>,
    mak: &MakPublicKey,
    protection: MakProtection,
    mak_sign: MakSign<'_>,
) -> Option<MakOffer> {
    if mak.thumbprint() != input.mak_thumbprint {
        return None;
    }
    let possession = mak_sign(mak_possession_message(input)?.as_bytes())?;
    Some(MakOffer {
        public_key: mak.clone(),
        protection,
        possession,
    })
}

pub(in crate::enrollment) struct MachineAttestationBuild<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) proof_nonce: &'a str,
    pub(in crate::enrollment) device: &'a DeviceSigningKey,
    pub(in crate::enrollment) mak: &'a MakPublicKey,
    pub(in crate::enrollment) protection: MakProtection,
    pub(in crate::enrollment) replace: bool,
}

pub(in crate::enrollment) fn build_machine_attestation_request(
    build: &MachineAttestationBuild<'_>,
    mak_sign: MakSign<'_>,
) -> Option<MachineAttestationRequest> {
    let mak_thumbprint = build.mak.thumbprint();
    let device_key_thumbprint = thumbprint(&build.device.public_key())?;
    let possession = mak_sign(
        mak_attest_message(&MakAttestInput {
            console_url: build.console_url,
            enrollment_id: build.enrollment_id,
            proof_nonce: build.proof_nonce,
            device_key_thumbprint: &device_key_thumbprint,
            mak_thumbprint: &mak_thumbprint,
        })?
        .as_bytes(),
    )?;
    let authorisation = build.device.sign_message(&mak_attest_authorisation_message(
        &MakAttestAuthorisationInput {
            console_url: build.console_url,
            enrollment_id: build.enrollment_id,
            proof_nonce: build.proof_nonce,
            mak_thumbprint: &mak_thumbprint,
            protection: build.protection,
            replace: build.replace,
        },
    )?);
    Some(MachineAttestationRequest {
        v: Version1,
        mak: AttestedMak {
            public_key: build.mak.clone(),
            protection: build.protection,
        },
        possession,
        authorisation,
        replace: build.replace.then_some(true),
    })
}

#[cfg(test)]
#[path = "user_key_sign_tests.rs"]
mod tests;
