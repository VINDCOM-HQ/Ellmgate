use url::Url;

pub(crate) const MAX_CONSOLE_URL_LEN: usize = 2048;
const MAX_HOST_LEN: usize = 253;
const MAX_LABEL_LEN: usize = 63;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ConsoleUrlError {
    Invalid,
    Scheme,
    Userinfo,
    Query,
    Fragment,
    Control,
    Length,
    Host,
    Port,
}

impl ConsoleUrlError {
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Scheme => "scheme",
            Self::Userinfo => "userinfo",
            Self::Query => "query",
            Self::Fragment => "fragment",
            Self::Control => "control",
            Self::Length => "length",
            Self::Host => "host",
            Self::Port => "port",
        }
    }
}

impl std::fmt::Display for ConsoleUrlError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "console URL is not valid ({})", self.code())
    }
}

impl std::error::Error for ConsoleUrlError {}

fn raw_authority_has_userinfo(input: &str) -> bool {
    let after_scheme = input
        .split_once(':')
        .map_or("", |(_, rest)| rest)
        .trim_start_matches(['/', '\\']);
    after_scheme
        .split(['/', '\\', '?', '#'])
        .next()
        .is_some_and(|authority| authority.contains('@'))
}

fn valid_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= MAX_LABEL_LEN
        && !label.starts_with('-')
        && !label.ends_with('-')
        && label
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

fn valid_hostname(host: &str) -> bool {
    host.starts_with('[') || (host.len() <= MAX_HOST_LEN && host.split('.').all(valid_label))
}

pub(crate) fn normalize_console_url(input: &str) -> Result<String, ConsoleUrlError> {
    let trimmed = input.trim_matches(|c: char| c.is_ascii_whitespace());
    if trimmed.chars().any(char::is_control) {
        return Err(ConsoleUrlError::Control);
    }
    if trimmed.chars().count() > MAX_CONSOLE_URL_LEN {
        return Err(ConsoleUrlError::Length);
    }
    let url = Url::parse(trimmed).map_err(|_| ConsoleUrlError::Invalid)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(ConsoleUrlError::Scheme);
    }
    let host = url
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or(ConsoleUrlError::Invalid)?;
    if raw_authority_has_userinfo(trimmed) || !url.username().is_empty() || url.password().is_some()
    {
        return Err(ConsoleUrlError::Userinfo);
    }
    if url.fragment().is_some() {
        return Err(ConsoleUrlError::Fragment);
    }
    if url.query().is_some() {
        return Err(ConsoleUrlError::Query);
    }
    if url.port() == Some(0) {
        return Err(ConsoleUrlError::Port);
    }
    if !valid_hostname(host) {
        return Err(ConsoleUrlError::Host);
    }
    let port = url
        .port()
        .map(|port| format!(":{port}"))
        .unwrap_or_default();
    let path = url.path().trim_end_matches('/').replace('^', "%5E");
    let canonical = format!("{}://{host}{port}{path}", url.scheme());
    if canonical.chars().count() > MAX_CONSOLE_URL_LEN {
        return Err(ConsoleUrlError::Length);
    }
    Ok(canonical)
}

pub(crate) fn is_canonical(input: &str) -> bool {
    normalize_console_url(input).is_ok_and(|canonical| canonical == input)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::credential_fixtures::FixtureUrl;
    use serde::Deserialize;

    const FIXTURE: &str =
        include_str!("../../../../../platform-core/test/fixtures/enrollment/console-url.json");

    const ALL_ERRORS: [ConsoleUrlError; 9] = [
        ConsoleUrlError::Invalid,
        ConsoleUrlError::Scheme,
        ConsoleUrlError::Userinfo,
        ConsoleUrlError::Query,
        ConsoleUrlError::Fragment,
        ConsoleUrlError::Control,
        ConsoleUrlError::Length,
        ConsoleUrlError::Host,
        ConsoleUrlError::Port,
    ];

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Case {
        name: String,
        input: FixtureUrl,
        canonical: Option<String>,
        error: Option<String>,
    }

    fn cases() -> Vec<Case> {
        serde_json::from_str(FIXTURE).expect("console url fixture parses")
    }

    #[test]
    fn golden_fixtures_canonicalise_or_reject_exactly_like_platform_core() {
        for case in cases() {
            let result = normalize_console_url(&case.input.resolve());
            match (&case.canonical, &case.error) {
                (Some(canonical), None) => {
                    assert_eq!(result.as_deref(), Ok(canonical.as_str()), "{}", case.name);
                    assert!(is_canonical(canonical), "{} is idempotent", case.name);
                }
                (None, Some(error)) => {
                    assert_eq!(
                        result.map_err(ConsoleUrlError::code),
                        Err(error.as_str()),
                        "{}",
                        case.name
                    );
                }
                _ => panic!("fixture {} must have exactly one outcome", case.name),
            }
        }
    }

    #[test]
    fn golden_fixtures_cover_every_rejection_reason() {
        let covered: std::collections::BTreeSet<String> =
            cases().into_iter().filter_map(|case| case.error).collect();
        let expected: std::collections::BTreeSet<String> = ALL_ERRORS
            .iter()
            .map(|error| error.code().to_string())
            .collect();
        assert_eq!(covered, expected);
    }

    #[test]
    fn non_canonical_input_is_not_canonical() {
        assert!(!is_canonical("https://console.example.com/"));
        assert!(!is_canonical("https://b\u{fc}cher.example"));
        assert!(!is_canonical("not a url"));
    }
}
