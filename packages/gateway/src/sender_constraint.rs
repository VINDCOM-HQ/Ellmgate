use axum::http::{HeaderMap, Method};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use redis::aio::ConnectionManager;
use serde_json::Value;
use tracing::warn;

use crate::auth::EllmgateClaims;
use crate::dpop::{self, constant_time_eq};
use crate::error::{GatewayError, TokenRejection};
use crate::request_facts::{PresentedToken, TokenScheme};

const DPOP_HEADER: &str = "dpop";
const THUMBPRINT_BYTES: usize = 32;

#[derive(Clone, Copy)]
pub struct ProofTarget<'a> {
    pub method: &'a Method,
    pub htu: &'a str,
    pub headers: &'a HeaderMap,
}

#[derive(Clone, Copy)]
pub struct Presentation<'a> {
    pub token: PresentedToken<'a>,
    pub target: ProofTarget<'a>,
    pub replay: &'a ConnectionManager,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Binding {
    Unbound,
    ProofOfPossession,
}

fn binding_invalid(outcome: &'static str) -> GatewayError {
    warn!(
        event = "sender_constraint",
        outcome, "a request was refused by the access token's sender constraint"
    );
    GatewayError::TokenRejected(TokenRejection::DpopBindingInvalid)
}

fn proof_invalid(outcome: &'static str) -> GatewayError {
    warn!(
        event = "sender_constraint",
        outcome, "a DPoP proof for a sender-constrained access token was refused"
    );
    GatewayError::TokenRejected(TokenRejection::DpopProofInvalid)
}

fn well_formed_thumbprint(value: &str) -> bool {
    URL_SAFE_NO_PAD
        .decode(value)
        .ok()
        .filter(|bytes| bytes.len() == THUMBPRINT_BYTES)
        .is_some_and(|bytes| URL_SAFE_NO_PAD.encode(bytes) == value)
}

pub fn confirmation_jkt(claims: &EllmgateClaims) -> Result<Option<&str>, GatewayError> {
    let Some(cnf) = claims.extra("cnf") else {
        return Ok(None);
    };
    cnf.as_object()
        .filter(|members| members.len() == 1)
        .and_then(|members| members.get("jkt"))
        .and_then(Value::as_str)
        .filter(|jkt| well_formed_thumbprint(jkt))
        .map(Some)
        .ok_or_else(|| binding_invalid("unsupported_confirmation"))
}

fn single_proof(headers: &HeaderMap) -> Option<&str> {
    let mut values = headers.get_all(DPOP_HEADER).iter();
    let proof = values.next()?.to_str().ok()?;
    (values.next().is_none() && !proof.is_empty()).then_some(proof)
}

async fn possession(presentation: &Presentation<'_>, jkt: &str) -> Result<Binding, GatewayError> {
    let target = presentation.target;
    let proof = single_proof(target.headers).ok_or_else(|| proof_invalid("proof_missing"))?;
    let verified = dpop::validate_proof(
        target.method.as_str(),
        target.htu,
        presentation.token.token,
        proof,
        presentation.replay,
    )
    .await
    .map_err(|error| match error {
        GatewayError::ServiceUnavailable => error,
        _ => proof_invalid("proof_invalid"),
    })?;
    if !constant_time_eq(verified.jkt.as_bytes(), jkt.as_bytes()) {
        return Err(binding_invalid("proof_key_mismatch"));
    }
    Ok(Binding::ProofOfPossession)
}

pub async fn admit(
    claims: &EllmgateClaims,
    presentation: &Presentation<'_>,
) -> Result<Binding, GatewayError> {
    match (presentation.token.scheme, confirmation_jkt(claims)?) {
        (TokenScheme::Bearer, None) if presentation.target.headers.contains_key(DPOP_HEADER) => {
            Err(proof_invalid("proof_under_bearer"))
        }
        (TokenScheme::Bearer, None) => Ok(Binding::Unbound),
        (TokenScheme::Bearer, Some(_)) => Err(binding_invalid("bound_token_as_bearer")),
        (TokenScheme::Dpop, None) => Err(binding_invalid("unbound_token_as_dpop")),
        (TokenScheme::Dpop, Some(jkt)) => possession(presentation, jkt).await,
    }
}

#[cfg(test)]
#[path = "sender_constraint_tests.rs"]
mod tests;
