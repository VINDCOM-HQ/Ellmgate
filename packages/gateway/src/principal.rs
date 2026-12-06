use std::sync::Arc;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tracing::warn;
use uuid::Uuid;

use crate::admin::{AdminClient, PrincipalResolveRequest, ResolvedPrincipal};
use crate::auth::{AuthedUser, Delegation, IdentityClaimConfig};
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::ratelimit::RateLimiter;
use gateway_core::auth::EllmgateClaims;

pub const PRINCIPAL_CACHE_PREFIX: &str = "ibgw:pr:";
pub const PRINCIPAL_CACHE_TTL_SECS: i64 = 60;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct CachedPrincipal {
    pub tenant_id: Uuid,
    pub user_id: Uuid,
}

#[must_use]
pub fn principal_cache_key(issuer: &str, subject: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(issuer.as_bytes());
    hasher.update([0x1f]);
    hasher.update(subject.as_bytes());
    format!("{PRINCIPAL_CACHE_PREFIX}{:x}", hasher.finalize())
}

#[async_trait]
pub trait PrincipalResolver: Send + Sync {
    async fn resolve(&self, request: &PrincipalResolveRequest) -> Result<ResolvedPrincipal>;
}

#[async_trait]
impl PrincipalResolver for Arc<dyn AdminClient> {
    async fn resolve(&self, request: &PrincipalResolveRequest) -> Result<ResolvedPrincipal> {
        self.as_ref().resolve_principal(request).await
    }
}

#[async_trait]
pub trait PrincipalCache: Send + Sync {
    async fn get(&self, key: &str) -> Option<CachedPrincipal>;
    async fn put(&self, key: &str, value: CachedPrincipal);
}

#[async_trait]
impl PrincipalCache for RateLimiter {
    async fn get(&self, key: &str) -> Option<CachedPrincipal> {
        self.get_json::<CachedPrincipal>(key).await
    }

    async fn put(&self, key: &str, value: CachedPrincipal) {
        self.set_json(key, &value, PRINCIPAL_CACHE_TTL_SECS).await;
    }
}

pub fn principal_resolve_request(
    identity: &IdentityClaimConfig,
    claims: &EllmgateClaims,
) -> Result<PrincipalResolveRequest> {
    let issuer = identity.require_matching_issuer(claims)?;
    let tenant_directory_id = identity.resolve_tenant(claims)?;
    let subject = claims.principal_hint(identity)?;

    Ok(PrincipalResolveRequest {
        issuer: issuer.to_string(),
        tenant_directory_id: tenant_directory_id.to_string(),
        subject: subject.to_string(),
        email: claims.email().map(str::to_string),
        display_name: claims.display_name().map(str::to_string),
        groups: claims.effective_groups().to_vec(),
    })
}

pub async fn resolve_authed_user(
    resolver: &dyn PrincipalResolver,
    cache: &dyn PrincipalCache,
    identity: &IdentityClaimConfig,
    claims: &EllmgateClaims,
    delegation: Option<Arc<Delegation>>,
) -> Result<AuthedUser> {
    let request = principal_resolve_request(identity, claims)?;
    let cache_key = principal_cache_key(&request.issuer, &request.subject);

    if let Some(cached) = cache.get(&cache_key).await {
        return Ok(AuthedUser::from_resolved(
            claims,
            TenantId::new(cached.tenant_id),
            UserId::new(cached.user_id),
            delegation,
        ));
    }

    let resolved = match resolver.resolve(&request).await {
        Ok(resolved) => resolved,
        Err(GatewayError::AdminConsoleUnavailable)
        | Err(GatewayError::Internal(_))
        | Err(GatewayError::Db(_)) => {
            return Err(GatewayError::IdentityResolutionUnavailable);
        }
        Err(other) => return Err(other),
    };

    if !resolved.enabled {
        warn!("resolved principal is disabled; refusing the request");
        return Err(GatewayError::Forbidden(ForbiddenReason::UserDisabled));
    }

    cache
        .put(
            &cache_key,
            CachedPrincipal {
                tenant_id: resolved.tenant_id,
                user_id: resolved.user_id,
            },
        )
        .await;

    Ok(AuthedUser::from_resolved(
        claims,
        TenantId::new(resolved.tenant_id),
        UserId::new(resolved.user_id),
        delegation,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ENTRA_TID: &str = "72f988bf-86f1-41af-91ab-2d7cd011db47";
    const ENTRA_OID: &str = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
    const ENTRA_ISSUER: &str =
        "https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0";

    const KEYCLOAK_ISSUER: &str = "https://keycloak.example.com/realms/ellmgate";
    const KEYCLOAK_SUB: &str = "b1c2d3e4-5f60-4a7b-8c9d-0e1f2a3b4c5d";
    const OKTA_ISSUER: &str = "https://example.okta.com/oauth2/default";
    const OKTA_SUB: &str = "00u1a2b3c4d5e6f7g8h9";
    const AUTH0_ISSUER: &str = "https://example.au.auth0.com/";
    const AUTH0_SUB: &str = "auth0|65f1a2b3c4d5e6f7a8b9c0d1";
    const GOOGLE_ISSUER: &str = "https://accounts.google.com";
    const GOOGLE_SUB: &str = "104857362910485736291";

    const TENANT_ROW_ID: &str = "5c7a1e90-3b42-4d16-8f95-7ae0c2d41b68";
    const PRINCIPAL: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";
    const COLLEAGUE_PRINCIPAL: &str = "c4a6e2f1-8b3d-4a57-9e60-1f2d3c4b5a69";
    const FOREIGN_TENANT_ID: &str = "00000000-0000-4000-8000-0000000000ff";

    struct StubResolver {
        outcome: Mutex<Vec<Result<ResolvedPrincipal>>>,
        calls: AtomicUsize,
        seen: Mutex<Vec<PrincipalResolveRequest>>,
    }

    impl StubResolver {
        fn always(outcome: Result<ResolvedPrincipal>) -> Self {
            Self {
                outcome: Mutex::new(vec![outcome]),
                calls: AtomicUsize::new(0),
                seen: Mutex::new(Vec::new()),
            }
        }

        fn ok(tenant: &str, user: &str) -> Self {
            Self::always(Ok(ResolvedPrincipal {
                tenant_id: Uuid::parse_str(tenant).unwrap(),
                user_id: Uuid::parse_str(user).unwrap(),
                enabled: true,
            }))
        }

        fn calls(&self) -> usize {
            self.calls.load(Ordering::SeqCst)
        }
    }

    #[async_trait]
    impl PrincipalResolver for StubResolver {
        async fn resolve(&self, request: &PrincipalResolveRequest) -> Result<ResolvedPrincipal> {
            self.calls.fetch_add(1, Ordering::SeqCst);
            self.seen.lock().expect("seen").push(request.clone());
            let outcome = self.outcome.lock().expect("outcome");
            match outcome.first() {
                Some(Ok(resolved)) => Ok(*resolved),
                Some(Err(GatewayError::AdminConsoleUnavailable)) => {
                    Err(GatewayError::AdminConsoleUnavailable)
                }
                Some(Err(GatewayError::Forbidden(_))) => {
                    Err(GatewayError::Forbidden(ForbiddenReason::UserDisabled))
                }
                _ => Err(GatewayError::Unauthenticated),
            }
        }
    }

    #[derive(Default)]
    struct MemoryCache {
        entries: Mutex<HashMap<String, CachedPrincipal>>,
        writes: AtomicUsize,
    }

    #[async_trait]
    impl PrincipalCache for MemoryCache {
        async fn get(&self, key: &str) -> Option<CachedPrincipal> {
            self.entries.lock().expect("entries").get(key).copied()
        }

        async fn put(&self, key: &str, value: CachedPrincipal) {
            self.writes.fetch_add(1, Ordering::SeqCst);
            self.entries
                .lock()
                .expect("entries")
                .insert(key.to_string(), value);
        }
    }

    impl MemoryCache {
        fn writes(&self) -> usize {
            self.writes.load(Ordering::SeqCst)
        }
    }

    fn claims_of(value: serde_json::Value) -> EllmgateClaims {
        serde_json::from_value(value).expect("claims fixture")
    }

    fn config(issuer: &str) -> IdentityClaimConfig {
        IdentityClaimConfig::new(None, None, Some(TENANT_ROW_ID), Some(issuer))
            .expect("identity config")
    }

    fn subject_claims(issuer: &str, subject: &str) -> EllmgateClaims {
        claims_of(serde_json::json!({
            "sub": subject,
            "iss": issuer,
            "email": "person@example.com",
            "exp": 4_102_444_800_i64,
        }))
    }

    async fn resolve_with(
        resolver: &StubResolver,
        cache: &MemoryCache,
        identity: &IdentityClaimConfig,
        claims: &EllmgateClaims,
    ) -> Result<AuthedUser> {
        resolve_authed_user(resolver, cache, identity, claims, None).await
    }

    #[tokio::test]
    async fn entra_oid_authenticates_under_the_resolved_principal() {
        let claims = claims_of(serde_json::json!({
            "sub": "AAAAAAAAAAAAAAAAAAAAAIkzqFVrSaSaFHy782bbtaQ",
            "oid": ENTRA_OID,
            "tid": ENTRA_TID,
            "iss": ENTRA_ISSUER,
            "exp": 4_102_444_800_i64,
        }));
        let identity = IdentityClaimConfig::new(None, None, None, Some(ENTRA_ISSUER))
            .expect("identity config");
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let authed = resolve_with(&resolver, &cache, &identity, &claims)
            .await
            .expect("entra must authenticate");

        assert_eq!(authed.user().as_uuid(), Uuid::parse_str(PRINCIPAL).unwrap());
        assert_ne!(
            authed.user().as_uuid(),
            Uuid::parse_str(ENTRA_OID).unwrap(),
            "the raw oid must no longer be the principal"
        );
        assert_eq!(
            authed.tenant().as_uuid(),
            Uuid::parse_str(TENANT_ROW_ID).unwrap()
        );
        let seen = resolver.seen.lock().expect("seen");
        assert_eq!(seen[0].subject, ENTRA_OID);
        assert_eq!(seen[0].tenant_directory_id, ENTRA_TID);
        assert_eq!(seen[0].issuer, ENTRA_ISSUER);
    }

    #[tokio::test]
    async fn keycloak_uuid_subject_authenticates() {
        let claims = subject_claims(KEYCLOAK_ISSUER, KEYCLOAK_SUB);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let authed = resolve_with(&resolver, &cache, &config(KEYCLOAK_ISSUER), &claims)
            .await
            .expect("keycloak must authenticate");
        assert_eq!(authed.user().as_uuid(), Uuid::parse_str(PRINCIPAL).unwrap());
    }

    #[tokio::test]
    async fn okta_subject_authenticates() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let authed = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect("okta must authenticate");
        assert_eq!(authed.user().as_uuid(), Uuid::parse_str(PRINCIPAL).unwrap());
        assert_eq!(
            resolver.seen.lock().expect("seen")[0].subject,
            OKTA_SUB,
            "the raw okta subject is the lookup key sent to the console"
        );
    }

    #[tokio::test]
    async fn auth0_subject_authenticates() {
        let claims = subject_claims(AUTH0_ISSUER, AUTH0_SUB);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let authed = resolve_with(&resolver, &cache, &config(AUTH0_ISSUER), &claims)
            .await
            .expect("auth0 must authenticate");
        assert_eq!(authed.user().as_uuid(), Uuid::parse_str(PRINCIPAL).unwrap());
    }

    #[tokio::test]
    async fn google_subject_authenticates() {
        let claims = subject_claims(GOOGLE_ISSUER, GOOGLE_SUB);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let authed = resolve_with(&resolver, &cache, &config(GOOGLE_ISSUER), &claims)
            .await
            .expect("google must authenticate");
        assert_eq!(authed.user().as_uuid(), Uuid::parse_str(PRINCIPAL).unwrap());
    }

    #[tokio::test]
    async fn a_uuid_subject_is_sent_as_a_subject_and_never_adopted_as_a_principal() {
        let claims = subject_claims(OKTA_ISSUER, COLLEAGUE_PRINCIPAL);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let authed = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect("resolution proceeds");

        assert_eq!(
            authed.user().as_uuid(),
            Uuid::parse_str(PRINCIPAL).unwrap(),
            "the gateway must take the console's answer, never the token's own UUID"
        );
        assert_ne!(
            authed.user().as_uuid(),
            Uuid::parse_str(COLLEAGUE_PRINCIPAL).unwrap()
        );
        assert_eq!(
            resolver.seen.lock().expect("seen")[0].issuer,
            OKTA_ISSUER,
            "the verified issuer must reach the console so it can refuse a primary-key lookup"
        );
    }

    #[tokio::test]
    async fn a_disabled_user_is_forbidden_and_is_never_cached() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver =
            StubResolver::always(Err(GatewayError::Forbidden(ForbiddenReason::UserDisabled)));
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect_err("a disabled user must be refused");

        assert!(matches!(
            err,
            GatewayError::Forbidden(ForbiddenReason::UserDisabled)
        ));
        assert_eq!(err.status(), axum::http::StatusCode::FORBIDDEN);
        assert_eq!(cache.writes(), 0, "a refusal must never be cached");
    }

    #[tokio::test]
    async fn a_disabled_flag_on_an_otherwise_successful_response_still_fails_closed() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver = StubResolver::always(Ok(ResolvedPrincipal {
            tenant_id: Uuid::parse_str(TENANT_ROW_ID).unwrap(),
            user_id: Uuid::parse_str(PRINCIPAL).unwrap(),
            enabled: false,
        }));
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect_err("enabled=false must be refused even on a 200");

        assert!(matches!(
            err,
            GatewayError::Forbidden(ForbiddenReason::UserDisabled)
        ));
        assert_eq!(cache.writes(), 0);
    }

    #[tokio::test]
    async fn an_unreachable_console_is_503_not_401_and_is_never_cached() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver = StubResolver::always(Err(GatewayError::AdminConsoleUnavailable));
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect_err("an unreachable console must fail the request");

        assert!(matches!(err, GatewayError::IdentityResolutionUnavailable));
        assert_eq!(
            err.status(),
            axum::http::StatusCode::SERVICE_UNAVAILABLE,
            "reporting a resolution outage as 401 sends operators hunting the wrong problem"
        );
        assert_ne!(err.status(), axum::http::StatusCode::UNAUTHORIZED);
        assert_eq!(cache.writes(), 0);
    }

    #[tokio::test]
    async fn an_unknown_subject_is_401_and_is_never_cached() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver = StubResolver::always(Err(GatewayError::Unauthenticated));
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect_err("an unknown subject must fail closed");

        assert!(matches!(err, GatewayError::Unauthenticated));
        assert_eq!(
            cache.writes(),
            0,
            "caching a negative would delay a newly provisioned user by a full TTL"
        );
    }

    #[tokio::test]
    async fn a_refusal_is_re_asked_on_the_very_next_request() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver = StubResolver::always(Err(GatewayError::Unauthenticated));
        let cache = MemoryCache::default();

        for _ in 0..3 {
            let _ = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims).await;
        }

        assert_eq!(
            resolver.calls(),
            3,
            "every request must re-ask while the answer is a refusal"
        );
    }

    #[tokio::test]
    async fn a_successful_resolution_is_cached_and_the_console_is_asked_once() {
        let claims = subject_claims(OKTA_ISSUER, OKTA_SUB);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        for _ in 0..4 {
            let authed = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
                .await
                .expect("resolution");
            assert_eq!(authed.user().as_uuid(), Uuid::parse_str(PRINCIPAL).unwrap());
        }

        assert_eq!(resolver.calls(), 1);
        assert_eq!(cache.writes(), 1);
    }

    #[test]
    fn the_cache_key_hides_the_subject_and_binds_the_issuer() {
        let key = principal_cache_key(AUTH0_ISSUER, AUTH0_SUB);

        assert!(key.starts_with(PRINCIPAL_CACHE_PREFIX));
        assert!(
            !key.contains(AUTH0_SUB),
            "a raw IdP subject must never be written into redis"
        );
        assert!(!key.contains(AUTH0_ISSUER));
        assert_eq!(key.len(), PRINCIPAL_CACHE_PREFIX.len() + 64);
        assert_ne!(
            principal_cache_key(OKTA_ISSUER, "shared-subject"),
            principal_cache_key(AUTH0_ISSUER, "shared-subject"),
            "two issuers emitting the same subject must never share a cache entry"
        );
        assert_ne!(
            principal_cache_key("a", "bc"),
            principal_cache_key("ab", "c"),
            "the issuer/subject boundary must be unambiguous"
        );
    }

    #[tokio::test]
    async fn a_foreign_issuer_is_refused_without_asking_the_console() {
        let claims = subject_claims("https://attacker.example.com/realms/evil", OKTA_SUB);
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect_err("a token from an unconfigured issuer must be refused");

        assert!(matches!(err, GatewayError::Unauthenticated));
        assert_eq!(resolver.calls(), 0);
    }

    #[tokio::test]
    async fn a_foreign_tenant_claim_is_refused_without_asking_the_console() {
        let claims = claims_of(serde_json::json!({
            "sub": KEYCLOAK_SUB,
            "tid": FOREIGN_TENANT_ID,
            "iss": KEYCLOAK_ISSUER,
            "exp": 4_102_444_800_i64,
        }));
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(KEYCLOAK_ISSUER), &claims)
            .await
            .expect_err("a foreign tenant directory id must be refused");

        assert!(matches!(err, GatewayError::Unauthenticated));
        assert_eq!(resolver.calls(), 0);
    }

    #[tokio::test]
    async fn a_token_with_no_subject_is_refused_without_asking_the_console() {
        let claims = claims_of(serde_json::json!({
            "sub": "   ",
            "iss": OKTA_ISSUER,
            "exp": 4_102_444_800_i64,
        }));
        let resolver = StubResolver::ok(TENANT_ROW_ID, PRINCIPAL);
        let cache = MemoryCache::default();

        let err = resolve_with(&resolver, &cache, &config(OKTA_ISSUER), &claims)
            .await
            .expect_err("a blank subject must be refused");

        assert!(matches!(err, GatewayError::Unauthenticated));
        assert_eq!(resolver.calls(), 0);
    }

    #[test]
    fn the_resolve_request_carries_the_provisioning_attributes() {
        let claims = claims_of(serde_json::json!({
            "sub": GOOGLE_SUB,
            "iss": GOOGLE_ISSUER,
            "email": "person@example.com",
            "name": "A Person",
            "groups": ["engineering"],
            "exp": 4_102_444_800_i64,
        }));

        let request =
            principal_resolve_request(&config(GOOGLE_ISSUER), &claims).expect("request must build");

        assert_eq!(request.subject, GOOGLE_SUB);
        assert_eq!(request.issuer, GOOGLE_ISSUER);
        assert_eq!(request.tenant_directory_id, TENANT_ROW_ID);
        assert_eq!(request.email.as_deref(), Some("person@example.com"));
        assert_eq!(request.display_name.as_deref(), Some("A Person"));
        assert_eq!(request.groups, vec!["engineering".to_string()]);
    }
}
