use super::*;

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn refresh_rotates_and_the_pre_rotation_record_stops_opening() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![
        StubResponse::Rotate {
            access: "a1".to_string(),
            refresh: Some("r1".to_string()),
            audience: SERVER_A_AUDIENCE.to_string(),
        },
        StubResponse::Rotate {
            access: "a2".to_string(),
            refresh: Some("r2".to_string()),
            audience: SERVER_A_AUDIENCE.to_string(),
        },
    ]);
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
    let before = read_access_slot(&db, &key_a)
        .await
        .expect("read_access_slot");

    let token = expect_token(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("first refresh"),
    )
    .expect("expect_token");
    assert_eq!(token.expose(), "a1");
    assert_eq!(
        token.rotation_generation,
        before.rotation_generation + 1,
        "a rotation must advance the generation"
    );

    let after = read_access_slot(&db, &key_a)
        .await
        .expect("read_access_slot");
    assert_ne!(
        after.ciphertext, before.ciphertext,
        "rotation must replace the stored ciphertext"
    );

    overwrite_access_slot(&db, &key_a, &before)
        .await
        .expect("overwrite_access_slot");
    let denial = expect_denied(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve rolled-back row"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        "restoring the pre-rotation ciphertext must not resurrect the old token: the \
         rotation generation is bound into the AEAD tag"
    );

    assert_eq!(
        refresher.presented(),
        vec!["r0".to_string()],
        "the first refresh presents the originally stored refresh token"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_second_refresh_presents_the_rotated_refresh_token_not_the_original() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![
        StubResponse::Rotate {
            access: "a1".to_string(),
            refresh: Some("r1".to_string()),
            audience: SERVER_A_AUDIENCE.to_string(),
        },
        StubResponse::Rotate {
            access: "a2".to_string(),
            refresh: Some("r2".to_string()),
            audience: SERVER_A_AUDIENCE.to_string(),
        },
    ]);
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

    assert_eq!(
        expect_token(
            vault
                .resolve(
                    &key_a,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str()
                )
                .await
                .expect("first")
        )
        .expect("expect_token")
        .expose(),
        "a1"
    );
    expire_access_token(&db, &key_a)
        .await
        .expect("expire_access_token");
    assert_eq!(
        expect_token(
            vault
                .resolve(
                    &key_a,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str()
                )
                .await
                .expect("second")
        )
        .expect("expect_token")
        .expose(),
        "a2"
    );

    assert_eq!(
        refresher.presented(),
        vec!["r0".to_string(), "r1".to_string()],
        "the rotated refresh token must supersede the original; re-presenting r0 is \
         exactly what races a rotating provider into invalidating its own grant"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_refresh_request_names_the_tenant_and_the_server_it_must_reach() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![StubResponse::Rotate {
        access: "a1".to_string(),
        refresh: Some("r1".to_string()),
        audience: SERVER_A_AUDIENCE.to_string(),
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

    vault
        .resolve(
            &key_a,
            &audience(SERVER_A_AUDIENCE).expect("audience"),
            "GitHub",
        )
        .await
        .expect("refresh");

    assert_eq!(
        refresher.named(),
        vec![(tenant, "GitHub".to_string())],
        "the stored row names its server only by console id, so the refresher can find the \
         configured oauth client only if the request carries the tenant and the server name"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_rotation_carrying_no_refresh_token_leaves_the_row_unable_to_refresh_again() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![StubResponse::Rotate {
        access: "a1".to_string(),
        refresh: None,
        audience: SERVER_A_AUDIENCE.to_string(),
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

    vault
        .resolve(
            &key_a,
            &audience(SERVER_A_AUDIENCE).expect("audience"),
            key_a.mcp_server_id.as_str(),
        )
        .await
        .expect("first refresh");
    expire_access_token(&db, &key_a)
        .await
        .expect("expire_access_token");

    let reauth = expect_reauth(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("second resolve"),
    )
    .expect("expect_reauth");
    assert_eq!(
        reauth.reason,
        McpReauthenticationReason::RefreshUnavailable,
        "the vault stores exactly the material the refresher hands it, so a refresher that \
         does not carry an unrotated refresh token forward strands the credential"
    );
    assert_eq!(
        refresher.calls(),
        1,
        "the second resolve must not reach the authorisation server at all"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_provider_that_issues_no_refresh_token_surfaces_reauthentication_not_a_call_failure() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![]);
    let vault = vault(&db, refresher.clone()).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "clickup").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "clickup-access", None, Some(-5)).expect("credential"),
        )
        .await
        .expect("store");

    let reauth = expect_reauth(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_reauth");
    assert_eq!(reauth.reason, McpReauthenticationReason::RefreshUnavailable);
    assert_eq!(
        refresher.calls(),
        0,
        "a provider that issues no refresh token must never be asked to refresh"
    );

    let error = reauth.to_gateway_error();
    assert_eq!(error.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(
        error.ellmgate_error_code(),
        Some("mcp_authorization_required"),
        "the caller must see a transport-level re-authentication prompt, not a tool result"
    );

    let status = vault
        .status(&key_a)
        .await
        .expect("status")
        .expect("row present");
    assert_eq!(status.state, McpCredentialState::ReauthenticationRequired);
    assert!(!status.refreshable);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_non_expiring_credential_never_needs_a_refresh_token() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![]);
    let vault = vault(&db, refresher.clone()).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "github").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "gho_nonexpiring", None, None).expect("credential"),
        )
        .await
        .expect("store");

    let token = expect_token(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_token");
    assert_eq!(token.expose(), "gho_nonexpiring");
    assert_eq!(refresher.calls(), 0);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_permanently_rejected_refresh_clears_material_and_asks_for_reauthentication() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![StubResponse::Reject]);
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

    let reauth = expect_reauth(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_reauth");
    assert_eq!(reauth.reason, McpReauthenticationReason::RefreshRejected);
    assert!(
        material_columns_are_null(&db, &key_a)
            .await
            .expect("material_columns_are_null"),
        "a permanently rejected grant must leave no token material behind"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_transient_refresh_failure_is_an_availability_error_and_keeps_the_credential() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![StubResponse::Fail]);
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

    let error = vault
        .resolve(
            &key_a,
            &audience(SERVER_A_AUDIENCE).expect("audience"),
            key_a.mcp_server_id.as_str(),
        )
        .await
        .expect_err("a transient refresh failure must not read back as a re-auth prompt");
    assert_eq!(
        error.ellmgate_error_code(),
        Some("mcp_server_unavailable"),
        "a reachability problem must not tell the user to reconnect their account"
    );
    assert!(
        !material_columns_are_null(&db, &key_a)
            .await
            .expect("material_columns_are_null"),
        "a transient failure must not destroy a still-valid grant"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn concurrent_resolution_triggers_exactly_one_refresh() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::with_latency(
        vec![StubResponse::Rotate {
            access: "a1".to_string(),
            refresh: Some("r1".to_string()),
            audience: SERVER_A_AUDIENCE.to_string(),
        }],
        Duration::from_millis(120),
    );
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

    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..16 {
        let vault = Arc::clone(&vault);
        let key_a = key_a.clone();
        tasks.spawn(async move {
            vault
                .resolve(
                    &key_a,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str(),
                )
                .await
                .expect("resolve")
        });
    }

    let mut tokens = Vec::new();
    while let Some(result) = tasks.join_next().await {
        tokens.push(
            expect_token(result.expect("task"))
                .expect("expect_token")
                .expose()
                .to_string(),
        );
    }

    assert_eq!(tokens.len(), 16);
    assert!(
        tokens.iter().all(|token| token == "a1"),
        "every concurrent caller must observe the single rotated token, got {tokens:?}"
    );
    assert_eq!(
        refresher.calls(),
        1,
        "a burst of concurrent calls must produce exactly one refresh; more than one \
         races a rotating provider into invalidating its own token"
    );
    assert_eq!(refresher.presented(), vec!["r0".to_string()]);
}
