use ed25519_dalek::Signer;
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use zeroize::{ZeroizeOnDrop, Zeroizing};

use super::console_url::normalize_console_url;
use super::schema::protocol::{NONCE_BYTES, Signature, decode_fixed, encode};
use super::schema::wire::Uuid;

type HmacSha256 = Hmac<Sha256>;

pub(crate) const ENROLLMENT_ID_HEADER: &str = "x-ellmgate-enrollment-id";
pub(crate) const TIMESTAMP_HEADER: &str = "x-ellmgate-device-timestamp";
pub(crate) const NONCE_HEADER: &str = "x-ellmgate-device-nonce";
pub(crate) const SIGNATURE_HEADER: &str = "x-ellmgate-device-signature";
const TOKEN_PREFIX: &str = "egt_";
const HKDF_INFO: &[u8] = b"ellmgate-enrol-v1";
const DEVICE_PROOF_DOMAIN: &str = "ellmgate-device-proof-v1";
const CLIENT_PROOF_LABEL: &str = "c";
const SERVER_PROOF_LABEL: &str = "s";
const LINK_PREFIX: &str = "ellmgate://enroll?";
const LINK_CONSOLE_PARAM: &str = "console";
const LINK_TOKEN_FRAGMENT: &str = "token=";
const SECRET_BYTES: usize = 32;
const FINGERPRINT_BYTES: usize = 16;

pub struct EnrollmentToken {
    token_id: String,
    secret: Zeroizing<[u8; SECRET_BYTES]>,
}

impl std::fmt::Debug for EnrollmentToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("EnrollmentToken")
            .field("token_id", &self.token_id)
            .finish_non_exhaustive()
    }
}

impl EnrollmentToken {
    pub(crate) fn token_id(&self) -> &str {
        &self.token_id
    }

    #[cfg(test)]
    fn secret(&self) -> &[u8] {
        self.secret.as_ref()
    }
}

pub fn parse_token(raw: &str) -> Option<EnrollmentToken> {
    let rest = raw.strip_prefix(TOKEN_PREFIX)?;
    let mut parts = rest.split('.');
    let (Some(token_id), Some(secret), None) = (parts.next(), parts.next(), parts.next()) else {
        return None;
    };
    let token_id = Uuid::try_from(token_id.to_string()).ok()?;
    let decoded = Zeroizing::new(decode_fixed(secret, SECRET_BYTES)?);
    let mut bytes = Zeroizing::new([0u8; SECRET_BYTES]);
    bytes.copy_from_slice(&decoded);
    Some(EnrollmentToken {
        token_id: String::from(token_id),
        secret: bytes,
    })
}

pub(crate) fn parse_link(raw: &str) -> Option<(String, EnrollmentToken)> {
    let rest = raw.strip_prefix(LINK_PREFIX)?;
    let (query, fragment) = rest.split_once('#')?;
    let encoded = query
        .strip_prefix(LINK_CONSOLE_PARAM)
        .and_then(|value| value.strip_prefix('='))?;
    if encoded.contains(['&', '=', '#', '?', '+']) {
        return None;
    }
    let console = url::form_urlencoded::parse(format!("c={encoded}").as_bytes())
        .next()
        .map(|(_, value)| value.into_owned())?;
    let console = normalize_console_url(&console).ok()?;
    let token = parse_token(fragment.strip_prefix(LINK_TOKEN_FRAGMENT)?)?;
    Some((console, token))
}

pub(crate) struct EnrollmentKey(Zeroizing<[u8; 32]>);

impl EnrollmentKey {
    #[cfg(test)]
    fn as_bytes(&self) -> &[u8] {
        self.0.as_ref()
    }

    fn mac(&self) -> Option<HmacSha256> {
        <HmacSha256 as Mac>::new_from_slice(self.0.as_ref()).ok()
    }

    pub(in crate::enrollment) fn mac_message(&self, message: &str) -> Option<String> {
        let mut mac = self.mac()?;
        mac.update(message.as_bytes());
        Some(encode(&mac.finalize().into_bytes()))
    }

    pub(in crate::enrollment) fn verify_message(&self, message: &str, presented: &str) -> bool {
        let (Some(presented), Some(mut mac)) = (decode_fixed(presented, 32), self.mac()) else {
            return false;
        };
        mac.update(message.as_bytes());
        mac.verify_slice(&presented).is_ok()
    }
}

fn hmac(key: &[u8], parts: &[&[u8]]) -> Option<Zeroizing<[u8; 32]>> {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(key).ok()?;
    for part in parts {
        mac.update(part);
    }
    let mut out = Zeroizing::new([0u8; 32]);
    out.copy_from_slice(&mac.finalize().into_bytes());
    Some(out)
}

pub(crate) fn derive_enrollment_key(token: &EnrollmentToken) -> Option<EnrollmentKey> {
    let prk = hmac(&[], &[token.secret.as_ref()])?;
    let okm = hmac(prk.as_ref(), &[HKDF_INFO, &[1u8]])?;
    Some(EnrollmentKey(okm))
}

#[derive(Clone, Copy)]
pub(crate) struct ClientProofInput<'a> {
    pub(crate) console_url: &'a str,
    pub(crate) nonce: &'a str,
    pub(crate) device_key_pub: &'a str,
}

#[derive(Clone, Copy)]
pub(crate) struct ServerProofInput<'a> {
    pub(crate) enrollment_id: &'a str,
    pub(crate) deployment_id: &'a str,
    pub(crate) kid: &'a str,
    pub(crate) nonce: &'a str,
    pub(crate) console_url: &'a str,
}

pub(in crate::enrollment) fn join_fields(fields: &[&str]) -> Option<String> {
    (!fields.iter().any(|field| field.contains('\n'))).then(|| fields.join("\n"))
}

pub(crate) fn client_proof_message(input: &ClientProofInput<'_>) -> Option<String> {
    join_fields(&[
        CLIENT_PROOF_LABEL,
        input.console_url,
        input.nonce,
        input.device_key_pub,
    ])
}

pub(crate) fn server_proof_message(input: &ServerProofInput<'_>) -> Option<String> {
    join_fields(&[
        SERVER_PROOF_LABEL,
        input.enrollment_id,
        input.deployment_id,
        input.kid,
        input.nonce,
        input.console_url,
    ])
}

pub(crate) fn compute_client_proof(
    key: &EnrollmentKey,
    input: &ClientProofInput<'_>,
) -> Option<String> {
    key.mac_message(&client_proof_message(input)?)
}

#[cfg(any(test, feature = "testing"))]
pub(crate) fn compute_server_proof_for_tests(
    key: &EnrollmentKey,
    input: &ServerProofInput<'_>,
) -> Option<String> {
    key.mac_message(&server_proof_message(input)?)
}

pub(crate) fn verify_server_proof(
    key: &EnrollmentKey,
    input: &ServerProofInput<'_>,
    presented: &str,
) -> bool {
    server_proof_message(input).is_some_and(|message| key.verify_message(&message, presented))
}

pub fn thumbprint(device_key_pub: &str) -> Option<String> {
    decode_fixed(device_key_pub, 32)?;
    let canonical = format!(r#"{{"crv":"Ed25519","kty":"OKP","x":"{device_key_pub}"}}"#);
    Some(encode(&Sha256::digest(canonical.as_bytes())))
}

pub(crate) fn deployment_fingerprint(
    deployment_id: &str,
    kid: &str,
    public_key: &str,
) -> Option<String> {
    let input = join_fields(&[deployment_id, kid, public_key])?;
    let digest = Sha256::digest(input.as_bytes());
    Some(hex::encode(&digest[..FINGERPRINT_BYTES]))
}

pub fn new_nonce() -> Option<String> {
    let mut bytes = [0u8; NONCE_BYTES];
    getrandom::getrandom(&mut bytes).ok()?;
    Some(encode(&bytes))
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ProofPurpose {
    Heartbeat,
    Unenroll,
    Bootstrap,
    Config,
    Audit,
    Logs,
    Packs,
    Attest,
    Relinquish,
    AgentHeartbeat,
    AgentPolicy,
    AgentInventory,
    #[cfg(test)]
    Register,
}

impl ProofPurpose {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Heartbeat => "heartbeat",
            Self::Unenroll => "unenroll",
            Self::Bootstrap => "bootstrap",
            Self::Config => "config",
            Self::Audit => "audit",
            Self::Logs => "logs",
            Self::Packs => "packs",
            Self::Attest => "attest",
            Self::Relinquish => "relinquish",
            Self::AgentHeartbeat => "agent_heartbeat",
            Self::AgentPolicy => "agent_policy",
            Self::AgentInventory => "agent_inventory",
            #[cfg(test)]
            Self::Register => "register",
        }
    }

    #[cfg(test)]
    pub(crate) fn parse(value: &str) -> Option<Self> {
        [
            Self::Heartbeat,
            Self::Unenroll,
            Self::Bootstrap,
            Self::Config,
            Self::Audit,
            Self::Logs,
            Self::Packs,
            Self::Attest,
            Self::Relinquish,
            Self::AgentHeartbeat,
            Self::AgentPolicy,
            Self::AgentInventory,
            Self::Register,
        ]
        .into_iter()
        .find(|purpose| purpose.as_str() == value)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ProofKind {
    Device,
    UserKey,
}

pub(crate) fn accepts_purpose(kind: ProofKind, purpose: ProofPurpose) -> bool {
    match kind {
        ProofKind::Device => matches!(
            purpose,
            ProofPurpose::Heartbeat
                | ProofPurpose::Unenroll
                | ProofPurpose::Bootstrap
                | ProofPurpose::Config
                | ProofPurpose::Audit
                | ProofPurpose::Logs
                | ProofPurpose::Packs
                | ProofPurpose::Attest
                | ProofPurpose::AgentHeartbeat
                | ProofPurpose::AgentPolicy
                | ProofPurpose::AgentInventory
        ),
        ProofKind::UserKey => matches!(
            purpose,
            ProofPurpose::Heartbeat
                | ProofPurpose::Bootstrap
                | ProofPurpose::Config
                | ProofPurpose::Audit
                | ProofPurpose::Logs
                | ProofPurpose::Packs
                | ProofPurpose::Relinquish
        ),
    }
}

pub(crate) struct UnsignedDeviceProof<'a> {
    pub(crate) enrollment_id: &'a str,
    pub(crate) ts: u64,
    pub(crate) nonce: &'a str,
}

pub(crate) struct SignedDeviceProof {
    pub(crate) enrollment_id: String,
    pub(crate) ts: u64,
    pub(crate) nonce: String,
    pub(in crate::enrollment) signature: Signature,
}

pub(crate) fn device_proof_message(
    purpose: ProofPurpose,
    proof: &UnsignedDeviceProof<'_>,
) -> Option<String> {
    if !accepts_purpose(ProofKind::Device, purpose) {
        return None;
    }
    join_fields(&[
        DEVICE_PROOF_DOMAIN,
        purpose.as_str(),
        proof.enrollment_id,
        &proof.ts.to_string(),
        proof.nonce,
    ])
}

pub(crate) fn proof_headers(proof: &SignedDeviceProof) -> [(&'static str, String); 4] {
    [
        (ENROLLMENT_ID_HEADER, proof.enrollment_id.clone()),
        (TIMESTAMP_HEADER, proof.ts.to_string()),
        (NONCE_HEADER, proof.nonce.clone()),
        (SIGNATURE_HEADER, proof.signature.as_ref().to_string()),
    ]
}

pub struct DeviceSigningKey(ed25519_dalek::SigningKey);

impl ZeroizeOnDrop for DeviceSigningKey {}

impl DeviceSigningKey {
    pub fn duplicate(&self) -> Self {
        Self(self.0.clone())
    }

    pub fn from_seed(seed: &Zeroizing<[u8; 32]>) -> Self {
        Self(ed25519_dalek::SigningKey::from_bytes(seed))
    }

    #[cfg(any(test, feature = "testing"))]
    pub fn from_test_seed(seed: [u8; 32]) -> Self {
        Self::from_seed(&Zeroizing::new(seed))
    }

    pub fn generate() -> Option<Self> {
        let mut seed = Zeroizing::new([0u8; 32]);
        getrandom::getrandom(seed.as_mut()).ok()?;
        Some(Self::from_seed(&seed))
    }

    pub fn seed(&self) -> Zeroizing<[u8; 32]> {
        Zeroizing::new(self.0.to_bytes())
    }

    pub fn public_key(&self) -> String {
        encode(self.0.verifying_key().as_bytes())
    }

    pub(in crate::enrollment) fn sign_message(&self, message: &str) -> Signature {
        Signature::from_bytes(&self.0.sign(message.as_bytes()).to_bytes())
    }

    pub fn sign_text(&self, message: &str) -> String {
        encode(&self.0.sign(message.as_bytes()).to_bytes())
    }

    pub(crate) fn sign_proof(
        &self,
        purpose: ProofPurpose,
        proof: &UnsignedDeviceProof<'_>,
    ) -> Option<SignedDeviceProof> {
        Uuid::try_from(proof.enrollment_id.to_string()).ok()?;
        decode_fixed(proof.nonce, NONCE_BYTES)?;
        let message = device_proof_message(purpose, proof)?;
        Some(SignedDeviceProof {
            enrollment_id: proof.enrollment_id.to_string(),
            ts: proof.ts,
            nonce: proof.nonce.to_string(),
            signature: self.sign_message(&message),
        })
    }

    pub(crate) fn sign_fresh(
        &self,
        purpose: ProofPurpose,
        enrollment_id: &str,
        now_seconds: u64,
    ) -> Option<SignedDeviceProof> {
        let nonce = new_nonce()?;
        self.sign_proof(
            purpose,
            &UnsignedDeviceProof {
                enrollment_id,
                ts: now_seconds,
                nonce: &nonce,
            },
        )
    }
}

#[cfg(test)]
#[path = "protocol_tests.rs"]
mod tests;
