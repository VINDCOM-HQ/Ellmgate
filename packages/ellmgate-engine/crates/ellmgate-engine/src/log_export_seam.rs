use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use ellmgate_platform_log::InitOpts;
use secrecy::SecretString;

use crate::enrollment::console::ConsoleConsumer;
use crate::enrollment::managed::{Refusal, RevocationState};

pub type FlushFuture = Pin<Box<dyn Future<Output = bool> + Send + 'static>>;
pub type RuntimeBearer = Arc<dyn Fn() -> Option<SecretString> + Send + Sync>;
pub type ClientSetup = Arc<dyn Fn(reqwest::ClientBuilder) -> reqwest::ClientBuilder + Send + Sync>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LogRefusal {
    Refused,
    Revoked,
}

pub type RefusalFuture = Pin<Box<dyn Future<Output = LogRefusal> + Send + 'static>>;
pub type RefusalHandler = Box<dyn FnOnce(reqwest::Response) -> RefusalFuture + Send>;

pub struct ProvedHeaders {
    pub headers: Vec<(String, String)>,
    pub on_refusal: RefusalHandler,
}

pub type ProofFuture = Pin<Box<dyn Future<Output = Option<ProvedHeaders>> + Send + 'static>>;
pub type RuntimeProof = Arc<dyn Fn(SecretString) -> ProofFuture + Send + Sync>;
pub type BlockedFuture = Pin<Box<dyn Future<Output = bool> + Send + 'static>>;
pub type RuntimeBlocked = Arc<dyn Fn() -> BlockedFuture + Send + Sync>;

#[derive(Clone)]
pub struct LogExportContext {
    pub bearer: RuntimeBearer,
    pub proof: RuntimeProof,
    pub client_setup: ClientSetup,
    pub export_allowed: fn() -> bool,
    pub console_url: fn() -> Option<String>,
    pub enrollment_blocked: RuntimeBlocked,
    pub client: String,
}

pub trait LogExportHooks: Send + Sync {
    fn prepare_client_log_folder(&self) {}
    fn attach(&self, options: InitOpts, context: &LogExportContext) -> InitOpts;
    fn start(&self, context: &LogExportContext);
    fn flush(&self, limit: Duration) -> FlushFuture;
}

pub fn prepare_then<T>(hooks: &dyn LogExportHooks, choose: impl FnOnce() -> T) -> T {
    hooks.prepare_client_log_folder();
    choose()
}

pub struct CommunityLogExportHooks;

impl LogExportHooks for CommunityLogExportHooks {
    fn attach(&self, options: InitOpts, _context: &LogExportContext) -> InitOpts {
        options
    }

    fn start(&self, _context: &LogExportContext) {}

    fn flush(&self, _limit: Duration) -> FlushFuture {
        Box::pin(std::future::ready(true))
    }
}

#[must_use]
pub fn client_identity() -> String {
    format!(
        "engine/{}; api={}; rev={}",
        ellmgate_product_version::current(),
        ellmgate_engine_api::version::API_VERSION,
        ellmgate_product_version::API_REVISION
    )
}

pub(crate) fn log_refusal(refusal: Refusal) -> LogRefusal {
    match refusal {
        Refusal::Revoked | Refusal::UserKeyRevoked => LogRefusal::Revoked,
        Refusal::Other
        | Refusal::UserKeyRejected
        | Refusal::EnrolledDeviceRequired
        | Refusal::DeviceNotRecognised => LogRefusal::Refused,
    }
}

pub(crate) fn refusal_handler(
    attached: Option<crate::enrollment::managed::AttachedProof>,
) -> RefusalHandler {
    Box::new(move |response: reqwest::Response| {
        Box::pin(async move {
            let refusal = crate::enrollment::managed::refusal(response, attached).await;
            let verdict = log_refusal(refusal);
            tracing::warn!(
                event = "log_export_refused",
                revoked = verdict == LogRefusal::Revoked,
                "the admin console refused a log batch; the batch was dropped"
            );
            verdict
        })
    })
}

fn runtime_bearer() -> Option<SecretString> {
    crate::provision::read_bearer().map(SecretString::from)
}

fn shipping_console() -> Option<crate::enrollment::console::AdminConsole> {
    crate::enrollment::console::resolve_admin_console_for(ConsoleConsumer::LogShipping)
        .ok()
        .flatten()
}

fn log_export_proof(bearer: SecretString) -> ProofFuture {
    Box::pin(async move {
        use secrecy::ExposeSecret;
        let console = shipping_console()?;
        let proof = crate::enrollment::proved::shipping_proof(
            &console,
            crate::enrollment::protocol::ProofPurpose::Logs,
            bearer.expose_secret(),
        )
        .await?;
        Some(ProvedHeaders {
            headers: proof.headers,
            on_refusal: refusal_handler(proof.attached),
        })
    })
}

fn log_export_blocked() -> BlockedFuture {
    Box::pin(async {
        match shipping_console() {
            Some(console) => {
                crate::enrollment::managed::revocation_state(&console).await
                    != RevocationState::Clear
            }
            None => false,
        }
    })
}

fn operational_log_console_url() -> Option<String> {
    crate::enrollment::console::console_url_for(ConsoleConsumer::LogShipping)
}

pub(crate) fn context() -> Result<LogExportContext, rustls::Error> {
    let tls = crate::network_trust::tls_config()?;
    Ok(LogExportContext {
        bearer: Arc::new(runtime_bearer),
        proof: Arc::new(log_export_proof),
        client_setup: Arc::new(move |builder| crate::network_proxy::apply(builder, &tls)),
        export_allowed: crate::config_get::managed_operational_log_export,
        console_url: operational_log_console_url,
        enrollment_blocked: Arc::new(log_export_blocked),
        client: client_identity(),
    })
}

static COMMUNITY: CommunityLogExportHooks = CommunityLogExportHooks;
static HOOKS: OnceLock<&'static dyn LogExportHooks> = OnceLock::new();

pub fn install(hooks: &'static dyn LogExportHooks) -> bool {
    HOOKS.set(hooks).is_ok()
}

pub fn hooks() -> &'static dyn LogExportHooks {
    HOOKS.get().copied().unwrap_or(&COMMUNITY)
}

#[cfg(test)]
#[path = "log_export_seam_tests.rs"]
mod tests;
