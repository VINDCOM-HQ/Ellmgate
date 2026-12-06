use anyhow::{bail, Result};

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum LoopbackScope {
    AnyPort,
    ProxyPortsOnly,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum LoopbackGrant {
    PortAgnostic,
    NarrowedToProxy,
    Withheld,
}

pub fn loopback_grant(scope: LoopbackScope, narrowing_installed: bool) -> LoopbackGrant {
    match (scope, narrowing_installed) {
        (LoopbackScope::AnyPort, _) => LoopbackGrant::PortAgnostic,
        (LoopbackScope::ProxyPortsOnly, true) => LoopbackGrant::NarrowedToProxy,
        (LoopbackScope::ProxyPortsOnly, false) => LoopbackGrant::Withheld,
    }
}

impl LoopbackGrant {
    pub fn adds_exemption(self) -> bool {
        !matches!(self, LoopbackGrant::Withheld)
    }
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum IpLayer {
    ConnectV4,
    ConnectV6,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum FilterAction {
    Permit,
    Block,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub struct FilterSpec {
    pub layer: IpLayer,
    pub action: FilterAction,
    pub loopback_port: Option<u16>,
    pub weight: u8,
}

pub const PERMIT_WEIGHT: u8 = 15;
pub const BLOCK_WEIGHT: u8 = 0;

pub fn proxy_only_filters(http_port: u16, socks_port: u16) -> Result<Vec<FilterSpec>> {
    if http_port == 0 || socks_port == 0 {
        bail!("proxy ports must be non-zero");
    }
    let ports: Vec<u16> = if http_port == socks_port {
        vec![http_port]
    } else {
        vec![http_port, socks_port]
    };
    let permits = ports.into_iter().map(|port| FilterSpec {
        layer: IpLayer::ConnectV4,
        action: FilterAction::Permit,
        loopback_port: Some(port),
        weight: PERMIT_WEIGHT,
    });
    let blocks = [IpLayer::ConnectV4, IpLayer::ConnectV6]
        .into_iter()
        .map(|layer| FilterSpec {
            layer,
            action: FilterAction::Block,
            loopback_port: None,
            weight: BLOCK_WEIGHT,
        });
    Ok(permits.chain(blocks).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_services_on_keeps_the_port_agnostic_exemption() {
        assert_eq!(
            loopback_grant(LoopbackScope::AnyPort, false),
            LoopbackGrant::PortAgnostic
        );
        assert_eq!(
            loopback_grant(LoopbackScope::AnyPort, true),
            LoopbackGrant::PortAgnostic
        );
    }

    #[test]
    fn local_services_off_narrows_when_the_filter_is_installed() {
        assert_eq!(
            loopback_grant(LoopbackScope::ProxyPortsOnly, true),
            LoopbackGrant::NarrowedToProxy
        );
    }

    #[test]
    fn local_services_off_withholds_loopback_when_narrowing_fails() {
        let grant = loopback_grant(LoopbackScope::ProxyPortsOnly, false);
        assert_eq!(grant, LoopbackGrant::Withheld);
        assert!(!grant.adds_exemption());
    }

    #[test]
    fn only_a_withheld_grant_skips_the_exemption() {
        assert!(LoopbackGrant::PortAgnostic.adds_exemption());
        assert!(LoopbackGrant::NarrowedToProxy.adds_exemption());
    }

    #[test]
    fn filters_permit_exactly_the_two_proxy_ports_on_ipv4_loopback() {
        let filters = proxy_only_filters(8080, 1080).unwrap();
        let permits: Vec<_> = filters
            .iter()
            .filter(|f| f.action == FilterAction::Permit)
            .collect();
        assert_eq!(permits.len(), 2);
        assert!(permits.iter().all(|f| f.layer == IpLayer::ConnectV4));
        assert_eq!(
            permits.iter().map(|f| f.loopback_port).collect::<Vec<_>>(),
            vec![Some(8080), Some(1080)]
        );
    }

    #[test]
    fn filters_block_everything_else_on_both_address_families() {
        let filters = proxy_only_filters(8080, 1080).unwrap();
        let blocks: Vec<_> = filters
            .iter()
            .filter(|f| f.action == FilterAction::Block)
            .collect();
        assert_eq!(blocks.len(), 2);
        assert!(blocks.iter().all(|f| f.loopback_port.is_none()));
        assert!(blocks.iter().any(|f| f.layer == IpLayer::ConnectV4));
        assert!(blocks.iter().any(|f| f.layer == IpLayer::ConnectV6));
    }

    #[test]
    fn permits_outweigh_blocks() {
        let filters = proxy_only_filters(8080, 1080).unwrap();
        let lowest_permit = filters
            .iter()
            .filter(|f| f.action == FilterAction::Permit)
            .map(|f| f.weight)
            .min()
            .unwrap();
        let highest_block = filters
            .iter()
            .filter(|f| f.action == FilterAction::Block)
            .map(|f| f.weight)
            .max()
            .unwrap();
        assert!(lowest_permit > highest_block);
    }

    #[test]
    fn ipv6_is_never_permitted() {
        let filters = proxy_only_filters(8080, 1080).unwrap();
        assert!(!filters
            .iter()
            .any(|f| f.layer == IpLayer::ConnectV6 && f.action == FilterAction::Permit));
    }

    #[test]
    fn identical_ports_produce_one_permit() {
        let filters = proxy_only_filters(9000, 9000).unwrap();
        assert_eq!(
            filters
                .iter()
                .filter(|f| f.action == FilterAction::Permit)
                .count(),
            1
        );
    }

    #[test]
    fn zero_ports_are_rejected() {
        assert!(proxy_only_filters(0, 1080).is_err());
        assert!(proxy_only_filters(8080, 0).is_err());
    }
}
