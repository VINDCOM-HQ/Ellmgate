use std::cmp::Ordering;
use std::fmt;

const MAX_LENGTH: usize = 64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ParseError {
    Empty,
    TooLong,
    Malformed(String),
}

impl fmt::Display for ParseError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Empty => formatter.write_str("the version is empty"),
            Self::TooLong => write!(
                formatter,
                "the version is longer than {MAX_LENGTH} characters"
            ),
            Self::Malformed(text) => write!(formatter, "{text:?} is not a SemVer 2.0.0 version"),
        }
    }
}

impl std::error::Error for ParseError {}

#[derive(Clone, Debug)]
enum Identifier {
    Numeric(u64),
    Alphanumeric(String),
}

impl Identifier {
    fn precedence(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Numeric(left), Self::Numeric(right)) => left.cmp(right),
            (Self::Numeric(_), Self::Alphanumeric(_)) => Ordering::Less,
            (Self::Alphanumeric(_), Self::Numeric(_)) => Ordering::Greater,
            (Self::Alphanumeric(left), Self::Alphanumeric(right)) => left.cmp(right),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Version {
    major: u64,
    minor: u64,
    patch: u64,
    pre_release: Vec<Identifier>,
    text: String,
}

impl Version {
    pub fn as_str(&self) -> &str {
        &self.text
    }

    pub fn core(&self) -> (u64, u64, u64) {
        (self.major, self.minor, self.patch)
    }

    pub fn is_pre_release(&self) -> bool {
        !self.pre_release.is_empty()
    }

    pub fn has_build_metadata(&self) -> bool {
        self.text.contains('+')
    }
}

impl fmt::Display for Version {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.text)
    }
}

impl Ord for Version {
    fn cmp(&self, other: &Self) -> Ordering {
        self.core()
            .cmp(&other.core())
            .then_with(|| compare_pre_release(&self.pre_release, &other.pre_release))
    }
}

impl PartialOrd for Version {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for Version {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}

impl Eq for Version {}

fn compare_pre_release(left: &[Identifier], right: &[Identifier]) -> Ordering {
    match (left.is_empty(), right.is_empty()) {
        (true, true) => Ordering::Equal,
        (true, false) => Ordering::Greater,
        (false, true) => Ordering::Less,
        (false, false) => left
            .iter()
            .zip(right)
            .map(|(a, b)| a.precedence(b))
            .find(|ordering| *ordering != Ordering::Equal)
            .unwrap_or_else(|| left.len().cmp(&right.len())),
    }
}

fn numeric(part: &str) -> Option<u64> {
    let digits = !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit());
    let leading_zero = part.len() > 1 && part.starts_with('0');
    if digits && !leading_zero {
        part.parse().ok()
    } else {
        None
    }
}

fn identifier_chars(part: &str) -> bool {
    !part.is_empty()
        && part
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

fn pre_release_identifier(part: &str) -> Option<Identifier> {
    if !identifier_chars(part) {
        return None;
    }
    if part.bytes().all(|byte| byte.is_ascii_digit()) {
        return numeric(part).map(Identifier::Numeric);
    }
    Some(Identifier::Alphanumeric(part.to_string()))
}

fn core_parts(core: &str) -> Option<(u64, u64, u64)> {
    let mut parts = core.split('.');
    let major = numeric(parts.next()?)?;
    let minor = numeric(parts.next()?)?;
    let patch = numeric(parts.next()?)?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

fn build_metadata_valid(build: Option<&str>) -> bool {
    build.is_none_or(|text| text.split('.').all(identifier_chars))
}

fn pre_release_parts(pre: Option<&str>) -> Option<Vec<Identifier>> {
    match pre {
        None => Some(Vec::new()),
        Some(text) => text.split('.').map(pre_release_identifier).collect(),
    }
}

fn parse_valid(text: &str) -> Option<Version> {
    let (rest, build) = match text.split_once('+') {
        Some((rest, build)) => (rest, Some(build)),
        None => (text, None),
    };
    let (core, pre) = match rest.split_once('-') {
        Some((core, pre)) => (core, Some(pre)),
        None => (rest, None),
    };
    let (major, minor, patch) = core_parts(core)?;
    let pre_release = pre_release_parts(pre)?;
    if !build_metadata_valid(build) {
        return None;
    }
    Some(Version {
        major,
        minor,
        patch,
        pre_release,
        text: text.to_string(),
    })
}

pub fn parse(text: &str) -> Result<Version, ParseError> {
    if text.is_empty() {
        return Err(ParseError::Empty);
    }
    if text.len() > MAX_LENGTH {
        return Err(ParseError::TooLong);
    }
    parse_valid(text).ok_or_else(|| ParseError::Malformed(text.to_string()))
}
