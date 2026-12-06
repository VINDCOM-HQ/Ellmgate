use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use redis::aio::ConnectionManager;
use serde_json::json;
use uuid::Uuid;

use crate::admin::*;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::mcp::{McpObservedCatalogue, ResolvedMcpServer};
use crate::mcp_observed_catalogue::{
    MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE, MCP_OBSERVED_CATALOGUE_WINDOW_SECS,
    ObservedCatalogueClaim, claim_observed_catalogue_window,
    claim_observed_catalogue_window_in_minute, observed_catalogue_claim_key,
    observed_catalogue_global_key, release_observed_catalogue_window, submit_observed_catalogues,
};
use crate::providers::Credential;
use tokio::sync::mpsc;

#[derive(Default)]
struct RecordingAdmin {
    submissions: Mutex<Vec<(TenantId, String, ObservedMcpCatalogueSubmission)>>,
    fail: bool,
}

#[async_trait]
impl AdminClient for RecordingAdmin {
    async fn user_status(&self, _t: TenantId, _u: UserId) -> Result<UserStatus> {
        unimplemented!()
    }
    async fn license_status(&self, _t: TenantId) -> Result<LicenseStatus> {
        unimplemented!()
    }
    async fn allowed_models(&self, _a: &AuthContext) -> Result<Vec<ModelInfo>> {
        unimplemented!()
    }
    async fn validate_integration_key(&self, _h: &str) -> Result<ValidatedIntegrationKey> {
        unimplemented!()
    }
    async fn fetch_credential(&self, _t: TenantId, _p: &str) -> Result<Credential> {
        unimplemented!()
    }
    async fn post_audit(&self, _e: AuditEvent) -> Result<()> {
        unimplemented!()
    }
    async fn post_session_crypto_audit(&self, _e: SessionCryptoAuditEvent) -> Result<()> {
        Ok(())
    }
    async fn persona(&self, _t: TenantId, _p: uuid::Uuid) -> Result<PersonaInfo> {
        unimplemented!()
    }
    async fn persona_by_name(&self, _t: TenantId, _n: &str) -> Result<PersonaInfo> {
        unimplemented!()
    }
    async fn evaluate_policy(&self, _a: &AuthContext, _p: &str) -> Result<PolicyDecision> {
        unimplemented!()
    }
    async fn check_quota(&self, _a: &AuthContext, _m: &str) -> Result<QuotaCheck> {
        unimplemented!()
    }
    async fn record_usage(&self, _r: UsageRecord) -> Result<()> {
        unimplemented!()
    }
    async fn record_request_log(&self, _r: RequestLogRecord) -> Result<()> {
        Ok(())
    }

    async fn record_dlp_event(&self, _: crate::admin::DlpEventRecord) -> Result<()> {
        Ok(())
    }
    async fn post_trace_spans(&self, _b: TraceSpanBatch) -> Result<()> {
        Ok(())
    }
    async fn resolve_skills(&self, _t: TenantId, _n: &[String]) -> Result<Vec<SkillContent>> {
        unimplemented!()
    }
    async fn resolve_mcp_servers(
        &self,
        _t: TenantId,
        _n: &[String],
    ) -> Result<Vec<ResolvedMcpServer>> {
        unimplemented!()
    }
    async fn resolve_declarative_plugins(
        &self,
        _t: TenantId,
        _n: &[String],
    ) -> Result<Vec<ResolvedDeclarativeWire>> {
        Ok(Vec::new())
    }
    async fn system_instructions(&self, _t: TenantId) -> Result<Vec<String>> {
        unimplemented!()
    }
    async fn attachment_policy(&self, _t: TenantId) -> Result<AttachmentPolicy> {
        unimplemented!()
    }
    async fn advisor_config(&self, _auth: &AuthContext) -> Result<AdvisorConfigManaged> {
        Ok(AdvisorConfigManaged {
            enabled: false,
            sensitivity: "balanced".into(),
            check_categories: vec![],
            safe_command_categories: vec![],
            model: None,
            max_tokens: 200,
            high_risk_tools: Vec::new(),
        })
    }
    async fn dlp_config(&self, _t: TenantId) -> Result<DlpConfigManaged> {
        Ok(DlpConfigManaged::default())
    }
    async fn chat_providers(
        &self,
        _a: &AuthedUser,
    ) -> Result<Vec<crate::admin::ConsoleChatProvider>> {
        unimplemented!()
    }
    async fn selectable_personas(
        &self,
        _a: &AuthedUser,
    ) -> Result<Vec<crate::admin::SelectablePersona>> {
        Ok(Vec::new())
    }
    async fn list_skills(&self, _a: &AuthedUser) -> Result<crate::admin::SkillSummaries> {
        Ok(crate::admin::SkillSummaries::default())
    }
    async fn list_commands(&self, _a: &AuthedUser) -> Result<crate::admin::ManagedCommands> {
        Ok(crate::admin::ManagedCommands::default())
    }
    async fn list_declarative_plugins(
        &self,
        _a: &AuthedUser,
    ) -> Result<crate::admin::DeclarativePluginSummaries> {
        Ok(crate::admin::DeclarativePluginSummaries::default())
    }
    async fn fetch_agent_tools(&self, _a: &AuthContext, _p: &str) -> Result<Vec<ManagedAgentTool>> {
        Ok(Vec::new())
    }
    async fn fetch_mcp_tool_allowlist(
        &self,
        _a: &AuthContext,
        _key: uuid::Uuid,
    ) -> Result<Vec<String>> {
        Ok(Vec::new())
    }
    async fn fetch_mcp_access(
        &self,
        _a: &AuthContext,
        _persona: &str,
    ) -> Result<gateway_core::mcp::ResolvedMcpAccess> {
        Err(GatewayError::AdminConsoleUnavailable)
    }
    async fn call_agent_tool(
        &self,
        _a: &AuthContext,
        _t: &str,
        _args: &str,
        _p: &str,
        _provider_id: Option<&str>,
        _model_id: Option<&str>,
    ) -> Result<String> {
        unimplemented!()
    }
    async fn call_agent_tool_task_stream(
        &self,
        _a: &AuthContext,
        _args: &str,
        _p: &str,
        _provider_id: Option<&str>,
        _model_id: Option<&str>,
        _delta_tx: mpsc::UnboundedSender<String>,
    ) -> Result<String> {
        unimplemented!()
    }
    async fn submit_observed_mcp_catalogue(
        &self,
        tenant: TenantId,
        mcp_server_id: &str,
        submission: &ObservedMcpCatalogueSubmission,
    ) -> Result<()> {
        if let Ok(mut guard) = self.submissions.lock() {
            guard.push((tenant, mcp_server_id.to_string(), submission.clone()));
        }
        if self.fail {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(())
    }
    async fn open_provisional_usage(
        &self,
        _usage: &crate::provisional_usage::ProvisionalUsage,
    ) -> std::result::Result<(), crate::error::GatewayError> {
        Ok(())
    }
    async fn checkpoint_provisional_usage(
        &self,
        _tenant: crate::ids::TenantId,
        _user: crate::ids::UserId,
        _key: &str,
        _received_completion_chars: u64,
    ) -> std::result::Result<(), crate::error::GatewayError> {
        Ok(())
    }
    async fn mark_provisional_settled(
        &self,
        _tenant: crate::ids::TenantId,
        _user: crate::ids::UserId,
        _key: &str,
    ) -> std::result::Result<(), crate::error::GatewayError> {
        Ok(())
    }
    async fn discard_provisional_usage(
        &self,
        _tenant: crate::ids::TenantId,
        _user: crate::ids::UserId,
        _key: &str,
    ) -> std::result::Result<(), crate::error::GatewayError> {
        Ok(())
    }
    async fn finalize_provisional_settlement(
        &self,
        _tenant: crate::ids::TenantId,
        _user: crate::ids::UserId,
        _key: &str,
        _input_tokens: u64,
        _output_tokens: u64,
    ) -> std::result::Result<(), crate::error::GatewayError> {
        Ok(())
    }
}

async fn redis_conn() -> Option<ConnectionManager> {
    let url = std::env::var("GATEWAY_TEST_REDIS_URL").ok()?;
    let client = redis::Client::open(url).ok()?;
    tokio::time::timeout(
        std::time::Duration::from_secs(5),
        ConnectionManager::new(client),
    )
    .await
    .ok()?
    .ok()
}

macro_rules! require_redis {
    () => {
        match redis_conn().await {
            Some(c) => c,
            None => {
                eprintln!("skipping: no Redis (set GATEWAY_TEST_REDIS_URL)");
                return;
            }
        }
    };
}

fn catalogue(server: &str, id: &str, tools: usize) -> McpObservedCatalogue {
    McpObservedCatalogue {
        server_name: server.to_string(),
        mcp_server_id: id.to_string(),
        credential_mode: "per_user_oauth".to_string(),
        protocol_version: "2025-11-25".to_string(),
        server_info: Some(json!({ "name": "mock", "version": "0.1.0" })),
        instructions: None,
        capabilities: Some(json!({ "tools": {} })),
        tools: (0..tools)
            .map(|index| json!({ "name": format!("tool_{index}"), "inputSchema": {} }))
            .collect(),
    }
}

fn fresh() -> (TenantId, UserId) {
    (TenantId::new(Uuid::now_v7()), UserId::new(Uuid::now_v7()))
}

async fn clear_global_budget(redis: &ConnectionManager) {
    let seconds = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .expect("clock")
        .as_secs() as i64;
    for minute in [seconds / 60, seconds / 60 + 1] {
        let mut conn = redis.clone();
        let _: i64 = redis::cmd("DEL")
            .arg(observed_catalogue_global_key(minute))
            .query_async(&mut conn)
            .await
            .unwrap_or(0);
    }
}

#[test]
fn the_window_is_the_console_success_interval_so_one_number_governs_both_paths() {
    assert_eq!(
        MCP_OBSERVED_CATALOGUE_WINDOW_SECS,
        6 * 60 * 60,
        "a per-user catalogue must not go stale faster than a console-swept one"
    );
}

#[test]
fn the_global_budget_stays_under_what_the_consoles_own_sweep_already_carries() {
    const {
        assert!(
            MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE > 0
                && MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE < 25,
            "a burst of principals must stay under the 25-server sweep batch the console already runs"
        );
    }
}

#[test]
fn the_claim_key_separates_every_principal_server_and_tenant() {
    let (tenant, user) = fresh();
    let (other_tenant, other_user) = fresh();
    let mine = observed_catalogue_claim_key(tenant, "srv-1", user);

    assert_ne!(mine, observed_catalogue_claim_key(tenant, "srv-2", user));
    assert_ne!(
        mine,
        observed_catalogue_claim_key(tenant, "srv-1", other_user)
    );
    assert_ne!(
        mine,
        observed_catalogue_claim_key(other_tenant, "srv-1", user)
    );
    assert!(mine.contains(&tenant.to_string()));
    assert!(mine.contains(&user.to_string()));
    assert!(mine.contains("srv-1"));
}

#[test]
fn the_global_key_rolls_with_the_minute_and_names_no_principal() {
    let (tenant, user) = fresh();
    let first = observed_catalogue_global_key(100);
    assert_ne!(first, observed_catalogue_global_key(101));
    assert!(!first.contains(&tenant.to_string()));
    assert!(!first.contains(&user.to_string()));
}

#[tokio::test]
async fn one_principal_claims_a_server_once_per_window() {
    let conn = require_redis!();
    clear_global_budget(&conn).await;
    let (tenant, user) = fresh();
    let server = Uuid::now_v7().to_string();

    assert_eq!(
        claim_observed_catalogue_window(&conn, tenant, &server, user).await,
        ObservedCatalogueClaim::Granted
    );
    for _ in 0..5 {
        assert_eq!(
            claim_observed_catalogue_window(&conn, tenant, &server, user).await,
            ObservedCatalogueClaim::AlreadySubmitted,
            "an inventory call inside the window must not submit again"
        );
    }
}

#[tokio::test]
async fn a_released_claim_lets_the_next_call_try_again() {
    let conn = require_redis!();
    clear_global_budget(&conn).await;
    let (tenant, user) = fresh();
    let server = Uuid::now_v7().to_string();

    assert_eq!(
        claim_observed_catalogue_window(&conn, tenant, &server, user).await,
        ObservedCatalogueClaim::Granted
    );
    release_observed_catalogue_window(&conn, tenant, &server, user).await;
    assert_eq!(
        claim_observed_catalogue_window(&conn, tenant, &server, user).await,
        ObservedCatalogueClaim::Granted,
        "a console that was unreachable must not cost a whole window"
    );
}

#[tokio::test]
async fn a_burst_of_principals_cannot_multiply_the_submission_rate() {
    let conn = require_redis!();
    let tenant = TenantId::new(Uuid::now_v7());
    let server = Uuid::now_v7().to_string();

    let minute = i64::from(Uuid::now_v7().as_u128() as u32) + 1_000_000_000;
    let mut granted = 0usize;
    let mut refused = 0usize;
    for _ in 0..(MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE as usize * 4) {
        let user = UserId::new(Uuid::now_v7());
        match claim_observed_catalogue_window_in_minute(&conn, tenant, &server, user, minute).await
        {
            ObservedCatalogueClaim::Granted => granted += 1,
            ObservedCatalogueClaim::GlobalBudgetSpent => refused += 1,
            other => panic!("unexpected claim outcome {other:?}"),
        }
    }

    assert!(refused > 0, "the global budget must bite on a burst");
    assert!(
        granted <= MCP_OBSERVED_CATALOGUE_GLOBAL_PER_MINUTE as usize,
        "a distinct principal per call must not multiply the deployment-wide rate: {granted}"
    );
}

#[tokio::test]
async fn a_submission_carries_the_raw_list_and_the_real_principal() {
    let conn = require_redis!();
    clear_global_budget(&conn).await;
    let (tenant, user) = fresh();
    let server = Uuid::now_v7().to_string();
    let admin: Arc<RecordingAdmin> = Arc::new(RecordingAdmin::default());

    submit_observed_catalogues(
        Arc::clone(&admin) as Arc<dyn AdminClient>,
        conn,
        tenant,
        user,
        vec![catalogue("jira", &server, 2)],
    )
    .await;

    let submissions = admin.submissions.lock().expect("lock");
    assert_eq!(submissions.len(), 1);
    let (submitted_tenant, submitted_server, payload) = &submissions[0];
    assert_eq!(*submitted_tenant, tenant);
    assert_eq!(submitted_server, &server);
    assert_eq!(payload.observed_by_user_id, user.as_uuid());
    assert_eq!(payload.tools.len(), 2);
    assert_eq!(payload.protocol_version.as_deref(), Some("2025-11-25"));
    assert!(payload.server_info.is_some());
    let rendered = serde_json::to_string(payload).expect("serialise");
    assert!(rendered.contains("observedByUserId"), "{rendered}");
    assert!(!rendered.contains("Bearer"), "{rendered}");
}

#[tokio::test]
async fn a_console_that_refuses_does_not_burn_the_window() {
    let conn = require_redis!();
    clear_global_budget(&conn).await;
    let (tenant, user) = fresh();
    let server = Uuid::now_v7().to_string();
    let admin: Arc<RecordingAdmin> = Arc::new(RecordingAdmin {
        fail: true,
        ..RecordingAdmin::default()
    });

    submit_observed_catalogues(
        Arc::clone(&admin) as Arc<dyn AdminClient>,
        conn.clone(),
        tenant,
        user,
        vec![catalogue("jira", &server, 1)],
    )
    .await;
    assert_eq!(admin.submissions.lock().expect("lock").len(), 1);

    assert_eq!(
        claim_observed_catalogue_window(&conn, tenant, &server, user).await,
        ObservedCatalogueClaim::Granted,
        "a failed submission must be retried on the next inventory call"
    );
}

#[tokio::test]
async fn a_second_inventory_call_in_the_window_submits_nothing() {
    let conn = require_redis!();
    clear_global_budget(&conn).await;
    let (tenant, user) = fresh();
    let server = Uuid::now_v7().to_string();
    let admin: Arc<RecordingAdmin> = Arc::new(RecordingAdmin::default());

    for _ in 0..3 {
        submit_observed_catalogues(
            Arc::clone(&admin) as Arc<dyn AdminClient>,
            conn.clone(),
            tenant,
            user,
            vec![catalogue("jira", &server, 1)],
        )
        .await;
    }

    assert_eq!(
        admin.submissions.lock().expect("lock").len(),
        1,
        "inventory is called often; the console must be written to once per window"
    );
}

#[tokio::test]
async fn a_server_id_that_is_not_a_uuid_never_reaches_a_url() {
    let conn = require_redis!();
    clear_global_budget(&conn).await;
    let (tenant, user) = fresh();
    let admin: Arc<RecordingAdmin> = Arc::new(RecordingAdmin::default());

    for id in ["../../admin/tenants", "srv 1", "", "not-a-uuid"] {
        submit_observed_catalogues(
            Arc::clone(&admin) as Arc<dyn AdminClient>,
            conn.clone(),
            tenant,
            user,
            vec![catalogue("jira", id, 1)],
        )
        .await;
    }

    assert!(
        admin.submissions.lock().expect("lock").is_empty(),
        "only the console's own server identifier may be interpolated into the path"
    );
}

#[tokio::test]
async fn the_submission_path_is_the_internal_service_token_surface() {
    let path = crate::admin::observed_mcp_catalogue_path("srv-1");
    assert_eq!(
        path,
        "/internal/v1/gateway/mcp-servers/srv-1/observed-catalogue"
    );
    assert!(
        !path.contains("/tenants/"),
        "the tenant is never on the wire"
    );
    assert!(
        !path.starts_with("/v1/"),
        "the gateway-to-console surface is deliberately not under /v1"
    );
}

#[tokio::test]
async fn the_submission_matches_the_shared_contract_fixture() {
    use crate::mcp::McpRegistry;
    use crate::mcp_observed_catalogue::submission_for;
    use crate::mcp_test_server::{McpTestAuth, McpTestServer, McpTestServerConfig, McpTestTool};
    use secrecy::SecretString;

    let upstream = McpTestServer::start_with(McpTestServerConfig {
        tools: vec![McpTestTool::new("issues")],
        auth: McpTestAuth::bearer("per-user-access-token"),
        ..McpTestServerConfig::default()
    })
    .await
    .expect("mock mcp server");
    let credentials = crate::mcp::McpPrincipalCredentials::from_entries(vec![(
        "github".to_string(),
        SecretString::from("Bearer per-user-access-token"),
    )]);
    let server = ResolvedMcpServer {
        name: "github".to_string(),
        server_type: "remote".to_string(),
        url: Some(upstream.url().to_string()),
        slug: Some("github".to_string()),
        mcp_server_id: Some("11110000-0000-4000-8000-0000000000b1".to_string()),
        credential_mode: Some("per_user_oauth".to_string()),
        command: Vec::new(),
        args: Vec::new(),
        env: std::collections::HashMap::new(),
        headers: std::collections::HashMap::new(),
        ..ResolvedMcpServer::default()
    };

    let registry = McpRegistry::from_resolved_for_principal(vec![server], &credentials)
        .await
        .expect("a reachable per-user server connects");
    let observed = registry
        .observed_catalogues()
        .first()
        .expect("the listing is recorded");

    let user = UserId::new(
        Uuid::parse_str("11110000-0000-4000-8000-0000000000c1").expect("fixed principal"),
    );
    let built = serde_json::to_value(submission_for(user, observed)).expect("serialise");

    let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../sdk/contract/mcp-observed-catalogue.fixture.json"
    )))
    .expect("fixture parses");

    assert_eq!(
        built, fixture["submission"],
        "the console ingests exactly this payload; change both sides together"
    );
    assert_eq!(
        fixture["path"].as_str(),
        Some("/internal/v1/gateway/mcp-servers/{mcpServerId}/observed-catalogue")
    );
    assert_eq!(fixture["method"].as_str(), Some("PUT"));
}

#[tokio::test]
async fn nothing_observed_means_nothing_submitted() {
    let conn = require_redis!();
    let (tenant, user) = fresh();
    let admin: Arc<RecordingAdmin> = Arc::new(RecordingAdmin::default());

    submit_observed_catalogues(
        Arc::clone(&admin) as Arc<dyn AdminClient>,
        conn,
        tenant,
        user,
        Vec::new(),
    )
    .await;

    assert!(admin.submissions.lock().expect("lock").is_empty());
}
