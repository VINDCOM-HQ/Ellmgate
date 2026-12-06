use aws_smithy_http_client::proxy::ProxyConfig;
use aws_smithy_http_client::tls::rustls_provider::CryptoMode;
use aws_smithy_http_client::tls::{Provider, TlsContext, TrustStore};
use aws_smithy_http_client::{Builder, ConnectorBuilder};
use aws_smithy_runtime_api::client::http::SharedHttpClient;

use super::{OutboundError, OutboundNetwork};

impl OutboundNetwork {
    pub fn aws_http_client(&self) -> Result<SharedHttpClient, OutboundError> {
        let tls = self.aws_tls_context()?;
        let proxy = self.aws_proxy_config()?;
        Ok(
            Builder::new().build_with_connector_fn(move |settings, runtime_components| {
                let mut connector = ConnectorBuilder::default()
                    .tls_provider(Provider::Rustls(CryptoMode::AwsLc))
                    .tls_context(tls.clone());
                connector.set_connector_settings(settings.cloned());
                if let Some(components) = runtime_components {
                    connector.set_sleep_impl(components.sleep_impl());
                }
                connector.set_proxy_config(Some(proxy.clone()));
                connector.build()
            }),
        )
    }

    fn aws_tls_context(&self) -> Result<TlsContext, OutboundError> {
        let trust = self
            .inner
            .roots
            .pems()
            .iter()
            .fold(TrustStore::default(), |store, pem| {
                store.with_pem_certificate(pem.clone())
            });
        TlsContext::builder()
            .with_trust_store(trust)
            .build()
            .map_err(|_| OutboundError::ClientBuild)
    }

    fn aws_proxy_config(&self) -> Result<ProxyConfig, OutboundError> {
        let Some(proxy) = &self.inner.proxy else {
            return Ok(ProxyConfig::disabled());
        };
        let config = ProxyConfig::all(proxy.address_without_credentials().as_str())
            .map_err(|_| OutboundError::ProxyUrlInvalid)?
            .no_proxy(self.inner.bypass.rules_string());
        Ok(match proxy.credentials() {
            Some((username, password)) => config.with_basic_auth(username, password),
            None => config,
        })
    }
}
