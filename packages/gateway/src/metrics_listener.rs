use std::ffi::OsString;
use std::net::SocketAddr;

use anyhow::{Context, Result, ensure};
use axum::http::{HeaderValue, header};
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::CancellationToken;
use tower_http::set_header::SetResponseHeaderLayer;

use crate::state::AppState;

const METRICS_TLS_CERT: &str = "GATEWAY_METRICS_TLS_CERT_FILE";
const METRICS_TLS_KEY: &str = "GATEWAY_METRICS_TLS_KEY_FILE";

fn metrics_tls(
    addr: SocketAddr,
    cert: Option<OsString>,
    key: Option<OsString>,
    development: bool,
) -> Result<Option<TlsAcceptor>> {
    ensure!(
        cert.is_some() == key.is_some(),
        "set both {METRICS_TLS_CERT} and {METRICS_TLS_KEY} for metrics TLS"
    );
    ensure!(
        cert.is_some() || (development && addr.ip().is_loopback()),
        "metrics require {METRICS_TLS_CERT} and {METRICS_TLS_KEY} outside explicit loopback development"
    );
    crate::inbound_tls::configured(cert, key).context("configure metrics TLS")
}

pub struct MetricsListener {
    stop: CancellationToken,
    serving: JoinHandle<()>,
}

impl MetricsListener {
    pub async fn bind(addr: SocketAddr, state: AppState) -> Result<Self> {
        let tls = metrics_tls(
            addr,
            std::env::var_os(METRICS_TLS_CERT),
            std::env::var_os(METRICS_TLS_KEY),
            gateway_core::transport_policy::development(),
        )?;
        let listener = tokio::net::TcpListener::bind(addr)
            .await
            .with_context(|| format!("bind the metrics listener {addr}"))?;
        tracing::info!(%addr, tls = tls.is_some(), "gateway metrics listening");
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
        Ok(Self::start(listener, tls, app))
    }

    fn start(
        listener: tokio::net::TcpListener,
        tls: Option<TlsAcceptor>,
        app: axum::Router,
    ) -> Self {
        let stop = CancellationToken::new();
        let stopped = stop.clone();
        let serving = tokio::spawn(async move {
            let shutdown = stopped.cancelled_owned();
            let served = match tls {
                Some(tls) => crate::inbound_tls::serve(listener, tls, app, shutdown).await,
                None => {
                    axum::serve(listener, app)
                        .with_graceful_shutdown(shutdown)
                        .await
                }
            };
            if let Err(error) = served {
                tracing::error!(%error, "the gateway metrics listener stopped");
            }
        });
        Self { stop, serving }
    }

    pub async fn stop(self) {
        self.stop.cancel();
        if let Err(error) = self.serving.await {
            tracing::warn!(%error, "the gateway metrics listener did not stop cleanly");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plaintext_metrics_require_loopback_and_no_tls_options() {
        for value in ["127.0.0.1:9464", "[::1]:9464"] {
            let addr = value.parse().unwrap();
            assert!(metrics_tls(addr, None, None, false).is_err());
            assert!(metrics_tls(addr, None, None, true).unwrap().is_none());
            assert!(metrics_tls(addr, Some("".into()), None, true).is_err());
            assert!(metrics_tls(addr, None, Some("".into()), true).is_err());
            assert!(metrics_tls(addr, Some("".into()), Some("".into()), true).is_err());
        }
        for value in ["0.0.0.0:9464", "[::]:9464", "192.0.2.1:9464"] {
            assert!(metrics_tls(value.parse().unwrap(), None, None, true).is_err());
        }
    }
    #[tokio::test]
    async fn tls_scrape_requires_the_expected_ca_and_name_and_refuses_http() {
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        let pair = rcgen::generate_simple_self_signed(vec!["localhost".into()]).unwrap();
        let dir =
            std::env::temp_dir().join(format!("gateway-metrics-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let cert = dir.join("chain.pem");
        let key = dir.join("key.pem");
        std::fs::write(&cert, pair.cert.pem()).unwrap();
        std::fs::write(&key, pair.signing_key.serialize_pem()).unwrap();
        let tls = metrics_tls(
            addr,
            Some(cert.into_os_string()),
            Some(key.into_os_string()),
            false,
        )
        .unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        let app =
            axum::Router::new().route("/metrics", axum::routing::get(|| async { "fixture 1" }));
        let server = MetricsListener::start(tcp, tls, app);
        let client = |trust_fixture: bool| {
            let mut client = reqwest::Client::builder()
                .no_proxy()
                .tls_built_in_root_certs(false)
                .timeout(std::time::Duration::from_secs(3))
                .resolve("localhost", addr);
            if trust_fixture {
                client = client
                    .add_root_certificate(reqwest::Certificate::from_der(pair.cert.der()).unwrap());
            }
            client.build().unwrap()
        };
        let url = format!("https://localhost:{}/metrics", addr.port());
        assert_eq!(
            client(true)
                .get(&url)
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap(),
            "fixture 1"
        );
        assert!(client(false).get(&url).send().await.is_err());
        assert!(
            client(true)
                .get(format!("https://{addr}/metrics"))
                .send()
                .await
                .is_err()
        );
        assert!(
            client(true)
                .get(format!("http://{addr}/metrics"))
                .send()
                .await
                .is_err()
        );
        server.stop().await;
    }
}
