use std::net::IpAddr;

pub fn is_forbidden_ip(ip: IpAddr) -> bool {
    ellmgate_declarative::host_guard::blocked_ip(ip)
}

pub fn filter_public<I: IntoIterator<Item = IpAddr>>(ips: I) -> Vec<IpAddr> {
    ips.into_iter().filter(|ip| !is_forbidden_ip(*ip)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};
    use std::str::FromStr;

    fn v4(s: &str) -> IpAddr {
        IpAddr::V4(Ipv4Addr::from_str(s).unwrap())
    }
    fn v6(s: &str) -> IpAddr {
        IpAddr::V6(Ipv6Addr::from_str(s).unwrap())
    }

    #[test]
    fn forbids_ipv4_loopback() {
        assert!(is_forbidden_ip(v4("127.0.0.1")));
        assert!(is_forbidden_ip(v4("127.255.255.254")));
    }

    #[test]
    fn forbids_ipv4_rfc1918() {
        assert!(is_forbidden_ip(v4("10.0.0.1")));
        assert!(is_forbidden_ip(v4("10.255.255.255")));
        assert!(is_forbidden_ip(v4("172.16.0.1")));
        assert!(is_forbidden_ip(v4("172.31.255.254")));
        assert!(is_forbidden_ip(v4("192.168.1.1")));
    }

    #[test]
    fn forbids_ipv4_link_local() {
        assert!(is_forbidden_ip(v4("169.254.169.254")));
        assert!(is_forbidden_ip(v4("169.254.0.1")));
    }

    #[test]
    fn forbids_ipv4_unspecified() {
        assert!(is_forbidden_ip(v4("0.0.0.0")));
        assert!(is_forbidden_ip(v4("0.1.2.3")));
    }

    #[test]
    fn forbids_ipv4_cgnat() {
        assert!(is_forbidden_ip(v4("100.64.0.1")));
        assert!(is_forbidden_ip(v4("100.127.255.254")));
    }

    #[test]
    fn allows_public_ipv4() {
        assert!(!is_forbidden_ip(v4("8.8.8.8")));
        assert!(!is_forbidden_ip(v4("1.1.1.1")));
        assert!(!is_forbidden_ip(v4("93.184.216.34")));
        assert!(!is_forbidden_ip(v4("172.15.0.1")));
        assert!(!is_forbidden_ip(v4("172.32.0.1")));
        assert!(!is_forbidden_ip(v4("100.63.255.255")));
        assert!(!is_forbidden_ip(v4("100.128.0.1")));
    }

    #[test]
    fn forbids_ipv6_loopback_unspec() {
        assert!(is_forbidden_ip(v6("::1")));
        assert!(is_forbidden_ip(v6("::")));
    }

    #[test]
    fn forbids_ipv6_link_local() {
        assert!(is_forbidden_ip(v6("fe80::1")));
        assert!(is_forbidden_ip(v6("febf::1234")));
    }

    #[test]
    fn forbids_ipv6_ula() {
        assert!(is_forbidden_ip(v6("fc00::1")));
        assert!(is_forbidden_ip(v6("fd12:3456::1")));
    }

    #[test]
    fn forbids_ipv4_mapped_loopback() {
        assert!(is_forbidden_ip(v6("::ffff:127.0.0.1")));
        assert!(is_forbidden_ip(v6("::ffff:169.254.169.254")));
    }

    #[test]
    fn forbids_nat64_embedded_private() {
        assert!(is_forbidden_ip(v6("64:ff9b::a9fe:a9fe")));
        assert!(is_forbidden_ip(v6("64:ff9b::169.254.169.254")));
        assert!(is_forbidden_ip(v6("64:ff9b::0a00:0001")));
        assert!(is_forbidden_ip(v6("64:ff9b::10.0.0.1")));
    }

    #[test]
    fn allows_nat64_embedded_public() {
        assert!(!is_forbidden_ip(v6("64:ff9b::8.8.8.8")));
        assert!(!is_forbidden_ip(v6("64:ff9b::8.8.4.4")));
    }

    #[test]
    fn forbids_6to4_embedded_private() {
        assert!(is_forbidden_ip(v6("2002:a9fe:a9fe::")));
        assert!(is_forbidden_ip(v6("2002:0a00:0001::")));
        assert!(is_forbidden_ip(v6("2002:c0a8:0101::")));
    }

    #[test]
    fn allows_6to4_embedded_public() {
        assert!(!is_forbidden_ip(v6("2002:0808:0808::")));
        assert!(!is_forbidden_ip(v6("2002:0101:0101::")));
    }

    #[test]
    fn forbids_documentation_and_reserved_ranges() {
        assert!(is_forbidden_ip(v6("2001:db8::1")));
        assert!(is_forbidden_ip(v4("198.18.0.1")));
        assert!(is_forbidden_ip(v4("240.0.0.1")));
        assert!(is_forbidden_ip(IpAddr::V6(Ipv6Addr::new(
            0x2001, 0, 0, 0, 0, 0, 0, 1
        ))));
    }

    #[test]
    fn allows_public_ipv6() {
        assert!(!is_forbidden_ip(v6("2606:4700:4700::1111")));
        assert!(!is_forbidden_ip(v6("::ffff:8.8.8.8")));
    }

    #[test]
    fn filter_public_keeps_public_drops_private() {
        let mixed = vec![
            v4("127.0.0.1"),
            v4("8.8.8.8"),
            v4("10.0.0.1"),
            v4("1.1.1.1"),
        ];
        let kept = filter_public(mixed);
        assert_eq!(kept.len(), 2);
        assert!(kept.contains(&v4("8.8.8.8")));
        assert!(kept.contains(&v4("1.1.1.1")));
    }

    #[test]
    fn filter_public_all_private_yields_empty() {
        let all_bad = vec![v4("127.0.0.1"), v4("10.0.0.1"), v6("::1")];
        assert!(filter_public(all_bad).is_empty());
    }
}
