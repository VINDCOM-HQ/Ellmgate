use anyhow::{bail, Result};

const MAX_HOST_LEN: usize = 253;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Pattern {
    Literal(String),
    Suffix(String),
}

#[derive(Debug, Clone, Default)]
pub struct Allowlist {
    patterns: Vec<Pattern>,
}

impl Allowlist {
    pub fn from_args(hosts: &[String]) -> Result<Self> {
        let mut patterns = Vec::with_capacity(hosts.len());
        for (idx, raw) in hosts.iter().enumerate() {
            let p = parse_pattern(raw).map_err(|e| anyhow::anyhow!("--allow-host[{idx}]: {e}"))?;
            patterns.push(p);
        }
        Ok(Self { patterns })
    }

    pub fn matches(&self, host: &str) -> bool {
        let Ok(normalised) = normalise_host(host) else {
            return false;
        };
        self.patterns
            .iter()
            .any(|p| pattern_matches(p, &normalised))
    }

    #[cfg(test)]
    pub fn host_names(&self) -> impl Iterator<Item = &str> {
        self.patterns.iter().map(|p| match p {
            Pattern::Literal(h) | Pattern::Suffix(h) => h.as_str(),
        })
    }
}

fn pattern_matches(p: &Pattern, host: &str) -> bool {
    match p {
        Pattern::Literal(expected) => expected == host,
        Pattern::Suffix(suffix) => {
            if host.len() <= suffix.len() + 1 {
                return false;
            }
            if !host.ends_with(suffix) {
                return false;
            }
            let boundary = host.len() - suffix.len() - 1;
            host.as_bytes().get(boundary) == Some(&b'.')
        }
    }
}

pub fn normalise_host(raw: &str) -> Result<String> {
    let trimmed = raw.trim_end_matches('.');
    if trimmed.is_empty() {
        bail!("empty host");
    }
    if trimmed.len() > MAX_HOST_LEN {
        bail!("host exceeds 253-char limit");
    }
    for byte in trimmed.bytes() {
        if byte < 0x20 || byte == 0x7f {
            bail!("host contains control byte");
        }
    }
    let ascii = idna::domain_to_ascii(trimmed)
        .map_err(|_| anyhow::anyhow!("host failed IDN normalisation"))?;
    if ascii.is_empty() {
        bail!("host normalised to empty");
    }
    Ok(ascii)
}

fn parse_pattern(raw: &str) -> Result<Pattern> {
    if raw.is_empty() {
        bail!("empty pattern");
    }
    for (i, ch) in raw.char_indices() {
        let c = ch;
        if c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\0' {
            bail!("pattern contains whitespace or control at byte {i}");
        }
        if c == ':' || c == '/' || c == '?' || c == '#' || c == '@' {
            bail!("pattern contains URI punctuation at byte {i}");
        }
    }
    if raw.len() > MAX_HOST_LEN + 2 {
        bail!("pattern exceeds max length");
    }

    let (is_wildcard, rest) = if let Some(r) = raw.strip_prefix("*.") {
        (true, r)
    } else {
        (false, raw)
    };
    if rest.contains('*') {
        bail!("wildcard permitted only as leading '*.' label");
    }
    if rest.is_empty() {
        bail!("pattern has no host portion");
    }

    let ascii = idna::domain_to_ascii(rest)
        .map_err(|_| anyhow::anyhow!("pattern failed IDN normalisation"))?;
    if ascii.is_empty() {
        bail!("pattern normalised to empty");
    }
    if ascii.len() > MAX_HOST_LEN {
        bail!("pattern exceeds 253-char DNS limit after normalisation");
    }

    Ok(if is_wildcard {
        Pattern::Suffix(ascii)
    } else {
        Pattern::Literal(ascii)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn al(raw: &[&str]) -> Allowlist {
        let v: Vec<String> = raw.iter().map(|s| s.to_string()).collect();
        Allowlist::from_args(&v).expect("valid test patterns")
    }

    #[test]
    fn literal_matches_exact() {
        let a = al(&["api.example.com"]);
        assert!(a.matches("api.example.com"));
        assert!(!a.matches("x.api.example.com"));
        assert!(!a.matches("example.com"));
    }

    #[test]
    fn literal_case_insensitive() {
        let a = al(&["API.Example.COM"]);
        assert!(a.matches("api.example.com"));
        assert!(a.matches("API.EXAMPLE.COM"));
    }

    #[test]
    fn literal_strips_trailing_dot() {
        let a = al(&["api.example.com"]);
        assert!(a.matches("api.example.com."));
    }

    #[test]
    fn wildcard_matches_subdomains() {
        let a = al(&["*.example.com"]);
        assert!(a.matches("a.example.com"));
        assert!(a.matches("deep.nested.example.com"));
        assert!(!a.matches("example.com"));
        assert!(!a.matches("evilexample.com"));
        assert!(!a.matches("example.com.evil.org"));
    }

    #[test]
    fn wildcard_case_insensitive() {
        let a = al(&["*.Example.COM"]);
        assert!(a.matches("A.example.com"));
    }

    #[test]
    fn idn_normalisation_roundtrip() {
        let a = al(&["xn--r8jz45g.jp"]);
        assert!(a.matches("例え.jp"));
        assert!(a.matches("xn--r8jz45g.jp"));
    }

    #[test]
    fn idn_wildcard() {
        let a = al(&["*.例え.jp"]);
        assert!(a.matches("api.例え.jp"));
        assert!(a.matches("api.xn--r8jz45g.jp"));
        assert!(!a.matches("例え.jp"));
    }

    #[test]
    fn rejects_empty_host_query() {
        let a = al(&["example.com"]);
        assert!(!a.matches(""));
    }

    #[test]
    fn rejects_overlong_host() {
        let a = al(&["example.com"]);
        let big = "a".repeat(300);
        assert!(!a.matches(&big));
    }

    #[test]
    fn rejects_control_bytes_in_host() {
        let a = al(&["example.com"]);
        assert!(!a.matches("example.com\r"));
        assert!(!a.matches("example.com\n"));
        assert!(!a.matches("ex\tample.com"));
    }

    #[test]
    fn parse_rejects_whitespace_pattern() {
        assert!(Allowlist::from_args(&["exa mple.com".into()]).is_err());
        assert!(Allowlist::from_args(&["example.com\t".into()]).is_err());
    }

    #[test]
    fn parse_rejects_embedded_wildcard() {
        assert!(Allowlist::from_args(&["a.*.example.com".into()]).is_err());
        assert!(Allowlist::from_args(&["*".into()]).is_err());
    }

    #[test]
    fn parse_rejects_uri_punctuation() {
        assert!(Allowlist::from_args(&["example.com:443".into()]).is_err());
        assert!(Allowlist::from_args(&["example.com/foo".into()]).is_err());
        assert!(Allowlist::from_args(&["user@example.com".into()]).is_err());
    }

    #[test]
    fn host_names_iter_exposes_all() {
        let a = al(&["a.example.com", "*.b.example.com"]);
        let names: Vec<&str> = a.host_names().collect();
        assert_eq!(names.len(), 2);
    }

    #[test]
    fn empty_allowlist_denies_everything() {
        let a = Allowlist::default();
        assert!(!a.matches("example.com"));
        assert!(!a.matches("anything.at.all"));
    }
}
