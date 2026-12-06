use std::net::IpAddr;

use ipnet::IpNet;

use crate::error::{GatewayError, Result};

pub fn ip_matches_allowlist(client_ip: IpAddr, allowlist: &[String]) -> bool {
    if allowlist.is_empty() {
        return true;
    }
    for entry in allowlist {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(net) = trimmed.parse::<IpNet>() {
            if net.contains(&client_ip) {
                return true;
            }
            continue;
        }
        if let Ok(single) = trimmed.parse::<IpAddr>()
            && single == client_ip
        {
            return true;
        }
    }
    false
}

pub fn enforce_ip_allowlist(client_ip: Option<IpAddr>, allowlist: &[String]) -> Result<()> {
    if allowlist.is_empty() {
        return Ok(());
    }
    let Some(ip) = client_ip else {
        return Err(GatewayError::Forbidden(
            crate::error::ForbiddenReason::IpNotAllowed,
        ));
    };
    if ip_matches_allowlist(ip, allowlist) {
        return Ok(());
    }
    Err(GatewayError::Forbidden(
        crate::error::ForbiddenReason::IpNotAllowed,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn empty_allowlist_allows_any() {
        let ip = IpAddr::V4(Ipv4Addr::new(203, 0, 113, 1));
        assert!(ip_matches_allowlist(ip, &[]));
    }

    #[test]
    fn cidr_match() {
        let ip = IpAddr::V4(Ipv4Addr::new(10, 1, 2, 3));
        assert!(ip_matches_allowlist(ip, &["10.0.0.0/8".into()]));
        assert!(!ip_matches_allowlist(ip, &["192.168.0.0/16".into()]));
    }

    #[test]
    fn single_ip_match() {
        let ip = IpAddr::V4(Ipv4Addr::new(198, 51, 100, 22));
        assert!(ip_matches_allowlist(ip, &["198.51.100.22".into()]));
    }

    #[test]
    fn ipv6_cidr_match() {
        let ip = IpAddr::V6(Ipv6Addr::new(0x2001, 0xdb8, 0, 0, 0, 0, 0, 1));
        assert!(ip_matches_allowlist(ip, &["2001:db8::/32".into()]));
    }
}
