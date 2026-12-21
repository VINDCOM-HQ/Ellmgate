use anyhow::Context as _;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use axum::Router;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode};
use ellmgate_gateway::admin::{
    AdminClient, AttachmentPolicy, AuditEvent, LicenseStatus, ModelInfo, PersonaInfo,
    PolicyDecision, QuotaCheck, RequestLogRecord, SessionCryptoAuditEvent, SkillContent,
    TraceSpanBatch, UsageRecord, UserStatus, ValidatedIntegrationKey,
};
use ellmgate_gateway::advisor::NoOpAdvisor;
use ellmgate_gateway::attachment_hygiene::NoOpScanner;
use ellmgate_gateway::auth::{AuthedUser, IdentityClaimConfig, JwtVerifier};
use ellmgate_gateway::auth_context::{AuthContext, hash_integration_token};
use ellmgate_gateway::config::OidcConfig;
use ellmgate_gateway::crypto::{self, RootKek};
use ellmgate_gateway::db::Db;
use ellmgate_gateway::error::{GatewayError, Result as GatewayResult};
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::providers::openai::OpenAiProvider;
use ellmgate_gateway::providers::{Credential, ProviderRegistry};
use ellmgate_gateway::ratelimit::{RateLimitConfig, RateLimiter};
use ellmgate_gateway::routes;
use ellmgate_gateway::state::{
    AdminCacheTtl, AppState, ConsoleToGatewayToken, DeploymentTenant, StreamLimit, TrustedProxies,
};
use secrecy::SecretString;
use serde_json::Value;
use tower::ServiceExt;
use uuid::Uuid;

pub(crate) const REDIS_URL_ENV: &str = "GATEWAY_TEST_REDIS_URL";
pub(crate) const DATABASE_URL_ENV: &str = "GATEWAY_TEST_DATABASE_URL";
pub(crate) const UNREACHABLE_DATABASE: &str = "postgres://unused:unused@127.0.0.1:9/unused";
pub(crate) const TENANT: &str = "e1e1e1e1-0000-4000-8000-0000000000e1";
pub(crate) const USER: &str = "e2e2e2e2-0000-4000-8000-0000000000e2";
pub(crate) const INTEGRATION_KEY: &str = "igk_model_entitlement_route_proof_000001";
pub(crate) const PROVIDER: &str = "openai";
pub(crate) const ENTITLED_MODEL: &str = "gpt-4o";
pub(crate) const UNENTITLED_MODEL: &str = "o3-entitled-to-someone-else";
pub(crate) const NONEXISTENT_MODEL: &str = "no-such-model-anywhere";
pub(crate) const PROMPT_CANARY: &str = "prompt-canary-must-never-be-recorded";
pub(crate) const REFUSAL_MESSAGE: &str =
    "The requested model is not available. Choose one of the models listed for your account.";

pub(crate) fn require_env(name: &str) -> anyhow::Result<String> {
    std::env::var(name)
        .ok()
        .filter(|value| !value.trim().is_empty())
        .with_context(|| {
            format!(
                "{name} is unset: this required route proof must fail closed instead of passing without exercising the routes"
            )
        })
}

#[derive(Default)]
pub(crate) struct Observed {
    pub(crate) request_logs: Mutex<Vec<RequestLogRecord>>,
    pub(crate) audits: Mutex<Vec<AuditEvent>>,
    pub(crate) policy_evaluations: AtomicUsize,
    pub(crate) credential_fetches: AtomicUsize,
    pub(crate) attachment_policy_reads: AtomicUsize,
    pub(crate) dlp_config_reads: AtomicUsize,
    pub(crate) dlp_events: AtomicUsize,
    pub(crate) quota_checks: AtomicUsize,
    pub(crate) deny_content: AtomicBool,
    pub(crate) deny_quota: AtomicBool,
}

pub(crate) struct ProofAdmin {
    pub(crate) observed: Arc<Observed>,
}

#[async_trait]
impl AdminClient for ProofAdmin {
    async fn record_dlp_event(
        &self,
        _: ellmgate_gateway::admin::DlpEventRecord,
    ) -> GatewayResult<()> {
        self.observed.dlp_events.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }

    async fn allowed_models(&self, _auth: &AuthContext) -> GatewayResult<Vec<ModelInfo>> {
        Ok(vec![ModelInfo {
            provider_id: PROVIDER.into(),
            model_id: ENTITLED_MODEL.into(),
        }])
    }

    async fn validate_integration_key(
        &self,
        token_hash: &str,
    ) -> GatewayResult<ValidatedIntegrationKey> {
        if token_hash != hash_integration_token(INTEGRATION_KEY) {
            return Err(GatewayError::Unauthenticated);
        }
        Ok(ValidatedIntegrationKey {
            key_id: Uuid::from_u128(0xe3),
            tenant_id: TENANT.into(),
            acting_user_id: USER.into(),
            agent_registration_id: None,
            role_ids: Arc::from([]),
            label: "model-entitlement-route-proof".into(),
            allowed_model_ids: Arc::from([]),
            rate_limit_rpm: None,
            ip_allowlist: Arc::from([]),
            mcp_server_names: Arc::from([]),
            allow_client_declared_tools: false,
            client_execution_rules: Default::default(),
            plant_canary_tokens: true,
        })
    }

    async fn fetch_credential(
        &self,
        _tenant: TenantId,
        _provider_id: &str,
    ) -> GatewayResult<Credential> {
        self.observed
            .credential_fetches
            .fetch_add(1, Ordering::SeqCst);
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_audit(&self, event: AuditEvent) -> GatewayResult<()> {
        self.observed
            .audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(event);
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
            tier: ellmgate_gateway::admin::LicenseTier::Community,
            expires_at: None,
            entitlement_token: None,
            audit_trail: Some(true),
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

    async fn evaluate_policy(
        &self,
        _auth: &AuthContext,
        _prompt: &str,
    ) -> GatewayResult<PolicyDecision> {
        self.observed
            .policy_evaluations
            .fetch_add(1, Ordering::SeqCst);
        Ok(PolicyDecision {
            allow: !self.observed.deny_content.load(Ordering::SeqCst),
        })
    }

    async fn check_quota(&self, _auth: &AuthContext, _model: &str) -> GatewayResult<QuotaCheck> {
        self.observed.quota_checks.fetch_add(1, Ordering::SeqCst);
        Ok(QuotaCheck {
            allowed: !self.observed.deny_quota.load(Ordering::SeqCst),
            remaining_tokens: Some(1_000_000),
            ..QuotaCheck::default()
        })
    }

    async fn record_usage(&self, _record: UsageRecord) -> GatewayResult<()> {
        Ok(())
    }

    async fn record_request_log(&self, record: RequestLogRecord) -> GatewayResult<()> {
        self.observed
            .request_logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(record);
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
        Ok(vec![])
    }

    async fn resolve_mcp_servers(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<ellmgate_gateway::mcp::ResolvedMcpServer>> {
        Ok(vec![])
    }

    async fn resolve_declarative_plugins(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<ellmgate_gateway::admin::ResolvedDeclarativeWire>> {
        Ok(vec![])
    }

    async fn list_declarative_plugins(
        &self,
        _authed: &AuthedUser,
    ) -> GatewayResult<ellmgate_gateway::admin::DeclarativePluginSummaries> {
        Ok(ellmgate_gateway::admin::DeclarativePluginSummaries::default())
    }

    async fn system_instructions(&self, _tenant: TenantId) -> GatewayResult<Vec<String>> {
        Ok(vec![])
    }

    async fn attachment_policy(&self, _tenant: TenantId) -> GatewayResult<AttachmentPolicy> {
        self.observed
            .attachment_policy_reads
            .fetch_add(1, Ordering::SeqCst);
        Ok(AttachmentPolicy {
            enabled: true,
            max_file_bytes: 1024,
            max_total_bytes: 1024,
            max_file_count: 1,
            allowed_mime_types: vec![],
        })
    }

    async fn advisor_config(
        &self,
        _auth: &ellmgate_gateway::auth_context::AuthContext,
    ) -> GatewayResult<ellmgate_gateway::admin::AdvisorConfigManaged> {
        Err(GatewayError::AdminConsoleUnavailable)
    }

    async fn dlp_config(
        &self,
        _tenant: TenantId,
    ) -> GatewayResult<ellmgate_gateway::admin::DlpConfigManaged> {
        self.observed
            .dlp_config_reads
            .fetch_add(1, Ordering::SeqCst);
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
        Ok(vec![])
    }

    async fn fetch_tool_policy(
        &self,
        _auth: &AuthContext,
    ) -> GatewayResult<ellmgate_gateway::admin::ToolPolicy> {
        Ok(ellmgate_gateway::admin::ToolPolicy::default())
    }

    async fn fetch_mcp_tool_allowlist(
        &self,
        _auth: &AuthContext,
        _integration_access_key_id: Uuid,
    ) -> GatewayResult<Vec<String>> {
        Ok(vec![])
    }

    async fn fetch_mcp_access(
        &self,
        _auth: &AuthContext,
        _persona_name: &str,
    ) -> GatewayResult<ellmgate_gateway::mcp::ResolvedMcpAccess> {
        Err(GatewayError::AdminConsoleUnavailable)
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

pub(crate) struct Harness {
    pub(crate) app: Router,
    pub(crate) observed: Arc<Observed>,
    pub(crate) db: Db,
    pub(crate) kek: Arc<RootKek>,
}

pub(crate) struct Reply {
    pub(crate) status: StatusCode,
    pub(crate) headers: HeaderMap,
    pub(crate) bytes: Vec<u8>,
}

impl Reply {
    pub(crate) fn json(&self) -> Option<Value> {
        serde_json::from_slice(&self.bytes).ok()
    }

    pub(crate) fn error_code(&self) -> Option<&str> {
        self.headers
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok())
    }

    pub(crate) fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }

    pub(crate) fn comparable_headers(&self) -> Vec<(String, String)> {
        let mut pairs: Vec<(String, String)> = self
            .headers
            .iter()
            .filter(|(name, _)| name.as_str() != "date")
            .map(|(name, value)| {
                (
                    name.as_str().to_string(),
                    value.to_str().unwrap_or_default().to_string(),
                )
            })
            .collect();
        pairs.sort();
        pairs
    }
}

pub(crate) async fn rate_limiter() -> anyhow::Result<RateLimiter> {
    let client = redis::Client::open(require_env(REDIS_URL_ENV)?).context("redis client")?;
    let manager = redis::aio::ConnectionManager::new(client)
        .await
        .context("this route proof needs a reachable test Redis")?;
    Ok(RateLimiter::new(manager, RateLimitConfig::default()))
}

pub(crate) async fn harness(db: Db) -> anyhow::Result<Harness> {
    let observed = Arc::new(Observed::default());
    let admin: Arc<dyn AdminClient> = Arc::new(ProofAdmin {
        observed: observed.clone(),
    });
    let kek = Arc::new(RootKek::from_secret(&SecretString::from("k".repeat(32))).context("kek")?);
    let mut providers = ProviderRegistry::new();
    providers.insert(
        PROVIDER,
        Arc::new(OpenAiProvider::new().context("provider")?),
    );
    let state = AppState {
        db: db.clone(),
        verifier: JwtVerifier::new(OidcConfig {
            discovery_url: None,
            issuer: None,
            audience: Some("ellmgate-gateway".into()),
            additional_audiences: vec![],
            identity: IdentityClaimConfig::default(),
            access_token_profile: Default::default(),
        })
        .context("verifier")?,
        admin,
        kek: kek.clone(),
        providers: Arc::new(providers),
        rate_limiter: rate_limiter().await?,
        scanner: Arc::new(NoOpScanner),
        advisor: Arc::new(NoOpAdvisor),
        trusted_proxies: TrustedProxies(Arc::from([])),
        admin_cache_ttl: AdminCacheTtl(0),
        stream_limit: StreamLimit(Arc::new(tokio::sync::Semaphore::new(16))),
        console_token: ConsoleToGatewayToken(SecretString::from("s".repeat(40))),
        deployment_tenant: DeploymentTenant(
            ellmgate_gateway::ids::TenantId::new(uuid::Uuid::nil()),
        ),
        audit_outbox: ellmgate_gateway::audit_outbox::AuditOutboxHandle::default(),
        title_model: None,
        mcp_oauth: Arc::new(routes::mcp_oauth::McpOauthBroker {
            http: routes::mcp_oauth::broker_http_client(),
            egress: routes::mcp_oauth::egress::EgressGuard::public_only(),
            store: Arc::new(routes::mcp_oauth::transaction::InMemoryTransactionStore::new()),
            vault: Arc::new(routes::mcp_oauth::vault::UnavailableVault),
            directory: Arc::new(routes::mcp_oauth::client::HttpMcpOauthClientDirectory::new(
                routes::mcp_oauth::broker_http_client(),
                "https://console.invalid".to_string(),
                SecretString::from("test-service-token".to_string()),
                ellmgate_gateway::ids::TenantId::new(uuid::Uuid::nil()),
            )),
            sessions: routes::mcp_oauth::session::BrokerSessionCodec::new(kek.clone()),
        }),
        mcp_credentials: Arc::new(ellmgate_gateway::mcp_credentials::McpCredentialVault::new(
            db.clone(),
            kek.clone(),
            Arc::new(ellmgate_gateway::mcp_credentials::UnconfiguredMcpTokenRefresher),
        )),
        lifecycle: ellmgate_gateway::lifecycle::Lifecycle::new(),
        device: ellmgate_gateway::device_assertion::DeviceDeps::unmanaged(),
    };
    let v1 = routes::gated_router().route_layer(axum::middleware::from_fn_with_state(
        state.clone(),
        routes::enforce_enterprise,
    ));
    Ok(Harness {
        app: routes::health_router().merge(v1).with_state(state),
        observed,
        db,
        kek,
    })
}

pub(crate) async fn unreachable_database_harness() -> anyhow::Result<Harness> {
    harness(Db::connect_lazy_for_tests(UNREACHABLE_DATABASE).context("lazy pool")?).await
}

impl Harness {
    pub(crate) async fn post(
        &self,
        path: &str,
        token: Option<&str>,
        body: Value,
    ) -> anyhow::Result<Reply> {
        let mut builder = Request::builder()
            .method("POST")
            .uri(path)
            .header("content-type", "application/json");
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        let mut request = builder
            .body(Body::from(body.to_string()))
            .context("request")?;
        request
            .extensions_mut()
            .insert(ConnectInfo(SocketAddr::from(([203, 0, 113, 7], 40_000))));
        let response = self
            .app
            .clone()
            .oneshot(request)
            .await
            .context("response")?;
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .context("body")?
            .to_vec();
        Ok(Reply {
            status,
            headers,
            bytes,
        })
    }

    pub(crate) async fn authed(&self, path: &str, body: Value) -> anyhow::Result<Reply> {
        self.post(path, Some(INTEGRATION_KEY), body).await
    }

    pub(crate) fn rows(&self) -> Vec<RequestLogRecord> {
        self.observed
            .request_logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) fn audits(&self) -> Vec<AuditEvent> {
        self.observed
            .audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub(crate) async fn settled(
        &self,
        rows: usize,
        audits: usize,
    ) -> (Vec<RequestLogRecord>, Vec<AuditEvent>) {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        loop {
            let (current_rows, current_audits) = (self.rows(), self.audits());
            if (current_rows.len() >= rows && current_audits.len() >= audits)
                || tokio::time::Instant::now() >= deadline
            {
                return (current_rows, current_audits);
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    pub(crate) fn clear(&self) {
        self.observed
            .request_logs
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.observed
            .audits
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
    }

    pub(crate) fn assert_no_downstream_work(&self) {
        let observed = &self.observed;
        assert_eq!(
            observed.policy_evaluations.load(Ordering::SeqCst),
            0,
            "content policy ran"
        );
        assert_eq!(
            observed.credential_fetches.load(Ordering::SeqCst),
            0,
            "provider credential fetched"
        );
        assert_eq!(
            observed.attachment_policy_reads.load(Ordering::SeqCst),
            0,
            "attachments processed"
        );
        assert_eq!(
            observed.dlp_config_reads.load(Ordering::SeqCst),
            0,
            "DLP configured"
        );
        assert_eq!(observed.dlp_events.load(Ordering::SeqCst), 0, "DLP scanned");
        assert_eq!(
            observed.quota_checks.load(Ordering::SeqCst),
            0,
            "quota checked"
        );
    }
}

pub(crate) async fn seeded_turn(harness: &Harness) -> anyhow::Result<(Uuid, Uuid, Uuid)> {
    let tenant = TenantId::new(Uuid::parse_str(TENANT).context("tenant")?);
    let user = UserId::new(Uuid::parse_str(USER).context("user")?);
    let authed = AuthedUser::for_test(tenant, user);
    let mut scoped = harness.db.scope(&authed).await.context("scope")?;
    let title = crypto::seal(
        &harness.kek,
        tenant,
        user,
        crypto::aad::SESSION_TITLE,
        b"proof",
    )
    .context("seal title")?;
    let session: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_sessions (tenant_id, user_id, title_ct, title_nonce) VALUES ($1,$2,$3,$4) RETURNING id",
    )
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(&title.ciphertext)
    .bind(title.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("session")?;
    let question = crypto::seal(
        &harness.kek,
        tenant,
        user,
        crypto::aad::MESSAGE_CONTENT,
        PROMPT_CANARY.as_bytes(),
    )
    .context("seal")?;
    let parameters = crypto::seal(
        &harness.kek,
        tenant,
        user,
        crypto::aad::TURN_PARAMETERS,
        serde_json::json!({ "model": ENTITLED_MODEL, "providerId": PROVIDER })
            .to_string()
            .as_bytes(),
    )
    .context("seal turn parameters")?;
    let user_turn: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, content_ct, content_nonce, model_id, provider_id, turn_parameters_ct, turn_parameters_nonce)
         VALUES ($1, $2, $3, 'user', $4, $5, $6, $7, $8, $9) RETURNING id",
    )
    .bind(session)
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(&question.ciphertext)
    .bind(question.nonce.to_vec())
    .bind(ENTITLED_MODEL)
    .bind(PROVIDER)
    .bind(&parameters.ciphertext)
    .bind(parameters.nonce.to_vec())
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("user turn")?;
    let answer = crypto::seal(
        &harness.kek,
        tenant,
        user,
        crypto::aad::MESSAGE_CONTENT,
        b"answer",
    )
    .context("seal")?;
    let assistant_turn: Uuid = sqlx::query_scalar(
        "INSERT INTO chat_messages (session_id, tenant_id, user_id, role, content_ct, content_nonce, parent_id, model_id, provider_id)
         VALUES ($1, $2, $3, 'assistant', $4, $5, $6, $7, $8) RETURNING id",
    )
    .bind(session)
    .bind(tenant.as_uuid())
    .bind(user.as_uuid())
    .bind(&answer.ciphertext)
    .bind(answer.nonce.to_vec())
    .bind(user_turn)
    .bind(ENTITLED_MODEL)
    .bind(PROVIDER)
    .fetch_one(scoped.tx().as_mut())
    .await
    .context("assistant turn")?;
    sqlx::query("UPDATE chat_sessions SET active_leaf_id = $1 WHERE id = $2")
        .bind(assistant_turn)
        .bind(session)
        .execute(scoped.tx().as_mut())
        .await
        .context("active leaf")?;
    scoped.commit().await.context("commit")?;
    Ok((session, user_turn, assistant_turn))
}

pub(crate) async fn message_count(harness: &Harness, session: Uuid) -> anyhow::Result<i64> {
    let tenant = TenantId::new(Uuid::parse_str(TENANT).context("tenant")?);
    let user = UserId::new(Uuid::parse_str(USER).context("user")?);
    let mut scoped = harness
        .db
        .scope(&AuthedUser::for_test(tenant, user))
        .await
        .context("scope")?;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM chat_messages WHERE session_id = $1")
        .bind(session)
        .fetch_one(scoped.tx().as_mut())
        .await
        .context("count")?;
    scoped.commit().await.context("commit")?;
    Ok(count)
}

pub(crate) async fn session_exists(harness: &Harness, session: Uuid) -> anyhow::Result<bool> {
    let tenant = TenantId::new(Uuid::parse_str(TENANT).context("tenant")?);
    let user = UserId::new(Uuid::parse_str(USER).context("user")?);
    let mut scoped = harness
        .db
        .scope(&AuthedUser::for_test(tenant, user))
        .await
        .context("scope")?;
    let found: Option<Uuid> = sqlx::query_scalar("SELECT id FROM chat_sessions WHERE id = $1")
        .bind(session)
        .fetch_optional(scoped.tx().as_mut())
        .await
        .context("lookup")?;
    scoped.commit().await.context("commit")?;
    Ok(found.is_some())
}
