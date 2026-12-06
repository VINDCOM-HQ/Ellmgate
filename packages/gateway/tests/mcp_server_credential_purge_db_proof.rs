use anyhow::Context as _;
use std::sync::Arc;

use chrono::Utc;
use ellmgate_gateway::crypto::RootKek;
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::mcp_credentials::{
    McpAudienceBinding, McpCredentialKey, McpCredentialPurpose, McpCredentialVault, McpIssuer,
    McpResourceAudience, McpServerId, McpTokenType, NewMcpCredential,
    UnconfiguredMcpTokenRefresher,
};
use secrecy::{ExposeSecret, SecretString};
use uuid::Uuid;

const SERVER_A: &str = "11110000-0000-4000-8000-0000000000a1";
const SERVER_B: &str = "11110000-0000-4000-8000-0000000000b2";
const AUDIENCE_A: &str = "https://mcp.alpha.example.com/mcp";
const AUDIENCE_B: &str = "https://mcp.bravo.example.com/mcp";
const ISSUER: &str = "https://auth.example.com";

fn database_url() -> Option<String> {
    let url = std::env::var("GATEWAY_TEST_DATABASE_URL").ok()?;
    let trimmed = url.trim().to_string();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed)
}

async fn vault() -> anyhow::Result<McpCredentialVault> {
    let url = database_url().context("GATEWAY_TEST_DATABASE_URL")?;
    let db = Db::connect(&url, 8).await.context("connect")?;
    let kek =
        Arc::new(RootKek::from_secret(&SecretString::from("v".repeat(32))).context("root kek")?);
    Ok(McpCredentialVault::new(
        db,
        kek,
        Arc::new(UnconfiguredMcpTokenRefresher),
    ))
}

fn server(raw: &str) -> anyhow::Result<McpServerId> {
    McpServerId::parse(raw).context("server id")
}

fn key(tenant: TenantId, user: UserId, mcp_server_id: &str) -> anyhow::Result<McpCredentialKey> {
    Ok(McpCredentialKey::new(
        tenant,
        user,
        server(mcp_server_id)?,
        McpCredentialPurpose::default_purpose(),
    ))
}

fn credential(
    audience: &str,
    access: &str,
    refresh: Option<&str>,
) -> anyhow::Result<NewMcpCredential> {
    Ok(NewMcpCredential {
        audience: McpResourceAudience::canonicalise(audience).context("audience")?,
        issuer: Some(McpIssuer::canonicalise(ISSUER).context("issuer")?),
        audience_binding: McpAudienceBinding::ProviderAsserted,
        token_type: McpTokenType::Bearer,
        access_token: SecretString::from(access),
        access_token_expires_at: Some(Utc::now() + chrono::Duration::minutes(30)),
        refresh_token: refresh.map(SecretString::from),
        refresh_token_expires_at: None,
        scope: Some("repo".to_string()),
    })
}

async fn connect_one(
    vault: &McpCredentialVault,
    key: &McpCredentialKey,
    audience: &str,
) -> anyhow::Result<()> {
    vault
        .store(
            key,
            credential(audience, &format!("ACCESS-{}", key.user), Some("REFRESH-x"))?,
        )
        .await
        .context("store")?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn after_a_server_is_purged_no_credential_for_it_remains_in_the_vault() {
    let vault = vault().await.expect("vault");
    let tenant = TenantId::new(Uuid::new_v4());
    let principals: Vec<UserId> = (0..3).map(|_| UserId::new(Uuid::new_v4())).collect();

    for user in &principals {
        connect_one(
            &vault,
            &key(tenant, *user, SERVER_A).expect("key"),
            AUDIENCE_A,
        )
        .await
        .expect("connect_one");
    }

    let purge = vault
        .purge_server(tenant, &server(SERVER_A).expect("server"))
        .await
        .expect("purge");
    assert_eq!(purge.credentials_purged, 3);
    assert_eq!(purge.principals_affected, 3);

    assert!(
        vault
            .revocable_for_server(tenant, &server(SERVER_A).expect("server"))
            .await
            .expect("listing")
            .is_empty(),
        "the server-scoped view must hold nothing after the purge"
    );

    for user in &principals {
        assert!(
            vault
                .list_for_user(tenant, *user)
                .await
                .expect("listing")
                .is_empty(),
            "the owner's own read path must hold nothing either"
        );
        assert!(
            vault
                .status(&key(tenant, *user, SERVER_A).expect("key"))
                .await
                .expect("status")
                .is_none(),
            "no revoked tombstone may survive a purge; the row itself is gone"
        );
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_purge_never_reaches_another_tenant_s_credentials() {
    let vault = vault().await.expect("vault");
    let tenant = TenantId::new(Uuid::new_v4());
    let foreign = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());

    connect_one(
        &vault,
        &key(tenant, user, SERVER_A).expect("key"),
        AUDIENCE_A,
    )
    .await
    .expect("connect_one");
    connect_one(
        &vault,
        &key(foreign, user, SERVER_A).expect("key"),
        AUDIENCE_A,
    )
    .await
    .expect("connect_one");

    let purge = vault
        .purge_server(tenant, &server(SERVER_A).expect("server"))
        .await
        .expect("purge");
    assert_eq!(purge.credentials_purged, 1);

    assert_eq!(
        vault
            .revocable_for_server(foreign, &server(SERVER_A).expect("server"))
            .await
            .expect("listing")
            .len(),
        1,
        "row level security must confine the purge to the tenant that asked for it"
    );
    assert!(
        vault
            .status(&key(foreign, user, SERVER_A).expect("key"))
            .await
            .expect("status")
            .is_some()
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_purge_never_reaches_another_server_s_credentials() {
    let vault = vault().await.expect("vault");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());

    connect_one(
        &vault,
        &key(tenant, user, SERVER_A).expect("key"),
        AUDIENCE_A,
    )
    .await
    .expect("connect_one");
    connect_one(
        &vault,
        &key(tenant, user, SERVER_B).expect("key"),
        AUDIENCE_B,
    )
    .await
    .expect("connect_one");

    vault
        .purge_server(tenant, &server(SERVER_A).expect("server"))
        .await
        .expect("purge");

    let surviving = vault.list_for_user(tenant, user).await.expect("listing");
    assert_eq!(surviving.len(), 1);
    assert_eq!(surviving[0].mcp_server_id.as_str(), SERVER_B);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn a_retried_purge_succeeds_and_reports_that_nothing_was_left() {
    let vault = vault().await.expect("vault");
    let tenant = TenantId::new(Uuid::new_v4());
    let user = UserId::new(Uuid::new_v4());
    connect_one(
        &vault,
        &key(tenant, user, SERVER_A).expect("key"),
        AUDIENCE_A,
    )
    .await
    .expect("connect_one");

    let first = vault
        .purge_server(tenant, &server(SERVER_A).expect("server"))
        .await
        .expect("first purge");
    let second = vault
        .purge_server(tenant, &server(SERVER_A).expect("server"))
        .await
        .expect("a retried purge must succeed rather than error");

    assert_eq!(first.credentials_purged, 1);
    assert_eq!(second.credentials_purged, 0);
    assert_eq!(second.principals_affected, 0);
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn the_purge_can_read_back_every_principal_s_tokens_so_they_can_be_revoked_upstream() {
    let vault = vault().await.expect("vault");
    let tenant = TenantId::new(Uuid::new_v4());
    let first = UserId::new(Uuid::new_v4());
    let second = UserId::new(Uuid::new_v4());

    vault
        .store(
            &key(tenant, first, SERVER_A).expect("key"),
            credential(AUDIENCE_A, "ACCESS-first", Some("REFRESH-first")).expect("credential"),
        )
        .await
        .expect("store");
    vault
        .store(
            &key(tenant, second, SERVER_A).expect("key"),
            credential(AUDIENCE_A, "ACCESS-second", None).expect("credential"),
        )
        .await
        .expect("store");

    let revocable = vault
        .revocable_for_server(tenant, &server(SERVER_A).expect("server"))
        .await
        .expect("listing");
    assert_eq!(revocable.len(), 2);

    let for_first = revocable
        .iter()
        .find(|entry| entry.user == first)
        .expect("first principal");
    assert_eq!(
        for_first
            .access_token
            .as_ref()
            .map(|token| token.expose_secret().to_string()),
        Some("ACCESS-first".to_string())
    );
    assert_eq!(
        for_first
            .refresh_token
            .as_ref()
            .map(|token| token.expose_secret().to_string()),
        Some("REFRESH-first".to_string())
    );

    let for_second = revocable
        .iter()
        .find(|entry| entry.user == second)
        .expect("second principal");
    assert!(for_second.refresh_token.is_none());
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL and applied migrations"]
async fn the_purge_policy_stays_shut_for_every_ordinary_read_path() {
    let Some(url) = database_url() else {
        return;
    };
    let vault = vault().await.expect("vault");
    let tenant = TenantId::new(Uuid::new_v4());
    let owner = UserId::new(Uuid::new_v4());
    let neighbour = UserId::new(Uuid::new_v4());
    connect_one(
        &vault,
        &key(tenant, owner, SERVER_A).expect("key"),
        AUDIENCE_A,
    )
    .await
    .expect("connect_one");

    assert!(
        vault
            .list_for_user(tenant, neighbour)
            .await
            .expect("listing")
            .is_empty(),
        "a neighbouring principal must still see nothing; the purge policy is not a back door"
    );

    let db = Db::connect(&url, 2).await.expect("connect");
    let mut scoped = db
        .scope_mcp_server_purge(tenant, SERVER_B)
        .await
        .expect("scope");
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_user_credentials")
        .fetch_one(scoped.tx().as_mut())
        .await
        .expect("count");
    scoped.commit().await.expect("commit");
    assert_eq!(
        visible, 0,
        "naming a different server must open nothing; the policy is keyed on the named server"
    );

    let mut scoped = db
        .scope_mcp_server_purge(tenant, SERVER_A)
        .await
        .expect("scope");
    let visible: i64 = sqlx::query_scalar("SELECT count(*) FROM mcp_user_credentials")
        .fetch_one(scoped.tx().as_mut())
        .await
        .expect("count");
    scoped.commit().await.expect("commit");
    assert_eq!(
        visible, 1,
        "the named server's rows are what the purge sees"
    );
}
