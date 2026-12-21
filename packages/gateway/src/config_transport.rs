use std::net::{IpAddr, Ipv6Addr};

use anyhow::{Context, Result, anyhow};

pub const ALLOW_PLAINTEXT_CONSOLE_URL_ENV: &str = "GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL";
pub const ALLOW_INSECURE_OIDC_ENV: &str = "GATEWAY_ALLOW_INSECURE_OIDC";

const INTERNAL_SUFFIXES: &[&str] = &[".svc", ".cluster.local", ".internal", ".localhost"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsoleTransport {
    Tls,
    PlaintextInternal,
    PlaintextInsecureOidc,
}

impl ConsoleTransport {
    #[must_use]
    pub fn startup_warning(self) -> Option<&'static str> {
        match self {
            Self::Tls => None,
            Self::PlaintextInternal => Some(
                "GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL is set: the gateway reaches the admin console over plaintext http on the internal network; TLS or mTLS between services is the baseline, so keep this link on an isolated backend network",
            ),
            Self::PlaintextInsecureOidc => Some(
                "GATEWAY_ALLOW_INSECURE_OIDC is set: the gateway reaches the admin console over plaintext http; use https, or GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL for an internal-network console URL",
            ),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TransportFlags {
    pub allow_insecure_oidc: bool,
    pub allow_plaintext_console: bool,
}

fn is_unique_local(ip: Ipv6Addr) -> bool {
    (ip.segments()[0] & 0xfe00) == 0xfc00
}

fn is_internal_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private(),
        IpAddr::V6(v6) => v6.is_loopback() || is_unique_local(v6),
    }
}

fn is_internal_domain(domain: &str) -> bool {
    let name = domain.trim_end_matches('.').to_ascii_lowercase();
    if name.is_empty() {
        return false;
    }
    name == "localhost"
        || !name.contains('.')
        || INTERNAL_SUFFIXES
            .iter()
            .any(|suffix| name.ends_with(suffix))
}

#[must_use]
pub fn is_internal_host(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(domain)) => is_internal_domain(domain),
        Some(url::Host::Ipv4(ip)) => is_internal_ip(IpAddr::V4(ip)),
        Some(url::Host::Ipv6(ip)) => is_internal_ip(IpAddr::V6(ip)),
        None => false,
    }
}

fn plaintext_console(url: &url::Url, raw: &str, flags: TransportFlags) -> Result<ConsoleTransport> {
    if flags.allow_plaintext_console && is_internal_host(url) {
        return Ok(ConsoleTransport::PlaintextInternal);
    }
    if flags.allow_insecure_oidc {
        return Ok(ConsoleTransport::PlaintextInsecureOidc);
    }
    if flags.allow_plaintext_console {
        return Err(anyhow!(
            "{raw} uses http:// to a host outside the internal network; {ALLOW_PLAINTEXT_CONSOLE_URL_ENV} only covers a single-label service name, localhost, *.svc, *.cluster.local, *.internal or a loopback or private IP address. Use https://"
        ));
    }
    Err(anyhow!(
        "{raw} uses http://; use https:// (TLS or mTLS between services is the baseline), or set {ALLOW_PLAINTEXT_CONSOLE_URL_ENV}=true for a console URL on the internal network"
    ))
}

pub fn console_transport_from(raw: &str, flags: TransportFlags) -> Result<ConsoleTransport> {
    console_transport_with_policy(raw, flags, gateway_core::transport_policy::development())
}

fn console_transport_with_policy(
    raw: &str,
    flags: TransportFlags,
    development: bool,
) -> Result<ConsoleTransport> {
    let url = url::Url::parse(raw).context("invalid Console URL")?;
    anyhow::ensure!(
        development || url.scheme() == "https",
        "Console connections require https:// outside explicit development; GATEWAY_ALLOW_PLAINTEXT_CONSOLE_URL cannot override this policy"
    );
    match url.scheme() {
        "https" => Ok(ConsoleTransport::Tls),
        "http" => plaintext_console(&url, raw, flags),
        other => Err(anyhow!("{raw} uses unsupported scheme {other}")),
    }
}

pub fn validate_external_url(raw: &str, allow_insecure_oidc: bool) -> Result<()> {
    external_url_with_policy(
        raw,
        allow_insecure_oidc,
        gateway_core::transport_policy::development(),
    )
}

fn external_url_with_policy(raw: &str, allow_insecure_oidc: bool, development: bool) -> Result<()> {
    let url = url::Url::parse(raw).context("invalid identity provider URL")?;
    anyhow::ensure!(
        development || url.scheme() == "https",
        "Identity provider connections require HTTPS outside explicit development; GATEWAY_ALLOW_INSECURE_OIDC cannot override this policy"
    );
    match url.scheme() {
        "https" => Ok(()),
        "http" if allow_insecure_oidc => Ok(()),
        "http" => Err(anyhow!(
            "{raw} uses http://; identity provider URLs must be https (set {ALLOW_INSECURE_OIDC_ENV}=true only for local development)"
        )),
        other => Err(anyhow!("{raw} uses unsupported scheme {other}")),
    }
}

#[cfg(test)]
#[path = "config_transport_tests.rs"]
mod tests;
