use std::sync::Arc;

use axum::Router;

use crate::AppState;
use crate::auth::ExpectedCredentials;
use crate::origin_guard::AllowedOrigins;

pub(crate) struct ServeSecurity {
    pub(crate) credentials: ExpectedCredentials,
    pub(crate) origins: Arc<AllowedOrigins>,
    pub(crate) trusted_transport: bool,
}

pub(crate) fn secured(
    routes: Router<AppState>,
    state: AppState,
    security: ServeSecurity,
) -> Router {
    routes
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::bootstrap::middleware,
        ))
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::runtime_auth::guard_storage,
        ))
        .layer(axum::middleware::from_fn(
            crate::api_v1::middleware::handshake,
        ))
        .layer(axum::middleware::from_fn_with_state(
            security.credentials,
            crate::auth::require_credentials,
        ))
        .layer(axum::middleware::from_fn_with_state(
            security.origins,
            crate::origin_guard::guard,
        ))
        .layer(axum::middleware::from_fn(
            crate::api_v1::envelope::envelope_errors,
        ))
        .layer(axum::middleware::from_fn(
            crate::api_v1::middleware::response_headers,
        ))
        .layer(axum::middleware::from_fn(
            crate::api_v1::correlation::correlate,
        ))
        .layer(axum::middleware::from_fn(log_request))
        .layer(axum::Extension(crate::runtime_auth::TrustedLocalTransport(
            security.trusted_transport,
        )))
        .with_state(state)
}

async fn log_request(
    request: axum::extract::Request,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let started = std::time::Instant::now();
    let response = next.run(request).await;
    tracing::debug!(
        method = %method,
        path = %path,
        status = response.status().as_u16(),
        elapsed_ms = started.elapsed().as_millis() as u64,
        "request"
    );
    response
}

#[cfg(any(test, feature = "testing"))]
pub mod testing {
    use std::path::Path;

    use anyhow::Result;
    use axum::Router;

    use super::{ServeSecurity, secured};
    use crate::AppState;
    use crate::auth::ExpectedCredentials;
    use crate::origin_guard::AllowedOrigins;
    use crate::serve_credential::GeneratedCredential;

    pub fn tcp_router(
        state: AppState,
        port: u16,
        basic_credentials: &str,
        configured_origins: Option<&str>,
    ) -> Result<Router> {
        let security = ServeSecurity {
            credentials: ExpectedCredentials::exactly(basic_credentials.to_string()),
            origins: AllowedOrigins::for_engine(Some(port), configured_origins)?.shared(),
            trusted_transport: true,
        };
        Ok(secured(crate::api_v1::v1_routes(), state, security)
            .layer(axum::middleware::from_fn(crate::auth::guard_host)))
    }

    pub fn publish_generated_credential(file: &Path, url: &str) -> Result<()> {
        crate::serve_credential::publish(file, url, &GeneratedCredential::generate()?)
    }

    pub fn credential_file_name() -> &'static str {
        crate::serve_credential::FILE_NAME
    }
}
