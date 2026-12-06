use super::*;
use serde_json::json;

const ENTRA_TID: &str = "72f988bf-86f1-41af-91ab-2d7cd011db47";
const ENTRA_OID: &str = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const ENTRA_SUB: &str = "AAAAAAAAAAAAAAAAAAAAAIkzqFVrSaSaFHy782bbtaQ";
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

const LOCAL_ISSUER: &str = "https://admin.example.internal";
const LOCAL_DB_USER_ID: &str = "9d2f6b4a-1c3e-4f58-9a70-2b6d8e0f1a34";
const LOCAL_DB_TENANT_ID: &str = "5c7a1e90-3b42-4d16-8f95-7ae0c2d41b68";

const RESOLVED_PRINCIPAL: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";
const COLLEAGUE_PRINCIPAL: &str = "c4a6e2f1-8b3d-4a57-9e60-1f2d3c4b5a69";

const FOREIGN_TENANT_ID: &str = "00000000-0000-4000-8000-0000000000ff";

fn claims_of(value: serde_json::Value) -> EllmgateClaims {
    serde_json::from_value(value).expect("claims fixture must deserialise")
}

fn issuer_config(issuer: &str) -> IdentityClaimConfig {
    IdentityClaimConfig::new(None, None, None, Some(issuer)).expect("identity config")
}

fn tenant_config(issuer: &str) -> IdentityClaimConfig {
    IdentityClaimConfig::new(None, None, Some(LOCAL_DB_TENANT_ID), Some(issuer))
        .expect("identity config")
}

fn entra_claims() -> serde_json::Value {
    json!({
        "sub": ENTRA_SUB,
        "oid": ENTRA_OID,
        "tid": ENTRA_TID,
        "iss": ENTRA_ISSUER,
        "email": "person@example.com",
        "name": "A Person",
        "groups": ["group-a", "group-b"],
        "azp": "ellmgate-agent",
        "exp": 4_102_444_800_i64,
    })
}

fn resolved(claims: &EllmgateClaims, tenant: &str, user: &str) -> AuthedUser {
    AuthedUser::from_resolved(
        claims,
        TenantId::new(Uuid::parse_str(tenant).unwrap()),
        UserId::new(Uuid::parse_str(user).unwrap()),
        None,
    )
}

#[test]
fn entra_principal_hint_is_the_object_id_not_the_pairwise_subject() {
    let claims = claims_of(entra_claims());
    assert_eq!(
        claims
            .principal_hint(&issuer_config(ENTRA_ISSUER))
            .expect("entra must yield a principal hint"),
        ENTRA_OID
    );
}

#[test]
fn keycloak_uuid_subject_yields_a_principal_hint() {
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        claims
            .principal_hint(&tenant_config(KEYCLOAK_ISSUER))
            .expect("keycloak must yield a principal hint"),
        KEYCLOAK_SUB
    );
}

#[test]
fn okta_non_uuid_subject_yields_a_principal_hint() {
    let claims = claims_of(json!({
        "sub": OKTA_SUB,
        "iss": OKTA_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        claims
            .principal_hint(&tenant_config(OKTA_ISSUER))
            .expect("an okta 00u… subject must no longer be rejected"),
        OKTA_SUB
    );
}

#[test]
fn auth0_pipe_delimited_subject_yields_a_principal_hint() {
    let claims = claims_of(json!({
        "sub": AUTH0_SUB,
        "iss": AUTH0_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        claims
            .principal_hint(&tenant_config(AUTH0_ISSUER))
            .expect("an auth0|… subject must no longer be rejected"),
        AUTH0_SUB
    );
}

#[test]
fn google_numeric_subject_yields_a_principal_hint() {
    let claims = claims_of(json!({
        "sub": GOOGLE_SUB,
        "iss": GOOGLE_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        claims
            .principal_hint(&tenant_config(GOOGLE_ISSUER))
            .expect("a google numeric subject must no longer be rejected"),
        GOOGLE_SUB
    );
}

#[test]
fn configured_user_id_claim_selects_the_principal_hint() {
    let config = IdentityClaimConfig::new(
        Some("ellmgate_uid"),
        None,
        Some(LOCAL_DB_TENANT_ID),
        Some(OKTA_ISSUER),
    )
    .expect("identity config");
    let claims = claims_of(json!({
        "sub": OKTA_SUB,
        "ellmgate_uid": "directory-subject-9",
        "iss": OKTA_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        claims.principal_hint(&config).expect("configured claim"),
        "directory-subject-9"
    );
}

#[test]
fn configured_user_id_claim_absent_from_the_token_fails_closed() {
    let config = IdentityClaimConfig::new(
        Some("ellmgate_uid"),
        None,
        Some(LOCAL_DB_TENANT_ID),
        Some(OKTA_ISSUER),
    )
    .expect("identity config");
    let claims = claims_of(json!({
        "sub": OKTA_SUB,
        "iss": OKTA_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert!(matches!(
        claims
            .principal_hint(&config)
            .expect_err("must fail closed"),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn present_but_blank_oid_does_not_silently_become_the_hint() {
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "oid": "   ",
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert!(matches!(
        claims
            .principal_hint(&issuer_config(KEYCLOAK_ISSUER))
            .expect_err("a blank oid is a misconfigured token, not a fallback to sub"),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn from_resolved_uses_the_supplied_principal_not_the_token_subject() {
    let claims = claims_of(entra_claims());
    let authed = resolved(&claims, LOCAL_DB_TENANT_ID, RESOLVED_PRINCIPAL);

    assert_eq!(
        authed.user().as_uuid(),
        Uuid::parse_str(RESOLVED_PRINCIPAL).unwrap()
    );
    assert_ne!(authed.user().as_uuid(), Uuid::parse_str(ENTRA_OID).unwrap());
    assert_eq!(
        authed.tenant().as_uuid(),
        Uuid::parse_str(LOCAL_DB_TENANT_ID).unwrap()
    );
}

#[test]
fn from_resolved_carries_email_groups_and_client_id_through() {
    let claims = claims_of(entra_claims());
    let authed = resolved(&claims, LOCAL_DB_TENANT_ID, RESOLVED_PRINCIPAL);

    assert_eq!(authed.email(), Some("person@example.com"));
    assert_eq!(
        authed.groups(),
        ["group-a".to_string(), "group-b".to_string()]
    );
    assert_eq!(authed.client_id(), Some("ellmgate-agent"));
}

#[test]
fn a_token_subject_equal_to_a_colleague_principal_confers_nothing_here() {
    let claims = claims_of(json!({
        "sub": COLLEAGUE_PRINCIPAL,
        "iss": OKTA_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    let authed = resolved(&claims, LOCAL_DB_TENANT_ID, RESOLVED_PRINCIPAL);

    assert_eq!(
        authed.user().as_uuid(),
        Uuid::parse_str(RESOLVED_PRINCIPAL).unwrap(),
        "the token subject must never be adopted as the principal"
    );
}

#[test]
fn an_app_roles_claim_maps_to_groups_when_no_groups_claim_is_present() {
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "tid": ENTRA_TID,
        "roles": ["app-role"],
        "client_id": "role-client",
        "exp": 4_102_444_800_i64,
    }));
    let authed = resolved(&claims, ENTRA_TID, RESOLVED_PRINCIPAL);

    assert_eq!(authed.groups(), ["app-role".to_string()]);
    assert_eq!(authed.client_id(), Some("role-client"));
}

#[test]
fn display_name_reads_the_name_claim_for_just_in_time_provisioning() {
    let claims = claims_of(entra_claims());
    assert_eq!(claims.display_name(), Some("A Person"));
    assert_eq!(claims.email(), Some("person@example.com"));
}

#[test]
fn issuer_must_match_the_configured_issuer() {
    let config = issuer_config(KEYCLOAK_ISSUER);
    let good = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        config
            .require_matching_issuer(&good)
            .expect("issuer matches"),
        KEYCLOAK_ISSUER
    );

    let hostile = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "iss": "https://attacker.example.com/realms/evil",
        "exp": 4_102_444_800_i64,
    }));
    assert!(matches!(
        config
            .require_matching_issuer(&hostile)
            .expect_err("a foreign issuer must be refused"),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn a_token_without_an_issuer_claim_cannot_be_resolved() {
    let config = IdentityClaimConfig::default();
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "tid": ENTRA_TID,
        "exp": 4_102_444_800_i64,
    }));
    assert!(
        matches!(
            config
                .require_matching_issuer(&claims)
                .expect_err("no issuer means the console cannot branch safely"),
            GatewayError::Unauthenticated
        ),
        "issuer-less tokens must fail closed even with no configured issuer"
    );
}

#[test]
fn local_issuer_tokens_keep_their_shape() {
    let config = issuer_config(LOCAL_ISSUER);
    let claims = claims_of(json!({
        "iss": LOCAL_ISSUER,
        "aud": "ellmgate-gateway",
        "sub": LOCAL_DB_USER_ID,
        "oid": LOCAL_DB_USER_ID,
        "tid": LOCAL_DB_TENANT_ID,
        "groups": ["admin"],
        "azp": "ellmgate-console",
        "exp": 4_102_444_800_i64,
    }));

    assert_eq!(
        config
            .require_matching_issuer(&claims)
            .expect("local issuer"),
        LOCAL_ISSUER
    );
    assert_eq!(
        claims.principal_hint(&config).expect("hint"),
        LOCAL_DB_USER_ID
    );
    assert_eq!(
        config.resolve_tenant(&claims).expect("tenant"),
        Uuid::parse_str(LOCAL_DB_TENANT_ID).unwrap()
    );
}

#[test]
fn token_without_tid_no_longer_fails_deserialisation() {
    let parsed: Result<EllmgateClaims, _> = serde_json::from_value(json!({
        "sub": KEYCLOAK_SUB,
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));

    assert!(
        parsed.is_ok(),
        "a token with no tid must reach validation, not fail at the serde layer"
    );
}

#[test]
fn entra_tenant_claim_still_resolves_the_tenant() {
    let claims = claims_of(entra_claims());
    assert_eq!(
        issuer_config(ENTRA_ISSUER)
            .resolve_tenant(&claims)
            .expect("entra tid"),
        Uuid::parse_str(ENTRA_TID).unwrap()
    );
}

#[test]
fn token_without_tid_resolves_via_the_configured_tenant_directory_id() {
    let claims = claims_of(json!({
        "sub": OKTA_SUB,
        "iss": OKTA_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert_eq!(
        tenant_config(OKTA_ISSUER)
            .resolve_tenant(&claims)
            .expect("configured tenant directory id"),
        Uuid::parse_str(LOCAL_DB_TENANT_ID).unwrap()
    );
}

#[test]
fn token_without_tid_is_rejected_when_no_tenant_fallback_is_configured() {
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert!(matches!(
        IdentityClaimConfig::default()
            .resolve_tenant(&claims)
            .expect_err("no tenant claim and no configured fallback must fail closed"),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn non_uuid_tenant_claim_is_rejected() {
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "tid": "my-realm",
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));
    assert!(matches!(
        issuer_config(KEYCLOAK_ISSUER)
            .resolve_tenant(&claims)
            .expect_err("a present but unparseable tenant claim must not silently fall back"),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn foreign_tenant_claim_is_rejected_when_a_tenant_directory_id_is_configured() {
    let config = IdentityClaimConfig::new(None, None, Some(LOCAL_DB_TENANT_ID), Some(ENTRA_ISSUER))
        .expect("identity config");
    let mut claims = entra_claims();
    claims["tid"] = json!(FOREIGN_TENANT_ID);

    assert!(matches!(
        config
            .resolve_tenant(&claims_of(claims))
            .expect_err("a foreign tenant id must be refused against the configured tenant"),
        GatewayError::Unauthenticated
    ));
}

#[test]
fn configured_tenant_id_claim_reads_the_named_claim() {
    let config = IdentityClaimConfig::new(None, Some("org_id"), None, Some(KEYCLOAK_ISSUER))
        .expect("identity config");
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "org_id": LOCAL_DB_TENANT_ID,
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
    }));

    assert_eq!(
        config.resolve_tenant(&claims).expect("named tenant claim"),
        Uuid::parse_str(LOCAL_DB_TENANT_ID).unwrap()
    );
}

#[test]
fn mutable_claims_are_refused_as_the_user_id_claim_at_startup() {
    for claim in ["email", "preferred_username", "upn", "name", "nickname"] {
        let err = IdentityClaimConfig::new(Some(claim), None, None, Some(ENTRA_ISSUER))
            .expect_err("a user-mutable claim must never become the principal");
        assert!(matches!(err, IdentityClaimConfigError::MutableClaim { .. }));
    }
}

#[test]
fn mutable_claim_denylist_is_case_insensitive() {
    let err = IdentityClaimConfig::new(Some("EMail"), None, None, None)
        .expect_err("case must not defeat the denylist");
    assert!(matches!(err, IdentityClaimConfigError::MutableClaim { .. }));
}

#[test]
fn mutable_claims_are_refused_as_the_tenant_id_claim_at_startup() {
    let err = IdentityClaimConfig::new(None, Some("email"), None, None)
        .expect_err("a user-mutable claim must never select the tenant");
    assert!(matches!(err, IdentityClaimConfigError::MutableClaim { .. }));
}

#[test]
fn immutable_subject_claims_are_accepted_at_startup() {
    for claim in ["sub", "oid", "user_id", "ellmgate_uid"] {
        IdentityClaimConfig::new(Some(claim), None, None, None)
            .expect("immutable claim names must be accepted");
    }
}

#[test]
fn non_uuid_tenant_directory_id_is_refused_at_startup() {
    let err = IdentityClaimConfig::new(None, None, Some("my-realm"), None)
        .expect_err("the gateway tenant is a UUID");
    assert!(matches!(
        err,
        IdentityClaimConfigError::TenantDirectoryIdNotUuid
    ));
}

#[test]
fn blank_claim_name_is_refused_at_startup() {
    let err = IdentityClaimConfig::new(Some("   "), None, None, None)
        .expect_err("a blank claim name is a misconfiguration");
    assert!(matches!(
        err,
        IdentityClaimConfigError::EmptyClaimName { .. }
    ));
}

#[test]
fn unknown_claims_do_not_break_deserialisation() {
    let claims = claims_of(json!({
        "sub": KEYCLOAK_SUB,
        "tid": ENTRA_TID,
        "iss": KEYCLOAK_ISSUER,
        "exp": 4_102_444_800_i64,
        "nbf": 1_700_000_000_i64,
        "amr": ["pwd"],
        "_claim_names": { "groups": "src1" },
        "realm_access": { "roles": ["default-roles"] },
    }));

    assert_eq!(
        claims
            .principal_hint(&issuer_config(KEYCLOAK_ISSUER))
            .expect("hint"),
        KEYCLOAK_SUB
    );
}
