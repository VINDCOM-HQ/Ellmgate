use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use url::Url;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuardedTarget {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedHost {
    pub host: String,
    pub addresses: Vec<SocketAddr>,
}

fn embedded_ipv4(address: Ipv6Addr) -> Option<Ipv4Addr> {
    if let Some(mapped) = address.to_ipv4_mapped() {
        return Some(mapped);
    }
    let octets = address.octets();
    if octets[..12] == [0, 0x64, 0xff, 0x9b, 0, 0, 0, 0, 0, 0, 0, 0] {
        return Some(Ipv4Addr::new(
            octets[12], octets[13], octets[14], octets[15],
        ));
    }
    if octets[0] == 0x20 && octets[1] == 0x02 {
        return Some(Ipv4Addr::new(octets[2], octets[3], octets[4], octets[5]));
    }
    None
}

fn blocked_v4(address: Ipv4Addr) -> bool {
    let octets = address.octets();
    address.is_private()
        || address.is_loopback()
        || address.is_link_local()
        || address.is_unspecified()
        || address.is_broadcast()
        || address.is_documentation()
        || address.is_multicast()
        || octets[0] == 0
        || matches!(octets, [100, 64..=127, _, _])
        || matches!(octets, [198, 18..=19, _, _])
        || octets[0] >= 240
}

fn blocked_v6(address: Ipv6Addr) -> bool {
    let segments = address.segments();
    address.is_loopback()
        || address.is_unspecified()
        || address.is_multicast()
        || (segments[0] & 0xfe00) == 0xfc00
        || (segments[0] & 0xffc0) == 0xfe80
        || (segments[0] & 0xffc0) == 0xfec0
        || segments[..2] == [0x2001, 0x0db8]
        || segments[..2] == [0x2001, 0]
        || (segments[..6] == [0, 0, 0, 0, 0, 0] && segments[6] != 0)
        || embedded_ipv4(address).is_some_and(blocked_v4)
}

pub fn blocked_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(address) => blocked_v4(address),
        IpAddr::V6(address) => blocked_v6(address),
    }
}

fn matches_allowlist(host: &str, allowed_hosts: &[String]) -> bool {
    allowed_hosts.iter().any(|entry| {
        let normalized = entry.trim().to_ascii_lowercase();
        match normalized.strip_prefix("*.") {
            Some(suffix) => host
                .strip_suffix(suffix)
                .is_some_and(|prefix| prefix.ends_with('.') && prefix.len() > 1),
            None => !normalized.is_empty() && host == normalized,
        }
    })
}

fn parsed_url(raw_url: &str) -> Result<Url, String> {
    let url = Url::parse(raw_url).map_err(|_| String::from("invalid url"))?;
    if url.scheme() != "https" && url.scheme() != "http" {
        return Err(format!("unsupported scheme \"{}:\"", url.scheme()));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(String::from("url credentials are not allowed"));
    }
    if url.fragment().is_some() {
        return Err(String::from("url fragments are not allowed"));
    }
    Ok(url)
}

pub fn check_host(raw_url: &str, allowed_hosts: &[String]) -> Result<GuardedTarget, String> {
    let url = parsed_url(raw_url)?;
    let host = url
        .host_str()
        .map(|host| host.trim_matches(['[', ']']).to_ascii_lowercase())
        .ok_or_else(|| String::from("url has no host"))?;
    if host == "localhost"
        || host.ends_with(".localhost")
        || host.parse::<IpAddr>().is_ok_and(blocked_ip)
    {
        return Err(format!("host \"{host}\" is a private or loopback address"));
    }
    if !matches_allowlist(&host, allowed_hosts) {
        return Err(format!("host \"{host}\" is not on the egress allowlist"));
    }
    let port = url
        .port_or_known_default()
        .ok_or_else(|| String::from("url has no port"))?;
    Ok(GuardedTarget { host, port })
}

pub fn screen_addresses(
    host: &str,
    addresses: Vec<SocketAddr>,
) -> Result<Option<ResolvedHost>, String> {
    let mut addresses = addresses;
    addresses.sort();
    addresses.dedup();
    if addresses.is_empty() {
        return Ok(None);
    }
    if addresses.iter().any(|address| blocked_ip(address.ip())) {
        return Err(String::from(
            "host resolves to a private, reserved, or unavailable address",
        ));
    }
    Ok(Some(ResolvedHost {
        host: host.to_string(),
        addresses,
    }))
}

#[cfg(test)]
#[path = "host_guard_tests.rs"]
mod tests;
