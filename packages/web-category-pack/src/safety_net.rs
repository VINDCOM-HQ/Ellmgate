use std::collections::HashSet;

use crate::error::SafetyNetError;
use crate::host::{host_suffixes, lenient_lookup_host, normalise_lookup_host};

const BUNDLED_SAFETY_NET: &str = include_str!("../../web-categories/safety-net.txt");

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SafetyNet {
    domains: HashSet<String>,
}

impl SafetyNet {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn bundled() -> Result<Self, SafetyNetError> {
        Self::from_text(BUNDLED_SAFETY_NET)
    }

    pub fn from_text(text: &str) -> Result<Self, SafetyNetError> {
        let domains = text
            .lines()
            .enumerate()
            .map(|(index, line)| (index + 1, line.trim()))
            .filter(|(_, line)| !line.is_empty() && !line.starts_with('#'))
            .map(|(line_number, line)| {
                normalise_lookup_host(line)
                    .filter(|domain| domain.contains('.'))
                    .ok_or(SafetyNetError { line: line_number })
            })
            .collect::<Result<HashSet<String>, SafetyNetError>>()?;
        Ok(Self { domains })
    }

    pub fn len(&self) -> usize {
        self.domains.len()
    }

    pub fn is_empty(&self) -> bool {
        self.domains.is_empty()
    }

    pub fn contains_domain(&self, domain: &str) -> bool {
        self.domains.contains(domain)
    }

    pub fn covers(&self, host: &str) -> bool {
        self.covering_domain(host).is_some()
    }

    pub fn covering_domain(&self, host: &str) -> Option<String> {
        let normalised = lenient_lookup_host(host)?;
        host_suffixes(&normalised)
            .find(|suffix| self.domains.contains(*suffix))
            .map(str::to_string)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_equal_and_descendant_hosts_only() {
        let net = SafetyNet::from_text("# business critical\ngithub.com\n\nWWW.Example.org\n")
            .unwrap_or_default();
        assert_eq!(net.len(), 2);
        assert!(net.covers("github.com"));
        assert!(net.covers("API.GitHub.com."));
        assert!(net.covers("www.example.org"));
        assert!(!net.covers("notgithub.com"));
        assert!(!net.covers("github.com.evil.test"));
    }

    #[test]
    fn the_covering_domain_is_the_deepest_listed_suffix() {
        let net = SafetyNet::from_text("github.io\nteam.github.io\n").unwrap_or_default();
        assert_eq!(
            net.covering_domain("a.team.github.io").as_deref(),
            Some("team.github.io")
        );
        assert_eq!(
            net.covering_domain("WWW.other.github.io").as_deref(),
            Some("github.io")
        );
        assert_eq!(net.covering_domain("example.org"), None);
    }

    #[test]
    fn hosts_with_underscore_or_edge_hyphen_labels_are_still_covered() {
        let net = SafetyNet::from_text("github.com\n").unwrap_or_default();
        assert_eq!(
            net.covering_domain("x_y.github.com").as_deref(),
            Some("github.com")
        );
        assert!(net.covers("-x.github.com"));
        assert!(net.covers("x-.github.com"));
        assert!(!net.covers("x_y.example.com"));
    }

    #[test]
    fn rejects_invalid_lines_with_their_line_number() {
        assert_eq!(
            SafetyNet::from_text("github.com\nnot a domain\n"),
            Err(SafetyNetError { line: 2 })
        );
        assert_eq!(
            SafetyNet::from_text("com\n"),
            Err(SafetyNetError { line: 1 })
        );
        assert_eq!(
            SafetyNet::from_text("x_y.example.com\n"),
            Err(SafetyNetError { line: 1 })
        );
    }

    #[test]
    fn the_bundled_safety_net_parses() {
        let net = SafetyNet::bundled().unwrap_or_default();
        assert!(net.len() > 150);
        assert!(net.covers("login.microsoftonline.com"));
        assert!(net.covers("someone.github.io"));
    }
}
