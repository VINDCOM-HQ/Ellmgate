use std::collections::HashSet;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use jsonwebtoken::jwk::{AlgorithmParameters, EllipticCurve, Jwk};
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use redis::aio::ConnectionManager;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tracing::{debug, error, warn};

use crate::error::GatewayError;

pub const MAX_PROOF_LEN: usize = 4 * 1024;

const IAT_LEEWAY_SECONDS: i64 = 60;

const JTI_TTL_SECONDS: u64 = 120;

const PROOF_ALGORITHMS: [Algorithm; 2] = [Algorithm::ES256, Algorithm::EdDSA];

#[derive(Debug, Clone)]
pub struct DpopProof {
    pub jkt: String,
}

#[derive(Debug, Deserialize)]
struct ProofClaims {
    jti: String,
    htm: String,
    htu: String,
    iat: i64,
    ath: String,
}

pub async fn validate_proof(
    method: &str,
    htu: &str,
    bearer: &str,
    proof: &str,
    redis: &ConnectionManager,
) -> Result<DpopProof, GatewayError> {
    if proof.len() > MAX_PROOF_LEN {
        debug!(len = proof.len(), "dpop proof exceeds MAX_PROOF_LEN");
        return Err(GatewayError::Unauthenticated);
    }

    let (jkt, jti) = verify_proof_sync(method, htu, bearer, proof)?;

    check_and_record_jti(redis, &jti).await?;

    Ok(DpopProof { jkt })
}

fn verify_proof_sync(
    method: &str,
    htu: &str,
    bearer: &str,
    proof: &str,
) -> Result<(String, String), GatewayError> {
    let header = decode_header(proof).map_err(|e| {
        debug!(error = %e, "dpop proof header parse failed");
        GatewayError::Unauthenticated
    })?;

    if header.typ.as_deref() != Some("dpop+jwt") {
        debug!(typ = ?header.typ, "dpop proof typ != dpop+jwt");
        return Err(GatewayError::Unauthenticated);
    }
    if !PROOF_ALGORITHMS.contains(&header.alg) {
        debug!(alg = ?header.alg, "dpop proof alg is not ES256 or EdDSA");
        return Err(GatewayError::Unauthenticated);
    }

    let jwk = header.jwk.ok_or_else(|| {
        debug!("dpop proof missing embedded jwk");
        GatewayError::Unauthenticated
    })?;

    if proof_header_has_private_params(proof)? {
        warn!("dpop proof jwk carries private params");
        return Err(GatewayError::Unauthenticated);
    }

    let (key, jkt) = proof_key(&jwk, header.alg)?;

    let validation = build_validation(header.alg);
    let data = decode::<ProofClaims>(proof, &key, &validation).map_err(|e| {
        debug!(error = %e, "dpop proof signature/claims invalid");
        GatewayError::Unauthenticated
    })?;
    let claims = data.claims;

    if !claims.htm.eq_ignore_ascii_case(method) {
        debug!(proof_htm = %claims.htm, request = %method, "dpop htm mismatch");
        return Err(GatewayError::Unauthenticated);
    }

    if canonical_htu(&claims.htu) != canonical_htu(htu) {
        debug!(proof_htu = %claims.htu, request = %htu, "dpop htu mismatch");
        return Err(GatewayError::Unauthenticated);
    }

    let now = crate::clock::unix_now_i64();
    if (claims.iat - now).abs() > IAT_LEEWAY_SECONDS {
        debug!(iat = claims.iat, now, "dpop iat outside acceptance window");
        return Err(GatewayError::Unauthenticated);
    }

    let expected_ath = URL_SAFE_NO_PAD.encode(Sha256::digest(bearer.as_bytes()));
    if !constant_time_eq(claims.ath.as_bytes(), expected_ath.as_bytes()) {
        debug!("dpop ath mismatch (proof not bound to this access token)");
        return Err(GatewayError::Unauthenticated);
    }

    Ok((jkt, claims.jti))
}

fn proof_key(jwk: &Jwk, alg: Algorithm) -> Result<(DecodingKey, String), GatewayError> {
    let invalid = |e: jsonwebtoken::errors::Error| {
        debug!(error = %e, "dpop proof jwk components invalid");
        GatewayError::Unauthenticated
    };
    match (&jwk.algorithm, alg) {
        (AlgorithmParameters::EllipticCurve(ec), Algorithm::ES256)
            if ec.curve == EllipticCurve::P256 =>
        {
            let key = DecodingKey::from_ec_components(&ec.x, &ec.y).map_err(invalid)?;
            Ok((key, jwk_thumbprint_p256(&ec.x, &ec.y)))
        }
        (AlgorithmParameters::OctetKeyPair(okp), Algorithm::EdDSA)
            if okp.curve == EllipticCurve::Ed25519 =>
        {
            let key = DecodingKey::from_ed_components(&okp.x).map_err(invalid)?;
            Ok((key, jwk_thumbprint_ed25519(&okp.x)))
        }
        _ => {
            debug!(
                "dpop proof jwk does not match its alg (EC P-256 for ES256, OKP Ed25519 for EdDSA)"
            );
            Err(GatewayError::Unauthenticated)
        }
    }
}

fn build_validation(alg: Algorithm) -> Validation {
    let mut v = Validation::new(alg);
    v.algorithms = vec![alg];
    v.required_spec_claims = HashSet::new();
    v.validate_exp = false;
    v.validate_nbf = false;
    v.validate_aud = false;
    v
}

fn proof_header_has_private_params(proof: &str) -> Result<bool, GatewayError> {
    let header_b64 = proof
        .split('.')
        .next()
        .ok_or(GatewayError::Unauthenticated)?;
    let bytes = URL_SAFE_NO_PAD
        .decode(header_b64)
        .map_err(|_| GatewayError::Unauthenticated)?;
    let value: serde_json::Value =
        serde_json::from_slice(&bytes).map_err(|_| GatewayError::Unauthenticated)?;
    let has_d = value.get("jwk").and_then(|j| j.get("d")).is_some();
    Ok(has_d)
}

fn jwk_thumbprint_p256(x: &str, y: &str) -> String {
    let canonical = format!(
        r#"{{"crv":"P-256","kty":"EC","x":{x},"y":{y}}}"#,
        x = json_string(x),
        y = json_string(y),
    );
    URL_SAFE_NO_PAD.encode(Sha256::digest(canonical.as_bytes()))
}

fn jwk_thumbprint_ed25519(x: &str) -> String {
    let canonical = format!(
        r#"{{"crv":"Ed25519","kty":"OKP","x":{x}}}"#,
        x = json_string(x),
    );
    URL_SAFE_NO_PAD.encode(Sha256::digest(canonical.as_bytes()))
}

fn json_string(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_else(|_| format!("\"{s}\""))
}

async fn check_and_record_jti(redis: &ConnectionManager, jti: &str) -> Result<(), GatewayError> {
    if jti.is_empty() || jti.len() > 256 {
        debug!(len = jti.len(), "dpop jti length out of bounds");
        return Err(GatewayError::Unauthenticated);
    }
    let key = format!("ibgw:dpop:jti:{jti}");
    match crate::redis_support::reserve_once(redis, &key, JTI_TTL_SECONDS).await {
        crate::redis_support::Reservation::Fresh => Ok(()),
        crate::redis_support::Reservation::Replayed => {
            warn!("dpop jti replay detected");
            Err(GatewayError::Unauthenticated)
        }
        crate::redis_support::Reservation::Unavailable => {
            error!("dpop jti replay cache unavailable, refusing with 503");
            Err(GatewayError::ServiceUnavailable)
        }
    }
}

#[must_use]
pub fn reconstruct_htu(
    uri: &axum::http::Uri,
    headers: &axum::http::HeaderMap,
    trusted_for_headers: bool,
) -> String {
    reconstruct_listener_htu(uri, headers, trusted_for_headers, false)
}

pub(crate) fn reconstruct_listener_htu(
    uri: &axum::http::Uri,
    headers: &axum::http::HeaderMap,
    trusted_for_headers: bool,
    direct_tls: bool,
) -> String {
    let path = uri.path();

    let host = if trusted_for_headers {
        header_str(headers, "x-forwarded-host").or_else(|| header_str(headers, "host"))
    } else {
        header_str(headers, "host")
    }
    .or_else(|| uri.authority().map(|a| a.as_str().to_string()))
    .unwrap_or_default();

    let scheme = if direct_tls {
        Some("https")
    } else if trusted_for_headers {
        header_str(headers, "x-forwarded-proto").and_then(|proto| forwarded_scheme(&proto))
    } else {
        None
    }
    .unwrap_or("http");

    format!("{scheme}://{host}{path}")
}

fn forwarded_scheme(raw: &str) -> Option<&'static str> {
    ["https", "http"]
        .into_iter()
        .find(|scheme| raw.eq_ignore_ascii_case(scheme))
}

fn header_str(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(',').next().unwrap_or(s).trim().to_string())
        .filter(|s| !s.is_empty())
}

#[must_use]
pub(crate) fn canonical_htu(htu: &str) -> String {
    let Some((scheme, rest)) = htu.split_once("://") else {
        return htu.to_string();
    };
    let default_port = match scheme {
        "https" => "443",
        "http" => "80",
        _ => return htu.to_string(),
    };

    let (authority, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };

    let port_colon = if let Some(close) = authority.rfind(']') {
        authority[close..].find(':').map(|rel| close + rel)
    } else {
        authority.rfind(':')
    };

    let canonical_authority = match port_colon {
        Some(i) if &authority[i + 1..] == default_port => &authority[..i],
        _ => authority,
    };

    format!("{scheme}://{canonical_authority}{path}")
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
#[path = "dpop_tests.rs"]
pub(crate) mod tests;
