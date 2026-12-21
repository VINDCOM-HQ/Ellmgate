use serde_json::{Value, json};

use async_trait::async_trait;

use super::tests::{
    IDP_ISSUER, LOCAL_ISSUER, TENANT, assert_unauthenticated, idp_entry, jwks_server, local_entry,
    managed, mint, static_entry, test_key,
};
use crate::admin::{PrincipalResolveRequest, ResolvedPrincipal};
use crate::error::GatewayError;
use crate::principal::PrincipalResolver;
use crate::revocation_feed::store::RevocationStore;
use crate::test_support::delegation::ADMIT_ANY_BOT;

struct Directory;

#[async_trait]
impl PrincipalResolver for Directory {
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

async fn authenticate(
    verifier: &super::JwtVerifier,
    token: &str,
) -> Result<super::AuthedUser, GatewayError> {
    super::sender_constraint_tests::present_bearer(
        verifier,
        &Directory,
        &RevocationStore::new(),
        token,
    )
    .await
}

fn ordinary_claims(issuer: &str, audience: &str, client: Value) -> Value {
    let now = chrono::Utc::now().timestamp();
    let mut claims = json!({
        "iss": issuer,
        "aud": audience,
        "sub": "subject-1",
        "tid": TENANT,
        "iat": now,
        "exp": now + 300,
    });
    if let (Some(claims), Some(client)) = (claims.as_object_mut(), client.as_object()) {
        claims.extend(client.clone());
    }
    claims
}

fn delegated_claims(now: i64) -> Value {
    let host = "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e";
    json!({
        "iss": LOCAL_ISSUER,
        "aud": ["ellmgate-console-agent", "ellmgate-gateway-bot"],
        "sub": "a1b2c3d4-0000-4000-8000-00000000a001",
        "tid": TENANT,
        "azp": "ellmgate-bot-host",
        "act": { "sub": format!("bot-host:{host}"), "bhid": host, "rid": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d" },
        "cnf": { "jkt": super::sender_constraint_tests::bot_jkt() },
        "bhe": 7,
        "btools": [],
        "bmcp": [],
        "iat": now,
        "exp": now + 300,
        "jti": "77777777-7777-4777-8777-777777777777",
    })
}

#[tokio::test]
async fn the_community_gateway_refuses_every_delegated_bot_token() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    assert!(verifier.bot.is_none());
    let claims = delegated_claims(chrono::Utc::now().timestamp());
    assert_unauthenticated(verifier.verify(&mint(&key, &claims)).await);
}

#[tokio::test]
async fn the_refusal_comes_before_any_key_lookup_or_signature_check() {
    let key = test_key("local-1");
    let stranger = test_key("unknown-kid");
    let verifier = managed(vec![local_entry(&key)]);
    let expired = delegated_claims(chrono::Utc::now().timestamp() - 3600);
    for token in [mint(&key, &expired), mint(&stranger, &expired)] {
        assert!(matches!(
            verifier.verify(&token).await,
            Err(GatewayError::Unauthenticated)
        ));
    }
}

#[tokio::test]
async fn an_identity_provider_token_naming_the_bot_client_is_refused_on_every_route() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    for bot in [None, Some(ADMIT_ANY_BOT)] {
        let verifier = managed(vec![idp_entry(&server.url)]).with_bot_delegation(bot);
        let token = mint(
            &key,
            &ordinary_claims(
                IDP_ISSUER,
                "agent-client",
                json!({ "azp": "ellmgate-bot-host", "client_id": "ellmgate-bot-host", "jti": "test-token" }),
            ),
        );
        assert!(matches!(
            authenticate(&verifier, &token).await,
            Err(GatewayError::Unauthenticated)
        ));
        let person = mint(
            &key,
            &ordinary_claims(
                IDP_ISSUER,
                "agent-client",
                json!({ "azp": "agent-client", "client_id": "agent-client", "jti": "test-token" }),
            ),
        );
        let user = authenticate(&verifier, &person)
            .await
            .unwrap_or_else(|error| panic!("{error:?}"));
        assert!(user.delegation().is_none());
    }
}

#[tokio::test]
async fn static_and_console_tokens_naming_the_bot_client_without_a_delegation_are_refused() {
    let key = test_key("local-1");
    for (entry, client) in [
        (static_entry(&key), json!({ "azp": "ellmgate-bot-host" })),
        (
            local_entry(&key),
            json!({ "client_id": "ellmgate-bot-host" }),
        ),
        (local_entry(&key), json!({ "azp": " ellmgate-bot-host " })),
    ] {
        let verifier = managed(vec![entry]).with_bot_delegation(Some(ADMIT_ANY_BOT));
        let token = mint(
            &key,
            &ordinary_claims(LOCAL_ISSUER, "ellmgate-gateway", client),
        );
        assert!(matches!(
            verifier.verify(&token).await,
            Err(GatewayError::Unauthenticated)
        ));
    }
}

#[tokio::test]
async fn an_admitted_bot_token_still_authenticates_with_its_delegation() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]).with_bot_delegation(Some(ADMIT_ANY_BOT));
    let token = mint(&key, &delegated_claims(chrono::Utc::now().timestamp()));
    let user = super::sender_constraint_tests::present_bot(
        &verifier,
        &Directory,
        &RevocationStore::new(),
        &token,
    )
    .await
    .unwrap_or_else(|error| panic!("{error:?}"));
    assert!(user.claims_delegation());
    assert!(user.delegation().is_some());
    assert!(matches!(
        authenticate(&verifier, &token).await,
        Err(GatewayError::TokenRejected(
            gateway_core::error::TokenRejection::DpopBindingInvalid
        ))
    ));
}

#[test]
fn every_bearer_extractor_authenticates_through_the_refusing_path() {
    let extractor = include_str!("auth.rs")
        .split("impl FromRequestParts<crate::state::AppState> for AuthedUser")
        .nth(1)
        .unwrap_or_default();
    assert!(extractor.contains("authenticate_presented("));
    assert!(
        include_str!("auth_context.rs")
            .contains("crate::auth::authenticate_access_token_explained(")
    );
    let explained = include_str!("auth.rs")
        .split("pub async fn authenticate_access_token_explained(")
        .nth(1)
        .and_then(|rest| {
            rest.split(
                "
pub ",
            )
            .next()
        })
        .unwrap_or_default();
    assert!(explained.contains("verified_principal("));
    assert!(explained.contains("admit_epoch("));
}
