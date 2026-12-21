use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use futures::StreamExt;
use futures::stream::{self, BoxStream};
use secrecy::SecretString;

use crate::admin::*;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::mcp::ResolvedMcpServer;
use crate::providers::{ChatEvent, ChatProvider, ChatRequest, Credential, ProviderError};

pub struct FakeAdmin {
    pub usage: Mutex<Vec<UsageRecord>>,
    pub budget_denied: bool,
    pub policy_checks: Mutex<Vec<(AuthContext, String)>>,
    pub quota_checks: Mutex<Vec<(AuthContext, String)>>,
    pub quota_script: Mutex<VecDeque<QuotaCheck>>,
    pub deny_policy_containing: Option<String>,
    pub instructions: Vec<String>,
    pub persona: Option<PersonaInfo>,
    pub default_persona: Option<PersonaInfo>,
    pub default_persona_apps: Mutex<Vec<PersonaApp>>,
    pub mcp_access_personas: Mutex<Vec<String>>,
    pub mcp_access: Option<gateway_core::mcp::ResolvedMcpAccess>,
    pub no_default_persona: bool,
    pub request_log_refused: bool,
    pub request_logs: Mutex<usize>,
    pub user_status: Option<UserStatus>,
    pub model_inputs: ModelInputSupport,
    pub model_options: Option<ModelOptions>,
    pub model_reasoning: Option<bool>,
    pub mcp_tool_calls: Mutex<Vec<gateway_core::mcp_tool_call_capture::McpToolCallCapture>>,
    pub mcp_tool_calls_refused: bool,
    pub allowed_models: Option<Vec<ModelInfo>>,
    pub chat_providers: Vec<ConsoleChatProvider>,
    pub license: Option<LicenseStatus>,
    pub session_export_deletion: Option<gateway_core::session_export::SessionExportDeletion>,
    pub session_export_deletes: Mutex<Vec<uuid::Uuid>>,
    pub session_delete_audits: Mutex<Vec<SessionDeleteAuditEvent>>,
    pub session_delete_audit_refused: bool,
    pub session_export_holds: Option<Vec<uuid::Uuid>>,
    pub session_export_refusals: Mutex<usize>,
    pub session_export_reads: Mutex<Vec<uuid::Uuid>>,
    pub share_policy: Option<gateway_core::session_export::SharePolicySummary>,
    pub session_download_audits: Mutex<Vec<SessionDownloadAuditEvent>>,
    pub session_download_audit_refused: bool,
    pub task_plan: Option<AgentTaskPlan>,
    pub tool_approval_audits: Mutex<Vec<ToolApprovalAuditEvent>>,
    pub tool_approval_audit_refused: bool,
    pub current_key: Option<ValidatedIntegrationKey>,
    pub client_tool_blocklist: Option<Vec<String>>,
}

impl Default for FakeAdmin {
    fn default() -> Self {
        Self {
            usage: Mutex::new(Vec::new()),
            budget_denied: false,
            policy_checks: Mutex::new(Vec::new()),
            quota_checks: Mutex::new(Vec::new()),
            quota_script: Mutex::new(VecDeque::new()),
            deny_policy_containing: None,
            instructions: vec!["Tenant instruction.".into()],
            persona: None,
            default_persona: None,
            default_persona_apps: Mutex::new(Vec::new()),
            mcp_access_personas: Mutex::new(Vec::new()),
            mcp_access: None,
            no_default_persona: false,
            request_log_refused: false,
            request_logs: Mutex::new(0),
            user_status: None,
            model_inputs: ModelInputSupport::Unknown,
            model_options: Some(ModelOptions::default()),
            model_reasoning: None,
            mcp_tool_calls: Mutex::new(Vec::new()),
            mcp_tool_calls_refused: false,
            allowed_models: None,
            chat_providers: Vec::new(),
            license: None,
            session_export_deletion: None,
            session_export_deletes: Mutex::new(Vec::new()),
            session_delete_audits: Mutex::new(Vec::new()),
            session_delete_audit_refused: false,
            session_export_holds: None,
            session_export_refusals: Mutex::new(0),
            session_export_reads: Mutex::new(Vec::new()),
            share_policy: None,
            session_download_audits: Mutex::new(Vec::new()),
            session_download_audit_refused: false,
            task_plan: None,
            tool_approval_audits: Mutex::new(Vec::new()),
            tool_approval_audit_refused: false,
            current_key: None,
            client_tool_blocklist: None,
        }
    }
}

pub fn stock_default_persona() -> PersonaInfo {
    PersonaInfo {
        permission: Default::default(),
        description: None,
        mode: None,
        color: None,
        id: uuid::Uuid::from_u128(0xb111d),
        name: String::from("build"),
        system_prompt: String::new(),
        enabled: true,
        hidden: false,
        model: None,
        model_strategy: Default::default(),
        routing_rules: Vec::new(),
    }
}

impl FakeAdmin {
    pub fn mcp_access_personas(&self) -> Vec<String> {
        self.mcp_access_personas
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn default_persona_apps(&self) -> Vec<PersonaApp> {
        self.default_persona_apps
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn request_logs(&self) -> usize {
        *self
            .request_logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    pub fn mcp_tool_calls(&self) -> Vec<gateway_core::mcp_tool_call_capture::McpToolCallCapture> {
        self.mcp_tool_calls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn session_export_deletes(&self) -> Vec<uuid::Uuid> {
        self.session_export_deletes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn session_export_reads(&self) -> Vec<uuid::Uuid> {
        self.session_export_reads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn session_download_audits(&self) -> Vec<SessionDownloadAuditEvent> {
        self.session_download_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    fn export_held(&self, export_id: uuid::Uuid) -> bool {
        self.session_export_holds
            .as_ref()
            .is_some_and(|held| held.contains(&export_id))
    }

    pub fn tool_approval_audits(&self) -> Vec<ToolApprovalAuditEvent> {
        self.tool_approval_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn session_delete_audits(&self) -> Vec<SessionDeleteAuditEvent> {
        self.session_delete_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn usage(&self) -> Vec<UsageRecord> {
        self.usage
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

#[async_trait]
impl AdminClient for FakeAdmin {
    async fn post_mcp_tool_calls(
        &self,
        _tenant: TenantId,
        calls: &[gateway_core::mcp_tool_call_capture::McpToolCallCapture],
    ) -> Result<()> {
        if self.mcp_tool_calls_refused {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.mcp_tool_calls
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend_from_slice(calls);
        Ok(())
    }

    async fn reserve_integration_budget(
        &self,
        _auth: &AuthContext,
        _request: &IntegrationBudgetReserve,
    ) -> Result<BudgetDecision> {
        if self.budget_denied {
            return Ok(BudgetDecision::Refused(BudgetRefusal::BudgetExceeded));
        }
        Ok(BudgetDecision::NoPolicy)
    }
    async fn user_status(&self, _t: TenantId, _u: UserId) -> Result<UserStatus> {
        self.user_status
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
    async fn license_status(&self, _t: TenantId) -> Result<LicenseStatus> {
        if let Some(license) = &self.license {
            return Ok(license.clone());
        }
        Ok(LicenseStatus {
            enforced: false,
            status: crate::admin::LicenseState::Active,
            licensed: true,
            tier: crate::admin::LicenseTier::Community,
            expires_at: None,
            entitlement_token: None,
            audit_trail: None,
        })
    }
    async fn allowed_models(&self, _a: &AuthContext) -> Result<Vec<ModelInfo>> {
        self.allowed_models.clone().ok_or_else(|| {
            GatewayError::Internal(anyhow::anyhow!(
                "evaluations must not resolve models through user RBAC"
            ))
        })
    }

    async fn model_input_support(
        &self,
        _auth: &AuthContext,
        _selected: &ModelInfo,
    ) -> Result<ModelInputSupport> {
        Ok(self.model_inputs.clone())
    }

    async fn model_options(
        &self,
        _auth: &AuthContext,
        _selected: &ModelInfo,
    ) -> Result<ModelOptions> {
        self.model_options
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }

    async fn model_reasoning(
        &self,
        _auth: &AuthContext,
        _selected: &ModelInfo,
    ) -> Result<Option<bool>> {
        Ok(self.model_reasoning)
    }
    async fn validate_integration_key(&self, _h: &str) -> Result<ValidatedIntegrationKey> {
        self.current_key
            .clone()
            .ok_or(GatewayError::Unauthenticated)
    }
    async fn fetch_credential(&self, _t: TenantId, _p: &str) -> Result<Credential> {
        Ok(Credential::new(SecretString::from("tenant-key")))
    }
    async fn post_audit(&self, _e: AuditEvent) -> Result<()> {
        Ok(())
    }
    async fn post_session_crypto_audit(&self, _e: SessionCryptoAuditEvent) -> Result<()> {
        Ok(())
    }
    async fn post_tool_approval_audit(&self, event: ToolApprovalAuditEvent) -> Result<()> {
        if self.tool_approval_audit_refused {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.tool_approval_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }

    async fn fetch_client_tool_blocklist(
        &self,
        _auth: &AuthContext,
        _key: uuid::Uuid,
    ) -> Result<Vec<String>> {
        self.client_tool_blocklist
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_session_delete_audit(&self, event: SessionDeleteAuditEvent) -> Result<()> {
        if self.session_delete_audit_refused {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.session_delete_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }
    async fn post_session_download_audit(&self, event: SessionDownloadAuditEvent) -> Result<()> {
        if self.session_download_audit_refused {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.session_download_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }
    async fn delete_session_export(
        &self,
        export_id: uuid::Uuid,
        _actor: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<gateway_core::session_export::SessionExportDeletion> {
        let outcome = self
            .session_export_deletion
            .ok_or(GatewayError::AdminConsoleUnavailable)?;
        self.session_export_deletes
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(export_id);
        if self.export_held(export_id) {
            return Ok(gateway_core::session_export::SessionExportDeletion::LegalHold);
        }
        let mut refusals = self
            .session_export_refusals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if *refusals > 0 {
            *refusals -= 1;
            return Ok(
                gateway_core::session_export::SessionExportDeletion::Refused { status: 403 },
            );
        }
        Ok(outcome)
    }
    async fn session_export_access(
        &self,
        export_id: uuid::Uuid,
        _owner: &gateway_core::session_export::SessionExportPrincipal,
    ) -> Result<Option<gateway_core::session_export::SessionExportAudienceView>> {
        if self.session_export_holds.is_none() {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.session_export_reads
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(export_id);
        Ok(Some(
            gateway_core::session_export::SessionExportAudienceView {
                export_id,
                purpose: gateway_core::session_export::SharePurpose::Colleague,
                status: gateway_core::session_export::SessionExportStatus::Live,
                expires_at: chrono::Utc::now() + chrono::Duration::days(7),
                legal_hold: self.export_held(export_id),
                audience: Vec::new(),
            },
        ))
    }
    async fn session_export_policy(
        &self,
        _caller_authorization: &str,
    ) -> Result<gateway_core::session_export::SharePolicySummary> {
        self.share_policy
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
    async fn persona(&self, _t: TenantId, _p: uuid::Uuid) -> Result<PersonaInfo> {
        self.persona.clone().ok_or(GatewayError::NotFound)
    }
    async fn persona_by_name(&self, _t: TenantId, name: &str) -> Result<PersonaInfo> {
        self.persona
            .clone()
            .filter(|persona| persona.name == name)
            .ok_or(GatewayError::NotFound)
    }
    async fn default_persona(&self, _t: TenantId, app: PersonaApp) -> Result<PersonaInfo> {
        self.default_persona_apps
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(app);
        if self.no_default_persona {
            return Err(GatewayError::Forbidden(
                crate::error::ForbiddenReason::Persona,
            ));
        }
        Ok(self
            .default_persona
            .clone()
            .unwrap_or_else(stock_default_persona))
    }
    async fn evaluate_policy(&self, auth: &AuthContext, prompt: &str) -> Result<PolicyDecision> {
        self.policy_checks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push((auth.clone(), prompt.to_string()));
        let deny = self
            .deny_policy_containing
            .as_deref()
            .is_some_and(|needle| prompt.contains(needle));
        Ok(PolicyDecision { allow: !deny })
    }
    async fn check_quota(&self, auth: &AuthContext, model: &str) -> Result<QuotaCheck> {
        self.quota_checks
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push((auth.clone(), model.to_string()));
        Ok(self
            .quota_script
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .pop_front()
            .unwrap_or_else(QuotaCheck::allowing))
    }
    async fn record_usage(&self, record: UsageRecord) -> Result<()> {
        self.usage
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(record);
        Ok(())
    }
    async fn record_request_log(&self, _r: RequestLogRecord) -> Result<()> {
        *self
            .request_logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) += 1;
        if self.request_log_refused {
            return Err(GatewayError::Forbidden(
                crate::error::ForbiddenReason::License,
            ));
        }
        Ok(())
    }
    async fn record_dlp_event(&self, _r: DlpEventRecord) -> Result<()> {
        Ok(())
    }
    async fn post_trace_spans(&self, _b: TraceSpanBatch) -> Result<()> {
        Ok(())
    }
    async fn resolve_skills(&self, _t: TenantId, _n: &[String]) -> Result<Vec<SkillContent>> {
        Err(GatewayError::Internal(anyhow::anyhow!(
            "evaluations never activate skills"
        )))
    }
    async fn resolve_mcp_servers(
        &self,
        _t: TenantId,
        _n: &[String],
    ) -> Result<Vec<ResolvedMcpServer>> {
        Err(GatewayError::Internal(anyhow::anyhow!(
            "evaluations never activate MCP servers"
        )))
    }
    async fn resolve_declarative_plugins(
        &self,
        _t: TenantId,
        _n: &[String],
    ) -> Result<Vec<ResolvedDeclarativeWire>> {
        Err(GatewayError::Internal(anyhow::anyhow!(
            "evaluations never activate plugins"
        )))
    }
    async fn system_instructions(&self, _t: TenantId) -> Result<Vec<String>> {
        Ok(self.instructions.clone())
    }
    async fn attachment_policy(&self, _t: TenantId) -> Result<AttachmentPolicy> {
        Err(GatewayError::AdminConsoleUnavailable)
    }
    async fn advisor_config(&self, _auth: &AuthContext) -> Result<AdvisorConfigManaged> {
        Err(GatewayError::AdminConsoleUnavailable)
    }
    async fn dlp_config(&self, _t: TenantId) -> Result<DlpConfigManaged> {
        Ok(DlpConfigManaged::default())
    }
    async fn chat_providers(
        &self,
        _a: &AuthedUser,
    ) -> Result<Vec<crate::admin::ConsoleChatProvider>> {
        Ok(self.chat_providers.clone())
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
        Err(GatewayError::Internal(anyhow::anyhow!(
            "evaluations never load agent tools"
        )))
    }
    async fn fetch_tool_policy(&self, _a: &AuthContext) -> Result<crate::admin::ToolPolicy> {
        Ok(crate::admin::ToolPolicy::default())
    }
    async fn fetch_mcp_tool_allowlist(
        &self,
        _a: &AuthContext,
        _k: uuid::Uuid,
    ) -> Result<Vec<String>> {
        Err(GatewayError::Internal(anyhow::anyhow!(
            "evaluations never load MCP allowlists"
        )))
    }
    async fn fetch_mcp_access(
        &self,
        _a: &AuthContext,
        persona_name: &str,
    ) -> Result<gateway_core::mcp::ResolvedMcpAccess> {
        self.mcp_access_personas
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(persona_name.to_string());
        self.mcp_access.clone().ok_or_else(|| {
            GatewayError::Internal(anyhow::anyhow!("evaluations never resolve MCP access"))
        })
    }
    async fn call_agent_tool(
        &self,
        _a: &AuthContext,
        _t: &str,
        _args: &str,
        _p: &str,
        _provider: Option<&str>,
        _model: Option<&str>,
    ) -> Result<String> {
        Err(GatewayError::Internal(anyhow::anyhow!(
            "evaluations never call agent tools"
        )))
    }
    async fn resolve_agent_task_plan(
        &self,
        _auth: &AuthContext,
        _request: &AgentTaskResolutionRequest<'_>,
    ) -> Result<AgentTaskPlan> {
        self.task_plan.clone().ok_or(GatewayError::NotFound)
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

pub type Script = Vec<std::result::Result<ChatEvent, ProviderError>>;

type RouteFn = Box<dyn Fn(&ChatRequest, usize) -> Script + Send + Sync>;

pub struct RoutedProvider {
    route: RouteFn,
    pub requests: Mutex<Vec<ChatRequest>>,
    pub stall: Option<std::time::Duration>,
}

impl RoutedProvider {
    pub fn new(route: impl Fn(&ChatRequest, usize) -> Script + Send + Sync + 'static) -> Self {
        Self {
            route: Box::new(route),
            requests: Mutex::new(Vec::new()),
            stall: None,
        }
    }

    pub fn stalling(duration: std::time::Duration) -> Self {
        Self {
            stall: Some(duration),
            ..Self::new(|_, _| reply("never", 1, 1))
        }
    }

    pub fn requests(&self) -> Vec<ChatRequest> {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }
}

#[async_trait]
impl ChatProvider for RoutedProvider {
    async fn chat_stream(
        &self,
        _creds: &Credential,
        req: ChatRequest,
    ) -> std::result::Result<
        BoxStream<'static, std::result::Result<ChatEvent, ProviderError>>,
        ProviderError,
    > {
        let index = {
            let mut requests = self
                .requests
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            requests.push(req.clone());
            requests.len() - 1
        };
        if let Some(stall) = self.stall {
            tokio::time::sleep(stall).await;
        }
        let script = (self.route)(&req, index);
        Ok(stream::iter(script).boxed())
    }
}

pub fn reply(text: &str, prompt_tokens: u32, completion_tokens: u32) -> Script {
    vec![
        Ok(ChatEvent::Delta(text.to_string())),
        Ok(ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens: None,
            cache_read_tokens: None,
            cache_write_tokens: None,
        }),
        Ok(ChatEvent::Done {
            finish_reason: "stop".into(),
        }),
    ]
}

pub fn last_user(req: &ChatRequest) -> String {
    req.messages
        .iter()
        .rev()
        .find(|message| message.role == crate::providers::MessageRole::User)
        .map(|message| message.content.clone())
        .unwrap_or_default()
}

pub fn admin_arc(admin: &Arc<FakeAdmin>) -> Arc<dyn AdminClient> {
    admin.clone()
}
