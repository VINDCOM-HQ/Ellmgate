use axum::http::{HeaderMap, HeaderValue, Method};

use super::*;
use crate::dpop::tests::{ed25519_proof, ed25519_thumbprint};
use crate::redis_support::tests::{Answer, manager};
use crate::request_facts::{PresentedToken, TokenScheme};

const HTU: &str = "https://gw.example.com/api/v1/chat";
const TOKEN: &str = "eyJ.unbound.access-token";
const SEED: [u8; 32] = [21; 32];

type TestResult = Result<(), Box<dyn std::error::Error>>;

fn headers(pairs: &[(&'static str, &str)]) -> Result<HeaderMap, Box<dyn std::error::Error>> {
    let mut map = HeaderMap::new();
    for (name, value) in pairs {
        map.append(*name, HeaderValue::from_str(value)?);
    }
    Ok(map)
}

fn bearer() -> Option<PresentedToken<'static>> {
    Some(PresentedToken {
        scheme: TokenScheme::Bearer,
        token: TOKEN,
    })
}

async fn verify_with(
    token: Option<PresentedToken<'_>>,
    headers: &HeaderMap,
    answers: Vec<Answer>,
) -> Result<Result<Option<String>, GatewayError>, Box<dyn std::error::Error>> {
    let replay = manager(answers).await?;
    Ok(verify(
        &DeviceProofRequest {
            method: &Method::POST,
            htu: HTU,
            headers,
            access_token: token,
        },
        &replay,
    )
    .await)
}

fn refused_as_device_proof(result: &Result<Option<String>, GatewayError>) -> bool {
    matches!(
        result,
        Err(GatewayError::TokenRejected(
            TokenRejection::DeviceProofInvalid
        ))
    )
}

#[tokio::test]
async fn a_bearer_request_with_a_valid_device_proof_yields_the_device_key_thumbprint() -> TestResult
{
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-device-good");
    let result = verify_with(
        bearer(),
        &headers(&[(DEVICE_PROOF_HEADER, &proof)])?,
        vec![Answer::Stored],
    )
    .await?;
    assert_eq!(result.ok().flatten(), Some(ed25519_thumbprint(SEED)));
    Ok(())
}

#[tokio::test]
async fn a_bearer_request_without_exactly_one_device_proof_is_refused() -> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-device-twice");
    for pairs in [
        vec![],
        vec![(DEVICE_PROOF_HEADER, "")],
        vec![
            (DEVICE_PROOF_HEADER, proof.as_str()),
            (DEVICE_PROOF_HEADER, proof.as_str()),
        ],
    ] {
        let result = verify_with(bearer(), &headers(&pairs)?, vec![Answer::Stored]).await?;
        assert!(refused_as_device_proof(&result), "{pairs:?}");
    }
    Ok(())
}

#[tokio::test]
async fn a_bearer_request_whose_device_proof_is_only_in_the_dpop_header_is_refused() -> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-device-dpop");
    let result = verify_with(
        bearer(),
        &headers(&[("dpop", &proof)])?,
        vec![Answer::Stored],
    )
    .await?;
    assert!(refused_as_device_proof(&result));
    Ok(())
}

#[tokio::test]
async fn an_invalid_or_replayed_device_proof_is_refused() -> TestResult {
    let wrong_target = ed25519_proof(SEED, "POST", "https://evil.example/api/v1/chat", TOKEN, "a");
    let wrong_token = ed25519_proof(SEED, "POST", HTU, "another-token", "b");
    let wrong_method = ed25519_proof(SEED, "GET", HTU, TOKEN, "c");
    for proof in [
        wrong_target,
        wrong_token,
        wrong_method,
        "not.a.jwt".to_string(),
    ] {
        let result = verify_with(
            bearer(),
            &headers(&[(DEVICE_PROOF_HEADER, &proof)])?,
            vec![Answer::Stored],
        )
        .await?;
        assert!(refused_as_device_proof(&result), "{proof}");
    }
    let replayed = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-device-replay");
    let result = verify_with(
        bearer(),
        &headers(&[(DEVICE_PROOF_HEADER, &replayed)])?,
        vec![Answer::Exists],
    )
    .await?;
    assert!(refused_as_device_proof(&result));
    Ok(())
}

#[tokio::test]
async fn an_unreachable_replay_cache_is_unavailable_not_a_refusal() -> TestResult {
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-device-silent");
    let result = verify_with(
        bearer(),
        &headers(&[(DEVICE_PROOF_HEADER, &proof)])?,
        vec![Answer::Silent],
    )
    .await?;
    assert!(matches!(result, Err(GatewayError::ServiceUnavailable)));
    Ok(())
}

#[tokio::test]
async fn a_sender_constrained_request_needs_no_device_proof() -> TestResult {
    let result = verify_with(
        Some(PresentedToken {
            scheme: TokenScheme::Dpop,
            token: TOKEN,
        }),
        &HeaderMap::new(),
        vec![],
    )
    .await?;
    assert_eq!(result.ok(), Some(None));
    Ok(())
}

#[tokio::test]
async fn a_request_without_an_access_token_is_unauthenticated() -> TestResult {
    let result = verify_with(None, &HeaderMap::new(), vec![]).await?;
    assert!(matches!(result, Err(GatewayError::Unauthenticated)));
    Ok(())
}

#[test]
fn the_device_proof_header_is_the_documented_name() {
    assert_eq!(DEVICE_PROOF_HEADER, "x-ellmgate-device-proof");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + applied migrations"]
async fn a_verified_device_proof_binds_the_device_key_to_the_user() -> TestResult {
    let Ok(url) = std::env::var("GATEWAY_TEST_DATABASE_URL") else {
        return Ok(());
    };
    let db = Db::connect(&url, 4).await?;
    let authed = AuthedUser::for_test(
        crate::ids::TenantId::new(uuid::Uuid::new_v4()),
        crate::ids::UserId::new(uuid::Uuid::new_v4()),
    );
    let replay = manager(vec![Answer::Stored]).await?;
    let proof = ed25519_proof(SEED, "POST", HTU, TOKEN, "jti-device-bind");
    let headers = headers(&[(DEVICE_PROOF_HEADER, &proof)])?;
    enforce(
        &db,
        &replay,
        &authed,
        &DeviceProofRequest {
            method: &Method::POST,
            htu: HTU,
            headers: &headers,
            access_token: bearer(),
        },
    )
    .await?;
    let mut scoped = db.scope(&authed).await?;
    let bound: Vec<String> = sqlx::query_scalar("SELECT jkt FROM user_device_keys")
        .fetch_all(scoped.tx().as_mut())
        .await?;
    scoped.rollback().await?;
    assert_eq!(bound, vec![ed25519_thumbprint(SEED)]);
    Ok(())
}
