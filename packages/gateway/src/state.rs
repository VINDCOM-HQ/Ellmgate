use std::sync::Arc;

use axum::extract::FromRef;
use ipnet::IpNet;
use secrecy::SecretString;

use crate::admin::{AdminClient, ModelInfo};
use crate::advisor::AdvisorEvaluator;
use crate::attachment_hygiene::AttachmentScanner;
use crate::auth::JwtVerifier;
use crate::crypto::RootKek;
use crate::db::Db;
use crate::mcp_credentials::McpPerUserCredentials;
use crate::providers::ProviderRegistry;
use crate::ratelimit::RateLimiter;
use crate::routes::mcp_oauth::McpOauthBroker;

#[derive(Clone)]
pub struct TrustedProxies(pub Arc<[IpNet]>);

#[derive(Clone, Copy)]
pub struct AdminCacheTtl(pub u64);

#[derive(Clone)]
pub struct StreamLimit(pub Arc<tokio::sync::Semaphore>);

#[derive(Clone)]
pub struct ConsoleToGatewayToken(pub SecretString);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeploymentTenant(pub crate::ids::TenantId);

#[derive(Clone)]
pub struct AppState {
    pub db: Db,
    pub verifier: JwtVerifier,
    pub admin: Arc<dyn AdminClient>,
    pub kek: Arc<RootKek>,
    pub providers: Arc<ProviderRegistry>,
    pub rate_limiter: RateLimiter,
    pub scanner: Arc<dyn AttachmentScanner>,
    pub advisor: Arc<dyn AdvisorEvaluator>,
    pub trusted_proxies: TrustedProxies,
    pub admin_cache_ttl: AdminCacheTtl,
    pub stream_limit: StreamLimit,
    pub console_token: ConsoleToGatewayToken,
    pub deployment_tenant: DeploymentTenant,
    pub audit_outbox: crate::audit_outbox::AuditOutboxHandle,
    pub title_model: Option<ModelInfo>,
    pub mcp_oauth: Arc<McpOauthBroker>,
    pub mcp_credentials: Arc<dyn McpPerUserCredentials>,
    pub lifecycle: crate::lifecycle::Lifecycle,
    pub device: crate::device_assertion::DeviceDeps,
}

#[derive(Clone)]
pub struct TurnDeps {
    pub db: Db,
    pub kek: Arc<RootKek>,
    pub admin: Arc<dyn AdminClient>,
    pub providers: Arc<ProviderRegistry>,
    pub rate_limiter: RateLimiter,
    pub scanner: Arc<dyn AttachmentScanner>,
    pub advisor: Arc<dyn AdvisorEvaluator>,
    pub trusted_proxies: TrustedProxies,
    pub stream_limit: StreamLimit,
    pub title_model: Option<ModelInfo>,
}

impl FromRef<AppState> for TurnDeps {
    fn from_ref(state: &AppState) -> Self {
        Self {
            db: state.db.clone(),
            kek: state.kek.clone(),
            admin: state.admin.clone(),
            providers: state.providers.clone(),
            rate_limiter: state.rate_limiter.clone(),
            scanner: state.scanner.clone(),
            advisor: state.advisor.clone(),
            trusted_proxies: state.trusted_proxies.clone(),
            stream_limit: state.stream_limit.clone(),
            title_model: state.title_model.clone(),
        }
    }
}

#[derive(Clone)]
pub struct GateDeps {
    pub admin: Arc<dyn AdminClient>,
    pub verifier: JwtVerifier,
    pub device: crate::device_assertion::DeviceDeps,
    pub db: Db,
    pub rate_limiter: RateLimiter,
    pub trusted_proxies: TrustedProxies,
    pub admin_cache_ttl: AdminCacheTtl,
}

impl FromRef<AppState> for GateDeps {
    fn from_ref(state: &AppState) -> Self {
        Self {
            admin: state.admin.clone(),
            verifier: state.verifier.clone(),
            device: state.device.clone(),
            db: state.db.clone(),
            rate_limiter: state.rate_limiter.clone(),
            trusted_proxies: state.trusted_proxies.clone(),
            admin_cache_ttl: state.admin_cache_ttl,
        }
    }
}

impl FromRef<AppState> for crate::lifecycle::Lifecycle {
    fn from_ref(state: &AppState) -> Self {
        state.lifecycle.clone()
    }
}

impl FromRef<AppState> for crate::revocation_feed::readiness::FeedReadinessGate {
    fn from_ref(state: &AppState) -> Self {
        state.device.feed_readiness().clone()
    }
}

impl FromRef<AppState> for JwtVerifier {
    fn from_ref(state: &AppState) -> Self {
        state.verifier.clone()
    }
}

impl FromRef<AppState> for Db {
    fn from_ref(state: &AppState) -> Self {
        state.db.clone()
    }
}

impl FromRef<AppState> for Arc<dyn AdminClient> {
    fn from_ref(state: &AppState) -> Self {
        state.admin.clone()
    }
}

impl FromRef<AppState> for Arc<RootKek> {
    fn from_ref(state: &AppState) -> Self {
        state.kek.clone()
    }
}

impl FromRef<AppState> for Arc<ProviderRegistry> {
    fn from_ref(state: &AppState) -> Self {
        state.providers.clone()
    }
}

impl FromRef<AppState> for RateLimiter {
    fn from_ref(state: &AppState) -> Self {
        state.rate_limiter.clone()
    }
}

impl FromRef<AppState> for Arc<dyn AttachmentScanner> {
    fn from_ref(state: &AppState) -> Self {
        state.scanner.clone()
    }
}

impl FromRef<AppState> for Arc<dyn AdvisorEvaluator> {
    fn from_ref(state: &AppState) -> Self {
        state.advisor.clone()
    }
}

impl FromRef<AppState> for Option<ModelInfo> {
    fn from_ref(state: &AppState) -> Self {
        state.title_model.clone()
    }
}

impl FromRef<AppState> for TrustedProxies {
    fn from_ref(state: &AppState) -> Self {
        state.trusted_proxies.clone()
    }
}

impl FromRef<AppState> for Arc<McpOauthBroker> {
    fn from_ref(state: &AppState) -> Self {
        state.mcp_oauth.clone()
    }
}

impl FromRef<AppState> for Arc<dyn McpPerUserCredentials> {
    fn from_ref(state: &AppState) -> Self {
        state.mcp_credentials.clone()
    }
}

impl FromRef<AppState> for AdminCacheTtl {
    fn from_ref(state: &AppState) -> Self {
        state.admin_cache_ttl
    }
}

impl FromRef<AppState> for StreamLimit {
    fn from_ref(state: &AppState) -> Self {
        state.stream_limit.clone()
    }
}

impl FromRef<AppState> for ConsoleToGatewayToken {
    fn from_ref(state: &AppState) -> Self {
        state.console_token.clone()
    }
}

impl FromRef<AppState> for DeploymentTenant {
    fn from_ref(state: &AppState) -> Self {
        state.deployment_tenant
    }
}

impl FromRef<AppState> for crate::audit_outbox::AuditOutboxHandle {
    fn from_ref(state: &AppState) -> Self {
        state.audit_outbox.clone()
    }
}
