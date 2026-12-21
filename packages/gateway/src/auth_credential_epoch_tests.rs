use async_trait::async_trait;
use uuid::Uuid;

use super::*;
use crate::admin::{PrincipalResolveRequest, ResolvedPrincipal};
use crate::principal::PrincipalResolver;
use crate::revocation_feed::model::RevokedEntry;
use crate::revocation_feed::store::RevocationStore;

const ALICE: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";
const BOB: &str = "c4a6e2f1-8b3d-4a57-9e60-1f2d3c4b5a69";
const TENANT_ROW: &str = "5c7a1e90-3b42-4d16-8f95-7ae0c2d41b68";

struct Directory;

#[async_trait]
impl PrincipalResolver for Directory {
    async fn resolve(
        &self,
        request: &PrincipalResolveRequest,
    ) -> crate::error::Result<ResolvedPrincipal> {
        let user = if request.subject == "alice" || request.subject == ALICE {
            ALICE
        } else {
            BOB
        };
        Ok(ResolvedPrincipal {
            tenant_id: Uuid::parse_str(TENANT_ROW).map_err(|_| GatewayError::Unauthenticated)?,
            user_id: Uuid::parse_str(user).map_err(|_| GatewayError::Unauthenticated)?,
            enabled: true,
        })
    }
}

fn uuid_of(value: &str) -> Uuid {
    Uuid::parse_str(value).unwrap_or_default()
}

fn changed(user: &str, version: u64, valid_after: Option<i64>) -> RevokedEntry {
    RevokedEntry::UserCredentials {
        user_id: uuid_of(user),
        credential_version: version,
        tokens_valid_after: valid_after,
        revoked_at: now() - 60,
    }
}

fn store_with(entries: &[RevokedEntry]) -> RevocationStore {
    let store = RevocationStore::new();
    store.apply(entries, u64::try_from(now()).unwrap_or_default());
    store
}

fn console_claims(subject: &str, version: Option<u64>) -> Value {
    let mut claims = claims(LOCAL_ISSUER, "ellmgate-gateway");
    claims["sub"] = json!(subject);
    if let Some(version) = version {
        claims[gateway_core::auth::CREDENTIAL_VERSION_CLAIM] = json!(version);
    }
    claims
}

fn idp_claims(subject: &str, issued_at: i64) -> Value {
    let mut claims = claims(IDP_ISSUER, "agent-client");
    claims["sub"] = json!(subject);
    claims["iat"] = json!(issued_at);
    claims
}

async fn authenticate(
    verifier: &JwtVerifier,
    store: &RevocationStore,
    token: &str,
) -> Result<AuthedUser, GatewayError> {
    super::sender_constraint_tests::present_bearer(verifier, &Directory, store, token).await
}

async fn authenticate_delegated(
    verifier: &JwtVerifier,
    store: &RevocationStore,
    token: &str,
) -> Result<AuthedUser, GatewayError> {
    super::sender_constraint_tests::present_bot(verifier, &Directory, store, token).await
}

fn reauthentication_required(result: &Result<AuthedUser, GatewayError>) -> bool {
    matches!(
        result,
        Err(GatewayError::TokenRejected(
            gateway_core::error::TokenRejection::ReauthenticationRequired
        ))
    )
}

#[tokio::test]
async fn a_console_token_from_before_the_credential_change_is_refused() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let store = store_with(&[changed(ALICE, 2, None)]);
    let result = authenticate(
        &verifier,
        &store,
        &mint(&key, &console_claims("alice", Some(1))),
    )
    .await;
    assert!(reauthentication_required(&result));
}

#[tokio::test]
async fn a_console_token_from_before_the_versioned_claim_existed_is_refused_after_a_change() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let store = store_with(&[changed(ALICE, 2, None)]);
    let result = authenticate(
        &verifier,
        &store,
        &mint(&key, &console_claims("alice", None)),
    )
    .await;
    assert!(reauthentication_required(&result));
}

#[tokio::test]
async fn a_console_token_issued_after_the_credential_change_is_accepted() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let store = store_with(&[changed(ALICE, 2, None)]);
    let user = authenticate(
        &verifier,
        &store,
        &mint(&key, &console_claims("alice", Some(2))),
    )
    .await
    .expect("current credential version");
    assert_eq!(user.user().as_uuid(), uuid_of(ALICE));
}

#[tokio::test]
async fn another_users_console_token_is_unaffected() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let store = store_with(&[changed(ALICE, 2, Some(now()))]);
    for version in [None, Some(0), Some(1)] {
        let user = authenticate(
            &verifier,
            &store,
            &mint(&key, &console_claims("bob", version)),
        )
        .await
        .expect("bob has no credential change");
        assert_eq!(user.user().as_uuid(), uuid_of(BOB));
    }
}

#[tokio::test]
async fn without_credential_data_a_console_token_keeps_todays_lifetime_ceiling() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)]);
    let store = RevocationStore::new();
    assert!(
        authenticate(
            &verifier,
            &store,
            &mint(&key, &console_claims("alice", None))
        )
        .await
        .is_ok()
    );
}

#[tokio::test]
async fn an_identity_provider_token_issued_before_the_epoch_is_refused() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let epoch = now() - 30;
    let store = store_with(&[changed(ALICE, 1, Some(epoch))]);
    let result = authenticate(
        &verifier,
        &store,
        &mint(&key, &idp_claims("alice", epoch - 1)),
    )
    .await;
    assert!(reauthentication_required(&result));
}

#[tokio::test]
async fn an_identity_provider_token_issued_after_the_epoch_is_accepted() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url)]);
    let epoch = now() - 30;
    let store = store_with(&[changed(ALICE, 7, Some(epoch))]);
    for issued_at in [epoch, epoch + 1] {
        let user = authenticate(
            &verifier,
            &store,
            &mint(&key, &idp_claims("alice", issued_at)),
        )
        .await
        .expect("issued at or after the epoch");
        assert_eq!(user.user().as_uuid(), uuid_of(ALICE));
    }
}

#[tokio::test]
async fn an_identity_provider_token_without_iat_is_judged_by_its_nbf() {
    let key = test_key("idp-1");
    let server = jwks_server(json!({ "keys": [key.jwk.clone()] })).await;
    let verifier = managed(vec![idp_entry(&server.url).with_access_token_profile(
        crate::trusted_issuers::registry::AccessTokenProfile::Entra,
    )]);
    let epoch = now() - 30;
    let store = store_with(&[changed(ALICE, 1, Some(epoch))]);
    let nbf_only = |not_before: i64| {
        let mut claims = idp_claims("alice", not_before);
        if let Some(object) = claims.as_object_mut() {
            object.remove("iat");
        }
        claims["nbf"] = json!(not_before);
        claims["scp"] = json!("gateway.invoke");
        claims
    };
    let before = authenticate(
        &verifier,
        &store,
        &mint_typed(&key, &nbf_only(epoch - 1), Some("JWT")),
    )
    .await;
    assert!(reauthentication_required(&before));
    assert!(
        authenticate(
            &verifier,
            &store,
            &mint_typed(&key, &nbf_only(epoch), Some("JWT"))
        )
        .await
        .is_ok()
    );
}

fn delegated_claims(issued_at: i64, signed_in_at: Option<i64>) -> Value {
    let mut claims = json!({
        "iss": LOCAL_ISSUER,
        "aud": ["ellmgate-console-agent", "ellmgate-gateway-bot"],
        "sub": ALICE,
        "tid": TENANT,
        "azp": "ellmgate-bot-host",
        "act": {
            "sub": "bot-host:9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e",
            "bhid": "9b1c2d3e-4f5a-4b6c-8d7e-0f1a2b3c4d5e",
            "rid": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d"
        },
        "cnf": { "jkt": super::sender_constraint_tests::bot_jkt() },
        "bhe": 7,
        "acr": "platform_strong",
        "groups": [],
        "btools": ["recall"],
        "bmcp": [],
        "iat": issued_at,
        "exp": issued_at + 120,
        "jti": "77777777-7777-4777-8777-777777777777",
    });
    if let Some(signed_in_at) = signed_in_at {
        claims["auth_time"] = json!(signed_in_at);
    }
    claims
}

#[tokio::test]
async fn a_delegated_bot_token_authorised_before_the_users_epoch_is_refused() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)])
        .with_bot_delegation(Some(crate::test_support::delegation::ADMIT_ANY_BOT));
    let epoch = now() - 30;
    let store = store_with(&[changed(ALICE, 3, Some(epoch))]);
    let stale = authenticate_delegated(
        &verifier,
        &store,
        &mint(&key, &delegated_claims(epoch - 1, Some(epoch - 1))),
    )
    .await;
    assert!(reauthentication_required(&stale));
    let fresh = authenticate_delegated(
        &verifier,
        &store,
        &mint(&key, &delegated_claims(epoch, Some(epoch))),
    )
    .await
    .expect("authorised at the epoch");
    assert_eq!(fresh.user().as_uuid(), uuid_of(ALICE));
}

#[tokio::test]
async fn a_delegated_bot_token_re_minted_after_the_epoch_from_an_older_sign_in_is_refused() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)])
        .with_bot_delegation(Some(crate::test_support::delegation::ADMIT_ANY_BOT));
    let epoch = now() - 30;
    let store = store_with(&[changed(ALICE, 3, Some(epoch))]);
    let re_minted = authenticate_delegated(
        &verifier,
        &store,
        &mint(&key, &delegated_claims(now(), Some(now() - 3600))),
    )
    .await;
    assert!(reauthentication_required(&re_minted));
}

#[tokio::test]
async fn a_delegated_bot_token_without_a_sign_in_time_is_judged_by_its_issue_time() {
    let key = test_key("local-1");
    let verifier = managed(vec![local_entry(&key)])
        .with_bot_delegation(Some(crate::test_support::delegation::ADMIT_ANY_BOT));
    let epoch = now() - 30;
    let store = store_with(&[changed(ALICE, 3, Some(epoch))]);
    let stale = authenticate_delegated(
        &verifier,
        &store,
        &mint(&key, &delegated_claims(epoch - 1, None)),
    )
    .await;
    assert!(reauthentication_required(&stale));
    let fresh = authenticate_delegated(
        &verifier,
        &store,
        &mint(&key, &delegated_claims(epoch, None)),
    )
    .await
    .expect("issued at the epoch");
    assert_eq!(fresh.user().as_uuid(), uuid_of(ALICE));
}
