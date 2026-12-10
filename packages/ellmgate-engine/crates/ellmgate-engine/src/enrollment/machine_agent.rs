use super::anchor::TrustAnchor;
use super::local_state::DeviceKey;
use super::machine::{MachineEnv, MachineError, SystemEnv, now_seconds};
use super::machine_attest::{enrolled, machine_anchor};
use super::machine_docs::{MACHINE_USER_KEYS_FILE, parse_user_keys};
use super::protocol::{ProofPurpose, proof_headers, thumbprint};
use super::user_key_protocol::os_account;
use super::user_key_verify::{AgentPolicyContext, verify_agent_policy};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AgentPurpose {
    Heartbeat,
    Policy,
    Inventory,
}

impl AgentPurpose {
    fn proof(self) -> ProofPurpose {
        match self {
            Self::Heartbeat => ProofPurpose::AgentHeartbeat,
            Self::Policy => ProofPurpose::AgentPolicy,
            Self::Inventory => ProofPurpose::AgentInventory,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum IdentityError {
    NotEnrolled,
    Untrusted,
    Unavailable,
}

impl IdentityError {
    pub fn reason(self) -> &'static str {
        match self {
            Self::NotEnrolled => "not_enrolled",
            Self::Untrusted => "untrusted",
            Self::Unavailable => "unavailable",
        }
    }
}

fn identity_error(error: MachineError) -> IdentityError {
    match error {
        MachineError::NoPolicy
        | MachineError::MissingExpectedDeployment
        | MachineError::MissingPinnedKeys
        | MachineError::NotEnrolled
        | MachineError::NoDeviceKey => IdentityError::NotEnrolled,
        MachineError::Mismatch | MachineError::MachineTrust => IdentityError::Untrusted,
        _ => IdentityError::Unavailable,
    }
}

pub struct AgentProof {
    headers: Vec<(&'static str, String)>,
    nonce: String,
}

impl AgentProof {
    pub fn headers(&self) -> &[(&'static str, String)] {
        &self.headers
    }

    pub fn nonce(&self) -> &str {
        &self.nonce
    }
}

pub struct MachineIdentity {
    console_url: String,
    enrollment_id: String,
    device: DeviceKey,
    anchor: TrustAnchor,
    device_thumbprint: String,
    os_account_salt: Option<String>,
}

pub fn load() -> Result<MachineIdentity, IdentityError> {
    load_from(&SystemEnv)
}

pub(in crate::enrollment) fn load_from(
    env: &dyn MachineEnv,
) -> Result<MachineIdentity, IdentityError> {
    let enrolled = enrolled(env).map_err(identity_error)?;
    let device = env
        .machine_device_key(&enrolled.console)
        .map_err(|()| IdentityError::Unavailable)?
        .ok_or(IdentityError::NotEnrolled)?;
    let enrollment_id = enrolled.record.enrollment_id.clone();
    if device.enrollment_id != enrollment_id {
        return Err(IdentityError::Untrusted);
    }
    let device_thumbprint =
        thumbprint(&device.key.public_key()).ok_or(IdentityError::Unavailable)?;
    let os_account_salt = env
        .read_document(MACHINE_USER_KEYS_FILE)
        .ok()
        .flatten()
        .and_then(|bytes| parse_user_keys(&bytes, &enrollment_id))
        .map(|document| document.os_account_salt.as_ref().to_string());
    Ok(MachineIdentity {
        console_url: enrolled.console.url().to_string(),
        anchor: machine_anchor(&enrolled.record, &enrolled.pinned_keys),
        enrollment_id,
        device,
        device_thumbprint,
        os_account_salt,
    })
}

impl MachineIdentity {
    pub fn console_url(&self) -> &str {
        &self.console_url
    }

    pub fn enrollment_id(&self) -> &str {
        &self.enrollment_id
    }

    pub fn proof(&self, purpose: AgentPurpose) -> Option<AgentProof> {
        let signed =
            self.device
                .key
                .sign_fresh(purpose.proof(), &self.enrollment_id, now_seconds())?;
        Some(AgentProof {
            headers: proof_headers(&signed).to_vec(),
            nonce: signed.nonce,
        })
    }

    pub fn verified_policy(
        &self,
        header: Option<&str>,
        raw_body: &str,
        proof: &AgentProof,
    ) -> bool {
        verify_agent_policy(
            header,
            raw_body,
            &AgentPolicyContext {
                anchor: &self.anchor,
                proof_nonce: &proof.nonce,
                device_thumbprint: &self.device_thumbprint,
                enrollment_id: &self.enrollment_id,
                now_seconds: now_seconds(),
            },
        )
    }

    pub fn os_account(&self, os_principal: &str) -> Option<String> {
        os_account(
            self.os_account_salt.as_deref()?,
            &self.enrollment_id,
            os_principal,
        )
    }
}

#[cfg(test)]
#[path = "machine_agent_tests.rs"]
mod tests;
