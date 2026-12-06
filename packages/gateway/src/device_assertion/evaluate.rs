use std::borrow::Cow;
use std::sync::Arc;

use axum::http::{HeaderMap, Uri};
use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

use super::DeviceDeps;
use super::canonical_query::bound_htu;
use super::cert::{
    CertBinding, CertCheck, VerifiedCert, attestation_fresh, check_cert, time_valid,
};
use super::headers::{DeviceHeaders, ParsedAssertion, read};
use super::message::{assertion_message, ath, htu_alternates, verify_assertion};
use super::nonce::{NonceOutcome, nonce_key};
use super::outcome::{DeviceIds, Outcome, Verdict};
use crate::device_policy::{DevicePolicy, IssuerKind, PolicyMode};
use crate::revocation_feed::store::RevocationQuery;
use crate::trusted_issuers::anchor::AnchorSnapshot;
use crate::trusted_issuers::signature::SignatureFailure;

const ASSERTION_WINDOW_SECONDS: u64 = 300;

#[derive(Debug, Clone, Copy)]
pub struct Caller<'a> {
    pub user_id: &'a str,
    pub client_id: Option<&'a str>,
    pub issuer: Option<IssuerKind>,
    pub exempt_principal: bool,
}

#[derive(Debug, Clone, Copy)]
pub enum Alternates<'a> {
    Listed(&'a [String]),
    Request {
        uri: &'a Uri,
        headers: &'a HeaderMap,
        peer_trusted: bool,
    },
}

impl<'a> Alternates<'a> {
    fn resolve(self, primary: &str) -> Cow<'a, [String]> {
        match self {
            Self::Listed(listed) => Cow::Borrowed(listed),
            Self::Request {
                uri,
                headers,
                peer_trusted,
            } => Cow::Owned(htu_alternates(uri, headers, primary, peer_trusted)),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Target<'a> {
    pub method: &'a str,
    pub htu: &'a str,
    pub query: Option<&'a str>,
    pub alternates: Alternates<'a>,
    pub bearer: Option<&'a str>,
}

pub(super) struct Checked {
    pub(super) cert: Arc<VerifiedCert>,
    pub(super) signer_verified: bool,
}

impl Checked {
    pub(super) fn ids(&self) -> Option<DeviceIds> {
        self.signer_verified.then_some(DeviceIds {
            enrollment_id: self.cert.cert.enrollment_id,
            user_key_id: self.cert.cert.user_key_id,
        })
    }
}

pub(super) type Step<T> = Result<T, Verdict>;

pub(super) fn invalid(reason: DeviceRefusalReason, device: Option<DeviceIds>) -> Verdict {
    Verdict::refuse(DeviceRefusal::AssertionInvalid, Some(reason), device)
}

pub(super) fn unavailable() -> Verdict {
    Verdict::refuse(DeviceRefusal::CheckUnavailable, None, None)
}

pub(super) fn within_window(ts: u64, now_seconds: u64) -> bool {
    ts.abs_diff(now_seconds) <= ASSERTION_WINDOW_SECONDS
}

fn exempt(policy: &DevicePolicy, caller: &Caller<'_>) -> bool {
    policy.exempts(caller.issuer, caller.client_id)
}

pub(super) fn policy_refusal(
    mode: PolicyMode,
    reason: DeviceRefusalReason,
    device: Option<DeviceIds>,
) -> Verdict {
    match mode {
        PolicyMode::Enforce => {
            Verdict::refuse(DeviceRefusal::EnrolledDeviceRequired, Some(reason), device)
        }
        PolicyMode::Report => Verdict::would_refuse(reason, device),
    }
}

fn without_headers(policy: &DevicePolicy, caller: &Caller<'_>) -> Verdict {
    let Some(mode) = policy.mode() else {
        return Verdict::admit(Outcome::Absent, None);
    };
    if exempt(policy, caller) {
        return Verdict::admit(Outcome::ExemptClient, None);
    }
    policy_refusal(mode, DeviceRefusalReason::NoDevice, None)
}

fn signer_unknown(check: &CertCheck) -> bool {
    matches!(
        check,
        CertCheck::UnknownSigner(_) | CertCheck::Invalid(SignatureFailure::UnknownKey)
    )
}

pub(super) async fn certificate(
    deps: &DeviceDeps,
    snapshot: &AnchorSnapshot,
    header: &str,
    now_seconds: u64,
) -> Step<Checked> {
    if let Some(cached) = deps.cache.get(snapshot.generation, header).await {
        return Ok(Checked {
            cert: cached,
            signer_verified: true,
        });
    }
    let first = check_cert(header, &snapshot.anchor, &snapshot.announced, now_seconds);
    let (checked, generation) = if signer_unknown(&first) {
        match deps.anchor.refreshed_for_unknown_signer().await {
            Some(refreshed) if refreshed.generation != snapshot.generation => (
                check_cert(header, &refreshed.anchor, &refreshed.announced, now_seconds),
                refreshed.generation,
            ),
            _ => (first, snapshot.generation),
        }
    } else {
        (first, snapshot.generation)
    };
    match checked {
        CertCheck::Verified(verified) => {
            let verified = Arc::new(verified);
            deps.cache
                .insert(generation, header, Arc::clone(&verified))
                .await;
            Ok(Checked {
                cert: verified,
                signer_verified: true,
            })
        }
        CertCheck::UnknownSigner(verified) => Ok(Checked {
            cert: Arc::new(verified),
            signer_verified: false,
        }),
        CertCheck::Invalid(SignatureFailure::Expired | SignatureFailure::NotYetValid) => {
            Err(invalid(DeviceRefusalReason::CertExpired, None))
        }
        CertCheck::Invalid(_) => Err(invalid(DeviceRefusalReason::CertInvalid, None)),
    }
}

pub(super) enum SignatureMatch {
    Exact,
    HtuOnly,
}

pub(super) fn signature(
    checked: &Checked,
    assertion: &ParsedAssertion,
    target: &Target<'_>,
) -> Step<SignatureMatch> {
    let Some(bearer) = target.bearer else {
        return Err(invalid(DeviceRefusalReason::BadSignature, checked.ids()));
    };
    if bound_htu(target.htu, target.query).is_none() {
        return Err(invalid(DeviceRefusalReason::Malformed, checked.ids()));
    }
    let bearer_hash = ath(bearer);
    let verifies = |htu: &str| {
        bound_htu(htu, target.query)
            .and_then(|bound| {
                assertion_message(
                    target.method,
                    &bound,
                    &bearer_hash,
                    assertion.ts,
                    &assertion.nonce,
                )
            })
            .is_some_and(|message| {
                verify_assertion(&checked.cert.cert.user_key, &assertion.signature, &message)
            })
    };
    if verifies(target.htu) {
        return Ok(SignatureMatch::Exact);
    }
    if target
        .alternates
        .resolve(target.htu)
        .iter()
        .any(|htu| verifies(htu))
    {
        return Ok(SignatureMatch::HtuOnly);
    }
    Err(invalid(DeviceRefusalReason::BadSignature, checked.ids()))
}

pub(super) async fn reserve_nonce(
    deps: &DeviceDeps,
    checked: &Checked,
    assertion: &ParsedAssertion,
) -> Step<()> {
    let key = nonce_key(&checked.cert.cert.user_key_thumbprint, &assertion.nonce);
    match deps.nonces.reserve(&key).await {
        NonceOutcome::Fresh => Ok(()),
        NonceOutcome::Replayed => Err(invalid(DeviceRefusalReason::Replayed, checked.ids())),
        NonceOutcome::Unavailable => Err(unavailable()),
    }
}

pub(super) fn revocation(deps: &DeviceDeps, checked: &Checked, now_seconds: u64) -> Step<()> {
    let cert = &checked.cert.cert;
    let query = RevocationQuery {
        enrollment_id: cert.enrollment_id,
        device_key: cert.device_key_thumbprint,
        user_key: cert.user_key_thumbprint,
    };
    if deps.revocations.is_revoked(&query, now_seconds) {
        return Err(Verdict::refuse(
            DeviceRefusal::Revoked,
            Some(DeviceRefusalReason::Revoked),
            checked.ids(),
        ));
    }
    if !deps.revocations.health(now_seconds).knows_revocations() {
        return Err(unavailable());
    }
    Ok(())
}

fn binding(
    checked: &Checked,
    policy: &DevicePolicy,
    now_seconds: u64,
) -> Option<DeviceRefusalReason> {
    let max_age = policy.attestation_max_age_seconds()?;
    let cert = &checked.cert.cert;
    match cert.binding {
        CertBinding::UserEnrollment => None,
        CertBinding::MachineAttested if attestation_fresh(cert, max_age, now_seconds) => None,
        CertBinding::MachineAttested => Some(DeviceRefusalReason::AttestationStale),
        CertBinding::Asserted => Some(DeviceRefusalReason::Asserted),
        CertBinding::BotReplica => Some(DeviceRefusalReason::CertInvalid),
    }
}

fn settle(
    checked: &Checked,
    matched: &SignatureMatch,
    policy: &DevicePolicy,
    caller: &Caller<'_>,
    now_seconds: u64,
) -> Verdict {
    let device = checked.ids();
    let mode = policy.mode();
    if !checked.signer_verified {
        return match mode {
            Some(mode) => policy_refusal(mode, DeviceRefusalReason::UnknownSigner, None),
            None => Verdict::admit(Outcome::UnknownSignerAdmitted, None),
        };
    }
    if let (Some(mode), SignatureMatch::HtuOnly) = (mode, matched) {
        return policy_refusal(mode, DeviceRefusalReason::HtuMismatch, device);
    }
    if let Some(mode) = mode
        && let Some(reason) = binding(checked, policy, now_seconds)
    {
        if exempt(policy, caller) {
            return Verdict::admit(Outcome::ExemptClient, device);
        }
        return policy_refusal(mode, reason, device);
    }
    match matched {
        SignatureMatch::HtuOnly => Verdict::admit(Outcome::HtuMismatchAdmitted, device),
        SignatureMatch::Exact => Verdict::admit(Outcome::Verified, device),
    }
}

async fn present(
    deps: &DeviceDeps,
    cert_header: &str,
    assertion: &ParsedAssertion,
    caller: &Caller<'_>,
    target: &Target<'_>,
    policy: &DevicePolicy,
    now_seconds: u64,
) -> Step<Verdict> {
    let Some(snapshot) = deps.anchor.snapshot() else {
        return if policy.is_required() {
            Err(unavailable())
        } else {
            Ok(Verdict::admit(Outcome::Unverifiable, None))
        };
    };
    if !within_window(assertion.ts, now_seconds) {
        return Err(invalid(DeviceRefusalReason::StaleTimestamp, None));
    }
    let checked = certificate(deps, &snapshot, cert_header, now_seconds).await?;
    if policy.is_required() && !checked.signer_verified {
        return Err(invalid(DeviceRefusalReason::UnknownSigner, None));
    }
    if checked.cert.subject != caller.user_id {
        return Err(invalid(DeviceRefusalReason::WrongSubject, None));
    }
    if !time_valid(&checked.cert, now_seconds) {
        return Err(invalid(DeviceRefusalReason::CertExpired, checked.ids()));
    }
    if checked.cert.cert.binding == CertBinding::BotReplica {
        return Err(invalid(DeviceRefusalReason::CertInvalid, checked.ids()));
    }
    let matched = signature(&checked, assertion, target)?;
    if policy.is_required() && matches!(matched, SignatureMatch::HtuOnly) {
        return Err(invalid(DeviceRefusalReason::HtuMismatch, checked.ids()));
    }
    if checked.signer_verified {
        reserve_nonce(deps, &checked, assertion).await?;
    }
    revocation(deps, &checked, now_seconds)?;
    Ok(settle(&checked, &matched, policy, caller, now_seconds))
}

pub async fn evaluate(
    deps: &DeviceDeps,
    headers: &HeaderMap,
    caller: &Caller<'_>,
    target: &Target<'_>,
    policy: &DevicePolicy,
    now_seconds: u64,
) -> Verdict {
    if caller.exempt_principal {
        return Verdict::admit(Outcome::NotApplicable, None);
    }
    match read(headers) {
        DeviceHeaders::Absent => without_headers(policy, caller),
        DeviceHeaders::Malformed => invalid(DeviceRefusalReason::Malformed, None),
        DeviceHeaders::Present { cert, assertion } => {
            present(deps, cert, &assertion, caller, target, policy, now_seconds)
                .await
                .unwrap_or_else(|verdict| verdict)
        }
    }
}
