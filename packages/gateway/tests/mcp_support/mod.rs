use anyhow::Context as _;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use axum::Json;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use ellmgate_gateway::admin::{
    AdminClient, AttachmentPolicy, AuditEvent, LicenseStatus, ModelInfo, PersonaApp, PersonaInfo,
    PolicyDecision, QuotaCheck, RequestLogRecord, SessionCryptoAuditEvent, SkillContent,
    TraceSpanBatch, UsageRecord, UserStatus, ValidatedIntegrationKey,
};
use ellmgate_gateway::auth::AuthedUser;
use ellmgate_gateway::auth_context::AuthContext;
use ellmgate_gateway::error::{GatewayError, Result as GatewayResult};
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::mcp::{ResolvedMcpAccess, ResolvedMcpServer};
use ellmgate_gateway::mcp_credentials::McpPerUserCredentials;
use ellmgate_gateway::providers::Credential;
use ellmgate_gateway::ratelimit::{RateLimitConfig, RateLimiter};
use ellmgate_gateway_api::mcp::{
    McpCallPayload, McpInventoryPayload, McpInventoryQuery, McpToolCallRequest,
};
use serde_json::{Value, json};
use tokio::sync::mpsc;
use uuid::Uuid;

pub(crate) const CONSOLE_POLICY_VERSION: &str = "mcp-grant-v1";

#[must_use]
pub(crate) fn tenant() -> TenantId {
    TenantId::new(Uuid::from_u128(0x11111111_1111_4111_8111_111111111111))
}

#[must_use]
pub(crate) fn fresh_principal() -> AuthContext {
    AuthContext::for_test(tenant(), UserId::new(Uuid::new_v4()))
}

pub(crate) fn assert_default_governance_env() {
    for key in [
        "GATEWAY_MCP_GOVERNANCE",
        "GATEWAY_MCP_GOVERNANCE_OBSERVE_EXPIRES_AT",
        "GATEWAY_MCP_GATE_REQUIREMENT_DEFAULT",
        "GATEWAY_MCP_HUMAN_GATE_SERVERS",
    ] {
        assert!(
            std::env::var(key).is_err(),
            "{key} is set in this environment; these suites prove the default \
             enforce-with-no-human-gate posture and must not run under an override"
        );
    }
}

pub(crate) struct ApprovedTool {
    pub(crate) mcp_server_id: String,
    pub(crate) wire_name: String,
    pub(crate) tool_name: String,
    pub(crate) definition_hash: String,
    pub(crate) severity: String,
}

impl ApprovedTool {
    #[must_use]
    pub(crate) fn new(mcp_server_id: &str, wire_name: &str, tool_name: &str, hash: &str) -> Self {
        Self {
            mcp_server_id: mcp_server_id.to_string(),
            wire_name: wire_name.to_string(),
            tool_name: tool_name.to_string(),
            definition_hash: hash.to_string(),
            severity: "read".to_string(),
        }
    }

    fn wire(&self) -> Value {
        json!({
            "mcpServerId": self.mcp_server_id,
            "wireName": self.wire_name,
            "toolName": self.tool_name,
            "definitionHash": self.definition_hash,
            "severity": self.severity,
        })
    }
}

pub(crate) fn console_access(
    server_id: &str,
    slug: &str,
    server_name: &str,
    credential_mode: &str,
    approved: &[ApprovedTool],
) -> anyhow::Result<ResolvedMcpAccess> {
    let allowed: Vec<Value> = approved.iter().map(ApprovedTool::wire).collect();
    let payload = json!({
        "policyVersion": CONSOLE_POLICY_VERSION,
        "policySource": "mcp_grant",
        "principalStatus": "active",
        "servers": [{
            "mcpServerId": server_id,
            "slug": slug,
            "name": server_name,
            "credentialMode": credential_mode,
            "allowedTools": approved.iter().map(|tool| tool.wire_name.clone()).collect::<Vec<_>>(),
            "definitionHashes": approved
                .iter()
                .map(|tool| (tool.wire_name.clone(), json!(tool.definition_hash)))
                .collect::<serde_json::Map<_, _>>(),
            "unavailableReason": null,
        }],
        "allowedTools": allowed,
    });
    serde_json::from_value(payload)
        .context("the gateway must parse the console mcp-access envelope")
}

pub(crate) fn console_resolved_server(
    server_id: &str,
    slug: &str,
    server_name: &str,
    credential_mode: &str,
    url: &str,
) -> anyhow::Result<ResolvedMcpServer> {
    let payload = json!({
        "name": server_name,
        "type": "remote",
        "url": url,
        "slug": slug,
        "mcpServerId": server_id,
        "credentialMode": credential_mode,
        "headers": {},
    });
    serde_json::from_value(payload)
        .context("the gateway must parse the console mcp-servers/resolutions envelope")
}

pub(crate) struct PolicyPlaneAdmin {
    pub(crate) access: Mutex<ResolvedMcpAccess>,
    pub(crate) servers: Mutex<Vec<ResolvedMcpServer>>,
    pub(crate) requested_servers: Mutex<Vec<Vec<String>>>,
    pub(crate) access_available: Mutex<bool>,
}

impl PolicyPlaneAdmin {
    #[must_use]
    pub(crate) fn new(access: ResolvedMcpAccess, servers: Vec<ResolvedMcpServer>) -> Arc<Self> {
        Arc::new(Self {
            access: Mutex::new(access),
            servers: Mutex::new(servers),
            requested_servers: Mutex::new(Vec::new()),
            access_available: Mutex::new(true),
        })
    }
}

#[async_trait]
impl AdminClient for PolicyPlaneAdmin {
    async fn resolve_mcp_servers(
        &self,
        _tenant: TenantId,
        names: &[String],
    ) -> GatewayResult<Vec<ResolvedMcpServer>> {
        self.requested_servers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(names.to_vec());
        let servers = self
            .servers
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        Ok(servers
            .iter()
            .filter(|server| names.iter().any(|name| name == &server.name))
            .cloned()
            .collect())
    }

    async fn fetch_mcp_access(
        &self,
        _auth: &AuthContext,
        _persona_name: &str,
    ) -> GatewayResult<ResolvedMcpAccess> {
        if !*self
            .access_available
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
        {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(self
            .access
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone())
    }

    async fn allowed_models(&self, _auth: &AuthContext) -> GatewayResult<Vec<ModelInfo>> {
        Ok(Vec::new())
    }

    async fn record_dlp_event(
        &self,
        _: ellmgate_gateway::admin::DlpEventRecord,
    ) -> GatewayResult<()> {
        Ok(())
    }

    async fn validate_integration_key(
        &self,
        _token_hash: &str,
    ) -> GatewayResult<ValidatedIntegrationKey> {
        Err(GatewayError::Unauthenticated)
    }

    async fn fetch_credential(
        &self,
        _tenant: TenantId,
        _provider_id: &str,
    ) -> GatewayResult<Credential> {
        Err(GatewayError::NotFound)
    }

    async fn post_audit(&self, _event: AuditEvent) -> GatewayResult<()> {
        Ok(())
    }

    async fn post_session_crypto_audit(
        &self,
        _event: SessionCryptoAuditEvent,
    ) -> GatewayResult<()> {
        Ok(())
    }

    async fn license_status(&self, _tenant: TenantId) -> GatewayResult<LicenseStatus> {
        Ok(LicenseStatus {
            enforced: false,
            status: ellmgate_gateway::admin::LicenseState::Active,
            licensed: true,
            tier: ellmgate_gateway::admin::LicenseTier::Enterprise,
            expires_at: None,
            entitlement_token: None,
            audit_trail: None,
        })
    }

    async fn user_status(&self, _tenant: TenantId, _user: UserId) -> GatewayResult<UserStatus> {
        Ok(UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        })
    }

    async fn persona(&self, _tenant: TenantId, _persona_id: Uuid) -> GatewayResult<PersonaInfo> {
        Err(GatewayError::NotFound)
    }

    async fn persona_by_name(&self, _tenant: TenantId, _name: &str) -> GatewayResult<PersonaInfo> {
        Err(GatewayError::NotFound)
    }

    async fn default_persona(
        &self,
        _tenant: TenantId,
        _app: PersonaApp,
    ) -> GatewayResult<PersonaInfo> {
        Ok(PersonaInfo {
            permission: Default::default(),
            description: None,
            mode: None,
            color: None,
            id: Uuid::from_u128(0xb111d),
            name: String::from("build"),
            system_prompt: String::new(),
            enabled: true,
            hidden: false,
            model: None,
            model_strategy: Default::default(),
            routing_rules: Vec::new(),
        })
    }

    async fn evaluate_policy(
        &self,
        _auth: &AuthContext,
        _prompt: &str,
    ) -> GatewayResult<PolicyDecision> {
        Ok(PolicyDecision { allow: true })
    }

    async fn check_quota(&self, _auth: &AuthContext, _model: &str) -> GatewayResult<QuotaCheck> {
        Ok(QuotaCheck {
            allowed: true,
            remaining_tokens: None,
            ..QuotaCheck::default()
        })
    }

    async fn record_usage(&self, _record: UsageRecord) -> GatewayResult<()> {
        Ok(())
    }

    async fn record_request_log(&self, _record: RequestLogRecord) -> GatewayResult<()> {
        Ok(())
    }

    async fn post_trace_spans(&self, _batch: TraceSpanBatch) -> GatewayResult<()> {
        Ok(())
    }

    async fn resolve_skills(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<SkillContent>> {
        Ok(Vec::new())
    }

    async fn resolve_declarative_plugins(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<ellmgate_gateway::admin::ResolvedDeclarativeWire>> {
        Ok(Vec::new())
    }

    async fn list_declarative_plugins(
        &self,
        _authed: &AuthedUser,
    ) -> GatewayResult<ellmgate_gateway::admin::DeclarativePluginSummaries> {
        Ok(ellmgate_gateway::admin::DeclarativePluginSummaries::default())
    }

    async fn system_instructions(&self, _tenant: TenantId) -> GatewayResult<Vec<String>> {
        Ok(Vec::new())
    }

    async fn attachment_policy(&self, _tenant: TenantId) -> GatewayResult<AttachmentPolicy> {
        Ok(AttachmentPolicy {
            enabled: false,
            max_file_bytes: 0,
            max_total_bytes: 0,
            max_file_count: 0,
            allowed_mime_types: Vec::new(),
        })
    }

    async fn advisor_config(
        &self,
        _auth: &ellmgate_gateway::auth_context::AuthContext,
    ) -> GatewayResult<ellmgate_gateway::admin::AdvisorConfigManaged> {
        Ok(ellmgate_gateway::admin::AdvisorConfigManaged {
            enabled: false,
            sensitivity: "balanced".into(),
            check_categories: Vec::new(),
            safe_command_categories: Vec::new(),
            model: None,
            max_tokens: 0,
            high_risk_tools: Vec::new(),
        })
    }

    async fn dlp_config(
        &self,
        _tenant: TenantId,
    ) -> GatewayResult<ellmgate_gateway::admin::DlpConfigManaged> {
        Ok(ellmgate_gateway::admin::DlpConfigManaged::default())
    }

    async fn chat_providers(
        &self,
        _authed: &AuthedUser,
    ) -> GatewayResult<Vec<ellmgate_gateway::admin::ConsoleChatProvider>> {
        Ok(Vec::new())
    }

    async fn selectable_personas(
        &self,
        _authed: &AuthedUser,
    ) -> GatewayResult<Vec<ellmgate_gateway::admin::SelectablePersona>> {
        Ok(Vec::new())
    }

    async fn list_skills(
        &self,
        _authed: &AuthedUser,
    ) -> GatewayResult<ellmgate_gateway::admin::SkillSummaries> {
        Ok(ellmgate_gateway::admin::SkillSummaries::default())
    }

    async fn list_commands(
        &self,
        _authed: &AuthedUser,
    ) -> GatewayResult<ellmgate_gateway::admin::ManagedCommands> {
        Ok(ellmgate_gateway::admin::ManagedCommands::default())
    }

    async fn fetch_agent_tools(
        &self,
        _auth: &AuthContext,
        _persona_name: &str,
    ) -> GatewayResult<Vec<ellmgate_gateway::admin::ManagedAgentTool>> {
        Ok(Vec::new())
    }

    async fn fetch_mcp_tool_allowlist(
        &self,
        _auth: &AuthContext,
        _integration_access_key_id: Uuid,
    ) -> GatewayResult<Vec<String>> {
        Ok(Vec::new())
    }

    async fn call_agent_tool(
        &self,
        _auth: &AuthContext,
        _tool: &str,
        _arguments: &str,
        _persona_name: &str,
        _provider_id: Option<&str>,
        _model_id: Option<&str>,
    ) -> GatewayResult<String> {
        Ok(String::new())
    }

    async fn call_agent_tool_task_stream(
        &self,
        _auth: &AuthContext,
        _arguments: &str,
        _persona_name: &str,
        _provider_id: Option<&str>,
        _model_id: Option<&str>,
        _delta_tx: mpsc::UnboundedSender<String>,
    ) -> GatewayResult<String> {
        Ok(String::new())
    }
    async fn open_provisional_usage(
        &self,
        _usage: &ellmgate_gateway::provisional_usage::ProvisionalUsage,
    ) -> std::result::Result<(), ellmgate_gateway::error::GatewayError> {
        Ok(())
    }
    async fn checkpoint_provisional_usage(
        &self,
        _tenant: ellmgate_gateway::ids::TenantId,
        _user: ellmgate_gateway::ids::UserId,
        _key: &str,
        _received_completion_chars: u64,
    ) -> std::result::Result<(), ellmgate_gateway::error::GatewayError> {
        Ok(())
    }
    async fn mark_provisional_settled(
        &self,
        _tenant: ellmgate_gateway::ids::TenantId,
        _user: ellmgate_gateway::ids::UserId,
        _key: &str,
    ) -> std::result::Result<(), ellmgate_gateway::error::GatewayError> {
        Ok(())
    }
    async fn discard_provisional_usage(
        &self,
        _tenant: ellmgate_gateway::ids::TenantId,
        _user: ellmgate_gateway::ids::UserId,
        _key: &str,
    ) -> std::result::Result<(), ellmgate_gateway::error::GatewayError> {
        Ok(())
    }
    async fn finalize_provisional_settlement(
        &self,
        _tenant: ellmgate_gateway::ids::TenantId,
        _user: ellmgate_gateway::ids::UserId,
        _key: &str,
        _input_tokens: u64,
        _output_tokens: u64,
    ) -> std::result::Result<(), ellmgate_gateway::error::GatewayError> {
        Ok(())
    }
}

pub(crate) const REDIS_URL_ENV: &str = "GATEWAY_TEST_REDIS_URL";
const DEFAULT_TEST_REDIS_URL: &str = "redis://127.0.0.1:6379/15";

pub(crate) async fn rate_limiter() -> anyhow::Result<RateLimiter> {
    let url = std::env::var(REDIS_URL_ENV).unwrap_or_else(|_| DEFAULT_TEST_REDIS_URL.to_string());
    let client = redis::Client::open(url).context("redis client")?;
    let manager = redis::aio::ConnectionManager::new(client)
        .await
        .context("redis connection: these suites need a reachable test Redis")?;
    Ok(RateLimiter::new(manager, RateLimitConfig::default()))
}

pub(crate) struct Governed {
    pub(crate) admin: Arc<dyn AdminClient>,
    pub(crate) vault: Arc<dyn McpPerUserCredentials>,
    pub(crate) limiter: RateLimiter,
}

impl Governed {
    pub(crate) async fn inventory(
        &self,
        authed: &AuthContext,
        servers: Option<&str>,
    ) -> GatewayResult<Json<McpInventoryPayload>> {
        ellmgate_gateway::routes::mcp::get_inventory(
            authed.clone(),
            State(self.admin.clone()),
            State(self.vault.clone()),
            State(self.limiter.clone()),
            Query(McpInventoryQuery {
                servers: servers.map(str::to_string),
                persona: None,
            }),
        )
        .await
        .map(|Json(envelope)| Json(envelope.data))
    }

    pub(crate) async fn call(
        &self,
        authed: &AuthContext,
        server: &str,
        tool: &str,
        arguments: &str,
    ) -> GatewayResult<Json<McpCallPayload>> {
        ellmgate_gateway::routes::mcp::post_call(
            authed.clone(),
            State(self.admin.clone()),
            State(self.vault.clone()),
            State(self.limiter.clone()),
            axum::extract::Path(server.to_string()),
            Json(McpToolCallRequest {
                tool: tool.to_string(),
                arguments: arguments.to_string(),
                generation: None,
                gate: None,
                persona: None,
            }),
        )
        .await
        .map(|Json(envelope)| Json(envelope.data))
    }
}

pub(crate) struct WireResponse {
    pub(crate) status: StatusCode,
    pub(crate) error_code: Option<String>,
    pub(crate) body: Value,
}

impl WireResponse {
    #[must_use]
    pub(crate) fn body_text(&self) -> String {
        self.body.to_string()
    }
}

pub(crate) async fn wire_response<T: IntoResponse>(
    result: GatewayResult<T>,
) -> anyhow::Result<WireResponse> {
    let response: Response = match result {
        Ok(value) => value.into_response(),
        Err(error) => error.into_response(),
    };
    let status = response.status();
    let error_code = response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let bytes = axum::body::to_bytes(response.into_body(), 8 * 1024 * 1024)
        .await
        .context("read response body")?;
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Ok(WireResponse {
        status,
        error_code,
        body,
    })
}
