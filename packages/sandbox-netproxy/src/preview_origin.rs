use std::{
    net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr},
    str::FromStr,
};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PreviewOrigin {
    host: Host,
    port: u16,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Host {
    Localhost,
    Ipv4,
    Ipv6,
}

impl Host {
    fn parse(value: &str) -> Option<Self> {
        match value {
            "localhost" => Some(Self::Localhost),
            "127.0.0.1" => Some(Self::Ipv4),
            "[::1]" | "::1" => Some(Self::Ipv6),
            _ => None,
        }
    }
}

impl FromStr for PreviewOrigin {
    type Err = &'static str;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        let (host, port) = value
            .rsplit_once(':')
            .ok_or("A preview origin must include a port")?;
        let host =
            Host::parse(host).ok_or("A preview origin must be localhost or a loopback literal")?;
        let port = port
            .parse::<u16>()
            .map_err(|_| "The preview port is invalid")?;
        if port == 0 {
            return Err("The preview port must be nonzero");
        }
        Ok(Self { host, port })
    }
}

impl PreviewOrigin {
    pub fn port(self) -> u16 {
        self.port
    }

    pub fn addresses(self, host: &str, port: u16) -> Option<impl Iterator<Item = SocketAddr>> {
        if self.port != port || Host::parse(host) != Some(self.host) {
            return None;
        }
        let ipv4 = (self.host != Host::Ipv6).then_some(IpAddr::V4(Ipv4Addr::LOCALHOST));
        let ipv6 = (self.host != Host::Ipv4).then_some(IpAddr::V6(Ipv6Addr::LOCALHOST));
        Some(
            [ipv4, ipv6]
                .into_iter()
                .flatten()
                .map(move |ip| SocketAddr::new(ip, port)),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_approved_preview_cannot_select_another_host_or_port() {
        let origin = "localhost:5173".parse::<PreviewOrigin>().unwrap();
        assert!(origin.addresses("localhost", 1420).is_none());
        assert!(origin.addresses("example.com", 5173).is_none());
        assert!(origin.addresses("127.0.0.1", 5173).is_none());
        assert!(origin.addresses("localhost.", 5173).is_none());
        let valid = origin
            .addresses("localhost", 5173)
            .unwrap()
            .collect::<Vec<_>>();
        assert_eq!(
            valid,
            [
                "127.0.0.1:5173".parse().unwrap(),
                "[::1]:5173".parse().unwrap()
            ]
        );
    }

    #[test]
    fn invalid_destinations_are_rejected_at_startup() {
        for address in [
            "0.0.0.0:5173",
            "127.0.0.2:5173",
            "localhost:0",
            "localhost",
            "example.com:443",
            "localhost:65536",
        ] {
            assert!(address.parse::<PreviewOrigin>().is_err(), "{address}");
        }
    }
}
