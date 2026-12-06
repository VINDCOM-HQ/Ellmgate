use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use url::Host;

const LIMIT_ENTRY: usize = 253;
const LIMIT_LABEL: usize = 63;
pub(crate) const LOCAL_HOSTS: &str = "<local>";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BypassError {
    Empty,
    WildcardAll,
    Port,
    Invalid,
    Length,
}

impl BypassError {
    #[cfg(test)]
    pub(crate) const ALL: [Self; 5] = [
        Self::Empty,
        Self::WildcardAll,
        Self::Port,
        Self::Invalid,
        Self::Length,
    ];

    #[cfg(test)]
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::WildcardAll => "wildcard_all",
            Self::Port => "port",
            Self::Invalid => "invalid",
            Self::Length => "length",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum Rule {
    Domain(String),
    Address(IpAddr),
    Range(IpAddr, u8),
    LocalHosts,
}

fn strict_ipv4(value: &str) -> Option<Ipv4Addr> {
    let octets: Vec<&str> = value.split('.').collect();
    if octets.len() != 4 {
        return None;
    }
    let mut parsed = [0u8; 4];
    for (slot, octet) in parsed.iter_mut().zip(&octets) {
        let digits =
            !octet.is_empty() && octet.len() <= 3 && octet.bytes().all(|b| b.is_ascii_digit());
        if !digits || (octet.len() > 1 && octet.starts_with('0')) {
            return None;
        }
        *slot = octet.parse().ok()?;
    }
    Some(Ipv4Addr::from(parsed))
}

fn ipv6(value: &str) -> Option<Ipv6Addr> {
    let allowed = value
        .bytes()
        .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f' | b':' | b'.'));
    if !allowed || !value.contains(':') {
        return None;
    }
    value.parse().ok()
}

fn address(value: &str) -> Option<IpAddr> {
    strict_ipv4(value)
        .map(IpAddr::V4)
        .or_else(|| ipv6(value).map(IpAddr::V6))
}

fn prefix(value: &str) -> Option<u8> {
    let digits = !value.is_empty() && value.len() <= 3 && value.bytes().all(|b| b.is_ascii_digit());
    if !digits || (value.len() > 1 && value.starts_with('0')) {
        return None;
    }
    value
        .parse::<u16>()
        .ok()
        .and_then(|bits| u8::try_from(bits).ok())
}

fn range(value: &str) -> Option<(IpAddr, u8)> {
    let (raw_address, raw_prefix) = value.split_once('/')?;
    if raw_prefix.contains('/') {
        return None;
    }
    let bits = prefix(raw_prefix)?;
    let parsed = address(raw_address)?;
    let limit = if parsed.is_ipv4() { 32 } else { 128 };
    (bits <= limit).then_some((parsed, bits))
}

fn valid_label(label: &str) -> bool {
    let allowed = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_';
    let bytes = label.as_bytes();
    match (bytes.first(), bytes.last()) {
        (Some(first), Some(last)) => {
            label.len() <= LIMIT_LABEL
                && allowed(*first)
                && allowed(*last)
                && bytes.iter().all(|b| allowed(*b) || *b == b'-')
        }
        _ => false,
    }
}

fn is_domain(value: &str) -> bool {
    value.split('.').all(valid_label)
}

fn without_wildcard(value: &str) -> &str {
    let stripped = value
        .strip_prefix("*.")
        .or_else(|| value.strip_prefix('.'))
        .unwrap_or(value);
    stripped.strip_suffix('.').unwrap_or(stripped)
}

fn unbracketed(value: &str) -> &str {
    value
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(value)
}

fn names_a_port(value: &str) -> bool {
    let Some((host, port)) = value.rsplit_once(':') else {
        return false;
    };
    !host.is_empty()
        && !port.is_empty()
        && port.bytes().all(|b| b.is_ascii_digit())
        && (is_domain(without_wildcard(host)) || strict_ipv4(host).is_some())
}

pub fn canonical_bypass_entry(input: &str) -> Result<String, BypassError> {
    let trimmed = super::trim_ascii_whitespace(input);
    if trimmed.is_empty() {
        return Err(BypassError::Empty);
    }
    if super::utf16_len(trimmed) > LIMIT_ENTRY {
        return Err(BypassError::Length);
    }
    let lowered = trimmed.to_lowercase();
    if lowered == "*" {
        return Err(BypassError::WildcardAll);
    }
    if lowered == LOCAL_HOSTS {
        return Ok(lowered);
    }
    if !super::printable_ascii(&lowered) {
        return Err(BypassError::Invalid);
    }
    if lowered.contains('/') {
        return range(&lowered)
            .map(|_| lowered.clone())
            .ok_or(BypassError::Invalid);
    }
    let bare = unbracketed(&lowered);
    if address(bare).is_some() {
        return Ok(bare.to_string());
    }
    let domain = without_wildcard(&lowered);
    if !domain.is_empty() && is_domain(domain) {
        return Ok(domain.to_string());
    }
    if names_a_port(&lowered) {
        return Err(BypassError::Port);
    }
    Err(BypassError::Invalid)
}

fn in_range(candidate: IpAddr, network: IpAddr, bits: u8) -> bool {
    match (candidate, network) {
        (IpAddr::V4(candidate), IpAddr::V4(network)) => {
            let mask = u32::MAX.checked_shl(32 - u32::from(bits)).unwrap_or(0);
            u32::from(candidate) & mask == u32::from(network) & mask
        }
        (IpAddr::V6(candidate), IpAddr::V6(network)) => {
            let mask = u128::MAX.checked_shl(128 - u32::from(bits)).unwrap_or(0);
            u128::from(candidate) & mask == u128::from(network) & mask
        }
        _ => false,
    }
}

fn host_address(host: &Host<&str>) -> Option<IpAddr> {
    match host {
        Host::Ipv4(address) => Some(IpAddr::V4(*address)),
        Host::Ipv6(address) => Some(IpAddr::V6(*address)),
        Host::Domain(_) => None,
    }
}

fn domain_of<'a>(host: &'a Host<&str>) -> Option<&'a str> {
    match host {
        Host::Domain(domain) => Some(domain.trim_end_matches('.')),
        _ => None,
    }
}

impl Rule {
    pub(crate) fn parse(entry: &str) -> Option<Self> {
        if entry == LOCAL_HOSTS {
            return Some(Self::LocalHosts);
        }
        if let Some((network, bits)) = range(entry) {
            return Some(Self::Range(network, bits));
        }
        if let Some(parsed) = address(entry) {
            return Some(Self::Address(parsed));
        }
        is_domain(entry).then(|| Self::Domain(entry.to_string()))
    }

    pub(crate) fn matches(&self, host: &Host<&str>) -> bool {
        match self {
            Self::Domain(domain) => domain_of(host).is_some_and(|name| {
                let name = name.to_ascii_lowercase();
                name == *domain
                    || name
                        .strip_suffix(domain.as_str())
                        .is_some_and(|rest| rest.ends_with('.'))
            }),
            Self::Address(expected) => host_address(host) == Some(*expected),
            Self::Range(network, bits) => {
                host_address(host).is_some_and(|candidate| in_range(candidate, *network, *bits))
            }
            Self::LocalHosts => domain_of(host).is_some_and(|name| !name.contains('.')),
        }
    }
}

pub(crate) fn is_loopback(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(domain) => {
            let name = domain.trim_end_matches('.').to_ascii_lowercase();
            name == "localhost" || name.ends_with(".localhost")
        }
        Host::Ipv4(address) => address.is_loopback() || address.is_unspecified(),
        Host::Ipv6(address) => {
            address.is_loopback()
                || address.is_unspecified()
                || address
                    .to_ipv4_mapped()
                    .is_some_and(|mapped| mapped.is_loopback() || mapped.is_unspecified())
        }
    }
}
