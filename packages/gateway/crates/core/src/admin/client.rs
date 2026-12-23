use async_trait::async_trait;

use super::*;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::mcp::{ResolvedMcpAccess, ResolvedMcpServer};
use crate::providers::Credential;

#[async_trait]
pub trait AdminClient: Send + Sync + 'static {
    async fn allowed_models(&self, auth: &AuthContext) -> Result<Vec<ModelInfo>>;

    async fn model_input_support(
        &self,
        _auth: &AuthContext,
        _selected: &ModelInfo,
    ) -> Result<ModelInputSupport> {
        Ok(ModelInputSupport::Unknown)
    }

    async fn model_options(
        &self,
        _auth: &AuthContext,
        _selected: &ModelInfo,
    ) -> Result<ModelOptions> {
        Ok(ModelOptions::default())
    }

    async fn model_reasoning(
        &self,
        _auth: &AuthContext,
        _selected: &ModelInfo,
    ) -> Result<Option<bool>> {
        Ok(None)
    }

    async fn validate_integration_key(&self, token_hash: &str) -> Result<ValidatedIntegrationKey>;

    async fn report_integration_client_tools(
        &self,
        _auth: &AuthContext,
        _key_id: uuid::Uuid,
        _tool_names: &[String],
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn integration_rotation_due(&self, _token_hash: &str) -> Result<IntegrationRotationDue> {
        Err(GatewayError::Unauthenticated)
    }

    async fn rotate_integration_key_self(
        &self,
        _token_hash: &str,
        _overlap_seconds: u32,
        _idempotency_key: &str,
    ) -> Result<IntegrationRotationResult> {
        Err(GatewayError::Unauthenticated)
    }

    async fn fetch_credential(&self, tenant: TenantId, provider_id: &str) -> Result<Credential>;

    async fn fetch_model_credential(
        &self,
        tenant: TenantId,
        provider_id: &str,
        _model_id: &str,
    ) -> Result<Credential> {
        self.fetch_credential(tenant, provider_id).await
    }

    async fn post_audit(&self, event: AuditEvent) -> Result<()>;

    async fn post_session_crypto_audit(&self, event: SessionCryptoAuditEvent) -> Result<()>;

    async fn post_session_retention_audit(&self, _event: SessionRetentionAuditEvent) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_audit_dropped(&self, _event: AuditDroppedEvent) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_session_delete_audit(&self, _event: SessionDeleteAuditEvent) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_session_download_audit(&self, _event: SessionDownloadAuditEvent) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_tool_approval_audit(&self, _event: ToolApprovalAuditEvent) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn license_status(&self, tenant: TenantId) -> Result<LicenseStatus>;

    async fn user_status(&self, tenant: TenantId, user: UserId) -> Result<UserStatus>;

    async fn resolve_principal(
        &self,
        request: &PrincipalResolveRequest,
    ) -> Result<ResolvedPrincipal> {
        let _ = request;
        Err(GatewayError::IdentityResolutionUnavailable)
    }

    async fn resolve_subject_identity(
        &self,
        _tenant: TenantId,
        _external_subject_id: &str,
    ) -> Result<Option<uuid::Uuid>> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn persona(&self, tenant: TenantId, persona_id: uuid::Uuid) -> Result<PersonaInfo>;

    async fn persona_by_name(&self, tenant: TenantId, name: &str) -> Result<PersonaInfo>;

    async fn default_persona(&self, _tenant: TenantId, _app: PersonaApp) -> Result<PersonaInfo> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn evaluate_policy(&self, auth: &AuthContext, prompt: &str) -> Result<PolicyDecision>;

    async fn check_quota(&self, auth: &AuthContext, model: &str) -> Result<QuotaCheck>;

    async fn record_usage(&self, record: UsageRecord) -> Result<()>;

    async fn record_request_log(&self, record: RequestLogRecord) -> Result<()>;

    async fn record_dlp_event(&self, record: DlpEventRecord) -> Result<()>;

    async fn post_trace_spans(&self, batch: TraceSpanBatch) -> Result<()>;

    async fn resolve_skills(&self, tenant: TenantId, names: &[String])
    -> Result<Vec<SkillContent>>;

    async fn resolve_mcp_servers(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<ResolvedMcpServer>>;

    async fn fetch_mcp_access(
        &self,
        auth: &AuthContext,
        persona_name: &str,
    ) -> Result<ResolvedMcpAccess>;

    async fn submit_observed_mcp_catalogue(
        &self,
        _tenant: TenantId,
        _mcp_server_id: &str,
        _submission: &ObservedMcpCatalogueSubmission,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn resolve_declarative_plugins(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<ResolvedDeclarativeWire>>;

    async fn list_declarative_plugins(
        &self,
        authed: &AuthedUser,
    ) -> Result<DeclarativePluginSummaries>;

    async fn system_instructions(&self, tenant: TenantId) -> Result<Vec<String>>;

    async fn attachment_policy(&self, tenant: TenantId) -> Result<AttachmentPolicy>;

    async fn web_access_policy(&self, _tenant: TenantId) -> Result<WebAccessPolicy> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn web_category_pack(&self, _sha256: &str) -> Result<Vec<u8>> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn language_policy(&self, _tenant: TenantId) -> Result<LanguagePolicyManaged> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn context_policy(&self, _tenant: TenantId) -> Result<ContextPolicyManaged> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_web_access_events(
        &self,
        _tenant: TenantId,
        _events: &[WebAccessEvent],
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn record_canary_trip(&self, _record: CanaryTripRecord) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_mcp_tool_calls(
        &self,
        _tenant: TenantId,
        _calls: &[crate::mcp_tool_call_capture::McpToolCallCapture],
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_device_refusals(
        &self,
        _events: &[crate::device_refusal::DeviceRefusalEvent],
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_device_heartbeat(
        &self,
        _heartbeat: &crate::device_heartbeat::DeviceAuditHeartbeat,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn advisor_config(&self, _auth: &AuthContext) -> Result<AdvisorConfigManaged> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn dlp_config(&self, _tenant: TenantId) -> Result<DlpConfigManaged> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn chat_providers(&self, authed: &AuthedUser) -> Result<Vec<ConsoleChatProvider>>;

    async fn selectable_personas(&self, authed: &AuthedUser) -> Result<Vec<SelectablePersona>>;

    async fn list_skills(&self, authed: &AuthedUser) -> Result<SkillSummaries>;

    async fn list_commands(&self, authed: &AuthedUser) -> Result<ManagedCommands>;

    async fn fetch_agent_tools(
        &self,
        auth: &AuthContext,
        persona_name: &str,
    ) -> Result<Vec<ManagedAgentTool>>;

    async fn fetch_mcp_tool_allowlist(
        &self,
        auth: &AuthContext,
        integration_access_key_id: uuid::Uuid,
    ) -> Result<Vec<String>>;

    async fn fetch_client_tool_blocklist(
        &self,
        _auth: &AuthContext,
        _integration_access_key_id: uuid::Uuid,
    ) -> Result<Vec<String>> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn reserve_integration_budget(
        &self,
        _auth: &AuthContext,
        _request: &IntegrationBudgetReserve,
    ) -> Result<BudgetDecision> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn settle_integration_budget(
        &self,
        _auth: &AuthContext,
        _request: &IntegrationBudgetSettle,
    ) -> Result<BudgetSettlement> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn open_provisional_usage(
        &self,
        _usage: &crate::provisional_usage::ProvisionalUsage,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn checkpoint_provisional_usage(
        &self,
        _tenant: TenantId,
        _user: UserId,
        _key: &str,
        _received_completion_chars: u64,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn mark_provisional_settled(
        &self,
        _tenant: TenantId,
        _user: UserId,
        _key: &str,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn discard_provisional_usage(
        &self,
        _tenant: TenantId,
        _user: UserId,
        _key: &str,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn finalize_provisional_settlement(
        &self,
        _tenant: TenantId,
        _user: UserId,
        _key: &str,
        _input_tokens: u64,
        _output_tokens: u64,
    ) -> Result<()> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn finalize_usage(&self, record: UsageRecord) -> Result<()> {
        self.record_usage(record).await
    }

    async fn call_agent_tool(
        &self,
        auth: &AuthContext,
        tool: &str,
        arguments: &str,
        persona_name: &str,
        provider_id: Option<&str>,
        model_id: Option<&str>,
    ) -> Result<String>;

    async fn fetch_tool_policy(&self, _auth: &AuthContext) -> Result<ToolPolicy> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn resolve_agent_task_plan(
        &self,
        _auth: &AuthContext,
        _request: &AgentTaskResolutionRequest<'_>,
    ) -> Result<AgentTaskPlan> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn register_session_export(
        &self,
        _request: &crate::session_export::SessionExportRegisterRequest,
    ) -> Result<crate::session_export::SessionExportRegistration> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn authorize_session_export(
        &self,
        _export_id: uuid::Uuid,
        _viewer: &crate::session_export::SessionExportPrincipal,
    ) -> Result<Option<crate::session_export::SessionExportAuthorization>> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn delete_session_export(
        &self,
        _export_id: uuid::Uuid,
        _actor: &crate::session_export::SessionExportPrincipal,
    ) -> Result<crate::session_export::SessionExportDeletion> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn session_export_audience(
        &self,
        _caller_authorization: &str,
        _query: &str,
    ) -> Result<crate::session_export::ShareAudienceResponse> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn session_export_access(
        &self,
        _export_id: uuid::Uuid,
        _owner: &crate::session_export::SessionExportPrincipal,
    ) -> Result<Option<crate::session_export::SessionExportAudienceView>> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn update_session_export_access(
        &self,
        _export_id: uuid::Uuid,
        _owner: &crate::session_export::SessionExportPrincipal,
        _audience: &crate::session_export::ShareGrants,
    ) -> Result<crate::session_export::SessionExportAudienceChange> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn session_export_policy(
        &self,
        _caller_authorization: &str,
    ) -> Result<crate::session_export::SharePolicySummary> {
        Err(GatewayError::AdminConsoleUnavailable)
    }
}
