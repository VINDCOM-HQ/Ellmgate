use url::{Host, Url};

const WILDCARD_PREFIX: &str = "*.";
const WWW_PREFIX: &str = "www.";
const MAX_HOSTNAME_LENGTH: usize = 253;
const MAX_LABEL_LENGTH: usize = 63;
const MAX_INPUT_LENGTH: usize = 1024;
const REJECTED_CHARACTERS: &[char] = &[
    '/', '\\', '?', '#', '@', ':', '%', '[', ']', '<', '>', '"', '\'', '`', '^', '{', '}', '|',
    '*', ',', ';', '=', '!', '$', '&', '(', ')', '+', '~',
];

struct DomainPattern {
    wildcard: bool,
    base: String,
}

fn unbracket(value: &str) -> &str {
    value
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(value)
}

fn is_unparseable_host_text(value: &str) -> bool {
    value
        .chars()
        .any(|c| c.is_whitespace() || matches!(c, '@' | '/' | '?' | '#' | '\\'))
}

pub fn url_hostname(raw_url: &str) -> Option<String> {
    let parsed = Url::parse(raw_url).ok()?;
    let host = parsed.host_str()?;
    let trimmed = unbracket(host).trim_end_matches('.').to_ascii_lowercase();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed)
}

pub fn to_ascii_host(host: &str) -> String {
    let lowered = host.trim().to_lowercase();
    let bare = unbracket(&lowered).trim_end_matches('.');
    if bare.is_empty() || is_unparseable_host_text(bare) {
        return bare.to_string();
    }
    let candidate = if bare.contains(':') {
        format!("[{bare}]")
    } else {
        bare.to_string()
    };
    Url::parse(&format!("http://{candidate}/"))
        .ok()
        .and_then(|parsed| {
            parsed
                .host_str()
                .map(|parsed_host| unbracket(parsed_host).trim_end_matches('.').to_string())
        })
        .filter(|parsed_host| !parsed_host.is_empty())
        .unwrap_or_else(|| bare.to_string())
}

fn is_scheme(value: &str) -> bool {
    let mut chars = value.chars();
    chars.next().is_some_and(|first| first.is_ascii_lowercase())
        && chars
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '+' | '.' | '-'))
}

fn strip_scheme(value: &str) -> &str {
    match value.split_once("://") {
        Some((scheme, rest)) if is_scheme(scheme) => rest,
        _ => value,
    }
}

fn parse_pattern(raw: &str) -> DomainPattern {
    let lowered = raw.trim().to_lowercase();
    let host_part = strip_scheme(&lowered)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    match host_part.strip_prefix(WILDCARD_PREFIX) {
        Some(rest) => DomainPattern {
            wildcard: true,
            base: to_ascii_host(rest),
        },
        None => DomainPattern {
            wildcard: false,
            base: to_ascii_host(host_part),
        },
    }
}

fn without_www(host: &str) -> &str {
    match host.strip_prefix(WWW_PREFIX) {
        Some(rest) if !rest.is_empty() => rest,
        _ => host,
    }
}

pub fn host_matches(hostname: &str, pattern: &str) -> bool {
    let host = to_ascii_host(hostname);
    let DomainPattern { wildcard, base } = parse_pattern(pattern);
    if host.is_empty() || base.is_empty() {
        return false;
    }
    let is_subdomain = host.ends_with(&format!(".{base}"));
    if wildcard {
        return is_subdomain;
    }
    without_www(&host) == without_www(&base) || is_subdomain
}

fn is_valid_label(label: &str) -> bool {
    let bytes = label.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_LABEL_LENGTH
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || *byte == b'-')
        && bytes.first().is_some_and(|byte| *byte != b'-')
        && bytes.last().is_some_and(|byte| *byte != b'-')
}

fn is_valid_ascii_hostname(value: &str) -> bool {
    if value.is_empty() || value.len() > MAX_HOSTNAME_LENGTH {
        return false;
    }
    let last_is_numeric = value
        .rsplit('.')
        .next()
        .is_some_and(|label| !label.is_empty() && label.bytes().all(|byte| byte.is_ascii_digit()));
    !last_is_numeric && value.split('.').all(is_valid_label)
}

fn strict_ascii_hostname(raw: &str) -> Option<String> {
    let lowered = raw.trim().to_lowercase();
    let trimmed = lowered.trim_end_matches('.');
    if trimmed.is_empty() || trimmed.len() > MAX_INPUT_LENGTH {
        return None;
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || REJECTED_CHARACTERS.contains(&c))
    {
        return None;
    }
    let parsed = Url::parse(&format!("http://{trimmed}/")).ok()?;
    let ascii = match parsed.host()? {
        Host::Domain(domain) => domain.trim_end_matches('.').to_string(),
        Host::Ipv4(_) | Host::Ipv6(_) => return None,
    };
    is_valid_ascii_hostname(&ascii).then_some(ascii)
}

fn strip_www(hostname: String) -> String {
    match hostname.strip_prefix(WWW_PREFIX) {
        Some(rest) if rest.contains('.') => rest.to_string(),
        _ => hostname,
    }
}

pub fn normalise_lookup_host(raw: &str) -> Option<String> {
    strict_ascii_hostname(raw).map(strip_www)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LookupHost {
    Name(String),
    Address,
    Unrecognised,
}

fn is_lenient_label(label: &str) -> bool {
    let bytes = label.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= MAX_LABEL_LENGTH
        && bytes.iter().all(|byte| {
            byte.is_ascii_lowercase() || byte.is_ascii_digit() || matches!(*byte, b'-' | b'_')
        })
}

fn is_lenient_hostname(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= MAX_HOSTNAME_LENGTH
        && value.split('.').all(is_lenient_label)
}

pub fn classify_lookup_host(raw: &str) -> LookupHost {
    let lowered = raw.trim().to_lowercase();
    let trimmed = unbracket(lowered.trim_end_matches('.')).trim_end_matches('.');
    if trimmed.is_empty() || trimmed.len() > MAX_INPUT_LENGTH {
        return LookupHost::Unrecognised;
    }
    if trimmed.parse::<std::net::IpAddr>().is_ok() {
        return LookupHost::Address;
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || c.is_whitespace() || REJECTED_CHARACTERS.contains(&c))
    {
        return LookupHost::Unrecognised;
    }
    let Ok(parsed) = Url::parse(&format!("http://{trimmed}/")) else {
        return LookupHost::Unrecognised;
    };
    match parsed.host() {
        Some(Host::Domain(domain)) => {
            let ascii = domain.trim_end_matches('.');
            if is_lenient_hostname(ascii) {
                LookupHost::Name(strip_www(ascii.to_string()))
            } else {
                LookupHost::Unrecognised
            }
        }
        Some(Host::Ipv4(_) | Host::Ipv6(_)) => LookupHost::Address,
        None => LookupHost::Unrecognised,
    }
}

pub fn lenient_lookup_host(raw: &str) -> Option<String> {
    match classify_lookup_host(raw) {
        LookupHost::Name(name) => Some(name),
        LookupHost::Address | LookupHost::Unrecognised => None,
    }
}

pub fn lookup_suffixes(hostname: &str) -> impl Iterator<Item = &str> {
    host_suffixes(hostname).filter(|suffix| is_valid_ascii_hostname(suffix))
}

pub fn host_suffixes(hostname: &str) -> impl Iterator<Item = &str> {
    std::iter::once(hostname).chain(
        hostname
            .match_indices('.')
            .map(move |(index, _)| &hostname[index + 1..]),
    )
}

pub fn is_equal_or_under(hostname: &str, domain: &str) -> bool {
    hostname == domain
        || hostname
            .strip_suffix(domain)
            .is_some_and(|prefix| prefix.ends_with('.'))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lookup_hosts_are_normalised_like_the_typescript_reader() {
        assert_eq!(
            normalise_lookup_host("  WWW.Example.COM.. ").as_deref(),
            Some("example.com")
        );
        assert_eq!(
            normalise_lookup_host("bücher.de").as_deref(),
            Some("xn--bcher-kva.de")
        );
        assert_eq!(
            normalise_lookup_host("faß.de").as_deref(),
            Some("xn--fa-hia.de")
        );
        assert_eq!(
            normalise_lookup_host("www.www.example.com").as_deref(),
            Some("www.example.com")
        );
        assert_eq!(normalise_lookup_host("www.com").as_deref(), Some("www.com"));
        assert_eq!(normalise_lookup_host("xxx").as_deref(), Some("xxx"));
    }

    #[test]
    fn lookup_hosts_reject_addresses_and_junk() {
        for input in [
            "1.2.3.4",
            "0x7f.1",
            "[::1]",
            "::1",
            "",
            "exa mple.com",
            "example.com/path",
            "user@example.com",
            "example.com:443",
            "*.example.com",
            "under_score.example",
            "-leading.example",
            "ex%61mple.com",
        ] {
            assert_eq!(normalise_lookup_host(input), None, "{input}");
        }
        let long_label = format!("{}.example", "a".repeat(64));
        assert_eq!(normalise_lookup_host(&long_label), None);
    }

    #[test]
    fn lenient_lookup_keeps_hosts_that_resolvers_accept() {
        for (input, expected) in [
            ("x_y.Example.com.", "x_y.example.com"),
            ("-x.example.com", "-x.example.com"),
            ("x-.example.com", "x-.example.com"),
            ("www._a.example.com", "_a.example.com"),
            ("bücher_x.de", "xn--bcher_x-n2a.de"),
            ("example.com", "example.com"),
        ] {
            assert_eq!(
                classify_lookup_host(input),
                LookupHost::Name(expected.to_string()),
                "{input}"
            );
        }
    }

    #[test]
    fn lenient_lookup_separates_addresses_from_unrecognised_hosts() {
        for input in ["1.2.3.4", "0x7f.1", "[::1]", "::1", "::ffff:8.8.8.8"] {
            assert_eq!(classify_lookup_host(input), LookupHost::Address, "{input}");
        }
        let long_label = format!("{}.example", "a".repeat(64));
        for input in [
            "",
            ".",
            "bad host.test",
            "a..b.example",
            "example.com/path",
            "user@example.com",
            "ex%61mple.com",
            long_label.as_str(),
        ] {
            assert_eq!(
                classify_lookup_host(input),
                LookupHost::Unrecognised,
                "{input}"
            );
        }
    }

    #[test]
    fn lookup_suffixes_skip_labels_that_cannot_be_pack_entries() {
        let suffixes: Vec<&str> = lookup_suffixes("a.x_y.-b.shop.example").collect();
        assert_eq!(suffixes, vec!["shop.example", "example"]);
        let plain: Vec<&str> = lookup_suffixes("a.shop.example").collect();
        assert_eq!(plain, vec!["a.shop.example", "shop.example", "example"]);
    }

    #[test]
    fn suffixes_walk_down_to_the_top_level_domain() {
        let suffixes: Vec<&str> = host_suffixes("a.b.example.com").collect();
        assert_eq!(
            suffixes,
            vec!["a.b.example.com", "b.example.com", "example.com", "com"]
        );
    }

    #[test]
    fn equal_or_under_does_not_match_lookalikes() {
        assert!(is_equal_or_under("example.com", "example.com"));
        assert!(is_equal_or_under("a.example.com", "example.com"));
        assert!(!is_equal_or_under("notexample.com", "example.com"));
    }
}
