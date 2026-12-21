use anyhow::Context as _;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use async_trait::async_trait;
use axum::Router;
use axum::body::Body;
use axum::http::{HeaderMap, Request, StatusCode};
use ellmgate_gateway::admin::{
    AdminClient, AttachmentPolicy, AuditEvent, LicenseStatus, ModelInfo, PersonaInfo,
    PolicyDecision, QuotaCheck, RequestLogRecord, SessionCryptoAuditEvent, SkillContent,
    TraceSpanBatch, UsageRecord, UserStatus, ValidatedIntegrationKey, WebAccessEnforcement,
    WebAccessEvent, WebAccessMode, WebAccessPolicy,
};
use ellmgate_gateway::advisor::NoOpAdvisor;
use ellmgate_gateway::attachment_hygiene::NoOpScanner;
use ellmgate_gateway::auth::{AuthedUser, IdentityClaimConfig, JwtVerifier};
use ellmgate_gateway::auth_context::{AuthContext, hash_integration_token};
use ellmgate_gateway::config::OidcConfig;
use ellmgate_gateway::crypto::RootKek;
use ellmgate_gateway::db::Db;
use ellmgate_gateway::error::{GatewayError, Result as GatewayResult};
use ellmgate_gateway::ids::{TenantId, UserId};
use ellmgate_gateway::mcp::{ResolvedMcpAccess, ResolvedMcpServer};
use ellmgate_gateway::providers::{Credential, ProviderRegistry};
use ellmgate_gateway::ratelimit::{RateLimitConfig, RateLimiter};
use ellmgate_gateway::routes;
use ellmgate_gateway::state::{
    AdminCacheTtl, AppState, ConsoleToGatewayToken, DeploymentTenant, StreamLimit, TrustedProxies,
};
use secrecy::SecretString;
use serde_json::{Value, json};
use tower::ServiceExt;
use uuid::Uuid;

pub(crate) const SERVICE_TOKEN: &str = "web-route-proof-service-token-32chars";
pub(crate) const DEPLOYMENT_TENANT: Uuid =
    Uuid::from_u128(0x6f1d_3c9e_0b6a_4d21_9b0e_7c2f_5a4d_8e10);
pub(crate) const REDIS_URL_ENV: &str = "GATEWAY_TEST_REDIS_URL";
const DEFAULT_TEST_REDIS_URL: &str = "redis://127.0.0.1:6379/15";

#[derive(Clone)]
pub(crate) struct Principal {
    pub(crate) token: String,
    pub(crate) tenant: TenantId,
    pub(crate) user: UserId,
    pub(crate) key_id: Uuid,
    pub(crate) licensed: bool,
    pub(crate) enabled: bool,
}

pub(crate) struct WebPolicyAdmin {
    principals: Mutex<Vec<Principal>>,
    policies: Mutex<HashMap<TenantId, WebAccessPolicy>>,
    events: Mutex<Vec<(TenantId, WebAccessEvent)>>,
}

pub(crate) fn blocklist_policy(
    enforcement: WebAccessEnforcement,
    record_search_terms: bool,
) -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: vec![String::from("facebook.com")],
        allowed_domains: Vec::new(),
        enforcement,
        record_search_terms,
        ..WebAccessPolicy::default()
    }
}

impl WebPolicyAdmin {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            principals: Mutex::new(Vec::new()),
            policies: Mutex::new(HashMap::new()),
            events: Mutex::new(Vec::new()),
        })
    }

    pub(crate) fn principal(
        &self,
        licensed: bool,
        enabled: bool,
        policy: WebAccessPolicy,
    ) -> Principal {
        self.principal_in(TenantId::new(Uuid::new_v4()), licensed, enabled, policy)
    }

    pub(crate) fn principal_in(
        &self,
        tenant: TenantId,
        licensed: bool,
        enabled: bool,
        policy: WebAccessPolicy,
    ) -> Principal {
        let principal = Principal {
            token: format!("igk_web_route_{}", Uuid::new_v4().simple()),
            tenant,
            user: UserId::new(Uuid::new_v4()),
            key_id: Uuid::new_v4(),
            licensed,
            enabled,
        };
        self.policies
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(principal.tenant, policy);
        self.principals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(principal.clone());
        principal
    }

    pub(crate) fn events_for(&self, tenant: TenantId) -> Vec<WebAccessEvent> {
        self.events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .filter(|(owner, _)| *owner == tenant)
            .map(|(_, event)| event.clone())
            .collect()
    }

    fn by_tenant(&self, tenant: TenantId) -> Option<Principal> {
        self.principals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .find(|principal| principal.tenant == tenant)
            .cloned()
    }
}

#[async_trait]
impl AdminClient for WebPolicyAdmin {
    async fn allowed_models(&self, _auth: &AuthContext) -> GatewayResult<Vec<ModelInfo>> {
        Ok(Vec::new())
    }

    async fn validate_integration_key(
        &self,
        token_hash: &str,
    ) -> GatewayResult<ValidatedIntegrationKey> {
        let principal = self
            .principals
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .find(|principal| hash_integration_token(&principal.token) == token_hash)
            .cloned()
            .ok_or(GatewayError::Unauthenticated)?;
        Ok(ValidatedIntegrationKey {
            key_id: principal.key_id,
            tenant_id: principal.tenant.as_uuid().to_string(),
            acting_user_id: principal.user.as_uuid().to_string(),
            agent_registration_id: None,
            role_ids: Arc::from([]),
            label: String::from("web-route-proof"),
            allowed_model_ids: Arc::from([]),
            rate_limit_rpm: Some(10_000),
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

    async fn license_status(&self, tenant: TenantId) -> GatewayResult<LicenseStatus> {
        let licensed = self
            .by_tenant(tenant)
            .is_some_and(|principal| principal.licensed);
        Ok(LicenseStatus {
            enforced: false,
            status: if licensed {
                ellmgate_gateway::admin::LicenseState::Active
            } else {
                ellmgate_gateway::admin::LicenseState::Expired
            },
            licensed,
            tier: ellmgate_gateway::admin::LicenseTier::Community,
            expires_at: None,
            entitlement_token: None,
            audit_trail: None,
        })
    }

    async fn user_status(&self, tenant: TenantId, _user: UserId) -> GatewayResult<UserStatus> {
        let enabled = self
            .by_tenant(tenant)
            .is_some_and(|principal| principal.enabled);
        Ok(UserStatus {
            enabled,
            tenant_enabled: true,
            suspended: false,
        })
    }

    async fn web_access_policy(&self, tenant: TenantId) -> GatewayResult<WebAccessPolicy> {
        self.policies
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .get(&tenant)
            .cloned()
            .ok_or(GatewayError::AdminConsoleUnavailable)
    }

    async fn post_web_access_events(
        &self,
        tenant: TenantId,
        events: &[WebAccessEvent],
    ) -> GatewayResult<()> {
        self.events
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .extend(events.iter().cloned().map(|event| (tenant, event)));
        Ok(())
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

    async fn record_dlp_event(
        &self,
        _record: ellmgate_gateway::admin::DlpEventRecord,
    ) -> GatewayResult<()> {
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

    async fn resolve_mcp_servers(
        &self,
        _tenant: TenantId,
        _names: &[String],
    ) -> GatewayResult<Vec<ResolvedMcpServer>> {
        Ok(Vec::new())
    }

    async fn fetch_mcp_access(
        &self,
        _auth: &AuthContext,
        _persona_name: &str,
    ) -> GatewayResult<ResolvedMcpAccess> {
        Err(GatewayError::AdminConsoleUnavailable)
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

static INDEX_URL: OnceLock<String> = OnceLock::new();

fn search_index_body(port: u16) -> Value {
    json!({
        "results": [
            { "url": format!("https://docs.test:{port}/a"), "title": "Docs", "content": "Docs snippet", "engines": ["brave"] },
            { "url": "https://facebook.com/b", "title": "Blocked", "content": "withheld" },
            { "url": "https://news.test/c", "title": "News", "content": "News snippet", "engines": ["duckduckgo"] }
        ],
        "unresponsive_engines": []
    })
}

fn index_config() -> Value {
    json!({
        "engines": [
            { "name": "brave", "enabled": true, "categories": ["general", "news"] },
            { "name": "duckduckgo", "enabled": true, "categories": ["general"] }
        ]
    })
}

pub(crate) fn index_url() -> anyhow::Result<String> {
    if let Some(url) = INDEX_URL.get() {
        return Ok(url.clone());
    }
    let listener = std::net::TcpListener::bind("127.0.0.1:0").context("bind index")?;
    listener.set_nonblocking(true).context("nonblocking")?;
    let port = listener.local_addr().context("index addr")?.port();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .context("index runtime")?;
    std::thread::spawn(move || {
        runtime.block_on(async move {
            let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
                return;
            };
            let app = Router::new()
                .route(
                    "/search",
                    axum::routing::get(move || async move { axum::Json(search_index_body(port)) }),
                )
                .route(
                    "/config",
                    axum::routing::get(|| async { axum::Json(index_config()) }),
                );
            let _ = axum::serve(listener, app).await;
        });
    });
    Ok(INDEX_URL
        .get_or_init(|| format!("http://127.0.0.1:{port}"))
        .clone())
}

pub(crate) async fn rate_limiter() -> anyhow::Result<RateLimiter> {
    let url = std::env::var(REDIS_URL_ENV).unwrap_or_else(|_| DEFAULT_TEST_REDIS_URL.to_string());
    let client = redis::Client::open(url).context("redis client")?;
    let manager = redis::aio::ConnectionManager::new(client)
        .await
        .context("redis connection: these suites need a reachable test Redis")?;
    Ok(RateLimiter::new(manager, RateLimitConfig::default()).with_clock(one_fixed_minute))
}

fn one_fixed_minute() -> ellmgate_gateway::error::Result<i64> {
    Ok(1_900_000_030)
}

pub(crate) struct Harness {
    pub(crate) app: Router,
    pub(crate) admin: Arc<WebPolicyAdmin>,
}

pub(crate) async fn app_state(admin_client: Arc<dyn AdminClient>) -> anyhow::Result<AppState> {
    let db = Db::connect_lazy_for_tests("postgres://unused:unused@127.0.0.1:9/unused")
        .context("lazy pool")?;
    let kek = Arc::new(RootKek::from_secret(&SecretString::from("x".repeat(32))).context("kek")?);
    let verifier = JwtVerifier::new(OidcConfig {
        discovery_url: None,
        issuer: None,
        audience: Some("ellmgate-gateway".into()),
        additional_audiences: vec![],
        identity: IdentityClaimConfig::default(),
        access_token_profile: Default::default(),
    })
    .context("verifier")?;
    let state = AppState {
        db: db.clone(),
        verifier,
        admin: admin_client,
        kek: kek.clone(),
        providers: Arc::new(ProviderRegistry::new()),
        rate_limiter: rate_limiter().await?,
        scanner: Arc::new(NoOpScanner),
        advisor: Arc::new(NoOpAdvisor),
        trusted_proxies: TrustedProxies(Arc::from([])),
        admin_cache_ttl: AdminCacheTtl(0),
        stream_limit: StreamLimit(Arc::new(tokio::sync::Semaphore::new(8))),
        console_token: ConsoleToGatewayToken(SecretString::from(SERVICE_TOKEN)),
        deployment_tenant: DeploymentTenant(TenantId::new(DEPLOYMENT_TENANT)),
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
                TenantId::new(DEPLOYMENT_TENANT),
            )),
            sessions: routes::mcp_oauth::session::BrokerSessionCodec::new(kek.clone()),
        }),
        mcp_credentials: Arc::new(ellmgate_gateway::mcp_credentials::McpCredentialVault::new(
            db,
            kek,
            Arc::new(ellmgate_gateway::mcp_credentials::UnconfiguredMcpTokenRefresher),
        )),
        lifecycle: ellmgate_gateway::lifecycle::Lifecycle::new(),
        device: ellmgate_gateway::device_assertion::DeviceDeps::unmanaged(),
    };
    Ok(state)
}

pub(crate) async fn harness() -> anyhow::Result<Harness> {
    ellmgate_gateway::web::install(Some(index_url()?), None);
    let admin = WebPolicyAdmin::new();
    let state = app_state(admin.clone()).await?;
    let v1 = routes::gated_router().route_layer(axum::middleware::from_fn_with_state(
        state.clone(),
        routes::enforce_enterprise,
    ));
    let app = routes::health_router()
        .merge(routes::admin_router())
        .merge(v1)
        .with_state(state);
    Ok(Harness { app, admin })
}

pub(crate) struct Reply {
    pub(crate) status: StatusCode,
    pub(crate) headers: HeaderMap,
    pub(crate) body: Value,
}

impl Reply {
    pub(crate) fn error_code(&self) -> Option<&str> {
        self.headers
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok())
    }
}

impl Harness {
    pub(crate) async fn send(&self, request: Request<Body>) -> anyhow::Result<Reply> {
        let response = self
            .app
            .clone()
            .oneshot(request)
            .await
            .context("response")?;
        let status = response.status();
        let headers = response.headers().clone();
        let bytes = axum::body::to_bytes(response.into_body(), 8 * 1024 * 1024)
            .await
            .context("body")?;
        let body = serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
        Ok(Reply {
            status,
            headers,
            body,
        })
    }

    pub(crate) async fn post(
        &self,
        path: &str,
        token: Option<&str>,
        body: &str,
    ) -> anyhow::Result<Reply> {
        let mut builder = Request::builder()
            .method("POST")
            .uri(path)
            .header("content-type", "application/json");
        if let Some(token) = token {
            builder = builder.header("authorization", format!("Bearer {token}"));
        }
        self.send(
            builder
                .body(Body::from(body.to_string()))
                .context("request")?,
        )
        .await
    }
}
