use axum::http::HeaderMap;
use gateway_core::bot_delegation::Delegation;
use gateway_core::device_refusal::{DeviceRefusal, DeviceRefusalReason};

use super::DeviceDeps;
use super::cert::{CertBinding, time_valid};
use super::evaluate::{
    Caller, Checked, SignatureMatch, Step, Target, certificate, invalid, reserve_nonce, revocation,
    signature, unavailable, within_window,
};
use super::headers::{DeviceHeaders, ParsedAssertion, read};
use super::outcome::{Outcome, Verdict};
use crate::revocation_feed::store::{BotQuery, BotRefusal};

fn bound_to_replica(checked: &Checked, delegation: &Delegation) -> bool {
    let cert = &checked.cert.cert;
    cert.binding == CertBinding::BotReplica
        && cert.user_key_thumbprint == *delegation.key_thumbprint()
        && cert.device_key_thumbprint == *delegation.key_thumbprint()
}

fn bot_revocation(
    deps: &DeviceDeps,
    checked: &Checked,
    delegation: &Delegation,
    user_id: uuid::Uuid,
    now_seconds: u64,
) -> Step<()> {
    let query = BotQuery {
        bot_host_id: delegation.bot_host_id(),
        key: *delegation.key_thumbprint(),
        user_id,
        epoch: delegation.epoch(),
        issued_at: delegation.issued_at(),
    };
    match deps.revocations.bot_refusal(&query, now_seconds) {
        None => Ok(()),
        Some(refusal) => {
            tracing::warn!(
                event = "bot_delegation",
                outcome = match refusal {
                    BotRefusal::HostRevoked => "host_revoked",
                    BotRefusal::KeyRevoked => "key_revoked",
                    BotRefusal::UserOffboarded => "user_offboarded",
                    BotRefusal::StaleEpoch => "stale_epoch",
                },
                "a delegated bot request was refused"
            );
            Err(Verdict::refuse(
                DeviceRefusal::Revoked,
                Some(DeviceRefusalReason::Revoked),
                checked.ids(),
            ))
        }
    }
}

async fn present(
    deps: &DeviceDeps,
    cert_header: &str,
    assertion: &ParsedAssertion,
    caller: &Caller<'_>,
    delegation: &Delegation,
    target: &Target<'_>,
    now_seconds: u64,
) -> Step<Verdict> {
    let Some(snapshot) = deps.anchor.snapshot() else {
        return Err(unavailable());
    };
    let Ok(user_id) = uuid::Uuid::parse_str(caller.user_id) else {
        return Err(invalid(DeviceRefusalReason::WrongSubject, None));
    };
    if !within_window(assertion.ts, now_seconds) {
        return Err(invalid(DeviceRefusalReason::StaleTimestamp, None));
    }
    let checked = certificate(deps, &snapshot, cert_header, now_seconds).await?;
    if !checked.signer_verified {
        return Err(invalid(DeviceRefusalReason::UnknownSigner, None));
    }
    if checked.cert.subject != caller.user_id {
        return Err(invalid(DeviceRefusalReason::WrongSubject, None));
    }
    if !time_valid(&checked.cert, now_seconds) {
        return Err(invalid(DeviceRefusalReason::CertExpired, checked.ids()));
    }
    if !bound_to_replica(&checked, delegation) {
        return Err(invalid(DeviceRefusalReason::CertInvalid, checked.ids()));
    }
    if matches!(
        signature(&checked, assertion, target)?,
        SignatureMatch::HtuOnly
    ) {
        return Err(invalid(DeviceRefusalReason::HtuMismatch, checked.ids()));
    }
    reserve_nonce(deps, &checked, assertion).await?;
    revocation(deps, &checked, now_seconds)?;
    bot_revocation(deps, &checked, delegation, user_id, now_seconds)?;
    Ok(Verdict::admit(Outcome::Verified, checked.ids()))
}

pub async fn evaluate_bot(
    deps: &DeviceDeps,
    headers: &HeaderMap,
    caller: &Caller<'_>,
    delegation: &Delegation,
    target: &Target<'_>,
    now_seconds: u64,
) -> Verdict {
    match read(headers) {
        DeviceHeaders::Absent => Verdict::refuse(
            DeviceRefusal::EnrolledDeviceRequired,
            Some(DeviceRefusalReason::NoDevice),
            None,
        ),
        DeviceHeaders::Malformed => invalid(DeviceRefusalReason::Malformed, None),
        DeviceHeaders::Present { cert, assertion } => present(
            deps,
            cert,
            &assertion,
            caller,
            delegation,
            target,
            now_seconds,
        )
        .await
        .unwrap_or_else(|verdict| verdict),
    }
}
