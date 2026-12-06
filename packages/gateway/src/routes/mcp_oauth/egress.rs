use std::net::{IpAddr, SocketAddr};

use thiserror::Error;
use url::Url;

use crate::providers::common::{is_metadata_hostname, is_metadata_ip};
use ellmgate_declarative::blocked_ip;

pub const ALLOW_PRIVATE_EGRESS_ENV: &str = "GATEWAY_MCP_OAUTH_ALLOW_PRIVATE_EGRESS";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Error)]
pub enum EgressRefusal {
    #[error("scheme not permitted")]
    Scheme,
    #[error("host not permitted")]
    Host,
    #[error("host resolves to a non-routable address")]
    InternalAddress,
    #[error("host does not resolve")]
    Unresolvable,
}

#[derive(Debug, Clone, Copy)]
pub struct EgressGuard {
    allow_private: bool,
    allow_cleartext: bool,
}

impl EgressGuard {
    #[must_use]
    pub const fn public_only() -> Self {
        Self {
            allow_private: false,
            allow_cleartext: false,
        }
    }

    #[must_use]
    pub fn from_env() -> Self {
        let opted_in = std::env::var(ALLOW_PRIVATE_EGRESS_ENV)
            .map(|raw| {
                matches!(
                    raw.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes"
                )
            })
            .unwrap_or(false);
        Self {
            allow_private: opted_in,
            allow_cleartext: opted_in,
        }
    }

    #[cfg(any(test, feature = "testing"))]
    #[must_use]
    pub const fn allowing_private() -> Self {
        Self {
            allow_private: true,
            allow_cleartext: true,
        }
    }

    pub async fn check(&self, url: &Url) -> Result<(), EgressRefusal> {
        self.check_with(url, crate::outbound::current()).await
    }

    pub async fn check_with(
        &self,
        url: &Url,
        network: &crate::outbound::OutboundNetwork,
    ) -> Result<(), EgressRefusal> {
        match self.admit(url, &crate::web::fetch::SystemResolver).await? {
            Admission::Pinned(_) => Ok(()),
            Admission::Unresolved if by_name_allowed(url, network) => Ok(()),
            Admission::Unresolved => Err(EgressRefusal::Unresolvable),
        }
    }

    pub async fn send(
        &self,
        builder: reqwest::RequestBuilder,
    ) -> Result<reqwest::Response, EgressSendError> {
        self.send_with(builder, crate::outbound::current()).await
    }

    pub async fn send_with(
        &self,
        builder: reqwest::RequestBuilder,
        network: &crate::outbound::OutboundNetwork,
    ) -> Result<reqwest::Response, EgressSendError> {
        self.send_with_resolver(builder, network, &crate::web::fetch::SystemResolver)
            .await
    }

    pub async fn send_with_resolver(
        &self,
        builder: reqwest::RequestBuilder,
        network: &crate::outbound::OutboundNetwork,
        resolver: &dyn crate::web::fetch::HostResolver,
    ) -> Result<reqwest::Response, EgressSendError> {
        self.send_within(builder, network, resolver, super::OUTBOUND_TIMEOUT)
            .await
    }

    pub async fn send_within(
        &self,
        builder: reqwest::RequestBuilder,
        network: &crate::outbound::OutboundNetwork,
        resolver: &dyn crate::web::fetch::HostResolver,
        deadline: std::time::Duration,
    ) -> Result<reqwest::Response, EgressSendError> {
        let request = builder.build().map_err(|_| EgressSendError::Transport)?;
        let url = request.url().clone();
        let admission = self
            .admit(&url, resolver)
            .await
            .map_err(EgressSendError::Refused)?;
        let route = network.route(&url);
        let sent = match (admission, route) {
            (Admission::Pinned(addresses), crate::outbound::Route::Proxy) => {
                crate::outbound::send_pinned(network, request, &addresses, deadline)
                    .await
                    .map_err(|_| EgressSendError::Transport)?
            }
            (Admission::Pinned(addresses), crate::outbound::Route::Direct) => {
                let host = url.host_str().ok_or(EgressSendError::Transport)?;
                network
                    .direct_client_builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .timeout(deadline)
                    .connect_timeout(super::OUTBOUND_CONNECT_TIMEOUT)
                    .resolve_to_addrs(
                        host.trim_start_matches('[').trim_end_matches(']'),
                        &addresses,
                    )
                    .build()
                    .map_err(|_| EgressSendError::Transport)?
                    .execute(request)
                    .await
                    .map_err(|_| EgressSendError::Transport)?
            }
            (Admission::Unresolved, _) if by_name_allowed(&url, network) => {
                crate::outbound::send_by_name(network, request, deadline)
                    .await
                    .map_err(|_| EgressSendError::Transport)?
            }
            (Admission::Unresolved, _) => {
                return Err(EgressSendError::Refused(EgressRefusal::Unresolvable));
            }
        };
        Ok(sent)
    }

    async fn admit(
        &self,
        url: &Url,
        resolver: &dyn crate::web::fetch::HostResolver,
    ) -> Result<Admission, EgressRefusal> {
        let cleartext = url.scheme() == "http";
        if url.scheme() != "https" && !(cleartext && self.allow_cleartext) {
            return Err(EgressRefusal::Scheme);
        }

        let host = url
            .host_str()
            .map(|h| h.trim_end_matches('.').to_ascii_lowercase())
            .filter(|h| !h.is_empty())
            .ok_or(EgressRefusal::Host)?;

        if is_metadata_hostname(&host) {
            return Err(EgressRefusal::Host);
        }

        let literal = host
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'))
            .unwrap_or(host.as_str());

        let port = url.port_or_known_default().unwrap_or(443);
        let resolved: Vec<SocketAddr> = match literal.parse::<IpAddr>() {
            Ok(ip) => vec![SocketAddr::new(ip, port)],
            Err(_) => match resolver.resolve(literal, port).await {
                Ok(found) => found,
                Err(_) => return Ok(Admission::Unresolved),
            },
        };

        if resolved.is_empty() {
            return Ok(Admission::Unresolved);
        }

        for address in &resolved {
            let ip = address.ip();
            if is_metadata_ip(&ip) {
                return Err(EgressRefusal::InternalAddress);
            }
            if !self.allow_private && blocked_ip(ip) {
                return Err(EgressRefusal::InternalAddress);
            }
        }

        Ok(Admission::Pinned(resolved))
    }
}

enum Admission {
    Pinned(Vec<SocketAddr>),
    Unresolved,
}

fn by_name_allowed(url: &Url, network: &crate::outbound::OutboundNetwork) -> bool {
    network.proxy_resolves_names()
        && network.route(url) == crate::outbound::Route::Proxy
        && url
            .host_str()
            .is_some_and(crate::outbound::name_may_go_to_proxy)
}

#[derive(Debug, Error)]
pub enum EgressSendError {
    #[error("egress refused: {0}")]
    Refused(EgressRefusal),
    #[error("the endpoint could not be reached")]
    Transport,
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;
    use crate::outbound::test_support::{Behaviour, ScratchFile, TestCa, TestProxy, TlsUpstream};
    use crate::outbound::{OutboundNetwork, OutboundSettings};

    fn proxied_through(proxy: &TestProxy, bundle: Option<&ScratchFile>) -> OutboundNetwork {
        OutboundNetwork::from_settings(&OutboundSettings {
            proxy: Some(proxy.url()),
            no_proxy: None,
            extra_ca_file: bundle.map(ScratchFile::path_str),
            proxy_resolves_names: None,
        })
        .unwrap()
    }

    struct VendorResolver(std::net::IpAddr);

    #[async_trait::async_trait]
    impl crate::web::fetch::HostResolver for VendorResolver {
        async fn resolve(&self, host: &str, port: u16) -> Result<Vec<SocketAddr>, String> {
            if host == "vendor.test" {
                Ok(vec![SocketAddr::new(self.0, port)])
            } else {
                Err(String::from("no answer"))
            }
        }
    }

    async fn stalled_vendor(behaviour: Behaviour) -> (TlsUpstream, TestProxy, ScratchFile, Url) {
        let ca = TestCa::new("Vendor Root");
        let upstream = TlsUpstream::start_with(&ca, "93.184.216.34", behaviour).await;
        let proxy = TestProxy::start(HashMap::from([(
            format!("93.184.216.34:{}", upstream.port),
            upstream.address(),
        )]))
        .await;
        let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
        let url = Url::parse(&format!("https://93.184.216.34:{}/token", upstream.port)).unwrap();
        (upstream, proxy, bundle, url)
    }

    #[tokio::test]
    async fn a_proxied_vendor_endpoint_that_never_answers_hits_the_deadline() {
        let (_upstream, proxy, bundle, url) = stalled_vendor(Behaviour::NeverAnswer).await;
        let started = std::time::Instant::now();
        let outcome = EgressGuard::public_only()
            .send_within(
                reqwest::Client::new().post(url),
                &proxied_through(&proxy, Some(&bundle)),
                &crate::web::fetch::SystemResolver,
                std::time::Duration::from_millis(400),
            )
            .await;
        assert!(matches!(outcome, Err(EgressSendError::Transport)));
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
    }

    #[tokio::test]
    async fn the_deadline_carries_over_into_reading_the_vendor_body() {
        let (_upstream, proxy, bundle, url) = stalled_vendor(Behaviour::HeadersThenStall).await;
        let started = std::time::Instant::now();
        let response = EgressGuard::public_only()
            .send_within(
                reqwest::Client::new().post(url),
                &proxied_through(&proxy, Some(&bundle)),
                &crate::web::fetch::SystemResolver,
                std::time::Duration::from_millis(400),
            )
            .await
            .expect("headers arrive");
        let body = crate::http_body_limit::read_body_capped(response, 1024).await;
        assert!(body.is_err());
        assert!(started.elapsed() < std::time::Duration::from_secs(3));
    }

    #[tokio::test]
    async fn direct_vendor_calls_connect_to_the_checked_address() {
        let ca = TestCa::new("Vendor Root");
        let upstream = TlsUpstream::start(&ca, "vendor.test").await;
        let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
        let network = OutboundNetwork::from_settings(&OutboundSettings {
            extra_ca_file: Some(bundle.path_str()),
            ..OutboundSettings::default()
        })
        .unwrap();
        let url = Url::parse(&format!("https://vendor.test:{}/token", upstream.port)).unwrap();
        let resolver = VendorResolver(std::net::IpAddr::from([127, 0, 0, 1]));

        let response = EgressGuard::allowing_private()
            .send_with_resolver(
                reqwest::Client::new().post(url.clone()),
                &network,
                &resolver,
            )
            .await
            .expect("pinned direct vendor call");

        assert_eq!(response.status(), 200);
        assert_eq!(
            upstream.request_lines(),
            vec![String::from("POST /token HTTP/1.1")]
        );
        let private = VendorResolver(std::net::IpAddr::from([10, 0, 0, 1]));
        let refused = EgressGuard::public_only()
            .send_with_resolver(reqwest::Client::new().post(url), &network, &private)
            .await;
        assert!(matches!(
            refused,
            Err(EgressSendError::Refused(EgressRefusal::InternalAddress))
        ));
    }

    #[tokio::test]
    async fn with_proxy_name_resolution_on_an_unresolvable_vendor_goes_to_the_proxy_by_name() {
        let ca = TestCa::new("Vendor Root");
        let upstream = TlsUpstream::start(&ca, "auth.mcp-vendor.test").await;
        let proxy = TestProxy::start(HashMap::from([(
            format!("auth.mcp-vendor.test:{}", upstream.port),
            upstream.address(),
        )]))
        .await;
        let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
        let network = OutboundNetwork::from_settings(&OutboundSettings {
            proxy: Some(proxy.url()),
            no_proxy: None,
            extra_ca_file: Some(bundle.path_str()),
            proxy_resolves_names: Some(String::from("true")),
        })
        .unwrap();
        let url = Url::parse(&format!(
            "https://auth.mcp-vendor.test:{}/.well-known/x",
            upstream.port
        ))
        .unwrap();

        assert_eq!(
            EgressGuard::public_only().check_with(&url, &network).await,
            Ok(())
        );
        for internal in ["https://db.internal/x", "https://intranet/x"] {
            assert_eq!(
                EgressGuard::public_only()
                    .check_with(&Url::parse(internal).unwrap(), &network)
                    .await,
                Err(EgressRefusal::Unresolvable),
                "{internal}"
            );
        }
        assert_eq!(
            EgressGuard::public_only()
                .check_with(&url, &proxied_through(&proxy, None))
                .await,
            Err(EgressRefusal::Unresolvable)
        );
        let response = EgressGuard::public_only()
            .send_with(reqwest::Client::new().get(url), &network)
            .await
            .expect("by-name vendor call");
        assert_eq!(response.status(), 200);
        assert_eq!(
            proxy.requests()[0].target,
            format!("auth.mcp-vendor.test:{}", upstream.port)
        );
    }

    #[tokio::test]
    async fn vendor_endpoints_the_gateway_cannot_resolve_are_refused_even_behind_the_proxy() {
        let url = Url::parse("https://auth.mcp-vendor.test/.well-known/x").unwrap();
        let guard = EgressGuard::public_only();
        assert_eq!(guard.check(&url).await, Err(EgressRefusal::Unresolvable));
        let proxy = TestProxy::start(HashMap::new()).await;
        let outcome = guard
            .send_with(
                reqwest::Client::new().get(url),
                &proxied_through(&proxy, None),
            )
            .await;
        assert!(matches!(
            outcome,
            Err(EgressSendError::Refused(EgressRefusal::Unresolvable))
        ));
        assert!(proxy.requests().is_empty());
    }

    #[tokio::test]
    async fn proxied_vendor_calls_connect_to_the_checked_address() {
        let ca = TestCa::new("Bank Inspection Root");
        let upstream = TlsUpstream::start(&ca, "93.184.216.34").await;
        let proxy = TestProxy::start(HashMap::from([(
            format!("93.184.216.34:{}", upstream.port),
            upstream.address(),
        )]))
        .await;
        let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
        let url = Url::parse(&format!("https://93.184.216.34:{}/token", upstream.port)).unwrap();

        let response = EgressGuard::public_only()
            .send_with(
                reqwest::Client::new()
                    .post(url)
                    .form(&[("grant_type", "x")]),
                &proxied_through(&proxy, Some(&bundle)),
            )
            .await
            .expect("pinned vendor call");

        assert_eq!(response.status(), 200);
        assert_eq!(
            proxy.requests()[0].target,
            format!("93.184.216.34:{}", upstream.port)
        );
        assert_eq!(
            upstream.request_lines(),
            vec![String::from("POST /token HTTP/1.1")]
        );
    }

    #[tokio::test]
    async fn proxied_checks_keep_the_literal_and_cleartext_refusals() {
        let guard = EgressGuard::allowing_private();
        assert_eq!(
            guard
                .check(&Url::parse("https://169.254.169.254/x").unwrap())
                .await,
            Err(EgressRefusal::InternalAddress)
        );
        assert_eq!(
            EgressGuard::public_only()
                .check(&Url::parse("https://[fd00::1]/x").unwrap())
                .await,
            Err(EgressRefusal::InternalAddress)
        );
    }

    #[tokio::test]
    async fn public_https_is_permitted() {
        let guard = EgressGuard::public_only();
        assert!(
            guard
                .check(&Url::parse("https://example.com/.well-known/x").unwrap())
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn ipv4_mapped_loopback_is_refused() {
        let guard = EgressGuard::public_only();
        assert_eq!(
            guard
                .check(&Url::parse("https://[::ffff:127.0.0.1]/x").unwrap())
                .await,
            Err(EgressRefusal::InternalAddress)
        );
    }

    #[tokio::test]
    async fn metadata_ipv6_endpoint_is_refused_even_when_private_is_allowed() {
        let guard = EgressGuard::allowing_private();
        assert_eq!(
            guard
                .check(&Url::parse("https://[fd00:ec2::254]/latest").unwrap())
                .await,
            Err(EgressRefusal::InternalAddress)
        );
    }
}
