use crate::host::{LookupHost, classify_lookup_host, host_matches, to_ascii_host, url_hostname};
use crate::pack::Pack;
use crate::safety_net::SafetyNet;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Mode {
    #[default]
    Blocklist,
    Allowlist,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Enforcement {
    #[default]
    Enforce,
    Observe,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reason {
    CustomDomain,
    Category(String),
    ThreatFeed,
    NotAllowlisted,
    UnrecognisedHost,
    CategoriesUnavailable,
    ThreatFeedUnavailable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DenialCode {
    Policy,
    Category,
    ThreatFeed,
    UnrecognisedHost,
    CategoriesUnavailable,
    ThreatFeedUnavailable,
}

impl DenialCode {
    pub const ALL: [Self; 6] = [
        Self::Policy,
        Self::Category,
        Self::ThreatFeed,
        Self::UnrecognisedHost,
        Self::CategoriesUnavailable,
        Self::ThreatFeedUnavailable,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Policy => "policy",
            Self::Category => "category",
            Self::ThreatFeed => "threat_feed",
            Self::UnrecognisedHost => "unrecognised_host",
            Self::CategoriesUnavailable => "categories_unavailable",
            Self::ThreatFeedUnavailable => "threat_feed_unavailable",
        }
    }
}

impl Reason {
    pub const fn code(&self) -> DenialCode {
        match self {
            Self::CustomDomain | Self::NotAllowlisted => DenialCode::Policy,
            Self::Category(_) => DenialCode::Category,
            Self::ThreatFeed => DenialCode::ThreatFeed,
            Self::UnrecognisedHost => DenialCode::UnrecognisedHost,
            Self::CategoriesUnavailable => DenialCode::CategoriesUnavailable,
            Self::ThreatFeedUnavailable => DenialCode::ThreatFeedUnavailable,
        }
    }

    pub fn category_id(&self) -> Option<&str> {
        match self {
            Self::Category(id) => Some(id.as_str()),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    Allow,
    Block(Reason),
    WouldBlock(Reason),
}

impl Decision {
    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::Block(_))
    }

    pub fn is_would_block(&self) -> bool {
        matches!(self, Self::WouldBlock(_))
    }

    pub fn reason(&self) -> Option<&Reason> {
        match self {
            Self::Allow => None,
            Self::Block(reason) | Self::WouldBlock(reason) => Some(reason),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct PolicyInput<'a> {
    pub enabled: bool,
    pub mode: Mode,
    pub enforcement: Enforcement,
    pub allowed_domains: &'a [String],
    pub blocked_domains: &'a [String],
    pub enabled_categories: &'a [String],
    pub safety_net: &'a SafetyNet,
    pub pack: Option<&'a Pack>,
    pub threat_feed: Option<&'a Pack>,
}

fn category_reason(input: &PolicyInput<'_>, host: &str) -> Option<Reason> {
    let pack = input.pack?;
    let enabled = pack.category_set(input.enabled_categories);
    let matched = pack.lookup(host).intersection(enabled);
    matched
        .indices()
        .next()
        .and_then(|index| pack.category_ids().get(index))
        .map(|id| Reason::Category(id.clone()))
}

fn threat_feed_reason(
    input: &PolicyInput<'_>,
    host: &str,
    safety_domain: Option<&str>,
) -> Option<Reason> {
    let feed = input.threat_feed?;
    let matched = match safety_domain {
        Some(domain) => feed.lookup_strictly_under(host, domain),
        None => feed.lookup(host),
    };
    (!matched.is_empty()).then_some(Reason::ThreatFeed)
}

fn listing_active(input: &PolicyInput<'_>) -> bool {
    let categories_active = match input.pack {
        Some(pack) => !pack.category_set(input.enabled_categories).is_empty(),
        None => !input.enabled_categories.is_empty(),
    };
    categories_active || input.threat_feed.is_some()
}

fn blocking_reason(input: &PolicyInput<'_>, host: &str) -> Option<Reason> {
    if input
        .allowed_domains
        .iter()
        .any(|pattern| host_matches(host, pattern))
    {
        return None;
    }
    if input
        .blocked_domains
        .iter()
        .any(|pattern| host_matches(host, pattern))
    {
        return Some(Reason::CustomDomain);
    }
    if classify_lookup_host(host) == LookupHost::Unrecognised && listing_active(input) {
        return Some(Reason::UnrecognisedHost);
    }
    let safety_domain = input.safety_net.covering_domain(host);
    let listed = match safety_domain.as_deref() {
        Some(domain) => threat_feed_reason(input, host, Some(domain)),
        None => category_reason(input, host).or_else(|| threat_feed_reason(input, host, None)),
    };
    listed.or_else(|| (input.mode == Mode::Allowlist).then_some(Reason::NotAllowlisted))
}

fn with_enforcement(reason: Option<Reason>, enforcement: Enforcement) -> Decision {
    match (reason, enforcement) {
        (None, _) => Decision::Allow,
        (Some(reason), Enforcement::Enforce) => Decision::Block(reason),
        (Some(reason), Enforcement::Observe) => Decision::WouldBlock(reason),
    }
}

pub fn decide(input: &PolicyInput<'_>, host: &str) -> Decision {
    let normalised = to_ascii_host(host);
    if !input.enabled || normalised.is_empty() {
        return Decision::Allow;
    }
    with_enforcement(blocking_reason(input, &normalised), input.enforcement)
}

pub fn assess(input: &PolicyInput<'_>, host: &str, missing: MissingPacks) -> Decision {
    let normalised = to_ascii_host(host);
    if !input.enabled || normalised.is_empty() {
        return Decision::Allow;
    }
    let reason = blocking_reason(input, &normalised).or_else(|| {
        unavailable_reason(
            &normalised,
            input.allowed_domains,
            input.safety_net,
            missing,
        )
    });
    with_enforcement(reason, input.enforcement)
}

pub fn decide_url(input: &PolicyInput<'_>, raw_url: &str) -> Decision {
    match url_hostname(raw_url) {
        Some(host) => decide(input, &host),
        None => Decision::Allow,
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct MissingPacks {
    pub categories: bool,
    pub threat_feed: bool,
}

fn unavailable_reason(
    host: &str,
    allowed_domains: &[String],
    safety_net: &SafetyNet,
    missing: MissingPacks,
) -> Option<Reason> {
    if !missing.categories && !missing.threat_feed {
        return None;
    }
    if allowed_domains
        .iter()
        .any(|pattern| host_matches(host, pattern))
    {
        return None;
    }
    let name = match classify_lookup_host(host) {
        LookupHost::Address => return None,
        LookupHost::Name(name) => Some(name),
        LookupHost::Unrecognised => None,
    };
    let covered = name.as_deref().is_some_and(|name| safety_net.covers(name));
    let is_safety_domain = name
        .as_deref()
        .is_some_and(|name| safety_net.contains_domain(name));
    if missing.categories && !covered {
        return Some(Reason::CategoriesUnavailable);
    }
    if missing.threat_feed && !is_safety_domain {
        return Some(Reason::ThreatFeedUnavailable);
    }
    None
}

pub fn unavailable_detail(
    host: &str,
    allowed_domains: &[String],
    safety_net: &SafetyNet,
    missing: MissingPacks,
) -> Option<DenialCode> {
    match unavailable_reason(host, allowed_domains, safety_net, missing)? {
        reason @ (Reason::CategoriesUnavailable | Reason::ThreatFeedUnavailable) => {
            Some(reason.code())
        }
        _ => None,
    }
}
