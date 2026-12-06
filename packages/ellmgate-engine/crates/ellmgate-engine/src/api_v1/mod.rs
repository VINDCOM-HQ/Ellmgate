use axum::Router;
use axum::extract::DefaultBodyLimit;
use axum::routing::{MethodFilter, MethodRouter};
use ellmgate_engine_api::version::{
    API_VERSION, ApiLevel, BuildInfo, ClientApiRange, Edition, EngineVersionInfo, PRODUCT_NAME,
    ReleaseChannel,
};

use crate::AppState;
use crate::route_catalog::{ROUTES, RouteSpec, Verb};

pub(crate) mod body;
pub mod correlation;
pub mod envelope;
pub(crate) mod events;
pub(crate) mod extract;
pub(crate) mod idempotency;
pub(crate) mod map;
pub mod middleware;
pub(crate) mod page_size;
mod routes;
pub(crate) mod turn_error;
pub mod workspace_header;

pub(crate) const API_REVISION: u32 = ellmgate_product_version::API_REVISION;

pub(crate) fn version_info() -> EngineVersionInfo {
    EngineVersionInfo {
        product: PRODUCT_NAME.to_string(),
        version: ellmgate_product_version::current().to_string(),
        edition: match crate::extensions::edition() {
            "enterprise" => Edition::Enterprise,
            _ => Edition::Community,
        },
        build: BuildInfo {
            channel: match ellmgate_product_version::channel() {
                "stable" => ReleaseChannel::Stable,
                "beta" => ReleaseChannel::Beta,
                _ => ReleaseChannel::Dev,
            },
            commit: option_env!("ELLMGATE_BUILD_COMMIT").map(str::to_string),
            date: option_env!("ELLMGATE_BUILD_DATE").map(str::to_string),
        },
        api: ApiLevel {
            version: API_VERSION,
            revision: API_REVISION,
        },
        client_api: ClientApiRange {
            min: ellmgate_product_version::CLIENT_API.min,
            max: ellmgate_product_version::CLIENT_API.max,
        },
    }
}

const fn filter(verb: Verb) -> MethodFilter {
    match verb {
        Verb::Get => MethodFilter::GET,
        Verb::Post => MethodFilter::POST,
        Verb::Put => MethodFilter::PUT,
        Verb::Patch => MethodFilter::PATCH,
        Verb::Delete => MethodFilter::DELETE,
    }
}

fn routed(spec: &RouteSpec) -> Option<MethodRouter<AppState>> {
    let handler = routes::handler(spec.operation_id, filter(spec.verb))?;
    let limited = match spec.body_limit {
        Some(limit) => handler.layer(DefaultBodyLimit::max(limit)),
        None => handler,
    };
    let revoking = if spec.revoke_approvals_after {
        limited.layer(axum::middleware::from_fn(
            crate::permission::revoke_approvals_after,
        ))
    } else {
        limited
    };
    Some(if spec.idempotent {
        revoking.layer(axum::middleware::from_fn_with_state(
            idempotency::Scope::new(spec.operation_id, spec.body_limit),
            idempotency::honour,
        ))
    } else {
        revoking
    })
}

pub(crate) fn v1_routes() -> Router<AppState> {
    ROUTES
        .iter()
        .filter_map(|spec| routed(spec).map(|handler| (spec.path, handler)))
        .fold(Router::new(), |router, (path, handler)| {
            router.route(path, handler)
        })
        .route_layer(axum::middleware::from_fn(crate::ids::guard))
        .fallback(middleware::unmatched)
}

pub fn bot_worker_operation(method: &axum::http::Method, path: &str) -> Option<&'static str> {
    crate::route_catalog::bot_worker_operation(method, path)
}

pub fn bot_worker_operations() -> Vec<&'static str> {
    crate::route_catalog::bot_worker_operations()
}

pub fn bot_worker_routes() -> Router<AppState> {
    ROUTES
        .iter()
        .filter(|spec| spec.bot_worker)
        .filter_map(|spec| routed(spec).map(|handler| (spec.path, handler)))
        .fold(Router::new(), |router, (path, handler)| {
            router.route(path, handler)
        })
        .route_layer(axum::middleware::from_fn(crate::ids::guard))
        .fallback(middleware::unmatched)
}

#[cfg(test)]
pub(crate) fn unrouted_operations() -> Vec<&'static str> {
    ROUTES
        .iter()
        .filter(|spec| routes::handler(spec.operation_id, filter(spec.verb)).is_none())
        .map(|spec| spec.operation_id)
        .collect()
}

#[cfg(test)]
#[path = "http_tests.rs"]
mod tests;
