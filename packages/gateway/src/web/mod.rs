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
    install_search_service(category_pack_dir, || {
        WebService::new(search_url, fetch::Fetcher::new())
    })
}

pub(crate) fn install_configured(
    search_url: Option<String>,
    category_pack_dir: Option<&Path>,
    transport: &searxng::SearchTransport,
) -> Result<Arc<WebService>, WebError> {
    let client = transport.client()?;
    Ok(install_search_service(category_pack_dir, || {
        WebService::with_search_client(search_url, fetch::Fetcher::new(), Some(client))
    }))
}

fn install_search_service(
    category_pack_dir: Option<&Path>,
    build: impl FnOnce() -> WebService,
) -> Arc<WebService> {
    SERVICE
        .get_or_init(|| {
            Arc::new(build().with_category_packs(CategoryPacks::from_override(category_pack_dir)))
        })
        .clone()
}

pub fn service() -> Arc<WebService> {
    SERVICE
        .get_or_init(|| {
            let url = std::env::var(WEB_SEARCH_URL_ENV)
                .ok()
                .filter(|url| !url.trim().is_empty());
            let client = match searxng::SearchTransport::from_env(url.as_deref()) {
                Ok(transport) => transport.client().ok(),
                Err(error) => {
                    tracing::warn!(%error, "the search index transport configuration is invalid");
                    None
                }
            };
            Arc::new(
                WebService::with_search_client(url, fetch::Fetcher::new(), client)
                    .with_category_packs(CategoryPacks::from_env()),
            )
        })
        .clone()
}
