use super::*;
use crate::auth::AuthedUser;
use crate::auth_context::AuthContext;
use crate::error::{ForbiddenReason, GatewayError};
use crate::ids::{TenantId, UserId};
use crate::routes::chat::{enforce_active, enforce_license};
use std::sync::Arc;

struct MockAdmin {
    user: UserStatus,
    license: LicenseStatus,
}

#[async_trait]
impl AdminClient for MockAdmin {
    async fn user_status(&self, _t: TenantId, _u: UserId) -> Result<UserStatus> {
        Ok(self.user.clone())
    }
    async fn license_status(&self, _t: TenantId) -> Result<LicenseStatus> {
        Ok(self.license.clone())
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

fn authed() -> AuthedUser {
    AuthedUser::for_test(
        TenantId::new(uuid::Uuid::nil()),
        UserId::new(uuid::Uuid::nil()),
    )
}
fn usable_license() -> LicenseStatus {
    LicenseStatus {
        enforced: false,
        status: crate::admin::LicenseState::Active,
        licensed: true,
        tier: crate::admin::LicenseTier::Enterprise,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    }
}

#[tokio::test]
async fn disabled_user_is_forbidden() {
    let admin: Arc<dyn AdminClient> = Arc::new(MockAdmin {
        user: UserStatus {
            enabled: false,
            tenant_enabled: true,
            suspended: false,
        },
        license: usable_license(),
    });
    assert!(matches!(
        enforce_active(&admin, &authed()).await,
        Err(GatewayError::Forbidden(ForbiddenReason::UserDisabled))
    ));
}

#[tokio::test]
async fn suspended_user_is_refused_with_account_suspended() {
    let admin: Arc<dyn AdminClient> = Arc::new(MockAdmin {
        user: UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: true,
        },
        license: usable_license(),
    });
    assert!(matches!(
        enforce_active(&admin, &authed()).await,
        Err(GatewayError::Forbidden(ForbiddenReason::AccountSuspended))
    ));
}

#[tokio::test]
async fn disabled_tenant_is_forbidden() {
    let admin: Arc<dyn AdminClient> = Arc::new(MockAdmin {
        user: UserStatus {
            enabled: true,
            tenant_enabled: false,
            suspended: false,
        },
        license: usable_license(),
    });
    assert!(matches!(
        enforce_active(&admin, &authed()).await,
        Err(GatewayError::Forbidden(ForbiddenReason::TenantDisabled))
    ));
}

#[tokio::test]
async fn expired_enforced_license_is_forbidden() {
    let admin: Arc<dyn AdminClient> = Arc::new(MockAdmin {
        user: UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        },
        license: LicenseStatus {
            enforced: false,
            status: crate::admin::LicenseState::Expired,
            licensed: false,
            tier: crate::admin::LicenseTier::Enterprise,
            expires_at: None,
            entitlement_token: None,
            audit_trail: None,
        },
    });
    assert!(matches!(
        enforce_license(&admin, &authed()).await,
        Err(GatewayError::Forbidden(ForbiddenReason::License))
    ));
}

#[tokio::test]
async fn active_user_and_license_pass() {
    let admin: Arc<dyn AdminClient> = Arc::new(MockAdmin {
        user: UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        },
        license: usable_license(),
    });
    assert!(enforce_active(&admin, &authed()).await.is_ok());
    assert!(enforce_license(&admin, &authed()).await.is_ok());
}

#[tokio::test]
async fn representative_non_mcp_v1_gate_passes_for_enabled_licensed_canonical_principal() {
    let admin: Arc<dyn AdminClient> = Arc::new(MockAdmin {
        user: UserStatus {
            enabled: true,
            tenant_enabled: true,
            suspended: false,
        },
        license: usable_license(),
    });
    let principal = authed();
    enforce_active(&admin, &principal)
        .await
        .expect("enabled user on enabled tenant must pass the shared /v1 active gate");
    enforce_license(&admin, &principal)
        .await
        .expect("usable enterprise licence must pass the shared /v1 licence gate");
}

#[test]
fn license_forbidden_exposes_license_required_to_browser_callers() {
    let error = GatewayError::Forbidden(ForbiddenReason::License);
    assert_eq!(error.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(error.ellmgate_error_code(), Some("license_required"));
    assert_eq!(
        error.client_message(),
        ForbiddenReason::License.client_message()
    );
}
