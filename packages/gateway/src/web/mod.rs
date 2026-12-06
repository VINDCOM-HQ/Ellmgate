pub mod category_pack;
pub mod client_events;
pub mod error;
pub mod event_delivery;
pub mod event_detail;
pub mod event_host;
pub mod events;
pub mod extract;
pub mod fetch;
pub mod governance;
pub mod health;
pub mod pdf;
#[cfg(any(test, feature = "testing"))]
pub mod pdf_fixture;
pub mod policy;
pub mod render;
pub mod request;
pub mod searxng;
pub mod searxng_wire;
pub mod service;
pub mod structured;
#[cfg(any(test, feature = "testing"))]
pub mod test_admin;
pub mod text;
pub mod tool_args;
pub mod worker;

use std::path::Path;
use std::sync::{Arc, OnceLock};

use category_pack::CategoryPacks;

pub use error::WebError;
pub use service::{WebCaller, WebService};

pub const WEB_SEARCH_URL_ENV: &str = "GATEWAY_WEB_SEARCH_URL";

static SERVICE: OnceLock<Arc<WebService>> = OnceLock::new();

pub fn install(search_url: Option<String>, category_pack_dir: Option<&Path>) -> Arc<WebService> {
    SERVICE
        .get_or_init(|| {
            Arc::new(
                WebService::new(search_url, fetch::Fetcher::new())
                    .with_category_packs(CategoryPacks::from_override(category_pack_dir)),
            )
        })
        .clone()
}

pub fn service() -> Arc<WebService> {
    SERVICE
        .get_or_init(|| {
            Arc::new(
                WebService::new(
                    std::env::var(WEB_SEARCH_URL_ENV).ok(),
                    fetch::Fetcher::new(),
                )
                .with_category_packs(CategoryPacks::from_env()),
            )
        })
        .clone()
}
