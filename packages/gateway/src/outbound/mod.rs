mod aws;
mod bypass;
mod pinned;
mod trust;

#[cfg(test)]
mod guard_tests;
#[cfg(test)]
#[path = "pinned_tests.rs"]
mod pinned_tests;
#[cfg(test)]
pub(crate) mod test_support;
#[cfg(test)]
#[path = "outbound_tests.rs"]
mod tests;

use std::sync::{Arc, OnceLock};

use once_cell::sync::Lazy;

use bypass::{Bypass, normalised_host};
pub use pinned::{PinnedError, send_by_name, send_pinned};
pub(crate) use trust::ExtraRoots;

pub const PROXY_ENV: &str = "GATEWAY_OUTBOUND_PROXY";
pub const NO_PROXY_ENV: &str = "GATEWAY_OUTBOUND_NO_PROXY";
pub const EXTRA_CA_FILE_ENV: &str = "GATEWAY_EXTRA_CA_FILE";
pub const PROXY_RESOLVES_NAMES_ENV: &str = "GATEWAY_OUTBOUND_PROXY_RESOLVES_NAMES";
const AMBIENT_PROXY_ENVS: [&str; 6] = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
];

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OutboundError {
    #[error("{PROXY_ENV} must be an absolute proxy URL such as https://proxy.internal:8443")]
    ProxyUrlInvalid,
    #[error("{PROXY_ENV} requires https:// outside explicit development; refused scheme {0}")]
    ProxyScheme(String),
    #[error(
        "{PROXY_ENV} must name only the proxy host and port, without a path, query or fragment"
    )]
    ProxyUrlExtra,
    #[error(
        "{NO_PROXY_ENV} is set but {PROXY_ENV} is not; set the proxy or remove the bypass list"
    )]
    BypassWithoutProxy,
    #[error(
        "{NO_PROXY_ENV} entry \"{0}\" is not a host name, domain, IP address or CIDR range (ports, paths and schemes are not allowed)"
    )]
    BypassEntry(String),
    #[error("{EXTRA_CA_FILE_ENV}: {path} does not exist, is not a file or cannot be read")]
    CaUnreadable { path: String },
    #[error("{EXTRA_CA_FILE_ENV}: {path} is larger than the 4 MiB limit for a CA bundle")]
    CaTooLarge { path: String },
    #[error("{EXTRA_CA_FILE_ENV}: {path} is not a valid PEM file")]
    CaNotPem { path: String },
    #[error("{EXTRA_CA_FILE_ENV}: {path} contains no PEM CERTIFICATE blocks")]
    CaEmpty { path: String },
    #[error(
        "{EXTRA_CA_FILE_ENV}: {path} contains a private key; supply only the CA certificates and keep the key off the gateway"
    )]
    CaPrivateKey { path: String },
    #[error(
        "{EXTRA_CA_FILE_ENV}: block {position} in {path} is not a CERTIFICATE; supply only PEM CERTIFICATE blocks"
    )]
    CaUnsupportedBlock { path: String, position: usize },
    #[error(
        "{EXTRA_CA_FILE_ENV}: certificate {position} in {path} is not a valid X.509 certificate"
    )]
    CaCertificateInvalid { path: String, position: usize },
    #[error("{PROXY_RESOLVES_NAMES_ENV} must be true or false")]
    ResolvesNamesInvalid,
    #[error("{PROXY_RESOLVES_NAMES_ENV} is on but {PROXY_ENV} is not set")]
    ResolvesNamesWithoutProxy,
    #[error(
        "the outbound HTTP client could not be built with the configured {PROXY_ENV} and {EXTRA_CA_FILE_ENV}"
    )]
    ClientBuild,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Route {
    Direct,
    Proxy,
}

#[derive(Debug, Clone, Default)]
pub struct OutboundSettings {
    pub proxy: Option<String>,
    pub no_proxy: Option<String>,
    pub extra_ca_file: Option<String>,
    pub proxy_resolves_names: Option<String>,
}

impl OutboundSettings {
    pub fn from_lookup(
        lookup: impl Fn(&'static str) -> Option<String>,
    ) -> Result<Self, OutboundError> {
        let present = |name: &'static str| {
            lookup(name)
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty())
        };
        Ok(Self {
            proxy: present(PROXY_ENV),
            no_proxy: present(NO_PROXY_ENV),
            extra_ca_file: present(EXTRA_CA_FILE_ENV),
            proxy_resolves_names: present(PROXY_RESOLVES_NAMES_ENV),
        })
    }
}

#[derive(Clone)]
struct ProxyTarget {
    url: reqwest::Url,
}

impl ProxyTarget {
    fn parse(raw: &str) -> Result<Self, OutboundError> {
        Self::parse_with_policy(raw, gateway_core::transport_policy::development())
    }

    fn parse_with_policy(raw: &str, development: bool) -> Result<Self, OutboundError> {
        let url = reqwest::Url::parse(raw.trim()).map_err(|_| OutboundError::ProxyUrlInvalid)?;
        match url.scheme() {
            "https" => {}
            "http" if development => {}
            other => return Err(OutboundError::ProxyScheme(other.chars().take(16).collect())),
        }
        if url.host_str().is_none_or(str::is_empty) || url.cannot_be_a_base() {
            return Err(OutboundError::ProxyUrlInvalid);
        }
        if !matches!(url.path(), "" | "/") || url.query().is_some() || url.fragment().is_some() {
            return Err(OutboundError::ProxyUrlExtra);
        }
        Ok(Self { url })
    }

    fn address_without_credentials(&self) -> String {
        let host = self.url.host_str().unwrap_or_default();
        match self.url.port() {
            Some(port) => format!("{}://{host}:{port}", self.url.scheme()),
            None => format!("{}://{host}", self.url.scheme()),
        }
    }

    fn credentials(&self) -> Option<(String, String)> {
        let username = decode(self.url.username());
        let password = self.url.password().map(decode).unwrap_or_default();
        (!username.is_empty() || !password.is_empty()).then_some((username, password))
    }
}

fn decode(raw: &str) -> String {
    urlencoding::decode(raw)
        .map(std::borrow::Cow::into_owned)
        .unwrap_or_else(|_| raw.to_string())
}

#[derive(Default)]
struct Inner {
    proxy: Option<ProxyTarget>,
    bypass: Bypass,
    roots: ExtraRoots,
    proxy_resolves_names: bool,
}

fn parse_switch(raw: Option<&str>) -> Result<bool, OutboundError> {
    match raw
        .map(|value| value.trim().to_ascii_lowercase())
        .as_deref()
    {
        None | Some("" | "false" | "0" | "no" | "off") => Ok(false),
        Some("true" | "1" | "yes" | "on") => Ok(true),
        Some(_) => Err(OutboundError::ResolvesNamesInvalid),
    }
}

#[derive(Clone, Default)]
pub struct OutboundNetwork {
    inner: Arc<Inner>,
}

impl std::fmt::Debug for OutboundNetwork {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("OutboundNetwork")
            .field(
                "proxy",
                &self
                    .inner
                    .proxy
                    .as_ref()
                    .map(ProxyTarget::address_without_credentials),
            )
            .field("bypass", &self.inner.bypass.configured_rules())
            .field("extra_ca_certificates", &self.inner.roots.count())
            .finish()
    }
}

impl OutboundNetwork {
    pub fn from_settings(settings: &OutboundSettings) -> Result<Self, OutboundError> {
        let proxy = settings
            .proxy
            .as_deref()
            .map(ProxyTarget::parse)
            .transpose()?;
        if proxy.is_none() && settings.no_proxy.is_some() {
            return Err(OutboundError::BypassWithoutProxy);
        }
        let bypass = Bypass::parse(settings.no_proxy.as_deref())?;
        let roots = settings
            .extra_ca_file
            .as_deref()
            .map(ExtraRoots::load)
            .transpose()?
            .unwrap_or_default();
        let proxy_resolves_names = parse_switch(settings.proxy_resolves_names.as_deref())?;
        if proxy_resolves_names && proxy.is_none() {
            return Err(OutboundError::ResolvesNamesWithoutProxy);
        }
        let network = Self {
            inner: Arc::new(Inner {
                proxy,
                bypass,
                roots,
                proxy_resolves_names,
            }),
        };
        network.verify()?;
        Ok(network)
    }

    pub fn from_lookup(
        lookup: impl Fn(&'static str) -> Option<String>,
    ) -> Result<Self, OutboundError> {
        Self::from_settings(&OutboundSettings::from_lookup(lookup)?)
    }

    pub fn verify(&self) -> Result<(), OutboundError> {
        self.client_builder()
            .build()
            .map_err(|_| OutboundError::ClientBuild)?;
        self.aws_http_client()?;
        Ok(())
    }

    #[must_use]
    pub fn proxy_resolves_names(&self) -> bool {
        self.inner.proxy_resolves_names
    }

    #[must_use]
    pub fn is_proxied(&self) -> bool {
        self.inner.proxy.is_some()
    }

    #[must_use]
    pub fn proxy_address(&self) -> Option<String> {
        self.inner
            .proxy
            .as_ref()
            .map(ProxyTarget::address_without_credentials)
    }

    #[must_use]
    pub fn bypass_rules(&self) -> Vec<String> {
        self.inner.bypass.configured_rules().to_vec()
    }

    #[must_use]
    pub fn extra_ca_count(&self) -> usize {
        self.inner.roots.count()
    }

    #[must_use]
    pub fn expired_extra_ca_count(&self) -> usize {
        self.inner.roots.expired()
    }

    #[must_use]
    pub fn route(&self, url: &reqwest::Url) -> Route {
        route_for(&self.inner, url)
    }

    #[must_use]
    pub fn route_host(&self, host: &str) -> Route {
        match &self.inner.proxy {
            Some(_) if !self.inner.bypass.bypasses(host) => Route::Proxy,
            _ => Route::Direct,
        }
    }

    fn with_trust(&self, builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        self.inner.roots.certificates().iter().cloned().fold(
            builder
                .user_agent(crate::gateway_identity::user_agent())
                .https_only(!gateway_core::transport_policy::development()),
            reqwest::ClientBuilder::add_root_certificate,
        )
    }

    pub fn client_builder(&self) -> reqwest::ClientBuilder {
        self.configure(reqwest::Client::builder())
    }

    pub fn configure(&self, builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        self.with_proxy(self.with_trust(builder))
    }

    fn scoped_client_builder(&self) -> reqwest::ClientBuilder {
        reqwest::Client::builder()
            .user_agent(crate::gateway_identity::user_agent())
            .tls_built_in_root_certs(false)
            .https_only(!gateway_core::transport_policy::development())
    }

    pub fn client_builder_with_certificate(
        &self,
        certificate: reqwest::Certificate,
    ) -> reqwest::ClientBuilder {
        self.with_proxy(
            self.scoped_client_builder()
                .add_root_certificate(certificate),
        )
    }

    pub(crate) fn client_builder_with_roots(&self, roots: &ExtraRoots) -> reqwest::ClientBuilder {
        let builder = roots.certificates().iter().cloned().fold(
            self.scoped_client_builder(),
            reqwest::ClientBuilder::add_root_certificate,
        );
        self.with_proxy(builder)
    }

    fn with_proxy(&self, builder: reqwest::ClientBuilder) -> reqwest::ClientBuilder {
        let builder = builder.no_proxy();
        match &self.inner.proxy {
            Some(proxy) => {
                let inner = Arc::clone(&self.inner);
                let target = proxy.url.clone();
                builder.proxy(reqwest::Proxy::custom(move |url| {
                    (route_for(&inner, url) == Route::Proxy).then(|| target.clone())
                }))
            }
            None => builder,
        }
    }

    pub fn direct_client_builder(&self) -> reqwest::ClientBuilder {
        self.with_trust(reqwest::Client::builder().no_proxy())
    }
}

#[must_use]
pub fn name_may_go_to_proxy(host: &str) -> bool {
    let host = normalised_host(host);
    host.contains('.')
        && host.parse::<std::net::IpAddr>().is_err()
        && !crate::providers::common::is_metadata_hostname(&host)
        && !host.ends_with(".internal")
}

fn route_for(inner: &Inner, url: &reqwest::Url) -> Route {
    match (&inner.proxy, url.host_str()) {
        (Some(_), Some(host)) if !inner.bypass.bypasses(&normalised_host(host)) => Route::Proxy,
        _ => Route::Direct,
    }
}

static INSTALLED: OnceLock<(OutboundNetwork, reqwest::Client)> = OnceLock::new();
static UNCONFIGURED: Lazy<OutboundNetwork> = Lazy::new(OutboundNetwork::default);
static UNCONFIGURED_CLIENT: Lazy<reqwest::Client> = Lazy::new(|| {
    UNCONFIGURED.client_builder().build().unwrap_or_else(|_| {
        tracing::error!("could not construct the default verified TLS client");
        std::process::exit(1)
    })
});

pub fn install(network: OutboundNetwork) -> Result<(), OutboundError> {
    let client = network
        .client_builder()
        .build()
        .map_err(|_| OutboundError::ClientBuild)?;
    let _ = INSTALLED.set((network, client));
    Ok(())
}

#[must_use]
pub fn current() -> &'static OutboundNetwork {
    INSTALLED
        .get()
        .map_or_else(|| Lazy::force(&UNCONFIGURED), |(network, _)| network)
}

pub fn client_builder() -> reqwest::ClientBuilder {
    current().client_builder()
}

#[must_use]
pub fn shared_client() -> reqwest::Client {
    INSTALLED.get().map_or_else(
        || Lazy::force(&UNCONFIGURED_CLIENT).clone(),
        |(_, client)| client.clone(),
    )
}

#[must_use]
pub fn ambient_proxy_settings(
    lookup: impl Fn(&'static str) -> Option<String>,
) -> Vec<&'static str> {
    AMBIENT_PROXY_ENVS
        .iter()
        .copied()
        .filter(|name| lookup(name).is_some_and(|value| !value.trim().is_empty()))
        .collect()
}
