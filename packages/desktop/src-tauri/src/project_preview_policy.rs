use url::Url;

fn web_url(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host().is_some()
        && url.port_or_known_default().is_some_and(|port| port != 0)
        && url.username().is_empty()
        && url.password().is_none()
}

pub(super) fn is_loopback(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1" | "[::1]" | "localhost")) && url.port().is_some()
}

fn public_domain(url: &Url) -> bool {
    let Some(host) = url.domain() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    host.contains('.')
        && ![
            "localhost",
            "local",
            "internal",
            "test",
            "invalid",
            "onion",
            "home.arpa",
        ]
        .iter()
        .any(|&suffix| {
            host == suffix
                || host
                    .strip_suffix(suffix)
                    .is_some_and(|prefix| prefix.ends_with('.'))
        })
}

pub(crate) fn project_preview_url(input: &str) -> Option<Url> {
    if input.len() > 2048
        || input
            .bytes()
            .any(|byte| byte.is_ascii_control() || byte == b'\\')
    {
        return None;
    }
    let (scheme, rest) = input.split_once("://")?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if !matches!(scheme, "http" | "https") || authority.is_empty() || authority.contains('@') {
        return None;
    }
    let url = Url::parse(input).ok()?;
    let explicit_loopback = authority
        .rsplit_once(':')
        .is_some_and(|(host, _)| Some(host) == url.host_str())
        && is_loopback(&url);
    (web_url(&url) && (explicit_loopback || public_domain(&url))).then_some(url)
}

#[derive(Clone)]
pub(super) struct NavigationPolicy {
    initial: Url,
    protected: Vec<Url>,
}

impl NavigationPolicy {
    pub(super) fn new(initial: Url, protected: Vec<Url>) -> Self {
        Self { initial, protected }
    }

    pub(super) fn allows(&self, candidate: &Url) -> bool {
        if !web_url(candidate)
            || self.protected.iter().any(|origin| {
                candidate.port_or_known_default() == origin.port_or_known_default()
                    && (is_loopback(origin)
                        || candidate.host_str().zip(origin.host_str()).is_some_and(
                            |(target, protected)| {
                                target.trim_end_matches('.') == protected.trim_end_matches('.')
                            },
                        ))
            })
        {
            return false;
        }
        if is_loopback(&self.initial) {
            candidate.origin() == self.initial.origin()
        } else {
            public_domain(candidate)
        }
    }
}

#[cfg(test)]
#[path = "project_preview_policy_tests.rs"]
mod tests;
