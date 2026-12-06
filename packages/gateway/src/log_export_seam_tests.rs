use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;
use crate::extensions::community;

#[test]
fn the_community_gateway_attaches_no_shipping_layer() {
    assert!(community().log_shipper.is_none());
    assert!(shipping_layer(&community()).is_none());
}

#[tokio::test]
async fn the_community_gateway_has_nothing_to_flush() {
    assert!(flush(&community(), Duration::ZERO).await);
}

struct CountingShipper {
    layers: AtomicUsize,
}

struct SilentLayer;

impl Layer<Registry> for SilentLayer {}

impl LogShippingExtension for CountingShipper {
    fn layer(&self) -> ShippingLayer {
        self.layers.fetch_add(1, Ordering::SeqCst);
        Box::new(SilentLayer)
    }

    fn start(&self, _config: &Config) -> bool {
        true
    }

    fn flush(&self, _limit: Duration) -> BoxFuture<'static, bool> {
        Box::pin(std::future::ready(false))
    }
}

static COUNTING: CountingShipper = CountingShipper {
    layers: AtomicUsize::new(0),
};

#[tokio::test]
async fn an_installed_shipper_supplies_the_layer_and_the_flush() {
    let extensions = Extensions {
        log_shipper: Some(&COUNTING),
        ..community()
    };
    assert!(shipping_layer(&extensions).is_some());
    assert_eq!(COUNTING.layers.load(Ordering::SeqCst), 1);
    assert!(!flush(&extensions, Duration::ZERO).await);
}

#[test]
fn the_gateway_identifies_itself_in_the_house_client_grammar() {
    assert_eq!(
        client_identity(),
        format!(
            "gateway/{}; api=1; rev={}",
            ellmgate_product_version::current(),
            ellmgate_product_version::API_REVISION
        )
    );
}
