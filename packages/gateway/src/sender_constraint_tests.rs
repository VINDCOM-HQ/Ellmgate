use axum::http::{HeaderMap, HeaderValue, Method};
use serde_json::{Value, json};

use super::*;
use crate::dpop::tests::{ed25519_proof, ed25519_thumbprint};
use crate::redis_support::tests::{Answer, manager};

const HTU: &str = "https://gw.example.com/api/v1/chat";
const TOKEN: &str = "eyJ.bound.access-token";
const SEED: [u8; 32] = [11; 32];
const OTHER_SEED: [u8; 32] = [12; 32];

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn claims(extra: Value) -> Result<EllmgateClaims, serde_json::Error> {
    let mut base = json!({ "sub": "subject-1", "exp": 4_000_000_000_i64 });
    if let (Some(base), Some(extra)) = (base.as_object_mut(), extra.as_object()) {
        base.extend(extra.clone());
    }
    serde_json::from_value(base)
}

fn bound() -> Result<EllmgateClaims, serde_json::Error> {
    claims(json!({ "cnf": { "jkt": ed25519_thumbprint(SEED) } }))
}

fn headers_with(proofs: &[String]) -> Result<HeaderMap, axum::http::header::InvalidHeaderValue> {
    let mut map = HeaderMap::new();
    for proof in proofs {
        map.append("dpop", HeaderValue::from_str(proof)?);
    }
    Ok(map)
}

async fn admit_with(
    claims: &EllmgateClaims,
    scheme: TokenScheme,
    headers: &HeaderMap,
    answers: Vec<Answer>,
) -> Result<Result<Binding, GatewayError>, Box<dyn std::error::Error>> {
    let replay = manager(answers).await?;
    let presentation = Presentation {
        token: PresentedToken {
            scheme,
            token: TOKEN,
        },
        target: ProofTarget {
            method: &Method::POST,
            htu: HTU,
            headers,
        },
        replay: &replay,
    };
    Ok(admit(claims, &presentation).await)
}

fn rejected(result: &Result<Binding, GatewayError>) -> Option<TokenRejection> {
    match result {
        Err(GatewayError::TokenRejected(reason)) => Some(*reason),
        _ => None,
    }
}

#[tokio::test]
async fn an_unbound_token_under_bearer_is_admitted_without_a_proof() -> TestResult {
    let result = admit_with(
        &claims(json!({}))?,
        TokenScheme::Bearer,
        &HeaderMap::new(),
        vec![],
    )
    .await?;
    assert_eq!(result.ok(), Some(Binding::Unbound));
    Ok(())
}

#[tokio::test]
async fn an_unbound_token_under_bearer_with_a_dpop_header_is_refused_as_an_invalid_proof()
-> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-bearer-dpop");
    let result = admit_with(
        &claims(json!({}))?,
        TokenScheme::Bearer,
        &headers_with(&[proof])?,
        vec![Answer::Stored],
    )
    .await?;
    assert_eq!(rejected(&result), Some(TokenRejection::DpopProofInvalid));
    Ok(())
}

#[tokio::test]
async fn a_bound_token_under_bearer_is_refused_even_with_a_valid_proof() -> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-bearer");
    let result = admit_with(
        &bound()?,
        TokenScheme::Bearer,
        &headers_with(&[proof])?,
        vec![Answer::Stored],
    )
    .await?;
    assert_eq!(rejected(&result), Some(TokenRejection::DpopBindingInvalid));
    Ok(())
}

#[tokio::test]
async fn an_unbound_token_under_dpop_is_refused() -> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-unbound");
    let result = admit_with(
        &claims(json!({}))?,
        TokenScheme::Dpop,
        &headers_with(&[proof])?,
        vec![Answer::Stored],
    )
    .await?;
    assert_eq!(rejected(&result), Some(TokenRejection::DpopBindingInvalid));
    Ok(())
}

#[tokio::test]
async fn a_bound_token_under_dpop_with_a_proof_from_its_key_is_admitted() -> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-good");
    let result = admit_with(
        &bound()?,
        TokenScheme::Dpop,
        &headers_with(&[proof])?,
        vec![Answer::Stored],
    )
    .await?;
    assert_eq!(result.ok(), Some(Binding::ProofOfPossession));
    Ok(())
}

#[tokio::test]
async fn a_bound_token_under_dpop_with_a_proof_from_another_key_is_refused() -> TestResult {
    let proof = ed25519_proof(OTHER_SEED, "POST", HTU, TOKEN, "jti-other");
    let result = admit_with(
        &bound()?,
        TokenScheme::Dpop,
        &headers_with(&[proof])?,
        vec![Answer::Stored],
    )
    .await?;
    assert_eq!(rejected(&result), Some(TokenRejection::DpopBindingInvalid));
    Ok(())
}

#[tokio::test]
async fn a_bound_token_under_dpop_without_exactly_one_valid_proof_is_refused() -> TestResult {
    let good = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-one");
    let wrong_target = ed25519_proof(
        SEED,
        "POST",
        "https://evil.example/api/v1/chat",
        TOKEN,
        "jti-two",
    );
    for proofs in [vec![], vec![good.clone(), good], vec![wrong_target]] {
        let result = admit_with(
            &bound()?,
            TokenScheme::Dpop,
            &headers_with(&proofs)?,
            vec![Answer::Stored],
        )
        .await?;
        assert_eq!(rejected(&result), Some(TokenRejection::DpopProofInvalid));
    }
    Ok(())
}

#[tokio::test]
async fn a_replayed_proof_is_refused_and_an_unreachable_replay_cache_is_unavailable() -> TestResult
{
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-replay");
    let replayed = admit_with(
        &bound()?,
        TokenScheme::Dpop,
        &headers_with(std::slice::from_ref(&proof))?,
        vec![Answer::Exists],
    )
    .await?;
    assert_eq!(rejected(&replayed), Some(TokenRejection::DpopProofInvalid));
    let unavailable = admit_with(
        &bound()?,
        TokenScheme::Dpop,
        &headers_with(&[proof])?,
        vec![Answer::Silent],
    )
    .await?;
    assert!(matches!(unavailable, Err(GatewayError::ServiceUnavailable)));
    Ok(())
}

#[test]
fn a_confirmation_other_than_one_well_formed_jkt_is_refused() -> TestResult {
    let jkt = ed25519_thumbprint(SEED);
    for cnf in [
        json!(null),
        json!("jkt"),
        json!({}),
        json!({ "jkt": "short" }),
        json!({ "jkt": format!("{jkt}=") }),
        json!({ "x5t#S256": jkt }),
        json!({ "jkt": jkt, "x5t#S256": jkt }),
    ] {
        let claims = claims(json!({ "cnf": cnf }))?;
        assert!(
            matches!(
                confirmation_jkt(&claims),
                Err(GatewayError::TokenRejected(
                    TokenRejection::DpopBindingInvalid
                ))
            ),
            "{cnf}"
        );
    }
    assert_eq!(confirmation_jkt(&bound()?)?, Some(jkt.as_str()));
    assert_eq!(confirmation_jkt(&claims(json!({}))?)?, None);
    Ok(())
}
