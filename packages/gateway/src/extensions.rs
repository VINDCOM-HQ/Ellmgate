use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};

use axum::Router;
use axum::http::Method;
use gateway_core::bot_delegation::Delegation;
use secrecy::SecretString;
use sqlx::PgPool;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tracing::debug;

use crate::admin::AdminClient;
use crate::advisor::{AdvisorEvaluator, NoOpAdvisor};
use crate::attachment_hygiene::{AttachmentScanner, NoOpScanner};
use crate::auth::EllmgateClaims;
use crate::content_dlp::ContentScanner;
use crate::error::GatewayError;
use crate::log_export_seam::LogShippingExtension;
use crate::model_options::ModelOptionsExtension;
use crate::providers::ProviderRegistry;
use crate::state::AppState;
use crate::wiki_seam::WikiExtension;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub type ContentScannerFactory = fn(Arc<dyn AdminClient>) -> Arc<dyn ContentScanner>;

pub type AdvisorFactory =
    fn(Arc<ProviderRegistry>, Arc<dyn AdminClient>) -> Arc<dyn AdvisorEvaluator>;

pub type AttachmentScannerFactory = fn() -> Result<Arc<dyn AttachmentScanner>, reqwest::Error>;

pub type EnterpriseMigrator = for<'a> fn(&'a PgPool) -> BoxFuture<'a, anyhow::Result<()>>;

pub type EvalWorkerFactory = fn(EvalWorkerDeps) -> anyhow::Result<Option<JoinHandle<()>>>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edition {
    Community,
    Enterprise,
}

pub trait BotDelegation: Sync {
    fn audience(&self) -> &'static str;
    fn admit(&self, claims: &EllmgateClaims) -> Result<Delegation, GatewayError>;
    fn admits_route(&self, method: &Method, route: &str, delegation: &Delegation) -> bool;

    fn routes(&self) -> Router<AppState> {
        Router::new()
    }
}

#[must_use]
pub fn refuse_bot_delegation() -> GatewayError {
    debug!("delegated bot tokens need the Enterprise gateway");
    GatewayError::Unauthenticated
}

pub struct EvalWorkerDeps {
    pub admin_console_url: String,
    pub service_token: SecretString,
    pub admin: Arc<dyn AdminClient>,
    pub providers: Arc<ProviderRegistry>,
    pub shutdown: CancellationToken,
}

#[derive(Clone, Copy)]
pub struct Extensions {
    pub edition: Edition,
    pub content_scanner: Option<ContentScannerFactory>,
    pub advisor: AdvisorFactory,
    pub attachment_scanner: AttachmentScannerFactory,
    pub enterprise_migrator: Option<EnterpriseMigrator>,
    pub bot: Option<&'static dyn BotDelegation>,
    pub eval_worker: Option<EvalWorkerFactory>,
    pub wiki: Option<&'static dyn WikiExtension>,
    pub log_shipper: Option<&'static dyn LogShippingExtension>,
    pub model_options: Option<&'static dyn ModelOptionsExtension>,
    pub client_event_routes: &'static [&'static str],
}

impl Extensions {
    #[must_use]
    pub const fn is_enterprise(&self) -> bool {
        matches!(self.edition, Edition::Enterprise)
    }
}

fn noop_advisor(
    _providers: Arc<ProviderRegistry>,
    _admin: Arc<dyn AdminClient>,
) -> Arc<dyn AdvisorEvaluator> {
    Arc::new(NoOpAdvisor)
}

fn noop_attachment_scanner() -> Result<Arc<dyn AttachmentScanner>, reqwest::Error> {
    Ok(Arc::new(NoOpScanner))
}

#[must_use]
pub const fn community() -> Extensions {
    Extensions {
        edition: Edition::Community,
        content_scanner: None,
        advisor: noop_advisor,
        attachment_scanner: noop_attachment_scanner,
        enterprise_migrator: None,
        bot: None,
        eval_worker: None,
        wiki: None,
        log_shipper: None,
        model_options: None,
        client_event_routes: &[],
    }
}

static COMMUNITY: Extensions = community();
static INSTALLED: OnceLock<Extensions> = OnceLock::new();

pub fn install(extensions: Extensions) -> bool {
    INSTALLED.set(extensions).is_ok()
}

#[must_use]
pub fn current() -> &'static Extensions {
    INSTALLED.get().unwrap_or(&COMMUNITY)
}

#[cfg(test)]
#[path = "extensions_tests.rs"]
mod tests;
