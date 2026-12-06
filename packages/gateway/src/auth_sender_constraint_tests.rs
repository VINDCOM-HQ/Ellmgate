use async_trait::async_trait;
use axum::http::{HeaderMap, HeaderValue, Method};
use serde_json::{Value, json};

use super::tests::{LOCAL_ISSUER, TENANT, local_entry, managed, mint, test_key};
use super::*;
use crate::admin::{PrincipalResolveRequest, ResolvedPrincipal};
use crate::dpop::tests::{ed25519_proof, ed25519_thumbprint};
use crate::principal::CachedPrincipal;
use crate::redis_support::tests::{Answer, manager};
use crate::request_facts::{PresentedToken, TokenScheme};
use crate::sender_constraint::ProofTarget;

pub(super) const BOT_SEED: [u8; 32] = [21; 32];
const OTHER_SEED: [u8; 32] = [22; 32];
const HTU: &str = "https://gw.example.com/api/v1/chat";

pub(super) struct AnyPrincipal;

#[async_trait]
impl PrincipalResolver for AnyPrincipal {
    async fn resolve(
        &self,
        _request: &PrincipalResolveRequest,
    ) -> crate::error::Result<ResolvedPrincipal> {
        Ok(ResolvedPrincipal {
            tenant_id: uuid::Uuid::from_u128(1),
            user_id: uuid::Uuid::from_u128(2),
            enabled: true,
        })
    }
}

pub(super) struct NoPrincipalCache;

#[async_trait]
impl PrincipalCache for NoPrincipalCache {
    async fn get(&self, _key: &str) -> Option<CachedPrincipal> {
        None
    }

    async fn put(&self, _key: &str, _value: CachedPrincipal) {}
}

#[must_use]
pub(super) fn bot_jkt() -> String {
    ed25519_thumbprint(BOT_SEED)
}

#[must_use]
pub(super) fn bot_proof(token: &str) -> String {
    ed25519_proof(
        BOT_SEED,
        "POST",
        HTU,
        token,
        &uuid::Uuid::new_v4().to_string(),
    )
}

pub(super) struct Presented<'a> {
    pub(super) scheme: TokenScheme,
    pub(super) token: &'a str,
    pub(super) proof: Option<String>,
}

pub(super) async fn present(
    verifier: &JwtVerifier,
    resolver: &dyn PrincipalResolver,
    revocations: &RevocationStore,
    presented: Presented<'_>,
) -> Result<AuthedUser, GatewayError> {
    let replay = manager(vec![Answer::Stored])
        .await
        .map_err(|error| GatewayError::Internal(anyhow::anyhow!(error.to_string())))?;
    let mut headers = HeaderMap::new();
    if let Some(proof) = presented.proof.as_deref() {
        let value = HeaderValue::from_str(proof)
            .map_err(|error| GatewayError::Internal(anyhow::anyhow!(error)))?;
        headers.insert("dpop", value);
    }
    authenticate_access_token(
        verifier,
        resolver,
        &NoPrincipalCache,
        revocations,
        &Presentation {
            token: PresentedToken {
                scheme: presented.scheme,
                token: presented.token,
            },
            target: ProofTarget {
                method: &Method::POST,
                htu: HTU,
                headers: &headers,
            },
            replay: &replay,
        },
    )
    .await
}

pub(super) async fn present_bearer(
    verifier: &JwtVerifier,
    resolver: &dyn PrincipalResolver,
    revocations: &RevocationStore,
    token: &str,
) -> Result<AuthedUser, GatewayError> {
    present(
        verifier,
        resolver,
        revocations,
        Presented {
            scheme: TokenScheme::Bearer,
            token,
            proof: None,
        },
    )
    .await
}

pub(super) async fn present_bot(
    verifier: &JwtVerifier,
    resolver: &dyn PrincipalResolver,
    revocations: &RevocationStore,
    token: &str,
) -> Result<AuthedUser, GatewayError> {
    present(
        verifier,
        resolver,
        revocations,
        Presented {
            scheme: TokenScheme::Dpop,
            token,
            proof: Some(bot_proof(token)),
        },
    )
    .await
}

fn console_claims(extra: Value) -> Value {
    let now = chrono::Utc::now().timestamp();
    let mut claims = json!({
        "iss": LOCAL_ISSUER,
        "aud": "ellmgate-gateway",
        "sub": "subject-1",
        "tid": TENANT,
        "client_id": "ellmgate-tui",
        "iat": now,
        "exp": now + 300,
    });
    if let (Some(claims), Some(extra)) = (claims.as_object_mut(), extra.as_object()) {
        claims.extend(extra.clone());
    }
    claims
}

fn rejection(result: Result<AuthedUser, GatewayError>) -> Option<TokenRejection> {
    match result {
        Err(GatewayError::TokenRejected(reason)) => Some(reason),
        _ => None,
    }
}

#[tokio::test]
async fn a_token_bound_by_cnf_jkt_is_refused_under_the_bearer_scheme() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let token = mint(
        &key,
        &console_claims(json!({ "cnf": { "jkt": bot_jkt() } })),
    );
    let result = present(
        &verifier,
        &AnyPrincipal,
        &RevocationStore::new(),
        Presented {
            scheme: TokenScheme::Bearer,
            token: &token,
            proof: Some(bot_proof(&token)),
        },
    )
    .await;
    assert_eq!(rejection(result), Some(TokenRejection::DpopBindingInvalid));
}

#[tokio::test]
async fn a_token_bound_by_cnf_jkt_is_admitted_under_dpop_with_a_proof_from_its_key() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let token = mint(
        &key,
        &console_claims(json!({ "cnf": { "jkt": bot_jkt() } })),
    );
    let admitted = present_bot(&verifier, &AnyPrincipal, &RevocationStore::new(), &token).await;
    assert!(admitted.is_ok(), "{admitted:?}");
    let foreign = present(
        &verifier,
        &AnyPrincipal,
        &RevocationStore::new(),
        Presented {
            scheme: TokenScheme::Dpop,
            token: &token,
            proof: Some(ed25519_proof(
                OTHER_SEED,
                "POST",
                HTU,
                &token,
                "jti-foreign",
            )),
        },
    )
    .await;
    assert_eq!(rejection(foreign), Some(TokenRejection::DpopBindingInvalid));
    let missing = present(
        &verifier,
        &AnyPrincipal,
        &RevocationStore::new(),
        Presented {
            scheme: TokenScheme::Dpop,
            token: &token,
            proof: None,
        },
    )
    .await;
    assert_eq!(rejection(missing), Some(TokenRejection::DpopProofInvalid));
}

#[tokio::test]
async fn an_unbound_token_is_refused_under_the_dpop_scheme_and_admitted_under_bearer() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let token = mint(&key, &console_claims(json!({})));
    let dpop = present(
        &verifier,
        &AnyPrincipal,
        &RevocationStore::new(),
        Presented {
            scheme: TokenScheme::Dpop,
            token: &token,
            proof: Some(bot_proof(&token)),
        },
    )
    .await;
    assert_eq!(rejection(dpop), Some(TokenRejection::DpopBindingInvalid));
    let bearer = present_bearer(&verifier, &AnyPrincipal, &RevocationStore::new(), &token).await;
    assert!(bearer.is_ok(), "{bearer:?}");
}

#[test]
fn every_access_token_extractor_runs_the_sender_constraint() {
    let source = include_str!("auth.rs");
    let principal = source
        .split("async fn verified_principal(")
        .nth(1)
        .and_then(|rest| {
            rest.split(
                "
fn ",
            )
            .next()
        })
        .unwrap_or_default();
    let verify = principal.find("verify_session(").unwrap_or(usize::MAX);
    let admit = principal
        .find("sender_constraint::admit(")
        .unwrap_or(usize::MAX);
    let resolve = principal.find("resolve_authed_user(").unwrap_or(usize::MAX);
    assert!(verify < admit && admit < resolve, "{principal}");
    for entry in [
        "pub async fn authenticate_access_token(",
        "pub async fn authenticate_access_token_explained(",
    ] {
        let body = source
            .split(entry)
            .nth(1)
            .and_then(|rest| {
                rest.split(
                    "
pub ",
                )
                .next()
            })
            .unwrap_or_default();
        assert!(body.contains("verified_principal("), "{entry}");
    }
    assert!(
        include_str!("auth_context.rs")
            .contains("crate::auth::authenticate_access_token_explained(")
    );
}
