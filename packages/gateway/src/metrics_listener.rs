use std::net::SocketAddr;

use anyhow::{Context, Result};
use axum::http::{HeaderValue, header};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::state::AppState;

pub struct MetricsListener {
    stop: CancellationToken,
    serving: JoinHandle<()>,
}

impl MetricsListener {
    pub async fn bind(addr: SocketAddr, state: AppState) -> Result<Self> {
        let listener = tokio::net::TcpListener::bind(addr)
            .await
            .with_context(|| format!("bind the metrics listener {addr}"))?;
        tracing::info!(%addr, "gateway metrics listening");
        let app = crate::routes::metrics_router()
            .with_state(state)
            .layer(axum::middleware::from_fn(
                crate::error_envelope::envelope_errors,
            ))
            .layer(SetResponseHeaderLayer::overriding(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            ))
            .layer(SetResponseHeaderLayer::overriding(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            ));
        let stop = CancellationToken::new();
        let stopped = stop.clone();
        let serving = tokio::spawn(async move {
            let served = axum::serve(listener, app)
                .with_graceful_shutdown(async move { stopped.cancelled().await })
                .await;
            if let Err(error) = served {
                tracing::error!(%error, "the gateway metrics listener stopped");
            }
        });
        Ok(Self { stop, serving })
    }

    pub async fn stop(self) {
        self.stop.cancel();
        if let Err(error) = self.serving.await {
            tracing::warn!(%error, "the gateway metrics listener did not stop cleanly");
        }
    }
}
