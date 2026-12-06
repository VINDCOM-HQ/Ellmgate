use super::*;

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn ciphertext_moved_between_two_valid_rows_of_one_user_fails_on_the_auth_tag() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "alpha").expect("key");
    let key_b = key(tenant, user, "bravo").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "alpha-access-token", None, None).expect("credential"),
        )
        .await
        .expect("store alpha");
    vault
        .store(
            &key_b,
            credential(SERVER_B_AUDIENCE, "bravo-access-token", None, None).expect("credential"),
        )
        .await
        .expect("store bravo");

    assert_resolves_before_tamper(&vault, &key_a, SERVER_A_AUDIENCE, "alpha-access-token")
        .await
        .expect("assert_resolves_before_tamper");
    assert_resolves_before_tamper(&vault, &key_b, SERVER_B_AUDIENCE, "bravo-access-token")
        .await
        .expect("assert_resolves_before_tamper");

    let stolen = read_access_slot(&db, &key_a)
        .await
        .expect("read_access_slot");
    overwrite_access_slot(&db, &key_b, &stolen)
        .await
        .expect("overwrite_access_slot");

    let denial = expect_denied(
        vault
            .resolve(
                &key_b,
                &audience(SERVER_B_AUDIENCE).expect("audience"),
                key_b.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        "one server's ciphertext must not open on another server's row"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn ciphertext_moved_between_two_users_fails_on_the_auth_tag() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let victim = UserId::new(Uuid::now_v7());
    let attacker = UserId::new(Uuid::now_v7());
    let victim_key = key(tenant, victim, "alpha").expect("key");
    let attacker_key = key(tenant, attacker, "alpha").expect("key");

    vault
        .store(
            &victim_key,
            credential(SERVER_A_AUDIENCE, "victim-github-token", None, None).expect("credential"),
        )
        .await
        .expect("store victim");
    vault
        .store(
            &attacker_key,
            credential(SERVER_A_AUDIENCE, "attacker-own-token", None, None).expect("credential"),
        )
        .await
        .expect("store attacker");

    assert_resolves_before_tamper(
        &vault,
        &victim_key,
        SERVER_A_AUDIENCE,
        "victim-github-token",
    )
    .await
    .expect("assert_resolves_before_tamper");
    assert_resolves_before_tamper(
        &vault,
        &attacker_key,
        SERVER_A_AUDIENCE,
        "attacker-own-token",
    )
    .await
    .expect("assert_resolves_before_tamper");

    let stolen = read_access_slot(&db, &victim_key)
        .await
        .expect("read_access_slot");
    overwrite_access_slot(&db, &attacker_key, &stolen)
        .await
        .expect("overwrite_access_slot");

    let denial = expect_denied(
        vault
            .resolve(
                &attacker_key,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                attacker_key.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        "moving a colleague's ciphertext onto your own row must not hand you their token"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_token_issued_for_server_a_cannot_be_used_against_server_b() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "alpha").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "alpha-access-token", None, None).expect("credential"),
        )
        .await
        .expect("store");

    assert_resolves_before_tamper(&vault, &key_a, SERVER_A_AUDIENCE, "alpha-access-token")
        .await
        .expect("assert_resolves_before_tamper");

    let denial = expect_denied(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_B_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::AudienceMismatch,
        "the vault must refuse to hand a server A token to a call targeting server B"
    );

    overwrite_audience(&db, &key_a, SERVER_B_AUDIENCE)
        .await
        .expect("overwrite_audience");
    let denial = expect_denied(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_B_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve after audience tamper"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        "rewriting the audience column must not make the token usable: the audience \
         is bound into the AEAD tag, so the column is not the only check"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_refresh_that_returns_a_token_for_another_resource_is_refused() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![StubResponse::Rotate {
        access: "rotated-but-misbound".to_string(),
        refresh: Some("r1".to_string()),
        audience: SERVER_B_AUDIENCE.to_string(),
    }]);
    let vault = vault(&db, refresher.clone()).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "alpha").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "a0", Some("r0"), Some(-5)).expect("credential"),
        )
        .await
        .expect("store");

    let denial = expect_denied(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::AudienceMismatch,
        "a provider that signs a different resource into the refreshed token must not \
         have that token stored or returned"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn rewriting_the_issuer_column_makes_the_row_unreadable_rather_than_usable() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "alpha").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "alpha-access-token", None, None).expect("credential"),
        )
        .await
        .expect("store");

    assert_resolves_before_tamper(&vault, &key_a, SERVER_A_AUDIENCE, "alpha-access-token")
        .await
        .expect("assert_resolves_before_tamper");

    for forged in [Some("https://evil.example.com"), None] {
        overwrite_issuer(&db, &key_a, forged)
            .await
            .expect("overwrite_issuer");
        let denial = expect_denied(
            vault
                .resolve(
                    &key_a,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str(),
                )
                .await
                .expect("resolve"),
        )
        .expect("expect_denied");
        assert_eq!(
            denial.reason,
            McpCredentialDenialReason::CiphertextUnauthenticated,
            "the issuing authorisation server is part of the bound identity tuple, so \
             rewriting or clearing it must fail the tag rather than silently repoint \
             the credential"
        );
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn downgrading_the_audience_binding_column_makes_the_row_unreadable() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "alpha").expect("key");

    let status = vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "alpha-access-token", None, None).expect("credential"),
        )
        .await
        .expect("store");
    assert_eq!(
        status.audience_binding,
        McpAudienceBinding::ProviderAsserted,
        "the provenance the broker recorded must survive the round trip"
    );
    assert_resolves_before_tamper(&vault, &key_a, SERVER_A_AUDIENCE, "alpha-access-token")
        .await
        .expect("assert_resolves_before_tamper");

    overwrite_audience_binding(&db, &key_a, "gateway_only")
        .await
        .expect("overwrite_audience_binding");
    let denial = expect_denied(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        "audience-binding provenance is bound into the AEAD tag, so it cannot be \
         rewritten after the fact in either direction"
    );
}
