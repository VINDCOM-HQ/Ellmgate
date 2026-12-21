use aws_smithy_http_client::proxy::ProxyConfig;
use aws_smithy_http_client::tls::rustls_provider::CryptoMode;
use aws_smithy_http_client::tls::{Provider, TlsContext, TrustStore};
use aws_smithy_http_client::{Builder, ConnectorBuilder};
use aws_smithy_runtime_api::client::http::{
    HttpClient, HttpConnector, HttpConnectorFuture, SharedHttpClient, SharedHttpConnector,
    http_client_fn,
};
use aws_smithy_runtime_api::client::orchestrator::HttpRequest;
use aws_smithy_runtime_api::client::result::ConnectorError;

use super::{OutboundError, OutboundNetwork};

impl OutboundNetwork {
    pub fn aws_http_client(&self) -> Result<SharedHttpClient, OutboundError> {
        let tls = self.aws_tls_context()?;
        let proxy = self.aws_proxy_config()?;
        let client = Builder::new().build_with_connector_fn(move |settings, runtime_components| {
            let mut connector = ConnectorBuilder::default()
                .tls_provider(Provider::Rustls(CryptoMode::AwsLc))
                .tls_context(tls.clone());
            connector.set_connector_settings(settings.cloned());
            if let Some(components) = runtime_components {
                connector.set_sleep_impl(components.sleep_impl());
            }
            connector.set_proxy_config(Some(proxy.clone()));
            connector.build()
        });
        Ok(http_client_fn(move |settings, components| {
            SharedHttpConnector::new(SecureConnector {
                inner: client.http_connector(settings, components),
                development: gateway_core::transport_policy::development(),
            })
        }))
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

#[derive(Debug)]
struct SecureConnector {
    inner: SharedHttpConnector,
    development: bool,
}

impl HttpConnector for SecureConnector {
    fn call(&self, request: HttpRequest) -> HttpConnectorFuture {
        if !self.development
            && !reqwest::Url::parse(request.uri()).is_ok_and(|url| url.scheme() == "https")
        {
            return HttpConnectorFuture::ready(Err(ConnectorError::user(
                "AWS connections require HTTPS outside explicit development".into(),
            )));
        }
        self.inner.call(request)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Debug)]
    struct UnreachableConnector;

    impl HttpConnector for UnreachableConnector {
        fn call(&self, _: HttpRequest) -> HttpConnectorFuture {
            panic!("plaintext request reached the network connector")
        }
    }

    #[tokio::test]
    async fn production_aws_refuses_plaintext_before_network_dispatch() {
        let connector = SecureConnector {
            inner: SharedHttpConnector::new(UnreachableConnector),
            development: false,
        };
        let mut request = HttpRequest::new(aws_smithy_types::body::SdkBody::empty());
        request.set_uri("http://127.0.0.1:9").unwrap();
        assert!(connector.call(request).await.is_err());
    }
}
