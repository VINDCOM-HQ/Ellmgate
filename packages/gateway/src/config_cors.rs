use std::net::IpAddr;

use anyhow::{Result, anyhow};

pub const CORS_ALLOWED_ORIGINS_ENV: &str = "GATEWAY_CORS_ALLOWED_ORIGINS";

const OPAQUE_ORIGIN: &str = "null";

fn refused(entry: &str, reason: &str) -> anyhow::Error {
    anyhow!("{CORS_ALLOWED_ORIGINS_ENV} entry {entry:?} {reason}")
}

fn is_loopback(url: &url::Url) -> bool {
    match url.host() {
        Some(url::Host::Domain(domain)) => domain.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(ip)) => IpAddr::V4(ip).is_loopback(),
        Some(url::Host::Ipv6(ip)) => IpAddr::V6(ip).is_loopback(),
        None => false,
    }
}

fn has_extra_parts(url: &url::Url) -> bool {
    !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
}

pub fn parse_cors_origin(entry: &str, release_build: bool) -> Result<String> {
    if entry == "*" || entry.eq_ignore_ascii_case(OPAQUE_ORIGIN) {
        return Err(refused(
            entry,
            "is not allowed; list each browser origin exactly (scheme://host[:port])",
        ));
    }
    let url = url::Url::parse(entry).map_err(|_| {
        refused(
            entry,
            "is not a valid origin (expected scheme://host[:port])",
        )
    })?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err(refused(entry, "must use https:// or http://"));
    }
    if url.host().is_none() || has_extra_parts(&url) {
        return Err(refused(
            entry,
            "must be an exact origin (scheme://host[:port]) with no path, query, fragment or credentials",
        ));
    }
    if url.scheme() == "http" && release_build && !is_loopback(&url) {
        return Err(refused(
            entry,
            "uses http://; release builds accept only https:// origins, or http:// on localhost or a loopback address",
        ));
    }
    Ok(url.origin().ascii_serialization())
}

pub fn parse_cors_allowed_origins(raw: Option<&str>, release_build: bool) -> Result<Vec<String>> {
    let parsed = raw
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|entry| !entry.is_empty())
        .map(|entry| parse_cors_origin(entry, release_build))
        .collect::<Result<Vec<String>>>()?;
    Ok(parsed
        .iter()
        .enumerate()
        .filter(|(index, origin)| !parsed[..*index].contains(origin))
        .map(|(_, origin)| origin.clone())
        .collect())
}

#[cfg(test)]
#[path = "config_cors_tests.rs"]
mod tests;
