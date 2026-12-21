use crate::preview_origin::PreviewOrigin;
use crate::upstream_proxy::UpstreamProxies;
use crate::web_policy::WebPolicy;
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ProxyConfig {
    pub extra_ports: Arc<Vec<u16>>,
    pub allow_ip_literals: bool,
    pub max_connection_lifetime: Option<Duration>,
    pub web_policy: Option<Arc<WebPolicy>>,
    pub open_egress: bool,
    pub report_decisions: bool,
    pub deny_loopback: bool,
    pub internet_only: bool,
    pub preview_loopback: Option<PreviewOrigin>,
    pub upstream: Option<Arc<UpstreamProxies>>,
}

#[derive(Debug, Clone, Default)]
pub struct EgressOptions {
    pub report_decisions: bool,
    pub deny_loopback: bool,
    pub internet_only: bool,
    pub upstream: Option<UpstreamProxies>,
}

impl ProxyConfig {
    pub fn new(extra_ports: Vec<u16>, allow_ip_literals: bool, lifetime_secs: u64) -> Self {
        let max_connection_lifetime = if lifetime_secs == 0 {
            None
        } else {
            Some(Duration::from_secs(lifetime_secs))
        };
        Self {
            extra_ports: Arc::new(extra_ports),
            allow_ip_literals,
            max_connection_lifetime,
            web_policy: None,
            open_egress: false,
            report_decisions: false,
            deny_loopback: false,
            internet_only: false,
            preview_loopback: None,
            upstream: None,
        }
    }

    pub fn with_web_policy(self, web_policy: Option<Arc<WebPolicy>>, open_egress: bool) -> Self {
        Self {
            web_policy,
            open_egress,
            ..self
        }
    }

    pub fn with_egress_options(self, options: EgressOptions) -> Self {
        Self {
            report_decisions: options.report_decisions,
            deny_loopback: options.deny_loopback,
            internet_only: options.internet_only,
            upstream: options.upstream.map(Arc::new),
            ..self
        }
    }

    pub fn with_preview_loopback(self, preview_loopback: Option<PreviewOrigin>) -> Self {
        Self {
            preview_loopback,
            ..self
        }
    }

    pub fn permits_port(&self, port: u16) -> bool {
        if let Some(origin) = self.preview_loopback {
            return port == origin.port();
        }
        self.open_egress || crate::http_parse::is_allowed_port_with(port, &self.extra_ports)
    }

    pub fn permits_ip_literals(&self) -> bool {
        self.open_egress || self.allow_ip_literals
    }

    pub fn checks_destinations(&self) -> bool {
        !self.open_egress || self.internet_only
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifetime_zero_disables() {
        let c = ProxyConfig::new(vec![], false, 0);
        assert!(c.max_connection_lifetime.is_none());
    }

    #[test]
    fn lifetime_nonzero_stored() {
        let c = ProxyConfig::new(vec![], false, 300);
        assert_eq!(c.max_connection_lifetime, Some(Duration::from_secs(300)));
    }

    #[test]
    fn extra_ports_preserved() {
        let c = ProxyConfig::new(vec![3000, 9090], false, 0);
        assert_eq!(&*c.extra_ports, &vec![3000u16, 9090u16]);
    }
}
