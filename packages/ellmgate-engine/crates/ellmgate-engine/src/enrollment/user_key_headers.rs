#[cfg(test)]
use super::envelope::verify_ed25519;
use super::protocol::{
    ENROLLMENT_ID_HEADER, NONCE_HEADER, ProofKind, ProofPurpose, SIGNATURE_HEADER,
    TIMESTAMP_HEADER, accepts_purpose, join_fields,
};
#[cfg(test)]
use super::schema::protocol::{DeviceProof, Nonce, ProofTimestamp, Signature};
#[cfg(test)]
use super::schema::user_key::MakPublicKey;
use super::schema::user_key::{EcdsaSignature, UserKeyProof};
#[cfg(test)]
use super::schema::wire::Uuid;
use super::user_key_protocol::{
    DEVICE_ASSERTION_DOMAIN, MAK_HEARTBEAT_DOMAIN, USER_KEY_PROOF_DOMAIN, is_bearer_hash,
};

pub(in crate::enrollment) const USER_KEY_ID_HEADER: &str = "x-ellmgate-user-key-id";
pub(in crate::enrollment) const MACHINE_ATTESTATION_HEADER: &str = "x-ellmgate-machine-attestation";
#[cfg(test)]
const MAX_TIMESTAMP_DIGITS: usize = 16;
const MAX_METHOD_LEN: usize = 16;

#[cfg(test)]
pub(in crate::enrollment) enum ProofHeaders {
    Absent,
    Malformed,
    Device(DeviceProof),
    UserKey {
        proof: UserKeyProof,
        machine_attestation: Option<EcdsaSignature>,
    },
}

#[cfg(test)]
impl ProofHeaders {
    pub(in crate::enrollment) fn kind(&self) -> &'static str {
        match self {
            Self::Absent => "absent",
            Self::Malformed => "malformed",
            Self::Device(_) => "device",
            Self::UserKey { .. } => "user-key",
        }
    }
}

#[cfg(test)]
fn timestamp(value: &str) -> Option<ProofTimestamp> {
    let canonical = !value.is_empty()
        && value.len() <= MAX_TIMESTAMP_DIGITS
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && (value == "0" || !value.starts_with('0'));
    if !canonical {
        return None;
    }
    ProofTimestamp::try_from(value.parse::<u64>().ok()?).ok()
}

#[cfg(test)]
fn common<'a>(
    lookup: &impl Fn(&str) -> Option<&'a str>,
) -> Option<(Uuid, ProofTimestamp, Nonce, Signature)> {
    Some((
        Uuid::try_from(lookup(ENROLLMENT_ID_HEADER)?.to_string()).ok()?,
        timestamp(lookup(TIMESTAMP_HEADER)?)?,
        Nonce::try_from(lookup(NONCE_HEADER)?.to_string()).ok()?,
        Signature::try_from(lookup(SIGNATURE_HEADER)?.to_string()).ok()?,
    ))
}

#[cfg(test)]
fn read_user_key<'a>(
    lookup: &impl Fn(&str) -> Option<&'a str>,
    purpose: ProofPurpose,
    user_key_id: &str,
) -> Option<ProofHeaders> {
    if !accepts_purpose(ProofKind::UserKey, purpose) {
        return None;
    }
    let machine_attestation = match lookup(MACHINE_ATTESTATION_HEADER) {
        None => None,
        Some(_) if purpose != ProofPurpose::Heartbeat => return None,
        Some(value) => Some(EcdsaSignature::try_from(value.to_string()).ok()?),
    };
    let (enrollment_id, ts, nonce, signature) = common(lookup)?;
    let proof = UserKeyProof {
        enrollment_id,
        user_key_id: Uuid::try_from(user_key_id.to_string()).ok()?,
        ts,
        nonce,
        signature,
    };
    Some(ProofHeaders::UserKey {
        proof,
        machine_attestation,
    })
}

#[cfg(test)]
fn read_device<'a>(
    lookup: &impl Fn(&str) -> Option<&'a str>,
    purpose: ProofPurpose,
) -> Option<ProofHeaders> {
    if !accepts_purpose(ProofKind::Device, purpose) {
        return None;
    }
    let (enrollment_id, ts, nonce, signature) = common(lookup)?;
    Some(ProofHeaders::Device(DeviceProof {
        enrollment_id,
        ts,
        nonce,
        signature,
    }))
}

#[cfg(test)]
pub(in crate::enrollment) fn read_proof_headers<'a>(
    lookup: impl Fn(&str) -> Option<&'a str>,
    purpose: ProofPurpose,
) -> ProofHeaders {
    let names = [
        ENROLLMENT_ID_HEADER,
        USER_KEY_ID_HEADER,
        TIMESTAMP_HEADER,
        NONCE_HEADER,
        SIGNATURE_HEADER,
        MACHINE_ATTESTATION_HEADER,
    ];
    if names.iter().all(|name| lookup(name).is_none()) {
        return ProofHeaders::Absent;
    }
    let parsed = match lookup(USER_KEY_ID_HEADER) {
        Some(user_key_id) => read_user_key(&lookup, purpose, user_key_id),
        None if lookup(MACHINE_ATTESTATION_HEADER).is_some() => None,
        None => read_device(&lookup, purpose),
    };
    parsed.unwrap_or(ProofHeaders::Malformed)
}

pub(in crate::enrollment) struct UnsignedUserKeyProof<'a> {
    pub(in crate::enrollment) enrollment_id: &'a str,
    pub(in crate::enrollment) user_key_id: &'a str,
    pub(in crate::enrollment) ts: u64,
    pub(in crate::enrollment) nonce: &'a str,
}

pub(in crate::enrollment) fn bearer_hash_fits(purpose: ProofPurpose, ath: &str) -> bool {
    if purpose == ProofPurpose::Relinquish {
        ath.is_empty()
    } else {
        is_bearer_hash(ath)
    }
}

pub(in crate::enrollment) fn user_key_proof_message(
    purpose: ProofPurpose,
    proof: &UnsignedUserKeyProof<'_>,
    ath: &str,
) -> Option<String> {
    if !accepts_purpose(ProofKind::UserKey, purpose) || !bearer_hash_fits(purpose, ath) {
        return None;
    }
    join_fields(&[
        USER_KEY_PROOF_DOMAIN,
        purpose.as_str(),
        proof.enrollment_id,
        proof.user_key_id,
        &proof.ts.to_string(),
        proof.nonce,
        ath,
    ])
}

#[cfg(test)]
pub(in crate::enrollment) fn verify_user_key_proof(
    user_key_pub: &str,
    purpose: ProofPurpose,
    proof: &UnsignedUserKeyProof<'_>,
    ath: &str,
    signature: &str,
) -> bool {
    user_key_proof_message(purpose, proof, ath)
        .is_some_and(|message| verify_ed25519(user_key_pub, signature, message.as_bytes()))
}

pub(in crate::enrollment) fn mak_heartbeat_message(
    proof: &UnsignedUserKeyProof<'_>,
    ath: &str,
) -> Option<String> {
    if !is_bearer_hash(ath) {
        return None;
    }
    join_fields(&[
        MAK_HEARTBEAT_DOMAIN,
        proof.enrollment_id,
        proof.user_key_id,
        &proof.ts.to_string(),
        proof.nonce,
        ath,
    ])
}

#[cfg(test)]
pub(in crate::enrollment) fn verify_mak_heartbeat(
    mak: &MakPublicKey,
    proof: &UnsignedUserKeyProof<'_>,
    ath: &str,
    signature: &str,
) -> bool {
    mak_heartbeat_message(proof, ath)
        .is_some_and(|message| mak.verify(signature, message.as_bytes()))
}

pub(in crate::enrollment) fn user_key_proof_headers(
    proof: &UserKeyProof,
    machine_attestation: Option<&EcdsaSignature>,
) -> Vec<(&'static str, String)> {
    let mut headers = vec![
        (
            ENROLLMENT_ID_HEADER,
            proof.enrollment_id.as_ref().to_string(),
        ),
        (USER_KEY_ID_HEADER, proof.user_key_id.as_ref().to_string()),
        (TIMESTAMP_HEADER, u64::from(proof.ts).to_string()),
        (NONCE_HEADER, proof.nonce.as_ref().to_string()),
        (SIGNATURE_HEADER, proof.signature.as_ref().to_string()),
    ];
    if let Some(attestation) = machine_attestation {
        headers.push((MACHINE_ATTESTATION_HEADER, attestation.as_ref().to_string()));
    }
    headers
}

fn port_colon(authority: &str) -> Option<usize> {
    match authority.rfind(']') {
        Some(close) => authority[close..]
            .find(':')
            .map(|relative| close + relative),
        None => authority.rfind(':'),
    }
}

pub fn canonical_htu(htu: &str) -> String {
    let target = htu.find(['?', '#']).map_or(htu, |end| &htu[..end]);
    let Some((scheme, rest)) = target.split_once("://") else {
        return target.to_string();
    };
    let default_port = match scheme {
        "https" => "443",
        "http" => "80",
        _ => return target.to_string(),
    };
    let (authority, path) = rest
        .find('/')
        .map_or((rest, ""), |index| rest.split_at(index));
    let host = match port_colon(authority) {
        Some(index) if &authority[index + 1..] == default_port => &authority[..index],
        _ => authority,
    };
    format!("{scheme}://{host}{path}")
}

pub(in crate::enrollment) struct AssertionInput<'a> {
    pub(in crate::enrollment) htm: &'a str,
    pub(in crate::enrollment) htu: &'a str,
    pub(in crate::enrollment) ath: &'a str,
}

#[cfg(test)]
pub(in crate::enrollment) struct ParsedAssertion {
    ts: u64,
    nonce: Nonce,
    signature: Signature,
}

fn method_well_formed(htm: &str) -> bool {
    (1..=MAX_METHOD_LEN).contains(&htm.len()) && htm.bytes().all(|byte| byte.is_ascii_uppercase())
}

pub(in crate::enrollment) fn assertion_message(
    input: &AssertionInput<'_>,
    ts: u64,
    nonce: &str,
) -> Option<String> {
    if !method_well_formed(input.htm) || !is_bearer_hash(input.ath) {
        return None;
    }
    join_fields(&[
        DEVICE_ASSERTION_DOMAIN,
        input.htm,
        &canonical_htu(input.htu),
        input.ath,
        &ts.to_string(),
        nonce,
    ])
}

#[cfg(test)]
impl ParsedAssertion {
    pub(in crate::enrollment) fn with_signature(&self, signature: &str) -> Option<Self> {
        Some(Self {
            ts: self.ts,
            nonce: self.nonce.clone(),
            signature: Signature::try_from(signature.to_string()).ok()?,
        })
    }
}

#[cfg(test)]
pub(in crate::enrollment) fn parse_assertion_header(value: &str) -> Option<ParsedAssertion> {
    let mut parts = value.split('.');
    let (Some(ts), Some(nonce), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return None;
    };
    Some(ParsedAssertion {
        ts: u64::from(timestamp(ts)?),
        nonce: Nonce::try_from(nonce.to_string()).ok()?,
        signature: Signature::try_from(signature.to_string()).ok()?,
    })
}

#[cfg(test)]
pub(in crate::enrollment) fn verify_assertion(
    user_key_pub: &str,
    parsed: &ParsedAssertion,
    input: &AssertionInput<'_>,
) -> bool {
    assertion_message(input, parsed.ts, parsed.nonce.as_ref()).is_some_and(|message| {
        verify_ed25519(user_key_pub, parsed.signature.as_ref(), message.as_bytes())
    })
}
