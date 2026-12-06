use super::anchor::TrustAnchor;
use super::envelope::{
    BoundTyp, EnvelopeFailure, Expected, envelope_version, extend_with_chain, parse_header,
};
use super::protocol::{
    EnrollmentKey, ServerProofInput, deployment_fingerprint, verify_server_proof,
};
use super::schema::protocol::{EnrollResponse, RevocationNotice};
use super::schema::user_key::EnrollResponseV2;
use super::user_key_protocol::{ServerProofV2Input, verify_server_proof_v2};
use crate::config_signature::{PublicKey, derive_kid};

const ENROLL_V2_VERSION: &str = "enrollment-v2";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum VerifyFailure {
    MalformedBody,
    Envelope(EnvelopeFailure),
    PinnedKeyMismatch,
    DeploymentClaim,
    ConsoleMismatch,
    DeploymentMismatch,
    MakMismatch,
    ServerProof,
}

impl VerifyFailure {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::MalformedBody => "malformed_body",
            Self::Envelope(failure) => failure.as_str(),
            Self::PinnedKeyMismatch => "pinned_key_mismatch",
            Self::DeploymentClaim => "deployment_claim",
            Self::ConsoleMismatch => "console_mismatch",
            Self::DeploymentMismatch => "deployment_mismatch",
            Self::MakMismatch => "mak_mismatch",
            Self::ServerProof => "server_proof",
        }
    }

    pub(crate) fn is_policy_mismatch(self) -> bool {
        matches!(self, Self::PinnedKeyMismatch | Self::DeploymentMismatch)
    }
}

pub(crate) struct EnrollContext<'a> {
    pub(crate) console_url: &'a str,
    pub(crate) nonce: &'a str,
    pub(crate) device_thumbprint: &'a str,
    pub(crate) key: &'a EnrollmentKey,
    pub(crate) pinned_keys: &'a [PublicKey],
    pub(crate) expected_deployment: Option<&'a str>,
    pub(crate) now_seconds: u64,
}

#[derive(Clone, Debug)]
pub struct VerifiedEnrollment {
    pub(in crate::enrollment) response: EnrollResponse,
    pub(crate) fingerprint: String,
    pub(crate) mak_thumbprint: Option<String>,
}

impl VerifiedEnrollment {
    pub(crate) fn signing_key(&self) -> PublicKey {
        PublicKey {
            kid: self.response.signing_key.kid.as_ref().to_string(),
            public_key: self.response.signing_key.public_key.as_ref().to_string(),
        }
    }

    pub fn enrollment_id(&self) -> &str {
        self.response.enrollment_id.as_ref()
    }

    pub(crate) fn deployment_id(&self) -> &str {
        self.response.deployment_id.as_ref()
    }
}

fn signing_key_of(response: &EnrollResponse) -> PublicKey {
    PublicKey {
        kid: response.signing_key.kid.as_ref().to_string(),
        public_key: response.signing_key.public_key.as_ref().to_string(),
    }
}

fn verify_signed_response(
    header: Option<&str>,
    raw_body: &str,
    response: &EnrollResponse,
    context: &EnrollContext<'_>,
) -> Result<(), VerifyFailure> {
    let signed = parse_header(header).map_err(VerifyFailure::Envelope)?;
    let signing_key = signing_key_of(response);
    if derive_kid(&signing_key.public_key).as_deref() != Some(signing_key.kid.as_str()) {
        return Err(VerifyFailure::Envelope(EnvelopeFailure::UnknownKey));
    }
    signed
        .verify_signature(&signing_key)
        .map_err(VerifyFailure::Envelope)?;
    if !context.pinned_keys.is_empty() {
        let trusted = extend_with_chain(
            &signed.envelope.tenant_id,
            context.pinned_keys,
            signed.chain(),
        );
        if !trusted.contains(&signing_key) {
            return Err(VerifyFailure::PinnedKeyMismatch);
        }
    }
    signed
        .check_claims(&Expected {
            typ: BoundTyp::Enrollment,
            raw_body,
            nonce: context.nonce,
            audience: context.device_thumbprint,
            now_seconds: context.now_seconds,
        })
        .map_err(VerifyFailure::Envelope)?;
    if signed.envelope.tenant_id != response.deployment_id.as_ref()
        || signed.envelope.user_id != response.enrollment_id.as_ref()
    {
        return Err(VerifyFailure::DeploymentClaim);
    }
    if response.console_url.as_ref() != context.console_url {
        return Err(VerifyFailure::ConsoleMismatch);
    }
    if context
        .expected_deployment
        .is_some_and(|expected| expected != response.deployment_id.as_ref())
    {
        return Err(VerifyFailure::DeploymentMismatch);
    }
    Ok(())
}

fn verified(
    response: EnrollResponse,
    mak_thumbprint: Option<String>,
) -> Result<VerifiedEnrollment, VerifyFailure> {
    let signing_key = signing_key_of(&response);
    let fingerprint = deployment_fingerprint(
        response.deployment_id.as_ref(),
        &signing_key.kid,
        &signing_key.public_key,
    )
    .ok_or(VerifyFailure::MalformedBody)?;
    Ok(VerifiedEnrollment {
        response,
        fingerprint,
        mak_thumbprint,
    })
}

pub(crate) fn verify_enrollment(
    header: Option<&str>,
    raw_body: &str,
    context: &EnrollContext<'_>,
) -> Result<VerifiedEnrollment, VerifyFailure> {
    let response: EnrollResponse =
        serde_json::from_str(raw_body).map_err(|_| VerifyFailure::MalformedBody)?;
    verify_signed_response(header, raw_body, &response, context)?;
    let proof = ServerProofInput {
        enrollment_id: response.enrollment_id.as_ref(),
        deployment_id: response.deployment_id.as_ref(),
        kid: response.signing_key.kid.as_ref(),
        nonce: context.nonce,
        console_url: context.console_url,
    };
    if !verify_server_proof(context.key, &proof, response.server_proof.as_ref()) {
        return Err(VerifyFailure::ServerProof);
    }
    verified(response, None)
}

pub(crate) fn verify_enrollment_v2(
    header: Option<&str>,
    raw_body: &str,
    context: &EnrollContext<'_>,
    mak_thumbprint: Option<&str>,
) -> Result<VerifiedEnrollment, VerifyFailure> {
    let response: EnrollResponseV2 =
        serde_json::from_str(raw_body).map_err(|_| VerifyFailure::MalformedBody)?;
    if envelope_version(header).as_deref() != Some(ENROLL_V2_VERSION) {
        return Err(VerifyFailure::Envelope(EnvelopeFailure::WrongType));
    }
    let (response, accepted_mak) = response.into_parts();
    verify_signed_response(header, raw_body, &response, context)?;
    let accepted_mak = accepted_mak.map(String::from);
    if accepted_mak.as_deref() != mak_thumbprint {
        return Err(VerifyFailure::MakMismatch);
    }
    let proof = ServerProofV2Input {
        enrollment_id: response.enrollment_id.as_ref(),
        deployment_id: response.deployment_id.as_ref(),
        kid: response.signing_key.kid.as_ref(),
        nonce: context.nonce,
        console_url: context.console_url,
        mak_thumbprint,
    };
    if !verify_server_proof_v2(context.key, &proof, response.server_proof.as_ref()) {
        return Err(VerifyFailure::ServerProof);
    }
    verified(response, accepted_mak)
}

pub(in crate::enrollment) const SIGNED_REFUSAL_CODE: &str = "enrollment_revoked";
const SIGNED_REFUSAL_STATUS: u16 = 403;

pub(in crate::enrollment) fn signed_notice_of(body: &str) -> Option<String> {
    let reply = ellmgate_engine_api::ErrorResponse::decode(body.as_bytes())?;
    if reply.error.code != SIGNED_REFUSAL_CODE || reply.error.status != SIGNED_REFUSAL_STATUS {
        return None;
    }
    let details = reply.error.details?;
    details.get("notice")?.as_str().map(str::to_string)
}

#[cfg(any(test, feature = "testing"))]
pub(in crate::enrollment) fn signed_refusal_body(notice: &str) -> String {
    serde_json::json!({
        "error": {
            "code": SIGNED_REFUSAL_CODE,
            "message": "This device's enrolment was revoked.",
            "status": SIGNED_REFUSAL_STATUS,
            "details": { "notice": notice }
        }
    })
    .to_string()
}

pub(crate) struct RevocationContext<'a> {
    pub(crate) anchor: &'a TrustAnchor,
    pub(crate) enrollment_id: &'a str,
    pub(crate) proof_nonce: &'a str,
    pub(crate) device_thumbprint: &'a str,
    pub(crate) now_seconds: u64,
}

pub(in crate::enrollment) fn verify_revocation(
    header: Option<&str>,
    raw_body: &str,
    context: &RevocationContext<'_>,
) -> Option<RevocationNotice> {
    let notice: RevocationNotice = serde_json::from_str(raw_body).ok()?;
    let deployment = context.anchor.deployment_id.as_deref()?;
    let signed = parse_header(header).ok()?;
    let signer = context
        .anchor
        .keys
        .iter()
        .find(|key| key.kid == signed.envelope.kid)?;
    signed.verify_signature(signer).ok()?;
    signed
        .check_claims(&Expected {
            typ: BoundTyp::Revocation,
            raw_body,
            nonce: context.proof_nonce,
            audience: context.device_thumbprint,
            now_seconds: context.now_seconds,
        })
        .ok()?;
    let bound = signed.envelope.tenant_id == deployment
        && signed.envelope.user_id == context.enrollment_id
        && notice.enrollment.enrollment_id() == Some(context.enrollment_id);
    bound.then_some(notice)
}

#[cfg(test)]
#[path = "verify_tests.rs"]
mod tests;
