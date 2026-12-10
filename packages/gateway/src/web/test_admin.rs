use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use async_trait::async_trait;

use crate::admin::{ContextPolicyManaged, LanguagePolicyManaged, WebAccessPolicy};
use crate::error::{GatewayError, Result as GatewayResult};
use crate::ids::TenantId;

pub struct CountingAdmin {
    pub calls: AtomicUsize,
    pub policy: Option<WebAccessPolicy>,
    pub packs: HashMap<String, Vec<u8>>,
    pub pack_calls: AtomicUsize,
    pub language: Mutex<Option<LanguagePolicyManaged>>,
    pub language_calls: AtomicUsize,
    pub context: Mutex<Option<ContextPolicyManaged>>,
    pub context_calls: AtomicUsize,
    pub allowed: Mutex<Option<Vec<crate::admin::ModelInfo>>>,
    pub allowed_calls: AtomicUsize,
    pub credential: Mutex<Option<String>>,
    pub catalogue: Mutex<Option<Vec<crate::admin::ConsoleChatProvider>>>,
    pub usage: Mutex<Vec<crate::admin::UsageRecord>>,
    pub usage_unavailable: std::sync::atomic::AtomicBool,
    pub budget_active: std::sync::atomic::AtomicBool,
    pub budget_settlements: Mutex<Vec<crate::admin::IntegrationBudgetSettle>>,
    pub provisional: Mutex<Vec<(&'static str, String)>>,
    pub provisional_unavailable: std::sync::atomic::AtomicBool,
    pub settlement_unavailable: std::sync::atomic::AtomicBool,
    pub provisional_outbox: Mutex<Option<std::sync::Arc<crate::usage_outbox::UsageOutbox>>>,
    pub request_logs: Mutex<Vec<crate::admin::RequestLogRecord>>,
    pub crypto_audits: Mutex<Vec<crate::admin::SessionCryptoAuditEvent>>,
    pub retention_audits: Mutex<Vec<crate::admin::SessionRetentionAuditEvent>>,
    pub retention_audit_attempts: AtomicUsize,
    pub retention_audit_failures: AtomicUsize,
    pub retention_audit_missing: std::sync::atomic::AtomicBool,
    pub quota: Mutex<Option<crate::admin::QuotaCheck>>,
    pub quota_calls: AtomicUsize,
    pub audits: Mutex<Vec<crate::admin::AuditEvent>>,
    pub policy_evaluations: AtomicUsize,
    pub policy_decision: Mutex<Option<crate::admin::PolicyDecision>>,
    pub advisor: Mutex<Option<crate::admin::AdvisorConfigManaged>>,
    pub advisor_by_user: Mutex<HashMap<crate::ids::UserId, crate::admin::AdvisorConfigManaged>>,
    pub dlp: Mutex<Option<crate::admin::DlpConfigManaged>>,
    pub dlp_events: Mutex<Vec<crate::admin::DlpEventRecord>>,
    pub canary_trips: Mutex<Vec<crate::admin::CanaryTripRecord>>,
    pub tool_policy: Mutex<Option<crate::admin::ToolPolicy>>,
    pub tool_approval_audits: Mutex<Vec<crate::admin::ToolApprovalAuditEvent>>,
}

impl CountingAdmin {
    fn outbox(&self) -> Option<std::sync::Arc<crate::usage_outbox::UsageOutbox>> {
        self.provisional_outbox
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn serving(policy: Option<WebAccessPolicy>) -> Self {
        Self {
            calls: AtomicUsize::new(0),
            policy,
            packs: HashMap::new(),
            pack_calls: AtomicUsize::new(0),
            language: Mutex::new(None),
            language_calls: AtomicUsize::new(0),
            context: Mutex::new(None),
            context_calls: AtomicUsize::new(0),
            allowed: Mutex::new(None),
            allowed_calls: AtomicUsize::new(0),
            credential: Mutex::new(None),
            catalogue: Mutex::new(None),
            usage: Mutex::new(Vec::new()),
            usage_unavailable: std::sync::atomic::AtomicBool::new(false),
            budget_active: std::sync::atomic::AtomicBool::new(false),
            budget_settlements: Mutex::new(Vec::new()),
            provisional: Mutex::new(Vec::new()),
            provisional_unavailable: std::sync::atomic::AtomicBool::new(false),
            settlement_unavailable: std::sync::atomic::AtomicBool::new(false),
            provisional_outbox: Mutex::new(None),
            request_logs: Mutex::new(Vec::new()),
            crypto_audits: Mutex::new(Vec::new()),
            retention_audits: Mutex::new(Vec::new()),
            retention_audit_attempts: AtomicUsize::new(0),
            retention_audit_failures: AtomicUsize::new(0),
            retention_audit_missing: std::sync::atomic::AtomicBool::new(false),
            quota: Mutex::new(None),
            quota_calls: AtomicUsize::new(0),
            audits: Mutex::new(Vec::new()),
            policy_evaluations: AtomicUsize::new(0),
            policy_decision: Mutex::new(None),
            advisor: Mutex::new(None),
            advisor_by_user: Mutex::new(HashMap::new()),
            dlp: Mutex::new(None),
            dlp_events: Mutex::new(Vec::new()),
            canary_trips: Mutex::new(Vec::new()),
            tool_policy: Mutex::new(Some(crate::admin::ToolPolicy::default())),
            tool_approval_audits: Mutex::new(Vec::new()),
        }
    }

    pub fn recorded_canary_trips(&self) -> Vec<crate::admin::CanaryTripRecord> {
        self.canary_trips
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn serve_dlp_config(&self, config: Option<crate::admin::DlpConfigManaged>) {
        *self
            .dlp
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = config;
    }

    pub fn recorded_dlp_events(&self) -> Vec<crate::admin::DlpEventRecord> {
        self.dlp_events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn with_policy(self, policy: WebAccessPolicy) -> Self {
        Self {
            policy: Some(policy),
            ..self
        }
    }

    pub fn serve_language_policy(&self, policy: Option<LanguagePolicyManaged>) {
        *self
            .language
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = policy;
    }

    pub fn serve_context_policy(&self, policy: Option<ContextPolicyManaged>) {
        *self
            .context
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = policy;
    }

    pub fn serve_allowed_models(&self, models: Option<Vec<crate::admin::ModelInfo>>) {
        *self
            .allowed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = models;
    }

    pub fn serve_credential(&self, key: Option<&str>) {
        *self
            .credential
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = key.map(str::to_string);
    }

    pub fn serve_catalogue(&self, catalogue: Vec<crate::admin::ConsoleChatProvider>) {
        *self
            .catalogue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(catalogue);
    }

    pub fn serve_advisor_config(&self, config: Option<crate::admin::AdvisorConfigManaged>) {
        *self
            .advisor
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = config;
    }

    pub fn serve_advisor_config_for(
        &self,
        user: crate::ids::UserId,
        config: crate::admin::AdvisorConfigManaged,
    ) {
        self.advisor_by_user
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(user, config);
    }

    pub fn serve_policy_decision(&self, decision: Option<crate::admin::PolicyDecision>) {
        *self
            .policy_decision
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = decision;
    }

    pub fn serve_quota(&self, quota: Option<crate::admin::QuotaCheck>) {
        *self
            .quota
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = quota;
    }

    pub fn fail_retention_audits(&self, failures: usize) {
        self.retention_audit_failures
            .store(failures, Ordering::SeqCst);
    }

    pub fn without_retention_audit_endpoint(&self) {
        self.retention_audit_missing.store(true, Ordering::SeqCst);
    }

    pub fn with_pack(self, sha256: &str, bytes: &[u8]) -> Self {
        let mut packs = self.packs;
        packs.insert(sha256.to_string(), bytes.to_vec());
        Self { packs, ..self }
    }
}

#[async_trait]
impl crate::admin::AdminClient for CountingAdmin {
    async fn allowed_models(
        &self,
        _auth: &crate::auth_context::AuthContext,
    ) -> GatewayResult<Vec<crate::admin::ModelInfo>> {
        self.allowed_calls.fetch_add(1, Ordering::SeqCst);
        self.allowed
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::NotFound)
    }
    async fn validate_integration_key(
        &self,
        _token_hash: &str,
    ) -> GatewayResult<crate::admin::ValidatedIntegrationKey> {
        Err(GatewayError::NotFound)
    }
    async fn fetch_credential(
        &self,
        _tenant: TenantId,
        _provider_id: &str,
    ) -> GatewayResult<crate::providers::Credential> {
        self.credential
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .map(|key| crate::providers::Credential::new(secrecy::SecretString::from(key)))
            .ok_or(GatewayError::NotFound)
    }
    async fn post_audit(&self, event: crate::admin::AuditEvent) -> GatewayResult<()> {
        self.audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }
    async fn post_session_crypto_audit(
        &self,
        event: crate::admin::SessionCryptoAuditEvent,
    ) -> GatewayResult<()> {
        self.crypto_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }
    async fn post_session_retention_audit(
        &self,
        event: crate::admin::SessionRetentionAuditEvent,
    ) -> GatewayResult<()> {
        self.retention_audit_attempts.fetch_add(1, Ordering::SeqCst);
        if self.retention_audit_missing.load(Ordering::SeqCst) {
            return Err(GatewayError::NotFound);
        }
        let remaining = self.retention_audit_failures.load(Ordering::SeqCst);
        if remaining > 0 {
            self.retention_audit_failures
                .store(remaining - 1, Ordering::SeqCst);
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.retention_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }
    async fn license_status(
        &self,
        _tenant: TenantId,
    ) -> GatewayResult<crate::admin::LicenseStatus> {
        Err(GatewayError::NotFound)
    }
    async fn user_status(
        &self,
        _tenant: TenantId,
        _user: crate::ids::UserId,
    ) -> GatewayResult<crate::admin::UserStatus> {
        Err(GatewayError::NotFound)
    }
    async fn persona(
        &self,
        _tenant: TenantId,
        _persona_id: uuid::Uuid,
    ) -> GatewayResult<crate::admin::PersonaInfo> {
        Err(GatewayError::NotFound)
    }
    async fn persona_by_name(
        &self,
        _tenant: TenantId,
        _name: &str,
    ) -> GatewayResult<crate::admin::PersonaInfo> {
        Err(GatewayError::NotFound)
    }
    async fn evaluate_policy(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _prompt: &str,
    ) -> GatewayResult<crate::admin::PolicyDecision> {
        self.policy_evaluations.fetch_add(1, Ordering::SeqCst);
        self.policy_decision
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::NotFound)
    }
    async fn check_quota(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _model: &str,
    ) -> GatewayResult<crate::admin::QuotaCheck> {
        self.quota_calls.fetch_add(1, Ordering::SeqCst);
        self.quota
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::NotFound)
    }
    async fn record_usage(&self, record: crate::admin::UsageRecord) -> GatewayResult<()> {
        if self.usage_unavailable.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.usage
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(record);
        Ok(())
    }
    async fn reserve_integration_budget(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _request: &crate::admin::IntegrationBudgetReserve,
    ) -> GatewayResult<crate::admin::BudgetDecision> {
        if self.budget_active.load(Ordering::SeqCst) {
            return Ok(crate::admin::BudgetDecision::Reserved(
                crate::admin::BudgetReservation {
                    reservation_id: uuid::Uuid::new_v4(),
                    requires_output_bound: true,
                    budget_warning: None,
                },
            ));
        }
        Ok(crate::admin::BudgetDecision::NoPolicy)
    }
    async fn settle_integration_budget(
        &self,
        _auth: &crate::auth_context::AuthContext,
        request: &crate::admin::IntegrationBudgetSettle,
    ) -> GatewayResult<crate::admin::BudgetSettlement> {
        self.budget_settlements
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(request.clone());
        if self.settlement_unavailable.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        Ok(crate::admin::BudgetSettlement::Settled)
    }
    async fn finalize_provisional_settlement(
        &self,
        _tenant: TenantId,
        user: crate::ids::UserId,
        key: &str,
        input_tokens: u64,
        output_tokens: u64,
    ) -> GatewayResult<()> {
        self.provisional
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(("release", key.to_string()));
        match self.outbox() {
            Some(outbox) => {
                outbox
                    .finalize_provisional_settlement(user, key, input_tokens, output_tokens)
                    .await
            }
            None => Ok(()),
        }
    }
    async fn open_provisional_usage(
        &self,
        usage: &crate::provisional_usage::ProvisionalUsage,
    ) -> GatewayResult<()> {
        if self.provisional_unavailable.load(Ordering::SeqCst) {
            return Err(GatewayError::AdminConsoleUnavailable);
        }
        self.provisional
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(("open", usage.key.clone()));
        match self.outbox() {
            Some(outbox) => outbox.open_provisional(usage).await,
            None => Ok(()),
        }
    }
    async fn checkpoint_provisional_usage(
        &self,
        _tenant: TenantId,
        user: crate::ids::UserId,
        key: &str,
        received_completion_chars: u64,
    ) -> GatewayResult<()> {
        self.provisional
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(("checkpoint", key.to_string()));
        match self.outbox() {
            Some(outbox) => {
                outbox
                    .checkpoint_provisional(user, key, received_completion_chars)
                    .await
            }
            None => Ok(()),
        }
    }
    async fn mark_provisional_settled(
        &self,
        _tenant: TenantId,
        user: crate::ids::UserId,
        key: &str,
    ) -> GatewayResult<()> {
        self.provisional
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(("settled", key.to_string()));
        match self.outbox() {
            Some(outbox) => outbox.mark_provisional_settled(user, key).await,
            None => Ok(()),
        }
    }
    async fn discard_provisional_usage(
        &self,
        _tenant: TenantId,
        user: crate::ids::UserId,
        key: &str,
    ) -> GatewayResult<()> {
        self.provisional
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(("discard", key.to_string()));
        match self.outbox() {
            Some(outbox) => outbox.discard_provisional(user, key).await,
            None => Ok(()),
        }
    }
    async fn finalize_usage(&self, record: crate::admin::UsageRecord) -> GatewayResult<()> {
        match self.outbox() {
            Some(outbox) => outbox.finalize(record).await,
            None => self.record_usage(record).await,
        }
    }
    async fn record_request_log(
        &self,
        record: crate::admin::RequestLogRecord,
    ) -> GatewayResult<()> {
        self.request_logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(record);
        Ok(())
    }
    async fn record_dlp_event(&self, record: crate::admin::DlpEventRecord) -> GatewayResult<()> {
        self.dlp_events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(record);
        Ok(())
    }
    async fn record_canary_trip(
        &self,
        record: crate::admin::CanaryTripRecord,
    ) -> GatewayResult<()> {
        self.canary_trips
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(record);
        Ok(())
    }
    async fn post_trace_spans(&self, _batch: crate::admin::TraceSpanBatch) -> GatewayResult<()> {
        Ok(())
    }
    async fn resolve_skills(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<crate::admin::SkillContent>> {
        Ok(Vec::new())
    }
    async fn resolve_mcp_servers(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<crate::mcp::ResolvedMcpServer>> {
        Ok(Vec::new())
    }
    async fn fetch_mcp_access(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _persona_name: &str,
    ) -> GatewayResult<crate::mcp::ResolvedMcpAccess> {
        Err(GatewayError::NotFound)
    }
    async fn resolve_declarative_plugins(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<crate::admin::ResolvedDeclarativeWire>> {
        Ok(Vec::new())
    }
    async fn list_declarative_plugins(
        &self,
        _authed: &crate::auth::AuthedUser,
    ) -> GatewayResult<crate::admin::DeclarativePluginSummaries> {
        Ok(crate::admin::DeclarativePluginSummaries::default())
    }
    async fn system_instructions(&self, _tenant: TenantId) -> GatewayResult<Vec<String>> {
        Ok(Vec::new())
    }
    async fn attachment_policy(
        &self,
        _tenant: TenantId,
    ) -> GatewayResult<crate::admin::AttachmentPolicy> {
        Err(GatewayError::NotFound)
    }
    async fn advisor_config(
        &self,
        auth: &crate::auth_context::AuthContext,
    ) -> GatewayResult<crate::admin::AdvisorConfigManaged> {
        let for_caller = self
            .advisor_by_user
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&auth.user())
            .cloned();
        for_caller
            .or_else(|| {
                self.advisor
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .clone()
            })
            .ok_or(GatewayError::NotFound)
    }
    async fn dlp_config(&self, _tenant: TenantId) -> GatewayResult<crate::admin::DlpConfigManaged> {
        self.dlp
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::NotFound)
    }
    async fn chat_providers(
        &self,
        _authed: &crate::auth::AuthedUser,
    ) -> GatewayResult<Vec<crate::admin::ConsoleChatProvider>> {
        Ok(self
            .catalogue
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .unwrap_or_default())
    }
    async fn selectable_personas(
        &self,
        _authed: &crate::auth::AuthedUser,
    ) -> GatewayResult<Vec<crate::admin::SelectablePersona>> {
        Ok(Vec::new())
    }
    async fn list_skills(
        &self,
        _authed: &crate::auth::AuthedUser,
    ) -> GatewayResult<crate::admin::SkillSummaries> {
        Ok(crate::admin::SkillSummaries::default())
    }
    async fn list_commands(
        &self,
        _authed: &crate::auth::AuthedUser,
    ) -> GatewayResult<crate::admin::ManagedCommands> {
        Ok(crate::admin::ManagedCommands::default())
    }
    async fn fetch_agent_tools(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _persona_name: &str,
    ) -> GatewayResult<Vec<crate::admin::ManagedAgentTool>> {
        Ok(Vec::new())
    }
    async fn fetch_tool_policy(
        &self,
        _auth: &crate::auth_context::AuthContext,
    ) -> GatewayResult<crate::admin::ToolPolicy> {
        self.tool_policy
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
    async fn post_tool_approval_audit(
        &self,
        event: crate::admin::ToolApprovalAuditEvent,
    ) -> GatewayResult<()> {
        self.tool_approval_audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
        Ok(())
    }
    async fn fetch_mcp_tool_allowlist(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _integration_access_key_id: uuid::Uuid,
    ) -> GatewayResult<Vec<String>> {
        Ok(Vec::new())
    }
    async fn call_agent_tool(
        &self,
        _auth: &crate::auth_context::AuthContext,
        _tool: &str,
        _arguments: &str,
        _persona_name: &str,
        _provider_id: Option<&str>,
        _model_id: Option<&str>,
    ) -> GatewayResult<String> {
        Err(GatewayError::NotFound)
    }
    async fn web_access_policy(&self, _tenant: TenantId) -> GatewayResult<WebAccessPolicy> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        self.policy
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
    async fn language_policy(&self, _tenant: TenantId) -> GatewayResult<LanguagePolicyManaged> {
        self.language_calls.fetch_add(1, Ordering::SeqCst);
        self.language
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
    async fn context_policy(&self, _tenant: TenantId) -> GatewayResult<ContextPolicyManaged> {
        self.context_calls.fetch_add(1, Ordering::SeqCst);
        self.context
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
    async fn web_category_pack(&self, sha256: &str) -> GatewayResult<Vec<u8>> {
        self.pack_calls.fetch_add(1, Ordering::SeqCst);
        self.packs
            .get(sha256)
            .cloned()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }
}
