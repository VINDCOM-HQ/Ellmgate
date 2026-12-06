use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};

#[cfg(any(test, feature = "testing"))]
use super::envelope::verify_ed25519;
use super::protocol::{EnrollmentKey, join_fields, thumbprint};
use super::schema::protocol::{decode_fixed, encode};
use super::schema::user_key::MakProtection;
#[cfg(any(test, feature = "testing"))]
use super::schema::user_key::{
    EnrollRequestV2, MachineAttestationRequest, MakPublicKey, RegisterRequest,
};
#[cfg(test)]
use super::schema::user_key::{MakRequirement, RelinquishRequest};

pub(in crate::enrollment) const USER_KEY_PROOF_DOMAIN: &str = "ellmgate-user-key-proof-v1";
pub(in crate::enrollment) const USER_KEY_REGISTER_DOMAIN: &str = "ellmgate-user-key-register-v1";
pub(in crate::enrollment) const MAK_POSSESSION_DOMAIN: &str = "ellmgate-mak-possession-v1";
pub(in crate::enrollment) const MAK_COSIGN_DOMAIN: &str = "ellmgate-mak-cosign-v1";
pub(in crate::enrollment) const MAK_HEARTBEAT_DOMAIN: &str = "ellmgate-mak-heartbeat-v1";
pub(in crate::enrollment) const MAK_ATTEST_DOMAIN: &str = "ellmgate-mak-attest-v1";
pub(in crate::enrollment) const MAK_ATTEST_AUTHORISE_DOMAIN: &str =
    "ellmgate-mak-attest-authorise-v1";
#[cfg(test)]
pub(in crate::enrollment) const MAK_REQUIRED: &str = "mak_required";
pub(in crate::enrollment) const OS_ACCOUNT_DOMAIN: &str = "ellmgate-os-account-v1";
pub(in crate::enrollment) const DEVICE_ASSERTION_DOMAIN: &str = "ellmgate-device-assertion-v1";
const CLIENT_PROOF_LABEL_V2: &str = "c2";
const SERVER_PROOF_LABEL_V2: &str = "s2";
#[cfg(test)]
pub(in crate::enrollment) const MAX_RELINQUISH_BYTES: usize = 256;

fn sha256_b64url(text: &str) -> String {
    encode(&Sha256::digest(text.as_bytes()))
}

pub fn ath(bearer: &str) -> Option<String> {
    let printable = !bearer.is_empty() && bearer.bytes().all(|byte| (0x21..=0x7e).contains(&byte));
    printable.then(|| sha256_b64url(bearer))
}

pub(in crate::enrollment) fn os_account_input(
    enrollment_id: &str,
    os_principal: &str,
) -> Option<String> {
    join_fields(&[OS_ACCOUNT_DOMAIN, enrollment_id, os_principal])
}

pub(in crate::enrollment) fn is_bearer_hash(value: &str) -> bool {
    decode_fixed(value, 32).is_some()
}

pub(in crate::enrollment) fn os_account(
    salt: &str,
    enrollment_id: &str,
    os_principal: &str,
) -> Option<String> {
    let key = decode_fixed(salt, 32)?;
    if os_principal.is_empty() {
        return None;
    }
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(&key).ok()?;
    mac.update(os_account_input(enrollment_id, os_principal)?.as_bytes());
    Some(encode(&mac.finalize().into_bytes()))
}

#[cfg(test)]
pub(in crate::enrollment) fn satisfies_mak_requirement(
    mak_offered: bool,
    requirement: MakRequirement,
) -> bool {
    requirement == MakRequirement::Optional || mak_offered
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct ClientProofV2Input<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) nonce: &'a str,
    pub(in crate::enrollment) device_key_pub: &'a str,
    pub(in crate::enrollment) mak_thumbprint: Option<&'a str>,
    pub(in crate::enrollment) mak_protection: Option<&'a str>,
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct ServerProofV2Input<'a> {
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) deployment_id: &'a str,
    pub(in crate::enrollment) kid: &'a str,
    pub(in crate::enrollment) nonce: &'a str,
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) mak_thumbprint: Option<&'a str>,
}

pub(in crate::enrollment) fn client_proof_v2_message(
    input: &ClientProofV2Input<'_>,
) -> Option<String> {
    join_fields(&[
        CLIENT_PROOF_LABEL_V2,
        input.console_url,
        input.nonce,
        input.device_key_pub,
        input.mak_thumbprint.unwrap_or_default(),
        input.mak_protection.unwrap_or_default(),
    ])
}

pub(in crate::enrollment) fn server_proof_v2_message(
    input: &ServerProofV2Input<'_>,
) -> Option<String> {
    join_fields(&[
        SERVER_PROOF_LABEL_V2,
        input.enrollment_id,
        input.deployment_id,
        input.kid,
        input.nonce,
        input.console_url,
        input.mak_thumbprint.unwrap_or_default(),
    ])
}

pub(in crate::enrollment) fn compute_client_proof_v2(
    key: &EnrollmentKey,
    input: &ClientProofV2Input<'_>,
) -> Option<String> {
    key.mac_message(&client_proof_v2_message(input)?)
}

pub(in crate::enrollment) fn verify_server_proof_v2(
    key: &EnrollmentKey,
    input: &ServerProofV2Input<'_>,
    presented: &str,
) -> bool {
    server_proof_v2_message(input).is_some_and(|message| key.verify_message(&message, presented))
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct MakPossessionInput<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) nonce: &'a str,
    pub(in crate::enrollment) device_key_pub: &'a str,
    pub(in crate::enrollment) mak_thumbprint: &'a str,
}

pub(in crate::enrollment) fn mak_possession_message(
    input: &MakPossessionInput<'_>,
) -> Option<String> {
    join_fields(&[
        MAK_POSSESSION_DOMAIN,
        input.console_url,
        input.nonce,
        input.device_key_pub,
        input.mak_thumbprint,
    ])
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn verify_mak_possession(request: &EnrollRequestV2) -> bool {
    let Some(mak) = request.mak.as_ref() else {
        return false;
    };
    let thumbprint = mak.public_key.thumbprint();
    let input = MakPossessionInput {
        console_url: request.console_url.as_ref(),
        nonce: request.nonce.as_ref(),
        device_key_pub: request.device_key_pub.as_ref(),
        mak_thumbprint: &thumbprint,
    };
    mak_possession_message(&input).is_some_and(|message| {
        mak.public_key
            .verify(mak.possession.as_ref(), message.as_bytes())
    })
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct MakAttestInput<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) proof_nonce: &'a str,
    pub(in crate::enrollment) device_key_thumbprint: &'a str,
    pub(in crate::enrollment) mak_thumbprint: &'a str,
}

pub(in crate::enrollment) fn mak_attest_message(input: &MakAttestInput<'_>) -> Option<String> {
    join_fields(&[
        MAK_ATTEST_DOMAIN,
        input.console_url,
        input.enrollment_id,
        input.proof_nonce,
        input.device_key_thumbprint,
        input.mak_thumbprint,
    ])
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct MakAttestAuthorisationInput<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) proof_nonce: &'a str,
    pub(in crate::enrollment) mak_thumbprint: &'a str,
    pub(in crate::enrollment) protection: MakProtection,
    pub(in crate::enrollment) replace: bool,
}

pub(in crate::enrollment) fn mak_attest_authorisation_message(
    input: &MakAttestAuthorisationInput<'_>,
) -> Option<String> {
    join_fields(&[
        MAK_ATTEST_AUTHORISE_DOMAIN,
        input.console_url,
        input.enrollment_id,
        input.proof_nonce,
        input.mak_thumbprint,
        input.protection.as_str(),
        if input.replace { "1" } else { "0" },
    ])
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn verify_mak_attest_authorisation(
    device_key_pub: &str,
    request: &MachineAttestationRequest,
    console_url: &str,
    enrollment_id: &str,
    proof_nonce: &str,
) -> bool {
    let mak_thumbprint = request.mak.public_key.thumbprint();
    let input = MakAttestAuthorisationInput {
        console_url,
        enrollment_id,
        proof_nonce,
        mak_thumbprint: &mak_thumbprint,
        protection: request.mak.protection,
        replace: request.replace == Some(true),
    };
    mak_attest_authorisation_message(&input).is_some_and(|message| {
        verify_ed25519(
            device_key_pub,
            request.authorisation.as_ref(),
            message.as_bytes(),
        )
    })
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn verify_mak_attest(
    request: &MachineAttestationRequest,
    input: &MakAttestInput<'_>,
) -> bool {
    let key = &request.mak.public_key;
    key.thumbprint() == input.mak_thumbprint
        && mak_attest_message(input)
            .is_some_and(|message| key.verify(request.possession.as_ref(), message.as_bytes()))
}

#[derive(Clone, Copy)]
pub(in crate::enrollment) struct RegisterFields<'a> {
    pub(in crate::enrollment) console_url: &'a str,
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) user_key_pub: &'a str,
    pub(in crate::enrollment) os_account: &'a str,
    pub(in crate::enrollment) ts: u64,
    pub(in crate::enrollment) nonce: &'a str,
}

#[cfg(any(test, feature = "testing"))]
impl<'a> RegisterFields<'a> {
    pub(in crate::enrollment) fn of(request: &'a RegisterRequest) -> Self {
        Self {
            console_url: request.console_url.as_ref(),
            enrollment_id: request.enrollment_id.as_ref(),
            user_key_pub: request.user_key_pub.as_ref(),
            os_account: request.os_account.as_ref(),
            ts: u64::from(request.ts),
            nonce: request.nonce.as_ref(),
        }
    }
}

pub(in crate::enrollment) fn register_proof_message(
    fields: &RegisterFields<'_>,
    ath: &str,
) -> Option<String> {
    if !is_bearer_hash(ath) {
        return None;
    }
    join_fields(&[
        USER_KEY_REGISTER_DOMAIN,
        fields.console_url,
        fields.enrollment_id,
        fields.user_key_pub,
        fields.os_account,
        &fields.ts.to_string(),
        fields.nonce,
        ath,
    ])
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn verify_register_proof(request: &RegisterRequest, ath: &str) -> bool {
    register_proof_message(&RegisterFields::of(request), ath).is_some_and(|message| {
        verify_ed25519(
            request.user_key_pub.as_ref(),
            request.proof.as_ref(),
            message.as_bytes(),
        )
    })
}

pub(in crate::enrollment) fn mak_cosign_message(
    fields: &RegisterFields<'_>,
    ath: &str,
) -> Option<String> {
    if !is_bearer_hash(ath) {
        return None;
    }
    let user_key_thumbprint = thumbprint(fields.user_key_pub)?;
    join_fields(&[
        MAK_COSIGN_DOMAIN,
        fields.console_url,
        fields.enrollment_id,
        &user_key_thumbprint,
        fields.os_account,
        &fields.ts.to_string(),
        fields.nonce,
        ath,
    ])
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn verify_mak_cosign(
    mak: &MakPublicKey,
    request: &RegisterRequest,
    ath: &str,
) -> bool {
    let (Some(cosign), Some(message)) = (
        request.mak_cosign.as_ref(),
        mak_cosign_message(&RegisterFields::of(request), ath),
    ) else {
        return false;
    };
    mak.verify(cosign.as_ref(), message.as_bytes())
}

#[cfg(test)]
pub(in crate::enrollment) fn parse_relinquish_body(raw: &str) -> Option<RelinquishRequest> {
    if raw.is_empty() {
        return Some(RelinquishRequest::default());
    }
    if raw.len() > MAX_RELINQUISH_BYTES {
        return None;
    }
    serde_json::from_str(raw).ok()
}

#[cfg(test)]
#[path = "user_key_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "user_key_binding_tests.rs"]
mod binding_tests;
