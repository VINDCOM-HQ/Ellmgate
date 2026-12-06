use crate::args::{Mode, Network};
use crate::loopback_scope::LoopbackScope;
use crate::sandbox_account::AccountKind;

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Launch {
    SandboxAccount(AccountKind),
    AppContainer(ContainerNetwork),
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum LocalReach {
    Allowed,
    Refused,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum ContainerNetwork {
    Open(LocalReach),
    Proxy { http: u16, socks: u16 },
    Denied,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum NetworkCapability {
    InternetClient,
    PrivateNetworkClientServer,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Accounts {
    Installed,
    Absent,
}

pub fn launch(mode: Mode, network: Network, local: LocalReach, accounts: Accounts) -> Launch {
    match (mode, network, accounts) {
        (Mode::Workspace, Network::Open, Accounts::Installed) => {
            Launch::SandboxAccount(AccountKind::Online)
        }
        (Mode::Workspace, Network::Denied, Accounts::Installed) => {
            Launch::SandboxAccount(AccountKind::Offline)
        }
        (Mode::Workspace, Network::Open, Accounts::Absent) => {
            Launch::AppContainer(ContainerNetwork::Open(LocalReach::Allowed))
        }
        (Mode::Strict, Network::Open, _) => Launch::AppContainer(ContainerNetwork::Open(local)),
        (_, Network::Proxy { http, socks }, _) => {
            Launch::AppContainer(ContainerNetwork::Proxy { http, socks })
        }
        (_, Network::Denied, _) => Launch::AppContainer(ContainerNetwork::Denied),
    }
}

impl ContainerNetwork {
    pub fn capabilities(self) -> &'static [NetworkCapability] {
        match self {
            ContainerNetwork::Open(LocalReach::Allowed) => &[
                NetworkCapability::InternetClient,
                NetworkCapability::PrivateNetworkClientServer,
            ],
            ContainerNetwork::Open(LocalReach::Refused) => &[NetworkCapability::InternetClient],
            ContainerNetwork::Proxy { .. } | ContainerNetwork::Denied => &[],
        }
    }

    pub fn loopback(self, proxy_scope: LoopbackScope) -> Option<LoopbackScope> {
        match self {
            ContainerNetwork::Open(LocalReach::Allowed) => Some(LoopbackScope::AnyPort),
            ContainerNetwork::Open(LocalReach::Refused) => None,
            ContainerNetwork::Proxy { .. } => Some(proxy_scope),
            ContainerNetwork::Denied => None,
        }
    }

    pub fn proxy_http_port(self) -> Option<u16> {
        match self {
            ContainerNetwork::Proxy { http, .. } => Some(http),
            ContainerNetwork::Open(_) | ContainerNetwork::Denied => None,
        }
    }

    #[cfg(windows)]
    pub fn is_open(self) -> bool {
        matches!(self, ContainerNetwork::Open(_))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROXY: Network = Network::Proxy {
        http: 8080,
        socks: 8081,
    };

    const LOCAL: [LocalReach; 2] = [LocalReach::Allowed, LocalReach::Refused];

    #[test]
    fn workspace_mode_runs_as_a_sandbox_account_when_one_is_installed() {
        for local in LOCAL {
            assert_eq!(
                launch(Mode::Workspace, Network::Open, local, Accounts::Installed),
                Launch::SandboxAccount(AccountKind::Online)
            );
            assert_eq!(
                launch(Mode::Workspace, Network::Denied, local, Accounts::Installed),
                Launch::SandboxAccount(AccountKind::Offline)
            );
        }
    }

    #[test]
    fn no_launch_ever_runs_as_the_user_without_an_appcontainer() {
        for mode in [Mode::Workspace, Mode::Strict] {
            for network in [Network::Open, PROXY, Network::Denied] {
                for local in LOCAL {
                    assert!(
                        matches!(
                            launch(mode, network, local, Accounts::Absent),
                            Launch::AppContainer(_)
                        ),
                        "{mode:?} {network:?}"
                    );
                }
            }
        }
    }

    #[test]
    fn strict_mode_and_proxied_commands_never_use_a_sandbox_account() {
        for network in [Network::Open, PROXY, Network::Denied] {
            for local in LOCAL {
                assert!(matches!(
                    launch(Mode::Strict, network, local, Accounts::Installed),
                    Launch::AppContainer(_)
                ));
            }
        }
        assert_eq!(
            launch(
                Mode::Workspace,
                PROXY,
                LocalReach::Refused,
                Accounts::Installed
            ),
            Launch::AppContainer(ContainerNetwork::Proxy {
                http: 8080,
                socks: 8081
            })
        );
    }

    #[test]
    fn strict_mode_with_the_network_open_reaches_local_services_only_when_allowed() {
        for local in LOCAL {
            assert_eq!(
                launch(Mode::Strict, Network::Open, local, Accounts::Absent),
                Launch::AppContainer(ContainerNetwork::Open(local))
            );
        }
        assert_eq!(
            launch(
                Mode::Workspace,
                Network::Open,
                LocalReach::Refused,
                Accounts::Absent
            ),
            Launch::AppContainer(ContainerNetwork::Open(LocalReach::Allowed))
        );
    }

    #[test]
    fn an_internet_only_container_gets_only_the_internet_capability_and_no_loopback() {
        let internet = ContainerNetwork::Open(LocalReach::Refused);
        assert_eq!(internet.capabilities(), [NetworkCapability::InternetClient]);
        for scope in [LoopbackScope::AnyPort, LoopbackScope::ProxyPortsOnly] {
            assert_eq!(internet.loopback(scope), None);
        }
    }

    #[test]
    fn an_open_container_allowed_local_services_reaches_the_local_network_and_any_local_port() {
        let open = ContainerNetwork::Open(LocalReach::Allowed);
        assert_eq!(
            open.capabilities(),
            [
                NetworkCapability::InternetClient,
                NetworkCapability::PrivateNetworkClientServer
            ]
        );
        for scope in [LoopbackScope::AnyPort, LoopbackScope::ProxyPortsOnly] {
            assert_eq!(open.loopback(scope), Some(LoopbackScope::AnyPort));
        }
    }

    #[test]
    fn denied_and_proxied_containers_get_no_network_capabilities() {
        assert!(ContainerNetwork::Denied.capabilities().is_empty());
        assert!(ContainerNetwork::Proxy { http: 1, socks: 2 }
            .capabilities()
            .is_empty());
        for scope in [LoopbackScope::AnyPort, LoopbackScope::ProxyPortsOnly] {
            assert_eq!(ContainerNetwork::Denied.loopback(scope), None);
            assert_eq!(
                ContainerNetwork::Proxy { http: 1, socks: 2 }.loopback(scope),
                Some(scope)
            );
        }
    }

    #[test]
    fn only_a_proxied_container_gets_proxy_variables() {
        assert_eq!(
            ContainerNetwork::Proxy { http: 7, socks: 8 }.proxy_http_port(),
            Some(7)
        );
        for local in LOCAL {
            assert_eq!(ContainerNetwork::Open(local).proxy_http_port(), None);
        }
        assert_eq!(ContainerNetwork::Denied.proxy_http_port(), None);
    }
}
