use std::net::IpAddr;

use axum::http::Uri;
use hyper_util::client::proxy::matcher::Matcher;
use ipnet::IpNet;

use super::OutboundError;

const ALWAYS_DIRECT: [&str; 3] = ["localhost", "127.0.0.0/8", "::1"];
const MAX_ENTRY_LEN: usize = 253;
const MATCHER_PLACEHOLDER: &str = "http://bypass-matcher.invalid:9";

#[derive(Clone)]
pub(super) struct Bypass {
    rules: Vec<String>,
    matcher: std::sync::Arc<Matcher>,
}

impl Default for Bypass {
    fn default() -> Self {
        Self::from_rules(Vec::new())
    }
}

impl std::fmt::Debug for Bypass {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.debug_list().entries(&self.rules).finish()
    }
}

impl Bypass {
    pub(super) fn parse(raw: Option<&str>) -> Result<Self, OutboundError> {
        let entries = raw
            .unwrap_or_default()
            .split([',', ' ', '\t', '\n', '\r'])
            .map(str::trim)
            .filter(|entry| !entry.is_empty())
            .map(canonical_entry)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Self::from_rules(entries))
    }

    fn from_rules(configured: Vec<String>) -> Self {
        let rules = ALWAYS_DIRECT
            .iter()
            .map(|rule| (*rule).to_string())
            .chain(configured)
            .fold(Vec::new(), |mut unique: Vec<String>, rule| {
                if !unique.contains(&rule) {
                    unique.push(rule);
                }
                unique
            });
        let matcher = std::sync::Arc::new(
            Matcher::builder()
                .all(MATCHER_PLACEHOLDER)
                .no(rules.join(","))
                .build(),
        );
        Self { rules, matcher }
    }

    pub(super) fn rules_string(&self) -> String {
        self.rules.join(",")
    }

    pub(super) fn configured_rules(&self) -> &[String] {
        &self.rules[ALWAYS_DIRECT.len().min(self.rules.len())..]
    }

    pub(super) fn bypasses(&self, host: &str) -> bool {
        let host = normalised_host(host);
        if host.is_empty() {
            return false;
        }
        if host
            .parse::<IpAddr>()
            .is_ok_and(|address| address.is_loopback())
        {
            return true;
        }
        let authority = if host.contains(':') {
            format!("[{host}]")
        } else {
            host
        };
        Uri::builder()
            .scheme("http")
            .authority(authority.as_str())
            .path_and_query("/")
            .build()
            .is_ok_and(|uri| self.matcher.intercept(&uri).is_none())
    }
}

pub(super) fn normalised_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn canonical_entry(entry: &str) -> Result<String, OutboundError> {
    let refused = || OutboundError::BypassEntry(entry.chars().take(80).collect());
    if entry.len() > MAX_ENTRY_LEN {
        return Err(refused());
    }
    if entry == "*" {
        return Ok(String::from("*"));
    }
    let bare = entry.trim_start_matches('[').trim_end_matches(']');
    if let Ok(network) = bare.parse::<IpNet>() {
        return Ok(network.to_string());
    }
    if let Ok(address) = bare.parse::<IpAddr>() {
        return Ok(address.to_string());
    }
    let lowered = entry.to_ascii_lowercase();
    let (prefix, domain) = match lowered.strip_prefix("*.") {
        Some(rest) => (".", rest),
        None => match lowered.strip_prefix('.') {
            Some(rest) => (".", rest),
            None => ("", lowered.as_str()),
        },
    };
    let domain = domain.trim_end_matches('.');
    if valid_domain(domain) {
        Ok(format!("{prefix}{domain}"))
    } else {
        Err(refused())
    }
}

fn valid_domain(domain: &str) -> bool {
    !domain.is_empty()
        && domain.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        })
}
