use std::time::Duration;

use tracing_subscriber::{Layer, Registry};

use crate::config::Config;
use crate::extensions::{BoxFuture, Extensions};

pub type ShippingLayer = Box<dyn Layer<Registry> + Send + Sync>;

pub trait LogShippingExtension: Send + Sync {
    fn layer(&self) -> ShippingLayer;
    fn start(&self, config: &Config) -> bool;
    fn flush(&self, limit: Duration) -> BoxFuture<'static, bool>;
}

#[must_use]
pub fn client_identity() -> String {
    format!(
        "gateway/{}; api={}; rev={}",
        ellmgate_product_version::current(),
        ellmgate_engine_api::version::API_VERSION,
        ellmgate_product_version::API_REVISION
    )
}

#[must_use]
pub fn shipping_layer(extensions: &Extensions) -> Option<ShippingLayer> {
    extensions.log_shipper.map(LogShippingExtension::layer)
}

pub fn start(extensions: &Extensions, config: &Config) -> bool {
    extensions
        .log_shipper
        .is_some_and(|shipper| shipper.start(config))
}

pub async fn flush(extensions: &Extensions, limit: Duration) -> bool {
    match extensions.log_shipper {
        Some(shipper) => shipper.flush(limit).await,
        None => true,
    }
}

#[cfg(test)]
#[path = "log_export_seam_tests.rs"]
mod tests;
