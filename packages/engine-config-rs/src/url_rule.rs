use url::Url;

use crate::argument_path::percent_decoded_once;
use crate::rule_resolution::RuleAction;
use crate::tool_argument_key::text_pattern_matches;

const SCHEME_SEPARATOR: &str = "://";
const WEB_SCHEMES: [&str; 2] = ["http", "https"];
const ROOT_PATH: &str = "/";
const HOST_BARRIERS: &[char] = &['/', '?', '#', '@', ':'];
const NO_BARRIERS: &[char] = &[];
const WILDCARDS: &[char] = &['*', '?'];
const SCHEME_GLOB_SYMBOLS: &[char] = &['+', '-', '.', '*', '?'];
const LABEL_PROBE_SUFFIX: &str = ".invalid";
const OPTIONAL_ARGUMENTS_SUFFIX: &str = " *";
const DECODE_ROUNDS: usize = 4;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CanonicalUrl {
    pub scheme: String,
    pub host: String,
    pub port: Option<u16>,
    pub effective_port: Option<u16>,
    pub path_and_query: String,
}

impl CanonicalUrl {
    #[must_use]
    pub fn parse(raw: &str) -> Option<Self> {
        let url = Url::parse(raw.trim()).ok()?;
        let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
        if host.is_empty() {
            return None;
        }
        let query = url
            .query()
            .filter(|query| !query.is_empty())
            .map(|query| format!("?{query}"))
            .unwrap_or_default();
        Some(Self {
            scheme: url.scheme().to_ascii_lowercase(),
            host,
            port: url.port(),
            effective_port: url.port_or_known_default(),
            path_and_query: format!("{}{query}", url.path()),
        })
    }

    #[must_use]
    pub fn text(&self) -> String {
        let port = self.port.map(|port| format!(":{port}")).unwrap_or_default();
        format!(
            "{}{SCHEME_SEPARATOR}{}{port}{}",
            self.scheme, self.host, self.path_and_query
        )
    }
}

#[must_use]
pub fn canonical_url(raw: &str) -> Option<String> {
    CanonicalUrl::parse(raw).map(|url| url.text())
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct UrlPattern {
    scheme: Option<String>,
    host: String,
    port: Option<String>,
    path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reach {
    Exact,
    Wide,
}

fn normalised(text: &str) -> String {
    text.trim().replace('\\', "/")
}

fn covers_every_url(pattern: &str) -> bool {
    let normal = normalised(pattern);
    [
        Some(normal.as_str()),
        normal.strip_suffix(OPTIONAL_ARGUMENTS_SUFFIX),
    ]
    .into_iter()
    .flatten()
    .any(|variant| !variant.is_empty() && variant.chars().all(|symbol| symbol == '*'))
}

fn scheme_glob(candidate: &str) -> Option<String> {
    let valid = !candidate.is_empty()
        && candidate
            .chars()
            .all(|symbol| symbol.is_ascii_alphanumeric() || SCHEME_GLOB_SYMBOLS.contains(&symbol));
    valid.then(|| candidate.to_ascii_lowercase())
}

fn split_scheme(pattern: &str) -> (Option<String>, &str) {
    pattern
        .split_once(SCHEME_SEPARATOR)
        .and_then(|(scheme, rest)| scheme_glob(scheme).map(|scheme| (Some(scheme), rest)))
        .unwrap_or((None, pattern))
}

fn split_port(authority: &str) -> Option<(&str, Option<&str>)> {
    if authority.starts_with('[') {
        let close = authority.find(']')?;
        let (host, rest) = authority.split_at(close + 1);
        if rest.is_empty() {
            return Some((host, None));
        }
        return rest.strip_prefix(':').map(|port| (host, Some(port)));
    }
    match authority.split_once(':') {
        Some((_, port)) if port.contains(':') => None,
        Some((host, port)) => Some((host, Some(port))),
        None => Some((authority, None)),
    }
}

fn port_glob(port: Option<&str>) -> Option<Option<String>> {
    match port {
        None | Some("") => Some(None),
        Some(port)
            if port
                .chars()
                .all(|symbol| symbol.is_ascii_digit() || WILDCARDS.contains(&symbol)) =>
        {
            let trimmed = port.trim_start_matches('0');
            let canonical = if port.contains(WILDCARDS) || trimmed.is_empty() {
                port.to_string()
            } else {
                trimmed.to_string()
            };
            Some(Some(canonical))
        }
        Some(_) => None,
    }
}

fn canonical_label(label: &str) -> Option<String> {
    if label.is_ascii() {
        return Some(label.to_ascii_lowercase());
    }
    if label.contains(WILDCARDS) {
        return None;
    }
    let probe = Url::parse(&format!("http://{label}{LABEL_PROBE_SUFFIX}/")).ok()?;
    probe
        .host_str()?
        .strip_suffix(LABEL_PROBE_SUFFIX)
        .map(str::to_string)
}

fn canonical_host_glob(host: &str) -> Option<String> {
    if host.is_empty() {
        return None;
    }
    if !host.contains(WILDCARDS) {
        let probe = Url::parse(&format!("http://{host}/")).ok()?;
        let canonical = probe.host_str()?.trim_end_matches('.').to_ascii_lowercase();
        return (!canonical.is_empty()).then_some(canonical);
    }
    let labels: Option<Vec<String>> = host
        .trim_end_matches('.')
        .split('.')
        .map(canonical_label)
        .collect();
    labels.map(|labels| labels.join("."))
}

fn parse_pattern(pattern: &str) -> Option<UrlPattern> {
    let normal = normalised(pattern);
    let (scheme, rest) = split_scheme(&normal);
    let without_fragment = rest.split('#').next().unwrap_or_default();
    let (authority, path) = match without_fragment.find('/') {
        Some(index) => without_fragment.split_at(index),
        None => (without_fragment, ""),
    };
    if authority.contains('@') {
        return None;
    }
    let (host, port) = split_port(authority)?;
    Some(UrlPattern {
        scheme,
        host: canonical_host_glob(host)?,
        port: port_glob(port)?,
        path: if path.is_empty() {
            ROOT_PATH.to_string()
        } else {
            path.to_string()
        },
    })
}

fn glob_step(text: &[char], reach: &[bool], symbol: char, barriers: &[char]) -> Vec<bool> {
    let open = |index: usize| index > 0 && !barriers.contains(&text[index - 1]);
    match symbol {
        '*' => (0..=text.len())
            .scan(false, |carried, index| {
                let reached = reach[index] || (*carried && open(index));
                *carried = reached;
                Some(reached)
            })
            .collect(),
        '?' => (0..=text.len())
            .map(|index| open(index) && reach[index - 1])
            .collect(),
        literal => (0..=text.len())
            .map(|index| index > 0 && reach[index - 1] && text[index - 1] == literal)
            .collect(),
    }
}

fn glob(text: &str, pattern: &str, barriers: &[char]) -> bool {
    let symbols: Vec<char> = text.chars().collect();
    let start: Vec<bool> = (0..=symbols.len()).map(|index| index == 0).collect();
    pattern
        .chars()
        .fold(start, |reach, symbol| {
            glob_step(&symbols, &reach, symbol, barriers)
        })
        .last()
        .copied()
        .unwrap_or(false)
}

fn scheme_matches(url: &CanonicalUrl, scheme: Option<&str>, reach: Reach) -> bool {
    let web = WEB_SCHEMES.contains(&url.scheme.as_str());
    match scheme {
        None => web,
        Some(scheme) if reach == Reach::Wide && WEB_SCHEMES.contains(&scheme) => web,
        Some(scheme) => glob(&url.scheme, scheme, NO_BARRIERS),
    }
}

fn port_matches(url: &CanonicalUrl, port: Option<&str>, reach: Reach) -> bool {
    match port {
        None => reach == Reach::Wide || url.port.is_none(),
        Some(port) => url
            .effective_port
            .is_some_and(|effective| glob(&effective.to_string(), port, NO_BARRIERS)),
    }
}

fn decoded(text: &str) -> String {
    (0..DECODE_ROUNDS).fold(text.to_string(), |current, _| {
        percent_decoded_once(&current)
    })
}

fn path_matches(url: &CanonicalUrl, path: &str, reach: Reach) -> bool {
    glob(&url.path_and_query, path, NO_BARRIERS)
        || (reach == Reach::Wide && glob(&decoded(&url.path_and_query), path, NO_BARRIERS))
}

fn structural_match(url: &CanonicalUrl, pattern: &UrlPattern, reach: Reach) -> bool {
    scheme_matches(url, pattern.scheme.as_deref(), reach)
        && glob(&url.host, &pattern.host, HOST_BARRIERS)
        && port_matches(url, pattern.port.as_deref(), reach)
        && path_matches(url, &pattern.path, reach)
}

fn deny_matches(url: &str, pattern: &str) -> bool {
    let normal_pattern = normalised(pattern);
    let canonical = CanonicalUrl::parse(url);
    let structural = canonical.as_ref().is_some_and(|canonical| {
        parse_pattern(pattern)
            .is_some_and(|parsed| structural_match(canonical, &parsed, Reach::Wide))
    });
    structural
        || text_pattern_matches(&normalised(url), &normal_pattern)
        || canonical
            .is_some_and(|canonical| text_pattern_matches(&canonical.text(), &normal_pattern))
}

#[must_use]
pub fn url_rule_matches(url: &str, pattern: &str, action: RuleAction) -> bool {
    if covers_every_url(pattern) {
        return true;
    }
    if action == RuleAction::Deny {
        return deny_matches(url, pattern);
    }
    match (CanonicalUrl::parse(url), parse_pattern(pattern)) {
        (Some(canonical), Some(parsed)) => structural_match(&canonical, &parsed, Reach::Exact),
        _ => false,
    }
}
