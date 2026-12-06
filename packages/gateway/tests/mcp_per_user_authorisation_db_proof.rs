use anyhow::Context as _;
use std::sync::Arc;

use axum::http::StatusCode;
use ellmgate_gateway::crypto::RootKek;
use ellmgate_gateway::db::Db;
use ellmgate_gateway::ids::UserId;
use ellmgate_gateway::mcp_credentials::{
    McpCredentialKey, McpCredentialPurpose, McpCredentialVault, McpServerId,
    UnconfiguredMcpTokenRefresher,
};
use ellmgate_gateway::mcp_test_server::{
    McpTestAuth, McpTestServer, McpTestServerConfig, McpTestTool, McpToolBehaviour,
};
use ellmgate_gateway::routes::mcp_oauth::BeginAuthorizationRequest;
use ellmgate_gateway::routes::mcp_oauth::client::{
    McpOauthClientConfig, RegistrationMode, StubClientDirectory,
};
use ellmgate_gateway::routes::mcp_oauth::egress::EgressGuard;
use ellmgate_gateway::routes::mcp_oauth::postgres_store::{
    BROKER_SCOPE_SETTING, BROKER_SCOPE_VALUE, PostgresTransactionStore,
};
use ellmgate_gateway::routes::mcp_oauth::session::BrokerSessionCodec;
use ellmgate_gateway::routes::mcp_oauth::test_support::{
    GATEWAY_URL, MockBehaviour, MockProvider, spawn_mock_provider, unsigned_jwt_with_audience,
};
use ellmgate_gateway::routes::mcp_oauth::vault::McpCredentialVaultSink;
use ellmgate_gateway::routes::mcp_oauth::{
    CALLBACK_PATH, CallbackParams, LaunchParams, McpOauthBroker, begin_authorization,
    complete_callback, launch_authorization,
};
use secrecy::SecretString;
use url::Url;
use uuid::Uuid;

mod mcp_access_support;
mod mcp_support;

use mcp_support::{
    ApprovedTool, Governed, PolicyPlaneAdmin, assert_default_governance_env, console_access,
    console_resolved_server, fresh_principal, rate_limiter, tenant, wire_response,
};

type StoredCredentialRow = (Option<Vec<u8>>, Option<chrono::DateTime<chrono::Utc>>);
const SERVER_ID: &str = "9d3a5f21-4c8b-4a6e-8f10-2b7c6d5e4a33";
const SLUG: &str = "jira";
const SERVER_NAME: &str = "jira";
const TOOL: &str = "read_issue";
const POLICY_NAME: &str = "jira__read_issue";
const WIRE_NAME: &str = "jira_read_issue";
const CLIENT_ID: &str = "pre-registered-client";

fn database_url() -> anyhow::Result<String> {
    let trimmed = std::env::var("GATEWAY_TEST_DATABASE_URL")
        .map(|url| url.trim().to_string())
        .unwrap_or_default();
    assert!(
        !trimmed.is_empty(),
        "GATEWAY_TEST_DATABASE_URL must name a disposable test database. \
         Provision one with scripts/setup-test-db.sh."
    );
    let parsed = Url::parse(&trimmed).context("GATEWAY_TEST_DATABASE_URL must be a url")?;
    let name = parsed.path().trim_start_matches('/').to_string();
    assert!(
        name.contains("test"),
        "refusing to run against {name:?}: this suite writes credential and \
         authorisation-transaction rows, so the target database name must contain \
         `test`. Provision one with scripts/setup-test-db.sh."
    );
    Ok(trimmed)
}

fn kek() -> anyhow::Result<Arc<RootKek>> {
    Ok(Arc::new(
        RootKek::from_secret(&SecretString::from("m".repeat(32))).context("root kek")?,
    ))
}

async fn connect() -> anyhow::Result<Db> {
    Db::connect(&database_url()?, 8).await.context("connect")
}

fn credential_key(user: UserId) -> anyhow::Result<McpCredentialKey> {
    Ok(McpCredentialKey::new(
        tenant(),
        user,
        McpServerId::parse(SERVER_ID).context("server id")?,
        McpCredentialPurpose::default_purpose(),
    ))
}

struct Fixture {
    mcp: McpTestServer,
    provider: MockProvider,
    broker: McpOauthBroker,
    vault: Arc<McpCredentialVault>,
    governed: Governed,
    admin: Arc<PolicyPlaneAdmin>,
    db: Db,
    minted_token: String,
}

impl Fixture {
    async fn build() -> anyhow::Result<Self> {
        assert_default_governance_env();
        let db = connect().await?;

        let mcp = McpTestServer::start_with(McpTestServerConfig {
            tools: vec![
                McpTestTool::new(TOOL).answering(McpToolBehaviour::Text("ISSUE-1 open".into())),
            ],
            auth: McpTestAuth::bearer("never-issued"),
            ..McpTestServerConfig::default()
        })
        .await
        .context("mock mcp server")?;

        let minted_token = unsigned_jwt_with_audience(mcp.url());
        mcp.set_auth(McpTestAuth::bearer(&minted_token));

        let provider = spawn_mock_provider(MockBehaviour {
            token_access_token: Some(minted_token.clone()),
            token_issues_refresh: true,
            ..MockBehaviour::default()
        })
        .await
        .context("mock provider")?;
        let provider_origin = provider.base.origin().ascii_serialization();
        mcp.set_authorization_servers(vec![provider_origin.clone()]);

        let vault = Arc::new(McpCredentialVault::new(
            db.clone(),
            kek()?,
            Arc::new(UnconfiguredMcpTokenRefresher),
        ));

        let broker = McpOauthBroker {
            http: ellmgate_gateway::routes::mcp_oauth::broker_http_client(),
            egress: EgressGuard::allowing_private(),
            store: Arc::new(PostgresTransactionStore::new(db.clone(), kek()?)),
            vault: Arc::new(McpCredentialVaultSink::new(vault.clone())),
            directory: Arc::new(StubClientDirectory::new(
                tenant(),
                SERVER_NAME,
                McpOauthClientConfig {
                    id: "client-1".to_string(),
                    label: "Jira".to_string(),
                    issuer: provider_origin,
                    registration_mode: RegistrationMode::PreRegistered,
                    client_id: CLIENT_ID.to_string(),
                    client_secret: Some(SecretString::from("client-secret".to_string())),
                    token_endpoint_auth_method: "client_secret_post".to_string(),
                    cimd_document_url: None,
                    redirect_uri: format!("{GATEWAY_URL}{CALLBACK_PATH}"),
                    default_scopes: vec!["read".to_string()],
                    supports_refresh_token: true,
                    enabled: true,
                    server_url: mcp.url().to_string(),
                    mcp_server_id: Some(SERVER_ID.to_string()),
                    gateway_url: Url::parse(GATEWAY_URL).ok(),
                },
            )),
            sessions: BrokerSessionCodec::new(kek()?),
        };

        let admin = PolicyPlaneAdmin::new(
            console_access(
                SERVER_ID,
                SLUG,
                SERVER_NAME,
                "per_user_oauth",
                &[ApprovedTool::new(SERVER_ID, POLICY_NAME, TOOL, "")],
            )?,
            vec![console_resolved_server(
                SERVER_ID,
                SLUG,
                SERVER_NAME,
                "per_user_oauth",
                mcp.url(),
            )?],
        );

        let governed = Governed {
            admin: admin.clone(),
            vault: vault.clone(),
            limiter: rate_limiter().await?,
        };

        Ok(Self {
            mcp,
            provider,
            broker,
            vault,
            governed,
            admin,
            db,
            minted_token,
        })
    }

    async fn authorise(&self, user: UserId) -> anyhow::Result<Uuid> {
        let begun = begin_authorization(
            &self.broker,
            tenant(),
            user,
            BeginAuthorizationRequest {
                server: SERVER_NAME.to_string(),
            },
        )
        .await
        .map_err(|refusal| anyhow::anyhow!("begin authorization: {refusal:?}"))?;

        assert_eq!(
            self.transactions(user, &["initiated", "launched"]).await?,
            1,
            "beginning authorisation must mint exactly one live transaction row"
        );

        let launch_url = Url::parse(&begun.launch_url).context("launch url")?;
        let launch_token = launch_url
            .query_pairs()
            .find(|(key, _)| key == "lt")
            .map(|(_, value)| value.to_string())
            .context("launch url carries the one-time launch token")?;

        let launched = launch_authorization(
            &self.broker,
            LaunchParams {
                authorization_id: begun.authorization_id,
                launch_token,
            },
        )
        .await
        .map_err(|refusal| anyhow::anyhow!("launch: {refusal:?}"))?;

        let authorize_url = Url::parse(&launched.redirect_to).context("authorize url")?;
        let state = authorize_url
            .query_pairs()
            .find(|(key, _)| key == "state")
            .map(|(_, value)| value.to_string())
            .context("authorize url carries state")?;

        let outcome = complete_callback(
            &self.broker,
            Some(launched.session_cookie_value),
            CallbackParams {
                code: Some("provider-authorization-code".to_string()),
                state: Some(state),
                iss: Some(self.provider.base.origin().ascii_serialization()),
                ..CallbackParams::default()
            },
        )
        .await
        .map_err(|refusal| anyhow::anyhow!("callback: {refusal:?}"))?;
        assert_eq!(outcome.server_name, SERVER_NAME);
        Ok(outcome.authorization_id)
    }

    async fn transactions(&self, user: UserId, statuses: &[&str]) -> anyhow::Result<i64> {
        let mut tx = self.db.pool().begin().await.context("begin")?;
        sqlx::query("SELECT set_config($1, $2, true)")
            .bind(BROKER_SCOPE_SETTING)
            .bind(BROKER_SCOPE_VALUE)
            .execute(&mut *tx)
            .await
            .context("enter the broker scope")?;
        let owned: Vec<String> = statuses.iter().map(|value| (*value).to_string()).collect();
        let count: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM mcp_oauth_transactions \
             WHERE user_id = $1 AND status = ANY($2)",
        )
        .bind(user.as_uuid())
        .bind(&owned)
        .fetch_one(&mut *tx)
        .await
        .context("count")?;
        tx.commit().await.context("commit")?;
        Ok(count)
    }

    async fn stored_row(&self, user: UserId) -> anyhow::Result<Option<StoredCredentialRow>> {
        let mut scoped = self
            .db
            .scope_raw(tenant(), user)
            .await
            .context("scope the connection to the principal")?;
        let row: Option<StoredCredentialRow> = sqlx::query_as(
            "SELECT access_token_ct, revoked_at FROM mcp_user_credentials \
             WHERE mcp_server_id = $1",
        )
        .bind(SERVER_ID)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .context("read the credential row")?;
        scoped.commit().await.context("commit")?;
        Ok(row)
    }
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations, and a test Redis"]
async fn the_per_user_oauth_round_trip_turns_a_pending_server_into_a_callable_one() {
    let fixture = Fixture::build().await.expect("build");
    let authed = fresh_principal();
    let user = authed.user();

    let inventory = fixture
        .governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    assert!(
        inventory.tools.is_empty(),
        "a server awaiting the user's own authorisation offers no tools"
    );
    let pending = &inventory.servers_pending_authorization;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].server_name, SERVER_NAME);
    assert_eq!(pending[0].credential_mode.as_str(), "per_user_oauth");
    assert_eq!(pending[0].reason.as_str(), "user_authorization_required");

    let response = wire_response(
        fixture
            .governed
            .call(&authed, SERVER_NAME, WIRE_NAME, "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(
        response.error_code.as_deref(),
        Some("mcp_authorization_required")
    );
    assert!(
        fixture.mcp.tool_calls().is_empty(),
        "an unauthorised principal must not reach the server at all"
    );
    assert!(
        fixture
            .stored_row(user)
            .await
            .expect("stored row")
            .is_none()
    );

    fixture.authorise(user).await.expect("authorise");

    let (ciphertext, revoked_at) = fixture
        .stored_row(user)
        .await
        .expect("stored row")
        .expect("the callback must persist a credential");
    let ciphertext = ciphertext.expect("a live credential holds access-token material");
    assert!(revoked_at.is_none());
    assert!(
        !String::from_utf8_lossy(&ciphertext).contains(&fixture.minted_token),
        "the access token must never be at rest in the clear"
    );
    assert_eq!(
        fixture
            .transactions(user, &["initiated", "launched"])
            .await
            .expect("transactions"),
        0,
        "a completed authorisation leaves no live transaction behind"
    );
    assert_eq!(
        fixture
            .transactions(user, &["completed"])
            .await
            .expect("transactions"),
        1,
        "the completed transaction is retained as evidence"
    );

    let authed = fresh_principal_for(user).expect("fresh_principal_for");
    let inventory = fixture
        .governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    assert!(inventory.servers_pending_authorization.is_empty());
    assert_eq!(inventory.tools.len(), 1);
    assert_eq!(inventory.tools[0].policy_name, POLICY_NAME);

    let payload = fixture
        .governed
        .call(&authed, SERVER_NAME, WIRE_NAME, "{}")
        .await
        .expect("the authorised call must succeed")
        .0;
    assert_eq!(payload.result, "ISSUE-1 open");
    assert!(!payload.is_error);

    let call = fixture
        .mcp
        .tool_calls()
        .into_iter()
        .next()
        .expect("the server must have been invoked");
    assert_eq!(call.tool.as_deref(), Some(TOOL));
    assert_eq!(
        call.authorization(),
        Some(format!("Bearer {}", fixture.minted_token).as_str()),
        "the gateway must present the user's own minted token, not a shared one"
    );
}

fn fresh_principal_for(
    user: UserId,
) -> anyhow::Result<ellmgate_gateway::auth_context::AuthContext> {
    Ok(ellmgate_gateway::auth_context::AuthContext::for_test(
        tenant(),
        user,
    ))
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations, and a test Redis"]
async fn revoking_the_credential_returns_the_server_to_pending_and_the_next_call_fails() {
    let fixture = Fixture::build().await.expect("build");
    let authed = fresh_principal();
    let user = authed.user();

    fixture.authorise(user).await.expect("authorise");
    let _ = fixture
        .governed
        .call(&authed, SERVER_NAME, WIRE_NAME, "{}")
        .await
        .expect("callable before revocation");
    fixture.mcp.forget_requests();

    let revocation = fixture
        .vault
        .revoke(&credential_key(user).expect("credential_key"))
        .await
        .expect("revoke");
    assert_eq!(revocation.credentials_revoked, 1);

    let (ciphertext, revoked_at) = fixture
        .stored_row(user)
        .await
        .expect("stored row")
        .expect("the revoked row is retained as evidence");
    assert!(
        ciphertext.is_none(),
        "a revoked credential must hold no token material"
    );
    assert!(revoked_at.is_some());

    let inventory = fixture
        .governed
        .inventory(&authed, None)
        .await
        .expect("inventory")
        .0;
    assert!(
        inventory.tools.is_empty(),
        "revocation must withdraw the tools, not leave a stale listing"
    );
    let pending = &inventory.servers_pending_authorization;
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].server_name, SERVER_NAME);
    assert_eq!(pending[0].reason.as_str(), "user_authorization_required");

    let response = wire_response(
        fixture
            .governed
            .call(&authed, SERVER_NAME, WIRE_NAME, "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(
        response.error_code.as_deref(),
        Some("mcp_authorization_required")
    );
    assert!(
        fixture.mcp.tool_calls().is_empty(),
        "a revoked principal must not reach the server"
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations, and a test Redis"]
async fn one_users_authorisation_does_not_authorise_anyone_else() {
    let fixture = Fixture::build().await.expect("build");
    let connected = fresh_principal();
    let bystander = fresh_principal();

    fixture
        .authorise(connected.user())
        .await
        .expect("authorise");
    let _ = fixture
        .governed
        .call(&connected, SERVER_NAME, WIRE_NAME, "{}")
        .await
        .expect("the connected principal can call");
    fixture.mcp.forget_requests();

    let inventory = fixture
        .governed
        .inventory(&bystander, None)
        .await
        .expect("inventory")
        .0;
    assert!(inventory.tools.is_empty());
    assert_eq!(inventory.servers_pending_authorization.len(), 1);

    let response = wire_response(
        fixture
            .governed
            .call(&bystander, SERVER_NAME, WIRE_NAME, "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(response.status, StatusCode::FORBIDDEN);
    assert_eq!(
        response.error_code.as_deref(),
        Some("mcp_authorization_required")
    );
    assert!(
        fixture.mcp.tool_calls().is_empty(),
        "a principal with no credential of their own must not borrow another's"
    );
    assert!(
        fixture
            .stored_row(bystander.user())
            .await
            .expect("stored row")
            .is_none()
    );
}

#[tokio::test]
#[ignore = "requires GATEWAY_TEST_DATABASE_URL (non-superuser) + migrations, and a test Redis"]
async fn holding_a_credential_does_not_widen_the_allow_set() {
    let fixture = Fixture::build().await.expect("build");
    let authed = fresh_principal();

    fixture.authorise(authed.user()).await.expect("authorise");
    let _ = fixture
        .governed
        .call(&authed, SERVER_NAME, WIRE_NAME, "{}")
        .await
        .expect("callable while approved");

    fixture.admin.set_access(
        console_access(
            SERVER_ID,
            SLUG,
            SERVER_NAME,
            "per_user_oauth",
            &[ApprovedTool::new(
                SERVER_ID,
                "jira__create_issue",
                "create_issue",
                "",
            )],
        )
        .expect("console_access"),
    );
    fixture.mcp.forget_requests();

    let response = wire_response(
        fixture
            .governed
            .call(&authed, SERVER_NAME, WIRE_NAME, "{}")
            .await,
    )
    .await
    .expect("wire_response");
    assert_eq!(
        response.status,
        StatusCode::FORBIDDEN,
        "a valid per-user credential is authentication, not authorisation"
    );
    assert_eq!(response.error_code.as_deref(), Some("mcp_tool_denied"));
    assert!(
        !response.body_text().contains(&fixture.minted_token),
        "a denial must never echo the principal's per-user credential"
    );
    assert!(fixture.mcp.tool_calls().is_empty());
}
