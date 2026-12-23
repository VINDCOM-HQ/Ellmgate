use std::sync::Arc;

use async_trait::async_trait;
use secrecy::{ExposeSecret, SecretString};
use tracing::warn;

use crate::audit_outbox::AuditRecord;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::config::Config;
use crate::crypto::RootKek;
use crate::db::Db;
use crate::error::{GatewayError, Result};
use crate::http_body_limit::read_body_capped;
use crate::ids::{TenantId, UserId};
use crate::mcp::{ResolvedMcpAccess, ResolvedMcpServer};
use crate::providers::Credential;

pub use gateway_core::admin::*;

mod session_export_http;

pub struct AdminRuntime {
    pub client: Arc<dyn AdminClient>,
    pub deployment_tenant: TenantId,
    pub usage_worker: tokio::task::JoinHandle<()>,
    pub audit_outbox: Arc<crate::audit_outbox::AuditOutbox>,
    pub audit_worker: tokio::task::JoinHandle<()>,
}

pub async fn build(
    config: &Config,
    db: Db,
    kek: Arc<RootKek>,
    shutdown: tokio_util::sync::CancellationToken,
) -> Result<AdminRuntime> {
    let mut client = HttpAdminClient::new(config).map_err(|error| {
        anyhow::Error::new(error).context("building the admin console HTTP client")
    })?;
    let tenant_id = crate::deployment_tenant::wait_for_deployment_tenant(
        &client.http,
        &client.base_url,
        &client.bearer(),
        crate::deployment_tenant::Backoff::default(),
        &shutdown,
    )
    .await
    .map_err(|error| anyhow::anyhow!(error))?;
    let deployment_tenant = TenantId::new(tenant_id);
    let outbox = Arc::new(crate::usage_outbox::UsageOutbox::new(
        db.clone(),
        kek.clone(),
        deployment_tenant,
    ));
    outbox.bind_deployment().await?;
    outbox.register_instance().await?;
    outbox.admission(deployment_tenant).await?;
    let worker = outbox.clone().spawn(
        client.http.clone(),
        client.base_url.clone(),
        SecretString::from(client.bearer()),
        shutdown.clone(),
    );
    let audit_outbox = Arc::new(crate::audit_outbox::AuditOutbox::new(
        db,
        kek,
        deployment_tenant,
    ));
    audit_outbox.refresh_backlog_metrics().await?;
    crate::session_retention::shared().attach_outbox(audit_outbox.clone());
    let audit_worker = audit_outbox.clone().spawn(
        client.http.clone(),
        client.base_url.clone(),
        SecretString::from(client.bearer()),
        shutdown,
    );
    client.outbox = Some(outbox);
    client.audit_outbox = Some(audit_outbox.clone());
    client.deployment_tenant = Some(deployment_tenant);
    Ok(AdminRuntime {
        client: Arc::new(client),
        deployment_tenant,
        usage_worker: worker,
        audit_outbox,
        audit_worker,
    })
}

const MAX_AGENT_TOOL_ERROR_BODY_BYTES: usize = 64 * 1024;
pub(crate) const MAX_POLICY_PROMPT_UTF16_UNITS: usize = 2_000_000;
const MAX_AGENT_TOOL_ARGUMENT_UTF16_UNITS: usize = 100_000;

mod http_support;
use http_support::*;

pub const CONSOLE_INTERNAL_PREFIX: &str = "/internal/v1/gateway";

#[must_use]
pub fn observed_mcp_catalogue_path(mcp_server_id: &str) -> String {
    format!("{CONSOLE_INTERNAL_PREFIX}/mcp-servers/{mcp_server_id}/observed-catalogue")
}

pub struct HttpAdminClient {
    base_url: String,
    service_token: SecretString,
    deployment_tenant: Option<TenantId>,
    http: reqwest::Client,
    outbox: Option<Arc<crate::usage_outbox::UsageOutbox>>,
    audit_outbox: Option<Arc<crate::audit_outbox::AuditOutbox>>,
}

mod admin_client_1;
mod admin_client_2;
mod admin_client_3;
mod canary_trip_http;
mod integration_observed_client_tools_http;
mod mcp_tool_call_http;
pub(crate) use admin_client_3::reply_status_and_code;

#[cfg(test)]
pub(crate) const HTTP_ADMIN_SOURCE: &str = concat!(
    include_str!("admin.rs"),
    include_str!("admin/http_support.rs"),
    include_str!("admin/admin_client_1.rs"),
    include_str!("admin/admin_client_2.rs"),
    include_str!("admin/admin_client_3.rs"),
    include_str!("admin/integration_observed_client_tools_http.rs"),
    include_str!("admin/mcp_tool_call_http.rs"),
    include_str!("admin/canary_trip_http.rs"),
);

#[async_trait]
impl AdminClient for HttpAdminClient {
    async fn allowed_models(&self, auth: &AuthContext) -> Result<Vec<ModelInfo>> {
        self.allowed_models_http(auth).await
    }

    async fn model_input_support(
        &self,
        auth: &AuthContext,
        selected: &ModelInfo,
    ) -> Result<ModelInputSupport> {
        self.model_input_support_http(auth, selected).await
    }

    async fn model_options(
        &self,
        auth: &AuthContext,
        selected: &ModelInfo,
    ) -> Result<ModelOptions> {
        self.model_options_http(auth, selected).await
    }

    async fn model_reasoning(
        &self,
        auth: &AuthContext,
        selected: &ModelInfo,
    ) -> Result<Option<bool>> {
        self.model_reasoning_http(auth, selected).await
    }

    async fn validate_integration_key(&self, token_hash: &str) -> Result<ValidatedIntegrationKey> {
        self.validate_integration_key_http(token_hash).await
    }

    async fn report_integration_client_tools(
        &self,
        auth: &AuthContext,
        key_id: uuid::Uuid,
        tool_names: &[String],
    ) -> Result<()> {
        self.report_integration_client_tools_http(auth, key_id, tool_names)
            .await
    }

    async fn integration_rotation_due(&self, token_hash: &str) -> Result<IntegrationRotationDue> {
        self.integration_rotation_due_http(token_hash).await
    }

    async fn rotate_integration_key_self(
        &self,
        token_hash: &str,
        overlap_seconds: u32,
        idempotency_key: &str,
    ) -> Result<IntegrationRotationResult> {
        self.rotate_integration_key_self_http(token_hash, overlap_seconds, idempotency_key)
            .await
    }

    async fn fetch_credential(&self, tenant: TenantId, provider_id: &str) -> Result<Credential> {
        self.fetch_credential_http(tenant, provider_id, None).await
    }

    async fn fetch_model_credential(
        &self,
        tenant: TenantId,
        provider_id: &str,
        model_id: &str,
    ) -> Result<Credential> {
        let model_id = (provider_id == "ollama").then_some(model_id);
        self.fetch_credential_http(tenant, provider_id, model_id)
            .await
    }

    async fn post_audit(&self, event: AuditEvent) -> Result<()> {
        match &self.audit_outbox {
            Some(outbox) => outbox.enqueue(AuditRecord::chat_outcome(&event)?).await,
            None => self.post_audit_http(event).await,
        }
    }

    async fn post_session_crypto_audit(&self, event: SessionCryptoAuditEvent) -> Result<()> {
        self.post_session_crypto_audit_http(event).await
    }

    async fn post_session_retention_audit(&self, event: SessionRetentionAuditEvent) -> Result<()> {
        match &self.audit_outbox {
            Some(outbox) => {
                outbox
                    .enqueue(AuditRecord::session_retention(&event)?)
                    .await
            }
            None => self.post_session_retention_audit_http(event).await,
        }
    }

    async fn post_session_delete_audit(&self, event: SessionDeleteAuditEvent) -> Result<()> {
        match &self.audit_outbox {
            Some(outbox) => outbox.enqueue(AuditRecord::session_delete(&event)?).await,
            None => self.post_session_delete_audit_http(event).await,
        }
    }

    async fn post_session_download_audit(&self, event: SessionDownloadAuditEvent) -> Result<()> {
        self.post_session_download_audit_http(event).await
    }

    async fn post_audit_dropped(&self, event: AuditDroppedEvent) -> Result<()> {
        self.post_audit_dropped_http(event).await
    }

    async fn post_tool_approval_audit(&self, event: ToolApprovalAuditEvent) -> Result<()> {
        match &self.audit_outbox {
            Some(outbox) => outbox.enqueue(AuditRecord::tool_approval(&event)?).await,
            None => self.post_tool_approval_audit_http(event).await,
        }
    }

    async fn license_status(&self, tenant: TenantId) -> Result<LicenseStatus> {
        self.license_status_http(tenant).await
    }

    async fn user_status(&self, tenant: TenantId, user: UserId) -> Result<UserStatus> {
        self.user_status_http(tenant, user).await
    }

    async fn resolve_subject_identity(
        &self,
        tenant: TenantId,
        external_subject_id: &str,
    ) -> Result<Option<uuid::Uuid>> {
        self.resolve_subject_identity_http(tenant, external_subject_id)
            .await
    }

    async fn resolve_principal(
        &self,
        request: &PrincipalResolveRequest,
    ) -> Result<ResolvedPrincipal> {
        self.resolve_principal_http(request).await
    }

    async fn persona(&self, tenant: TenantId, persona_id: uuid::Uuid) -> Result<PersonaInfo> {
        self.persona_http(tenant, persona_id).await
    }

    async fn persona_by_name(&self, tenant: TenantId, name: &str) -> Result<PersonaInfo> {
        self.persona_by_name_http(tenant, name).await
    }

    async fn default_persona(&self, tenant: TenantId, app: PersonaApp) -> Result<PersonaInfo> {
        self.default_persona_http(tenant, app).await
    }

    async fn evaluate_policy(&self, auth: &AuthContext, prompt: &str) -> Result<PolicyDecision> {
        self.evaluate_policy_http(auth, prompt).await
    }

    async fn check_quota(&self, auth: &AuthContext, model: &str) -> Result<QuotaCheck> {
        self.check_quota_http(auth, model).await
    }

    async fn record_usage(&self, record: UsageRecord) -> Result<()> {
        self.record_usage_http(record).await
    }

    async fn open_provisional_usage(
        &self,
        usage: &crate::provisional_usage::ProvisionalUsage,
    ) -> Result<()> {
        self.open_provisional_usage_http(usage).await
    }

    async fn checkpoint_provisional_usage(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
        received_completion_chars: u64,
    ) -> Result<()> {
        self.checkpoint_provisional_usage_http(tenant, user, key, received_completion_chars)
            .await
    }

    async fn mark_provisional_settled(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
    ) -> Result<()> {
        self.mark_provisional_settled_http(tenant, user, key).await
    }

    async fn discard_provisional_usage(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
    ) -> Result<()> {
        self.discard_provisional_usage_http(tenant, user, key).await
    }

    async fn finalize_provisional_settlement(
        &self,
        tenant: TenantId,
        user: UserId,
        key: &str,
        input_tokens: u64,
        output_tokens: u64,
    ) -> Result<()> {
        self.finalize_provisional_settlement_http(tenant, user, key, input_tokens, output_tokens)
            .await
    }

    async fn finalize_usage(&self, record: UsageRecord) -> Result<()> {
        self.finalize_usage_http(record).await
    }

    async fn record_dlp_event(&self, record: crate::admin::DlpEventRecord) -> Result<()> {
        self.record_dlp_event_http(record).await
    }

    async fn record_request_log(&self, record: RequestLogRecord) -> Result<()> {
        self.record_request_log_http(record).await
    }

    async fn post_trace_spans(&self, batch: TraceSpanBatch) -> Result<()> {
        self.post_trace_spans_http(batch).await
    }

    async fn attachment_policy(&self, tenant: TenantId) -> Result<AttachmentPolicy> {
        self.attachment_policy_http(tenant).await
    }

    async fn web_access_policy(&self, tenant: TenantId) -> Result<WebAccessPolicy> {
        self.web_access_policy_http(tenant).await
    }

    async fn language_policy(&self, tenant: TenantId) -> Result<LanguagePolicyManaged> {
        self.language_policy_http(tenant).await
    }

    async fn context_policy(&self, tenant: TenantId) -> Result<ContextPolicyManaged> {
        self.context_policy_http(tenant).await
    }

    async fn web_category_pack(&self, sha256: &str) -> Result<Vec<u8>> {
        self.web_category_pack_http(sha256).await
    }

    async fn post_web_access_events(
        &self,
        tenant: TenantId,
        events: &[WebAccessEvent],
    ) -> Result<()> {
        self.post_web_access_events_http(tenant, events).await
    }

    async fn record_canary_trip(&self, record: crate::admin::CanaryTripRecord) -> Result<()> {
        self.record_canary_trip_http(record).await
    }

    async fn post_mcp_tool_calls(
        &self,
        tenant: TenantId,
        calls: &[gateway_core::mcp_tool_call_capture::McpToolCallCapture],
    ) -> Result<()> {
        self.post_mcp_tool_calls_http(tenant, calls).await
    }

    async fn post_device_refusals(
        &self,
        events: &[gateway_core::device_refusal::DeviceRefusalEvent],
    ) -> Result<()> {
        self.post_device_refusals_http(events).await
    }

    async fn post_device_heartbeat(
        &self,
        heartbeat: &gateway_core::device_heartbeat::DeviceAuditHeartbeat,
    ) -> Result<()> {
        self.post_device_heartbeat_http(heartbeat).await
    }

    async fn resolve_skills(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<SkillContent>> {
        self.resolve_skills_http(tenant, names).await
    }

    async fn resolve_mcp_servers(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<ResolvedMcpServer>> {
        self.resolve_mcp_servers_http(tenant, names).await
    }

    async fn fetch_mcp_access(
        &self,
        auth: &AuthContext,
        persona_name: &str,
    ) -> Result<ResolvedMcpAccess> {
        self.fetch_mcp_access_http(auth, persona_name).await
    }

    async fn submit_observed_mcp_catalogue(
        &self,
        tenant: TenantId,
        mcp_server_id: &str,
        submission: &ObservedMcpCatalogueSubmission,
    ) -> Result<()> {
        self.submit_observed_mcp_catalogue_http(tenant, mcp_server_id, submission)
            .await
    }

    async fn resolve_declarative_plugins(
        &self,
        tenant: TenantId,
        names: &[String],
    ) -> Result<Vec<ResolvedDeclarativeWire>> {
        self.resolve_declarative_plugins_http(tenant, names).await
    }

    async fn system_instructions(&self, tenant: TenantId) -> Result<Vec<String>> {
        self.system_instructions_http(tenant).await
    }

    async fn advisor_config(&self, auth: &AuthContext) -> Result<AdvisorConfigManaged> {
        self.advisor_config_http(auth).await
    }

    async fn dlp_config(&self, tenant: TenantId) -> Result<DlpConfigManaged> {
        self.dlp_config_http(tenant).await
    }

    async fn chat_providers(&self, authed: &AuthedUser) -> Result<Vec<ConsoleChatProvider>> {
        self.chat_providers_http(authed).await
    }

    async fn selectable_personas(&self, authed: &AuthedUser) -> Result<Vec<SelectablePersona>> {
        self.selectable_personas_http(authed).await
    }

    async fn list_skills(&self, authed: &AuthedUser) -> Result<SkillSummaries> {
        self.list_skills_http(authed).await
    }

    async fn list_commands(&self, authed: &AuthedUser) -> Result<ManagedCommands> {
        self.list_commands_http(authed).await
    }

    async fn list_declarative_plugins(
        &self,
        authed: &AuthedUser,
    ) -> Result<DeclarativePluginSummaries> {
        self.list_declarative_plugins_http(authed).await
    }

    async fn fetch_agent_tools(
        &self,
        auth: &AuthContext,
        persona_name: &str,
    ) -> Result<Vec<ManagedAgentTool>> {
        self.fetch_agent_tools_http(auth, persona_name).await
    }

    async fn fetch_mcp_tool_allowlist(
        &self,
        auth: &AuthContext,
        integration_access_key_id: uuid::Uuid,
    ) -> Result<Vec<String>> {
        self.fetch_mcp_tool_allowlist_http(auth, integration_access_key_id, false)
            .await
            .map(Option::unwrap_or_default)
    }

    async fn fetch_client_tool_blocklist(
        &self,
        auth: &AuthContext,
        integration_access_key_id: uuid::Uuid,
    ) -> Result<Vec<String>> {
        self.fetch_mcp_tool_allowlist_http(auth, integration_access_key_id, true)
            .await?
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }

    async fn reserve_integration_budget(
        &self,
        auth: &AuthContext,
        request: &IntegrationBudgetReserve,
    ) -> Result<BudgetDecision> {
        self.reserve_integration_budget_http(auth, request).await
    }

    async fn settle_integration_budget(
        &self,
        auth: &AuthContext,
        request: &IntegrationBudgetSettle,
    ) -> Result<BudgetSettlement> {
        self.settle_integration_budget_http(auth, request).await
    }

    async fn call_agent_tool(
        &self,
        auth: &AuthContext,
        tool: &str,
        arguments: &str,
        persona_name: &str,
        provider_id: Option<&str>,
        model_id: Option<&str>,
    ) -> Result<String> {
        self.call_agent_tool_http(auth, tool, arguments, persona_name, provider_id, model_id)
            .await
    }

    async fn resolve_agent_task_plan(
        &self,
        auth: &AuthContext,
        request: &AgentTaskResolutionRequest<'_>,
    ) -> Result<AgentTaskPlan> {
        self.resolve_agent_task_plan_http(auth, request).await
    }

    async fn fetch_tool_policy(&self, auth: &AuthContext) -> Result<ToolPolicy> {
        self.fetch_tool_policy_http(auth).await
    }

    async fn register_session_export(
        &self,
        request: &gateway_core::session_export::SessionExportRegisterRequest,
    ) -> Result<gateway_core::session_export::SessionExportRegistration> {
        self.register_session_export_http(request).await
    }

    async fn authorize_session_export(
        &self,
        export_id: uuid::Uuid,
        viewer: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAuthorization>> {
        self.authorize_session_export_http(export_id, viewer).await
    }

    async fn delete_session_export(
        &self,
        export_id: uuid::Uuid,
        actor: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<gateway_core::session_export::SessionExportDeletion> {
        self.delete_session_export_http(export_id, actor).await
    }

    async fn session_export_audience(
        &self,
        caller_authorization: &str,
        query: &str,
    ) -> Result<gateway_core::session_export::ShareAudienceResponse> {
        self.session_export_audience_http(caller_authorization, query)
            .await
    }

    async fn session_export_access(
        &self,
        export_id: uuid::Uuid,
        owner: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAudienceView>> {
        self.session_export_access_http(export_id, owner).await
    }

    async fn update_session_export_access(
        &self,
        export_id: uuid::Uuid,
        owner: &gateway_core::session_export::SessionExportPrincipal,
        audience: &gateway_core::session_export::ShareGrants,
    ) -> Result<gateway_core::session_export::SessionExportAudienceChange> {
        self.update_session_export_access_http(export_id, owner, audience)
            .await
    }

    async fn session_export_policy(
        &self,
        caller_authorization: &str,
    ) -> Result<gateway_core::session_export::SharePolicySummary> {
        self.session_export_policy_http(caller_authorization).await
    }
}

impl HttpAdminClient {
    fn console_endpoint(&self, bearer: String) -> session_export_http::ConsoleEndpoint<'_> {
        session_export_http::ConsoleEndpoint {
            http: &self.http,
            base_url: &self.base_url,
            bearer,
        }
    }
}

#[cfg(test)]
mod scope_header_tests {
    use super::{apply_scope_headers_with_bearer, integration_model_refs_are_header_safe};
    use crate::admin::ValidatedIntegrationKey;
    use crate::auth::AuthedUser;
    use crate::auth_context::AuthContext;
    use crate::ids::{TenantId, UserId};
    use gateway_core::auth::EllmgateClaims;
    use std::sync::Arc;

    const OKTA_ISSUER: &str = "https://example.okta.com/oauth2/default";
    const OKTA_SUB: &str = "00u1a2b3c4d5e6f7g8h9";
    const AUTH0_SUB: &str = "auth0|65f1a2b3c4d5e6f7a8b9c0d1";

    const TENANT: &str = "5c7a1e90-3b42-4d16-8f95-7ae0c2d41b68";
    const PRINCIPAL: &str = "0f7c2b18-6a5d-4e39-9c81-4d3b5a6e7f20";
    const COLLEAGUE_PRINCIPAL: &str = "c4a6e2f1-8b3d-4a57-9e60-1f2d3c4b5a69";
    const ROLE_ID: &str = "a1111111-1111-4111-8111-111111111111";
    const BEARER: &str = "Bearer service-token";

    fn claims(subject: &str) -> EllmgateClaims {
        serde_json::from_value(serde_json::json!({
            "sub": subject,
            "iss": OKTA_ISSUER,
            "email": "person@example.com",
            "groups": ["ops-oncall", "engineering"],
            "exp": 4_102_444_800_i64,
        }))
        .expect("claims fixture must deserialise")
    }

    fn oidc_context(subject: &str, principal: &str) -> AuthContext {
        let parsed = claims(subject);
        AuthContext::oidc(AuthedUser::from_resolved(
            &parsed,
            TenantId::new(uuid::Uuid::parse_str(TENANT).unwrap()),
            UserId::new(uuid::Uuid::parse_str(principal).unwrap()),
            None,
        ))
    }

    fn integration_context(principal: &str) -> AuthContext {
        AuthContext::integration(
            AuthedUser::from_integration(
                TenantId::new(uuid::Uuid::parse_str(TENANT).unwrap()),
                UserId::new(uuid::Uuid::parse_str(principal).unwrap()),
                "ci-runner".to_string(),
            ),
            ValidatedIntegrationKey {
                key_id: uuid::Uuid::nil(),
                tenant_id: TENANT.to_string(),
                acting_user_id: principal.to_string(),
                agent_registration_id: None,
                role_ids: Arc::from([uuid::Uuid::parse_str(ROLE_ID).unwrap()]),
                label: "ci-runner".to_string(),
                allowed_model_ids: Arc::from([]),
                rate_limit_rpm: None,
                ip_allowlist: Arc::from([]),
                mcp_server_names: Arc::from([]),
                allow_client_declared_tools: false,
                client_execution_rules: Default::default(),
                plant_canary_tokens: true,
            },
        )
    }

    fn header_of(auth: &AuthContext, name: &str) -> Option<String> {
        let request = apply_scope_headers_with_bearer(
            reqwest::Client::new().get("https://console.example.internal/probe"),
            auth,
            BEARER,
        )
        .build()
        .expect("request must build");
        request
            .headers()
            .get(name)
            .map(|value| value.to_str().expect("header is ascii").to_string())
    }

    #[test]
    fn the_user_subject_header_carries_the_resolved_principal_not_the_token_subject() {
        let auth = oidc_context(OKTA_SUB, PRINCIPAL);

        let sent = header_of(&auth, "x-user-subject").expect("header must be present");

        assert_eq!(sent, PRINCIPAL);
        assert_ne!(
            sent, OKTA_SUB,
            "the console resolves this value as a primary key; sending the raw IdP subject silently drops every explicit-subject role grant"
        );
    }

    #[test]
    fn a_uuid_shaped_token_subject_never_reaches_the_console_as_the_principal() {
        let auth = oidc_context(COLLEAGUE_PRINCIPAL, PRINCIPAL);

        let sent = header_of(&auth, "x-user-subject").expect("header must be present");

        assert_eq!(sent, PRINCIPAL);
        assert_ne!(sent, COLLEAGUE_PRINCIPAL);
    }

    #[test]
    fn every_shipped_idp_subject_shape_still_yields_a_uuid_principal_on_the_wire() {
        for subject in [OKTA_SUB, AUTH0_SUB, "104857362910485736291", PRINCIPAL] {
            let auth = oidc_context(subject, PRINCIPAL);
            let sent = header_of(&auth, "x-user-subject").expect("header must be present");
            assert!(
                uuid::Uuid::parse_str(&sent).is_ok(),
                "the console rejects a non-UUID principal and grants nothing"
            );
        }
    }

    #[test]
    fn the_groups_header_travels_beside_the_principal() {
        let auth = oidc_context(OKTA_SUB, PRINCIPAL);

        assert_eq!(
            header_of(&auth, "x-user-groups").as_deref(),
            Some("ops-oncall,engineering")
        );
        assert_eq!(header_of(&auth, "x-ellmgate-acting-role-ids"), None);
    }

    #[test]
    fn an_integration_key_still_sends_the_principal_alongside_its_acting_roles() {
        let auth = integration_context(PRINCIPAL);

        assert_eq!(
            header_of(&auth, "x-user-subject").as_deref(),
            Some(PRINCIPAL)
        );
        assert_eq!(
            header_of(&auth, "x-ellmgate-acting-role-ids").as_deref(),
            Some(ROLE_ID)
        );
        assert_eq!(header_of(&auth, "x-user-groups"), None);
    }

    #[test]
    fn integration_model_refs_reject_header_delimiters_and_controls() {
        for invalid in [
            "model-a,model-b",
            "model-a\rmodel-b",
            "model-a\nmodel-b",
            "",
        ] {
            assert!(!integration_model_refs_are_header_safe(&[
                invalid.to_string()
            ]));
        }
        assert!(integration_model_refs_are_header_safe(&[
            "openai/gpt-5".to_string(),
            "anthropic:claude-sonnet-4.5".to_string(),
        ]));
    }
}

#[cfg(test)]
mod agent_tool_payload_tests {
    use super::AgentToolCallRequest;

    fn payload(
        persona: &str,
        provider: Option<&str>,
        model: Option<&str>,
    ) -> serde_json::Map<String, serde_json::Value> {
        match serde_json::to_value(AgentToolCallRequest::new(
            "websearch",
            "{}",
            persona,
            provider,
            model,
        )) {
            Ok(serde_json::Value::Object(map)) => map,
            other => panic!("not an object: {other:?}"),
        }
    }

    #[test]
    fn always_names_the_persona_and_omits_absent_provider_model() {
        let obj = payload("build", None, None);
        assert_eq!(obj["tool"], "websearch");
        assert_eq!(obj["arguments"], "{}");
        assert_eq!(obj["personaName"], "build");
        assert!(!obj.contains_key("providerId"));
        assert!(!obj.contains_key("modelId"));
        assert!(!obj.contains_key("stream"));
    }

    #[test]
    fn trims_the_persona_and_treats_empty_provider_model_as_absent() {
        let obj = payload("  build  ", Some(""), Some(""));
        assert_eq!(obj["personaName"], "build");
        assert!(!obj.contains_key("providerId"));
        assert!(!obj.contains_key("modelId"));
    }

    #[test]
    fn includes_selected_persona_and_model() {
        let obj = payload("security-review", Some("azure"), Some("gpt-5.3-codex"));
        assert_eq!(obj["personaName"], "security-review");
        assert_eq!(obj["providerId"], "azure");
        assert_eq!(obj["modelId"], "gpt-5.3-codex");
    }
}

#[cfg(test)]
#[path = "admin_gate_tests.rs"]
mod enforce_gate_tests;

#[cfg(test)]
#[path = "admin/console_route_catalogue_tests.rs"]
mod console_route_catalogue_tests;

#[cfg(test)]
#[path = "admin/contract_fixture_tests.rs"]
mod contract_fixture_tests;

#[cfg(test)]
#[path = "admin/contract_fixture_checks_tests.rs"]
mod contract_fixture_checks;

#[cfg(test)]
#[path = "admin/contract_fixture_samples_tests.rs"]
mod contract_fixture_samples;

#[cfg(test)]
#[path = "admin_agent_tool_rejection_tests.rs"]
mod agent_tool_rejection_tests;

#[cfg(test)]
#[path = "admin_quota_client_tests.rs"]
mod quota_client_tests;

#[cfg(test)]
#[path = "admin_agent_tools_rule_id_tests.rs"]
mod agent_tools_rule_id_tests;

#[cfg(test)]
#[path = "admin_integration_key_client_tests.rs"]
mod admin_integration_key_client_tests;

#[cfg(test)]
#[path = "admin_device_refusal_client_tests.rs"]
mod device_refusal_client_tests;

#[cfg(test)]
#[path = "admin_request_log_client_tests.rs"]
mod request_log_client_tests;

#[cfg(test)]
#[path = "admin_console_contract_tests.rs"]
mod console_contract_tests;

#[cfg(test)]
#[path = "admin_internal_naming_client_tests.rs"]
mod internal_naming_client_tests;
