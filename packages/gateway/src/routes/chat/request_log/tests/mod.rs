use super::super::provider_capability::GatewayCapabilitySurface;
use super::*;
use crate::admin::{
    AttachmentPolicy, AuditEvent, AuditOutcome, LicenseStatus, ManagedAgentTool, PersonaInfo,
    PolicyDecision, QuotaCheck, RequestLogRecord, ResolvedDeclarativeWire, SessionCryptoAuditEvent,
    SkillContent, TraceSpanBatch, UsageRecord, UserStatus, ValidatedIntegrationKey,
};
use crate::auth::AuthedUser;
use crate::error::{GatewayError, Result};
use crate::ids::{TenantId, UserId};
use crate::mcp::ResolvedMcpServer;
use crate::providers::Credential;
use crate::routes::compat::WireMode;
use async_trait::async_trait;
use serde_json::Value;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Instant;
use tokio::sync::mpsc;

fn sample_authed() -> AuthContext {
    AuthContext::for_test(
        TenantId::new(Uuid::from_u128(1)),
        UserId::new(Uuid::from_u128(2)),
    )
}

fn sample_model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }
}

fn sample_record() -> RequestLogRecord {
    build_openai_nonstream_request_log(
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(3),
        RequestLogResult {
            outcome: "ok",
            error_class: "none",
            error_code: None,
            latency_ms: Some(42),
            input_tokens: Some(10),
            output_tokens: Some(5),
        },
    )
}

#[derive(Clone, Copy)]
enum CaptureMode {
    Ok,
    Err,
    Hang,
}

struct CaptureAdmin {
    mode: CaptureMode,
    calls: Arc<AtomicUsize>,
    last_surface: Arc<std::sync::Mutex<Option<String>>>,
    last_payload: Arc<std::sync::Mutex<Option<Value>>>,
}

type Captured<T> = Arc<std::sync::Mutex<Option<T>>>;

impl CaptureAdmin {
    fn new(mode: CaptureMode) -> (Self, Arc<AtomicUsize>, Captured<String>, Captured<Value>) {
        let calls = Arc::new(AtomicUsize::new(0));
        let last_surface = Arc::new(std::sync::Mutex::new(None));
        let last_payload = Arc::new(std::sync::Mutex::new(None));
        (
            Self {
                mode,
                calls: calls.clone(),
                last_surface: last_surface.clone(),
                last_payload: last_payload.clone(),
            },
            calls,
            last_surface,
            last_payload,
        )
    }
}

#[async_trait]
impl AdminClient for CaptureAdmin {
    async fn allowed_models(&self, _: &AuthContext) -> Result<Vec<ModelInfo>> {
        unimplemented!()
    }
    async fn validate_integration_key(&self, _: &str) -> Result<ValidatedIntegrationKey> {
        unimplemented!()
    }
    async fn fetch_credential(&self, _: TenantId, _: &str) -> Result<Credential> {
        unimplemented!()
    }
    async fn post_audit(&self, _: AuditEvent) -> Result<()> {
        unimplemented!()
    }
    async fn post_session_crypto_audit(&self, _: SessionCryptoAuditEvent) -> Result<()> {
        Ok(())
    }
    async fn license_status(&self, _: TenantId) -> Result<LicenseStatus> {
        unimplemented!()
    }
    async fn user_status(&self, _: TenantId, _: UserId) -> Result<UserStatus> {
        unimplemented!()
    }
    async fn persona(&self, _: TenantId, _: Uuid) -> Result<PersonaInfo> {
        unimplemented!()
    }
    async fn persona_by_name(&self, _: TenantId, _: &str) -> Result<PersonaInfo> {
        unimplemented!()
    }
    async fn evaluate_policy(&self, _: &AuthContext, _: &str) -> Result<PolicyDecision> {
        unimplemented!()
    }
    async fn check_quota(&self, _: &AuthContext, _: &str) -> Result<QuotaCheck> {
        unimplemented!()
    }
    async fn record_usage(&self, _: UsageRecord) -> Result<()> {
        unimplemented!()
    }
    async fn record_request_log(&self, record: RequestLogRecord) -> Result<()> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        *self.last_surface.lock().expect("lock") = Some(record.source_surface.clone());
        *self.last_payload.lock().expect("lock") =
            Some(serde_json::to_value(&record).expect("serialize request log"));
        match self.mode {
            CaptureMode::Ok => Ok(()),
            CaptureMode::Err => Err(GatewayError::AdminConsoleUnavailable),
            CaptureMode::Hang => {
                tokio::time::sleep(Duration::from_secs(30)).await;
                Ok(())
            }
        }
    }

    async fn record_dlp_event(&self, _: crate::admin::DlpEventRecord) -> Result<()> {
        Ok(())
    }

    async fn post_trace_spans(&self, _: TraceSpanBatch) -> Result<()> {
        Ok(())
    }
    async fn resolve_skills(&self, _: TenantId, _: &[String]) -> Result<Vec<SkillContent>> {
        unimplemented!()
    }
    async fn resolve_mcp_servers(
        &self,
        _: TenantId,
        _: &[String],
    ) -> Result<Vec<ResolvedMcpServer>> {
        unimplemented!()
    }
    async fn resolve_declarative_plugins(
        &self,
        _: TenantId,
        _: &[String],
    ) -> Result<Vec<ResolvedDeclarativeWire>> {
        Ok(Vec::new())
    }
    async fn system_instructions(&self, _: TenantId) -> Result<Vec<String>> {
        unimplemented!()
    }
    async fn attachment_policy(&self, _: TenantId) -> Result<AttachmentPolicy> {
        unimplemented!()
    }
    async fn advisor_config(
        &self,
        _: &crate::auth_context::AuthContext,
    ) -> Result<crate::admin::AdvisorConfigManaged> {
        unimplemented!()
    }
    async fn dlp_config(&self, _: TenantId) -> Result<crate::admin::DlpConfigManaged> {
        Ok(crate::admin::DlpConfigManaged::default())
    }
    async fn chat_providers(
        &self,
        _: &AuthedUser,
    ) -> Result<Vec<crate::admin::ConsoleChatProvider>> {
        unimplemented!()
    }
    async fn selectable_personas(
        &self,
        _: &AuthedUser,
    ) -> Result<Vec<crate::admin::SelectablePersona>> {
        Ok(Vec::new())
    }
    async fn list_skills(&self, _: &AuthedUser) -> Result<crate::admin::SkillSummaries> {
        Ok(crate::admin::SkillSummaries::default())
    }
    async fn list_commands(&self, _: &AuthedUser) -> Result<crate::admin::ManagedCommands> {
        Ok(crate::admin::ManagedCommands::default())
    }
    async fn list_declarative_plugins(
        &self,
        _: &AuthedUser,
    ) -> Result<crate::admin::DeclarativePluginSummaries> {
        Ok(crate::admin::DeclarativePluginSummaries::default())
    }
    async fn fetch_agent_tools(&self, _: &AuthContext, _: &str) -> Result<Vec<ManagedAgentTool>> {
        Ok(Vec::new())
    }
    async fn fetch_mcp_tool_allowlist(
        &self,
        _: &AuthContext,
        _: uuid::Uuid,
    ) -> Result<Vec<String>> {
        Ok(Vec::new())
    }
    async fn fetch_mcp_access(
        &self,
        _: &AuthContext,
        _: &str,
    ) -> Result<gateway_core::mcp::ResolvedMcpAccess> {
        Err(crate::error::GatewayError::AdminConsoleUnavailable)
    }
    async fn call_agent_tool(
        &self,
        _: &AuthContext,
        _: &str,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
    ) -> Result<String> {
        unimplemented!()
    }
    async fn call_agent_tool_task_stream(
        &self,
        _: &AuthContext,
        _: &str,
        _: &str,
        _: Option<&str>,
        _: Option<&str>,
        _: mpsc::UnboundedSender<String>,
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

#[test]
fn builds_safe_metadata_only_payload() {
    let record = sample_record();
    let json = serde_json::to_value(&record).expect("serialize");
    let object = json.as_object().expect("object");
    assert_eq!(
        object.get("sourceSurface"),
        Some(&Value::String("gateway_chat".into()))
    );
    assert_eq!(object.get("outcome"), Some(&Value::String("ok".into())));
    assert_eq!(
        object.get("provider"),
        Some(&Value::String("openai".into()))
    );
    assert_eq!(object.get("model"), Some(&Value::String("gpt-4o".into())));
    assert_eq!(object.get("inputTokens"), Some(&Value::from(10)));
    assert_eq!(object.get("outputTokens"), Some(&Value::from(5)));
    assert_eq!(object.get("totalTokens"), Some(&Value::from(15)));
    for forbidden in [
        "prompt",
        "completion",
        "messages",
        "body",
        "attachments",
        "tool_args",
        "toolArgs",
        "tool_call_arguments",
        "authorization",
        "cookie",
        "cookies",
        "session_token",
        "refresh_token",
        "full_integration_key",
        "igk_",
        "provider_secret",
        "provider_api_key",
        "raw_provider_error",
        "raw_provider_error_payload",
        "metadata",
        "payload",
        "actor_email",
        "email",
        "unredacted_email",
    ] {
        assert!(
            !object.contains_key(forbidden),
            "forbidden field present: {forbidden}"
        );
    }
    assert!(!object.contains_key("failoverUsed"));
    let serialized = serde_json::to_string(&record).expect("string");
    assert!(!serialized.contains("igk_"));
    assert!(!serialized.contains("sk-"));
    assert!(!serialized.contains("@"));
    assert!(!serialized.contains("Authorization"));
    assert!(!serialized.contains("cookie"));
    assert!(!serialized.contains("prompt"));
    assert!(!serialized.contains("completion"));
}

#[test]
fn serializes_optional_failover_used_safely() {
    let mut record = sample_record();
    record.failover_used = Some(true);
    let json = serde_json::to_value(&record).expect("serialize");
    let object = json.as_object().expect("object");
    assert_eq!(object.get("failoverUsed"), Some(&Value::Bool(true)));
    assert!(!object.contains_key("attempt_count"));
    assert!(!object.contains_key("primary_provider"));
    assert!(!object.contains_key("final_provider"));
    assert!(!object.contains_key("primary_model"));
    assert!(!object.contains_key("final_model"));
    assert!(!object.contains_key("failure_class"));
    assert!(!object.contains_key("failure_code"));
    assert!(!object.contains_key("route_policy_id"));
    assert!(!object.contains_key("per_attempt_latency"));
    assert!(!object.contains_key("metadata"));
    assert!(!object.contains_key("prompt"));
    assert!(!object.contains_key("completion"));
    assert!(!object.contains_key("raw_provider_error"));

    record.failover_used = Some(false);
    let json_false = serde_json::to_value(&record).expect("serialize false");
    assert_eq!(json_false.get("failoverUsed"), Some(&Value::Bool(false)));

    record.failover_used = None;
    let json_none = serde_json::to_value(&record).expect("serialize none");
    assert!(
        !json_none
            .as_object()
            .expect("object")
            .contains_key("failoverUsed")
    );
}

#[test]
fn maps_audit_outcomes_without_guessing_provider_payloads() {
    assert_eq!(map_buffered_outcome(AuditOutcome::Success), ("ok", "none"));
    assert_eq!(
        map_buffered_outcome(AuditOutcome::Error),
        ("provider_error", "provider")
    );
    assert_eq!(
        map_buffered_outcome(AuditOutcome::Cancelled),
        ("cancelled", "cancelled")
    );
    assert_eq!(
        map_buffered_outcome(AuditOutcome::PolicyDenied),
        ("client_error", "validation")
    );
    assert_eq!(
        map_buffered_outcome(AuditOutcome::QuotaExceeded),
        ("rate_limited", "rate_limit")
    );
}

#[test]
fn request_log_enabled_defaults_true() {
    assert!(request_log_enabled_from(None));
    assert!(!request_log_enabled_from(Some("false")));
    assert!(!request_log_enabled_from(Some("0")));
    assert!(!request_log_enabled_from(Some("off")));
    assert!(!request_log_enabled_from(Some("no")));
    assert!(request_log_enabled_from(Some("true")));
    assert!(request_log_enabled_from(Some("1")));
}

#[test]
fn classify_admin_results_are_fail_soft_labels() {
    assert_eq!(classify_request_log_admin_result(Ok(Ok(()))), "ok");
    assert_eq!(
        classify_request_log_admin_result(Ok(Err(GatewayError::AdminConsoleUnavailable))),
        "failed_soft"
    );
}

#[tokio::test]
async fn classify_admin_timeout_is_timed_out_soft() {
    let elapsed = tokio::time::timeout(Duration::ZERO, async {
        tokio::time::sleep(Duration::from_secs(1)).await;
    })
    .await
    .expect_err("timeout must elapse");
    assert_eq!(
        classify_request_log_admin_result(Err(elapsed)),
        "timed_out_soft"
    );
}

#[test]
fn admin_timeout_is_two_seconds_and_not_retrying() {
    assert_eq!(REQUEST_LOG_ADMIN_TIMEOUT, Duration::from_secs(2));
}

#[test]
fn unavailable_tokens_are_not_invented_when_missing() {
    let record = build_openai_nonstream_request_log(
        &sample_authed(),
        &sample_model(),
        Uuid::from_u128(9),
        RequestLogResult {
            outcome: "gateway_error",
            error_class: "internal",
            error_code: Some("buffered_start_failed"),
            latency_ms: Some(12),
            input_tokens: None,
            output_tokens: None,
        },
    );
    assert!(record.input_tokens.is_none());
    assert!(record.output_tokens.is_none());
    assert!(record.total_tokens.is_none());
    let serialized = serde_json::to_string(&record).expect("string");
    assert!(!serialized.contains("\"input_tokens\""));
    assert!(!serialized.contains("\"output_tokens\""));
    assert!(!serialized.contains("\"total_tokens\""));
}

#[tokio::test]
async fn enqueue_returns_immediately_when_admin_hangs() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Hang);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    let started = Instant::now();
    enqueue_openai_nonstream_request_log_with(admin, sample_record(), true);
    assert!(started.elapsed() < Duration::from_millis(200));
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(calls.load(Ordering::SeqCst) >= 1);
}

#[tokio::test]
async fn enqueue_fail_soft_when_admin_errors() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Err);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_openai_nonstream_request_log_with(admin, sample_record(), true);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn enqueue_disabled_does_not_call_admin() {
    let (capture, calls, _, _) = CaptureAdmin::new(CaptureMode::Ok);
    let admin: Arc<dyn AdminClient> = Arc::new(capture);
    enqueue_openai_nonstream_request_log_with(admin, sample_record(), false);
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

fn sample_buffered_ok() -> super::super::BufferedChatOutcome {
    super::super::BufferedChatOutcome {
        text: "ok".into(),
        tool_calls: vec![],
        prompt_tokens: 11,
        completion_tokens: 7,
        cached_tokens: 0,
        reasoning_tokens: 0,
        outcome: AuditOutcome::Success,
        errored: false,
        error_detail: None,
        provider_error: None,
        context_overflow: false,
        wire_model: "openai/gpt-4o".into(),
        finish_reason: "stop".into(),
        text_already_streamed: false,
    }
}

mod flows;
mod responses;
mod surfaces;
