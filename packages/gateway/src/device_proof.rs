use axum::http::{HeaderMap, Method};
use redis::aio::ConnectionManager;
use tracing::warn;

use crate::auth::AuthedUser;
use crate::db::Db;
use crate::dpop;
use crate::error::{GatewayError, TokenRejection};
use crate::request_facts::{PresentedToken, TokenScheme};

pub const DEVICE_PROOF_HEADER: &str = "x-ellmgate-device-proof";

#[derive(Clone, Copy)]
pub(crate) struct DeviceProofRequest<'a> {
    pub(crate) method: &'a Method,
    pub(crate) htu: &'a str,
    pub(crate) headers: &'a HeaderMap,
    pub(crate) access_token: Option<PresentedToken<'a>>,
}

fn refused(outcome: &'static str) -> GatewayError {
    warn!(
        event = "device_proof",
        outcome, "a bearer request was refused for its device proof"
    );
    GatewayError::TokenRejected(TokenRejection::DeviceProofInvalid)
}

fn single_proof(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(DEVICE_PROOF_HEADER).iter();
    let proof = values.next()?.to_str().ok()?;
    (values.next().is_none() && !proof.is_empty()).then_some(proof)
}

pub(crate) async fn verify(
    request: &DeviceProofRequest<'_>,
    replay: &ConnectionManager,
) -> Result<Option<String>, GatewayError> {
    let presented = request.access_token.ok_or(GatewayError::Unauthenticated)?;
    if presented.scheme == TokenScheme::Dpop {
        return Ok(None);
    }
    let proof = single_proof(request.headers).ok_or_else(|| refused("proof_missing"))?;
    let verified = dpop::validate_proof(
        request.method.as_str(),
        request.htu,
        presented.token,
        proof,
        replay,
    )
    .await
    .map_err(|error| match error {
        GatewayError::ServiceUnavailable => error,
        _ => refused("proof_invalid"),
    })?;
    Ok(Some(verified.jkt))
}

pub(crate) async fn enforce(
    db: &Db,
    replay: &ConnectionManager,
    authed: &AuthedUser,
    request: &DeviceProofRequest<'_>,
) -> Result<(), GatewayError> {
    match verify(request, replay).await? {
        Some(jkt) => db.bind_device_key(authed, &jkt).await,
        None => Ok(()),
    }
}

#[cfg(test)]
#[path = "device_proof_tests.rs"]
mod tests;
