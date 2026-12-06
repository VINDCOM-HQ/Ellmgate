use std::path::Path;

use ellmgate_platform_log::{
    Applied, LevelHandle, ManagedLevel, ManagedLogging, RedactingMakeWriter, Retention, SizedRoller,
};
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, Layer, Registry, fmt};

use crate::trusted_issuers::model::WireLogging;

pub const LOG_FILE_NAME: &str = "gateway.log";

type BoxedLayer = Box<dyn Layer<Registry> + Send + Sync>;

#[must_use]
pub fn bootstrap_directive(rust_log: Option<&str>, configured: &str) -> String {
    rust_log
        .map(str::trim)
        .filter(|directive| !directive.is_empty() && EnvFilter::try_new(directive).is_ok())
        .or_else(|| Some(configured.trim()).filter(|level| EnvFilter::try_new(level).is_ok()))
        .unwrap_or("info")
        .to_string()
}

const fn managed_level(level: ellmgate_engine_config::LogLevel) -> ManagedLevel {
    match level {
        ellmgate_engine_config::LogLevel::Error => ManagedLevel::Error,
        ellmgate_engine_config::LogLevel::Warn => ManagedLevel::Warn,
        ellmgate_engine_config::LogLevel::Info => ManagedLevel::Info,
        ellmgate_engine_config::LogLevel::Debug => ManagedLevel::Debug,
    }
}

#[must_use]
pub fn managed_logging(logging: &WireLogging) -> ManagedLogging {
    ManagedLogging {
        level: managed_level(logging.level),
        debug_until: logging
            .debug_until
            .as_ref()
            .and_then(|until| ellmgate_platform_log::parse_utc_timestamp(until.as_str())),
    }
}

pub fn apply_trusted(handle: &LevelHandle, logging: Option<&WireLogging>) -> Applied {
    handle.apply(logging.map(managed_logging))
}

pub fn apply_from_trust_document(logging: Option<&WireLogging>) -> Applied {
    apply_trusted(&ellmgate_platform_log::active_level(), logging)
}

fn file_layer(log_dir: &Path) -> Result<BoxedLayer, std::io::ErrorKind> {
    SizedRoller::open(log_dir, LOG_FILE_NAME, Retention::default())
        .map(|roller| {
            fmt::layer()
                .json()
                .with_target(true)
                .with_level(true)
                .with_writer(RedactingMakeWriter::new(roller))
                .boxed()
        })
        .map_err(|error| error.kind())
}

pub fn init_tracing(configured_level: &str) -> LevelHandle {
    let bootstrap =
        bootstrap_directive(std::env::var("RUST_LOG").ok().as_deref(), configured_level);
    let (filter, handle) = ellmgate_platform_log::reloadable_filter(&bootstrap, true);
    let stdout_layer: BoxedLayer = fmt::layer()
        .json()
        .with_target(true)
        .with_level(true)
        .with_writer(RedactingMakeWriter::new(std::io::stdout))
        .boxed();
    let log_dir = std::env::var("GATEWAY_LOG_DIR").unwrap_or_else(|_| "logs".into());
    let file = file_layer(Path::new(&log_dir));
    let file_problem = file.as_ref().err().copied();
    let local: Vec<BoxedLayer> = std::iter::once(stdout_layer).chain(file.ok()).collect();
    let shipping = crate::log_export_seam::shipping_layer(crate::extensions::current()).map(
        |layer| -> BoxedLayer {
            layer
                .with_filter(tracing::level_filters::LevelFilter::INFO)
                .boxed()
        },
    );
    let layers: Vec<BoxedLayer> = std::iter::once(local.with_filter(filter).boxed())
        .chain(shipping)
        .collect();
    if tracing_subscriber::registry()
        .with(layers)
        .try_init()
        .is_ok()
    {
        ellmgate_platform_log::set_active_level(handle.clone());
    }
    if let Some(kind) = file_problem {
        tracing::warn!(
            ?kind,
            "the gateway log file is unavailable; logging to stdout only"
        );
    }
    handle
}

#[cfg(test)]
#[path = "log_level_tests.rs"]
mod tests;
