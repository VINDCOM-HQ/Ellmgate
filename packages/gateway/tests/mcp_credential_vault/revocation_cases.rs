use super::*;

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn revocation_is_observed_by_the_next_resolution_on_the_same_live_vault() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let refresher = StubRefresher::new(vec![]);
    let vault = vault(&db, refresher.clone()).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let key_a = key(tenant, user, "alpha").expect("key");

    vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "a0", Some("r0"), None).expect("credential"),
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
                .expect("resolve")
        )
        .expect("expect_token")
        .expose(),
        "a0"
    );

    let revocation = vault.revoke(&key_a).await.expect("revoke");
    assert_eq!(revocation.credentials_revoked, 1);

    let reauth = expect_reauth(
        vault
            .resolve(
                &key_a,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                key_a.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve after revoke"),
    )
    .expect("expect_reauth");
    assert_eq!(
        reauth.reason,
        McpReauthenticationReason::Revoked,
        "the very next resolution on the same long-lived vault instance must see the \
         revocation; the vault holds no plaintext cache, so there is no TTL to wait out"
    );
    assert!(
        material_columns_are_null(&db, &key_a)
            .await
            .expect("material_columns_are_null"),
        "revocation must clear the stored material, not merely flag the row"
    );

    let second = vault.revoke(&key_a).await.expect("second revoke");
    assert_eq!(
        second.credentials_revoked, 0,
        "revocation is idempotent and reports how many live rows it actually cleared"
    );

    let status = vault
        .status(&key_a)
        .await
        .expect("status")
        .expect("row present");
    assert_eq!(status.state, McpCredentialState::Revoked);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_revoked_credential_is_never_resurrected_by_a_refresh() {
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
    vault.revoke(&key_a).await.expect("revoke");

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
    assert_eq!(reauth.reason, McpReauthenticationReason::Revoked);
    assert_eq!(
        refresher.calls(),
        0,
        "a revoked row must not reach the refresh path at all"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn bulk_revocation_clears_every_server_for_one_principal() {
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
            credential(SERVER_A_AUDIENCE, "a0", None, None).expect("credential"),
        )
        .await
        .expect("store a");
    vault
        .store(
            &key_b,
            credential(SERVER_B_AUDIENCE, "b0", None, None).expect("credential"),
        )
        .await
        .expect("store b");

    let revocation = vault
        .revoke_all_for_user(tenant, user)
        .await
        .expect("bulk revoke");
    assert_eq!(revocation.credentials_revoked, 2);
    for target in [&key_a, &key_b] {
        assert!(
            material_columns_are_null(&db, target)
                .await
                .expect("material_columns_are_null")
        );
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn foreign_tenant_and_foreign_user_negative_controls_never_resolve() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let foreign_tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let other_user = UserId::new(Uuid::now_v7());
    let owner_key = key(tenant, user, "alpha").expect("key");

    vault
        .store(
            &owner_key,
            credential(SERVER_A_AUDIENCE, "owner-token", None, None).expect("credential"),
        )
        .await
        .expect("store");

    for probe in [
        key(foreign_tenant, user, "alpha").expect("key"),
        key(tenant, other_user, "alpha").expect("key"),
        key(foreign_tenant, other_user, "alpha").expect("key"),
    ] {
        let reauth = expect_reauth(
            vault
                .resolve(
                    &probe,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    probe.mcp_server_id.as_str(),
                )
                .await
                .expect("resolve"),
        )
        .expect("expect_reauth");
        assert_eq!(
            reauth.reason,
            McpReauthenticationReason::NotConnected,
            "a foreign tenant or foreign user must see no credential at all"
        );
        assert!(vault.status(&probe).await.expect("status").is_none());
        assert!(
            vault
                .list_for_user(probe.tenant, probe.user)
                .await
                .expect("list")
                .is_empty()
        );
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn row_level_security_is_genuinely_in_force_for_mcp_user_credentials() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");

    let (is_super, bypass_rls, role): (bool, bool, String) = sqlx::query_as(
        "SELECT rolsuper, rolbypassrls, rolname FROM pg_roles WHERE rolname = current_user",
    )
    .fetch_one(db.pool())
    .await
    .expect("role privileges");
    assert!(
        !is_super && !bypass_rls,
        "this proof is worthless unless it runs as a NOSUPERUSER NOBYPASSRLS role; \
         current_user is {role}"
    );

    let (enabled, forced): (bool, bool) = sqlx::query_as(
        "SELECT c.relrowsecurity, c.relforcerowsecurity FROM pg_class c \
         JOIN pg_namespace n ON n.oid = c.relnamespace \
         WHERE n.nspname = 'public' AND c.relname = 'mcp_user_credentials'",
    )
    .fetch_one(db.pool())
    .await
    .expect("rls flags");
    assert!(
        enabled,
        "mcp_user_credentials must ENABLE row level security"
    );
    assert!(
        forced,
        "mcp_user_credentials must FORCE row level security, otherwise the owning \
         gateway role bypasses every policy"
    );

    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let foreign_tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let intruder = UserId::new(Uuid::now_v7());
    let owner_key = key(tenant, user, "alpha").expect("key");

    vault
        .store(
            &owner_key,
            credential(SERVER_A_AUDIENCE, "owner-token", None, None).expect("credential"),
        )
        .await
        .expect("store");

    let mut scoped = db.scope_raw(foreign_tenant, intruder).await.expect("scope");
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_user_credentials")
        .fetch_one(scoped.tx().as_mut())
        .await
        .expect("count");
    assert_eq!(
        visible, 0,
        "a foreign-tenant scope must see no rows at all, not merely be filtered by a \
         WHERE clause in application code"
    );

    let stolen = sqlx::query(
        "UPDATE mcp_user_credentials SET access_token_ct = access_token_ct \
         WHERE tenant_id = $1 AND user_id = $2",
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .execute(scoped.tx().as_mut())
    .await
    .expect("update attempt");
    assert_eq!(
        stolen.rows_affected(),
        0,
        "an out-of-scope UPDATE must touch nothing"
    );

    let forged = sqlx::query(
        "INSERT INTO mcp_user_credentials \
           (tenant_id, user_id, mcp_server_id, purpose, audience, token_type, \
            access_token_ct, access_token_nonce) \
         VALUES ($1, $2, 'alpha', 'forged', $3, 'bearer', '\\x00', '\\x000000000000000000000000')",
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(SERVER_A_AUDIENCE)
    .execute(scoped.tx().as_mut())
    .await;
    assert!(
        forged.is_err(),
        "writing a row for another principal must be refused by the INSERT policy"
    );
    drop(scoped);
}

impl<'a> MakeWriter<'a> for SharedBuffer {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

#[test]
fn no_token_material_reaches_any_log_line_or_serialised_output() {
    if database_url().is_none() {
        return;
    }
    let buffer = SharedBuffer(Arc::new(Mutex::new(Vec::new())));
    let subscriber = tracing_subscriber::fmt()
        .with_writer(buffer.clone())
        .with_max_level(tracing::Level::TRACE)
        .with_ansi(false)
        .finish();

    let secrets = [
        "ACCESS-9f3c0e2a-alpha",
        "REFRESH-1b77aa41-alpha",
        "ACCESS-ROTATED-55d1",
        "REFRESH-ROTATED-8ee2",
    ];

    let rendered = tracing::subscriber::with_default(subscriber, || {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        runtime.block_on(async {
            let db = connect().await.expect("connect");
            let refresher = StubRefresher::new(vec![StubResponse::Rotate {
                access: secrets[2].to_string(),
                refresh: Some(secrets[3].to_string()),
                audience: SERVER_A_AUDIENCE.to_string(),
            }]);
            let vault = vault(&db, refresher).expect("vault");
            let tenant = TenantId::new(Uuid::now_v7());
            let user = UserId::new(Uuid::now_v7());
            let key_a = key(tenant, user, "alpha").expect("key");

            let status = vault
                .store(
                    &key_a,
                    credential(SERVER_A_AUDIENCE, secrets[0], Some(secrets[1]), Some(-5))
                        .expect("credential"),
                )
                .await
                .expect("store");

            let resolution = vault
                .resolve(
                    &key_a,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str(),
                )
                .await
                .expect("resolve");
            let denied = vault
                .resolve(
                    &key_a,
                    &audience(SERVER_B_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str(),
                )
                .await
                .expect("denied resolve");
            let listing = vault.list_for_user(tenant, user).await.expect("list");
            vault.revoke(&key_a).await.expect("revoke");
            let reauth = vault
                .resolve(
                    &key_a,
                    &audience(SERVER_A_AUDIENCE).expect("audience"),
                    key_a.mcp_server_id.as_str(),
                )
                .await
                .expect("post-revoke resolve");

            assert!(resolution.is_authorized());
            format!(
                "{resolution:?}|{denied:?}|{reauth:?}|{status:?}|{listing:?}|{}|{}|{}",
                serde_json::to_string(&status.to_wire()).expect("status json"),
                serde_json::to_string(
                    &listing
                        .iter()
                        .map(|status| status.to_wire())
                        .collect::<Vec<_>>()
                )
                .expect("listing json"),
                serde_json::to_string(&match denied {
                    McpCredentialResolution::Denied(ref denial) => denial.clone(),
                    _ => panic!("expected a denial"),
                })
                .expect("denial json"),
            )
        })
    });

    let logs = String::from_utf8_lossy(&buffer.0.lock().expect("buffer")).to_string();
    assert!(
        !logs.is_empty(),
        "the capture must actually contain log output, otherwise the assertion is vacuous"
    );

    for secret in secrets {
        assert!(
            !logs.contains(secret),
            "token material {secret} reached a log line:\n{logs}"
        );
        assert!(
            !rendered.contains(secret),
            "token material {secret} reached Debug or serialised output:\n{rendered}"
        );
    }
    assert!(
        rendered.contains("<redacted>"),
        "the redacting Debug must be the reason nothing leaked, not an empty render"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn reconnecting_after_revocation_restores_service_under_a_fresh_generation() {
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
            credential(SERVER_A_AUDIENCE, "first", None, None).expect("credential"),
        )
        .await
        .expect("store");
    let first_generation = read_access_slot(&db, &key_a)
        .await
        .expect("read_access_slot")
        .rotation_generation;
    vault.revoke(&key_a).await.expect("revoke");

    let status = vault
        .store(
            &key_a,
            credential(SERVER_A_AUDIENCE, "second", None, None).expect("credential"),
        )
        .await
        .expect("reconnect");
    assert_eq!(status.state, McpCredentialState::Active);
    assert!(
        status.rotation_generation > first_generation,
        "a reconnect must advance the generation so pre-revocation ciphertext can \
         never be replayed onto the reconnected row"
    );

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
    assert_eq!(token.expose(), "second");
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn distinct_purposes_on_one_server_are_separate_credentials() {
    if database_url().is_none() {
        return;
    }
    let db = connect().await.expect("connect");
    let vault = vault(&db, StubRefresher::new(vec![])).expect("vault");
    let tenant = TenantId::new(Uuid::now_v7());
    let user = UserId::new(Uuid::now_v7());
    let read_key = McpCredentialKey::new(
        tenant,
        user,
        server("alpha").expect("server"),
        McpCredentialPurpose::parse("mcp_access").expect("purpose"),
    );
    let admin_key = McpCredentialKey::new(
        tenant,
        user,
        server("alpha").expect("server"),
        McpCredentialPurpose::parse("mcp_admin").expect("purpose"),
    );

    vault
        .store(
            &read_key,
            credential(SERVER_A_AUDIENCE, "read-token", None, None).expect("credential"),
        )
        .await
        .expect("store read");
    vault
        .store(
            &admin_key,
            credential(SERVER_A_AUDIENCE, "admin-token", None, None).expect("credential"),
        )
        .await
        .expect("store admin");

    assert_resolves_before_tamper(&vault, &read_key, SERVER_A_AUDIENCE, "read-token")
        .await
        .expect("assert_resolves_before_tamper");
    assert_resolves_before_tamper(&vault, &admin_key, SERVER_A_AUDIENCE, "admin-token")
        .await
        .expect("assert_resolves_before_tamper");

    let stolen = read_access_slot(&db, &admin_key)
        .await
        .expect("read_access_slot");
    overwrite_access_slot(&db, &read_key, &stolen)
        .await
        .expect("overwrite_access_slot");

    let denial = expect_denied(
        vault
            .resolve(
                &read_key,
                &audience(SERVER_A_AUDIENCE).expect("audience"),
                read_key.mcp_server_id.as_str(),
            )
            .await
            .expect("resolve"),
    )
    .expect("expect_denied");
    assert_eq!(
        denial.reason,
        McpCredentialDenialReason::CiphertextUnauthenticated,
        "purpose is part of the bound identity tuple, so a higher-privilege token \
         cannot be promoted onto a lower-privilege slot"
    );
    assert_eq!(
        vault.list_for_user(tenant, user).await.expect("list").len(),
        2
    );
}

#[test]
fn ignore_reason_is_the_repository_convention() {
    assert_eq!(
        IGNORE_REASON,
        "requires GATEWAY_TEST_DATABASE_URL and applied migrations"
    );
}
