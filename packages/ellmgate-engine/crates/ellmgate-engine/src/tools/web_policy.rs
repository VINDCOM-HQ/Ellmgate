use std::net::IpAddr;
use std::sync::OnceLock;

use ellmgate_gateway_api::web::WebEgressDetail;
use ellmgate_web_category_pack::{
    Decision, DenialCode, Enforcement, MissingPacks, Mode, PolicyInput, Reason, SafetyNet, assess,
    category_label,
};
use reqwest::Url;
use serde_json::Value;

pub(crate) use ellmgate_web_category_pack::to_ascii_host;

use crate::web_category_packs::{ResolvedPacks, enabled_categories};

pub(crate) fn web_policy_value(directory: &str) -> Option<Value> {
    let config = crate::config_get::config_get_internal(directory);
    config
        .get("webSearch")
        .filter(|value| value.is_object())
        .cloned()
}

const PRIVATE_NAME_SUFFIXES: [&str; 3] = [".localhost", ".internal", ".local"];

fn unbracket(value: &str) -> &str {
    value
        .strip_prefix('[')
        .and_then(|inner| inner.strip_suffix(']'))
        .unwrap_or(value)
}

pub(crate) fn extract_hostname(url: &str) -> Option<String> {
    let parsed = Url::parse(url).ok()?;
    let host = to_ascii_host(parsed.host_str()?);
    (!host.is_empty()).then_some(host)
}

pub(crate) fn is_private_hostname(hostname: &str) -> bool {
    let lowered = hostname.trim().to_lowercase();
    let host = unbracket(&lowered).trim_end_matches('.');
    if host == "localhost"
        || PRIVATE_NAME_SUFFIXES
            .iter()
            .any(|suffix| host.ends_with(suffix))
    {
        return true;
    }
    host.parse::<IpAddr>()
        .is_ok_and(ellmgate_declarative::host_guard::blocked_ip)
}

pub(crate) fn is_private_url(url: &str) -> bool {
    match extract_hostname(url) {
        None => true,
        Some(hostname) => is_private_hostname(&hostname),
    }
}

fn domain_list(policy: &Value, key: &str) -> Vec<String> {
    policy
        .get(key)
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

fn bundled_safety_net() -> Option<&'static SafetyNet> {
    static NET: OnceLock<Option<SafetyNet>> = OnceLock::new();
    NET.get_or_init(|| match SafetyNet::bundled() {
        Ok(net) => Some(net),
        Err(error) => {
            tracing::error!(%error, "the bundled web category safety net is invalid; category blocking fails closed");
            None
        }
    })
    .as_ref()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Denial {
    pub detail: WebEgressDetail,
    pub category_id: Option<String>,
}

impl Denial {
    pub const fn of(detail: WebEgressDetail) -> Self {
        Self {
            detail,
            category_id: None,
        }
    }

    pub fn category(id: impl Into<String>) -> Self {
        Self {
            detail: WebEgressDetail::Category,
            category_id: Some(id.into()),
        }
    }

    pub fn from_reason(reason: &Reason) -> Self {
        Self {
            detail: egress_detail(reason.code()),
            category_id: reason.category_id().map(str::to_string),
        }
    }
}

pub const fn egress_detail(code: DenialCode) -> WebEgressDetail {
    match code {
        DenialCode::Policy => WebEgressDetail::Policy,
        DenialCode::Category => WebEgressDetail::Category,
        DenialCode::ThreatFeed => WebEgressDetail::ThreatFeed,
        DenialCode::UnrecognisedHost => WebEgressDetail::UnrecognisedHost,
        DenialCode::CategoriesUnavailable => WebEgressDetail::CategoriesUnavailable,
        DenialCode::ThreatFeedUnavailable => WebEgressDetail::ThreatFeedUnavailable,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum PolicyOutcome {
    Allow,
    Deny(Denial),
    WouldDeny(Denial),
}

impl PolicyOutcome {
    pub(crate) fn denial(&self) -> Option<&Denial> {
        match self {
            Self::Allow => None,
            Self::Deny(denial) | Self::WouldDeny(denial) => Some(denial),
        }
    }

    pub(crate) fn is_allow(&self) -> bool {
        matches!(self, Self::Allow)
    }
}

pub(crate) fn is_observe_only(policy: Option<&Value>) -> bool {
    policy
        .and_then(|policy| policy.get("enforcement"))
        .and_then(Value::as_str)
        == Some("observe")
}

pub(crate) fn assess_host_with(host: &str, policy: &Value, packs: &ResolvedPacks) -> PolicyOutcome {
    assess_host_against(host, policy, packs, bundled_safety_net())
}

fn to_outcome(decision: Decision) -> PolicyOutcome {
    match decision {
        Decision::Allow => PolicyOutcome::Allow,
        Decision::Block(reason) => PolicyOutcome::Deny(Denial::from_reason(&reason)),
        Decision::WouldBlock(reason) => PolicyOutcome::WouldDeny(Denial::from_reason(&reason)),
    }
}

pub(crate) fn assess_host_against(
    host: &str,
    policy: &Value,
    packs: &ResolvedPacks,
    safety_net: Option<&SafetyNet>,
) -> PolicyOutcome {
    if policy.get("enabled").and_then(Value::as_bool) != Some(true) {
        return PolicyOutcome::Allow;
    }
    let allowed = domain_list(policy, "allowedDomains");
    let blocked = domain_list(policy, "blockedDomains");
    let categories = enabled_categories(policy);
    let no_net = SafetyNet::default();
    let category_pack = safety_net.and(packs.categories.ready());
    let input = PolicyInput {
        enabled: true,
        mode: if policy.get("mode").and_then(Value::as_str) == Some("allowlist") {
            Mode::Allowlist
        } else {
            Mode::Blocklist
        },
        enforcement: if is_observe_only(Some(policy)) {
            Enforcement::Observe
        } else {
            Enforcement::Enforce
        },
        allowed_domains: &allowed,
        blocked_domains: &blocked,
        enabled_categories: &categories,
        safety_net: safety_net.unwrap_or(&no_net),
        pack: category_pack.map(|verified| verified.pack.as_ref()),
        threat_feed: packs
            .threat_feed
            .ready()
            .map(|verified| verified.pack.as_ref()),
    };
    let missing = MissingPacks {
        categories: packs.categories.is_unavailable()
            || (!categories.is_empty() && safety_net.is_none()),
        threat_feed: packs.threat_feed.is_unavailable(),
    };
    to_outcome(assess(&input, host, missing))
}

pub(crate) fn assess_url_with(
    url: &str,
    policy: Option<&Value>,
    packs: &ResolvedPacks,
) -> PolicyOutcome {
    match (policy, extract_hostname(url)) {
        (Some(policy), Some(host)) => assess_host_with(&host, policy, packs),
        _ => PolicyOutcome::Allow,
    }
}

#[cfg(test)]
pub(crate) fn is_blocked(url: &str, policy: Option<&Value>) -> bool {
    !assess_url_with(url, policy, &crate::web_category_packs::resolve(policy)).is_allow()
}

fn reason_clause(denial: Option<&Denial>) -> String {
    match denial {
        Some(Denial {
            detail: WebEgressDetail::ThreatFeed,
            ..
        }) => " (listed by a threat intelligence feed)".to_string(),
        Some(Denial {
            detail: WebEgressDetail::Category,
            category_id: Some(id),
        }) => category_label(id)
            .map(|label| format!(" (blocked category: {label})"))
            .unwrap_or_default(),
        _ => String::new(),
    }
}

#[cfg(test)]
pub(crate) fn policy_denial(host: &str) -> String {
    policy_denial_with(host, None)
}

pub(crate) fn policy_denial_with(host: &str, denial: Option<&Denial>) -> String {
    match denial.map(|denial| denial.detail) {
        Some(WebEgressDetail::CategoriesUnavailable) => format!(
            "This organisation's web access policy blocks some website categories, but the category data is not available on this device yet, so {host} cannot be checked. Reconnect to your organisation's Ellmgate admin console and try again. Do not try to reach it another way."
        ),
        Some(WebEgressDetail::UnrecognisedHost) => format!(
            "This organisation's web access policy blocks some websites by category or threat feed, and {host} is not a host name that can be checked against them. Do not try to reach it another way."
        ),
        Some(WebEgressDetail::ThreatFeedUnavailable) => format!(
            "This organisation's web access policy uses a threat intelligence feed, but the feed is not available on this device yet, so {host} cannot be checked. Reconnect to your organisation's Ellmgate admin console and try again. Do not try to reach it another way."
        ),
        _ => format!(
            "This organisation's web access policy does not permit {host}{}. Do not try to reach it another way.",
            reason_clause(denial)
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ellmgate_web_category_pack::host_matches;
    use serde_json::json;

    #[test]
    fn private_hostnames_cover_loopback_and_ranges() {
        assert!(is_private_hostname("localhost"));
        assert!(is_private_hostname("app.localhost"));
        assert!(is_private_hostname("127.0.0.1"));
        assert!(is_private_hostname("10.0.0.5"));
        assert!(is_private_hostname("192.168.1.1"));
        assert!(is_private_hostname("172.16.0.1"));
        assert!(is_private_hostname("172.31.255.255"));
        assert!(!is_private_hostname("172.15.0.1"));
        assert!(!is_private_hostname("172.32.0.1"));
        assert!(is_private_hostname("169.254.169.254"));
        assert!(is_private_hostname("[::1]"));
        assert!(is_private_hostname("fd00::1"));
        assert!(is_private_hostname("service.internal"));
        assert!(is_private_hostname("printer.local"));
        assert!(!is_private_hostname("example.com"));
    }

    #[test]
    fn private_url_blocks_metadata_and_unparseable() {
        assert!(is_private_url("http://169.254.169.254/latest/meta-data"));
        assert!(is_private_url("http://127.0.0.1/x"));
        assert!(is_private_url("not a url"));
        assert!(!is_private_url("https://example.com/page"));
    }

    #[test]
    fn matches_domain_is_suffix_based() {
        assert!(host_matches("www.example.com", "example.com"));
        assert!(host_matches("sub.example.com", "example.com"));
        assert!(host_matches("sub.example.com", "*.example.com"));
        assert!(!host_matches("example.com", "*.example.com"));
        assert!(!host_matches("example.com.evil.com", "example.com"));
        assert!(!host_matches("notexample.com", "example.com"));
    }

    #[test]
    fn is_blocked_honours_blocklist_mode_and_allow_exceptions() {
        let policy = json!({
            "enabled": true,
            "mode": "blocklist",
            "blockedDomains": ["evil.com"],
            "allowedDomains": ["safe.evil.com"]
        });
        assert!(is_blocked("https://evil.com/x", Some(&policy)));
        assert!(is_blocked("https://sub.evil.com/x", Some(&policy)));
        assert!(!is_blocked("https://safe.evil.com/x", Some(&policy)));
        assert!(!is_blocked("https://good.com/x", Some(&policy)));
    }

    #[test]
    fn a_trailing_dot_hostname_does_not_escape_the_policy() {
        let policy = json!({
            "enabled": true,
            "mode": "blocklist",
            "blockedDomains": ["facebook.com"],
            "allowedDomains": []
        });
        assert!(is_blocked("https://facebook.com./", Some(&policy)));
        assert!(is_blocked("https://www.facebook.com../x", Some(&policy)));
    }

    #[test]
    fn is_blocked_honours_allowlist_mode() {
        let policy = json!({
            "enabled": true,
            "mode": "allowlist",
            "allowedDomains": ["safe.com"],
            "blockedDomains": []
        });
        assert!(!is_blocked("https://safe.com/x", Some(&policy)));
        assert!(is_blocked("https://other.com/x", Some(&policy)));
    }

    #[test]
    fn only_an_explicit_observe_enforcement_relaxes_the_policy() {
        assert!(is_observe_only(Some(&json!({ "enforcement": "observe" }))));
        assert!(!is_observe_only(Some(&json!({ "enforcement": "enforce" }))));
        assert!(!is_observe_only(Some(&json!({ "enforcement": "OBSERVE" }))));
        assert!(!is_observe_only(Some(&json!({}))));
        assert!(!is_observe_only(None));
    }

    #[test]
    fn public_names_starting_with_fc_or_fd_are_not_private() {
        for host in [
            "fcc.gov",
            "fdic.gov",
            "fcbarcelona.com",
            "fe80.example.com",
            "127.example.com",
        ] {
            assert!(!is_private_hostname(host), "{host}");
        }
        assert!(!is_private_url("https://www.fcc.gov/"));
    }

    #[test]
    fn unique_local_and_link_local_apply_only_to_ipv6_addresses() {
        assert!(is_private_hostname("fc00::1"));
        assert!(is_private_hostname("[fdff:ffff::1]"));
        assert!(is_private_hostname("febf::1"));
        assert!(is_private_hostname("fec0::1"));
        assert!(!is_private_hostname("2606:4700::1111"));
    }

    #[test]
    fn ipv4_mapped_ipv6_addresses_use_the_embedded_ipv4_address() {
        assert!(is_private_hostname("::ffff:127.0.0.1"));
        assert!(is_private_hostname("::ffff:10.1.2.3"));
        assert!(!is_private_hostname("::ffff:8.8.8.8"));
        assert!(is_private_url("http://[::ffff:127.0.0.1]/"));
        assert!(!is_private_url("http://[::ffff:8.8.8.8]/"));
    }

    #[test]
    fn www_and_wildcard_patterns_follow_the_shared_rules() {
        assert!(host_matches("www.evil.com", "*.evil.com"));
        assert!(!host_matches("evil.com", "*.evil.com"));
        assert!(host_matches("host.com", "www.host.com"));
        assert!(host_matches("www.host.com", "www.host.com"));
        assert!(!host_matches("other.host.com", "www.host.com"));
        assert!(!host_matches("example.com", ""));
        assert!(!host_matches("example.com", "*."));
    }

    #[test]
    fn unicode_and_punycode_forms_match_each_other() {
        assert!(host_matches("bücher.de", "xn--bcher-kva.de"));
        assert!(host_matches("xn--bcher-kva.de", "bücher.de"));
        assert!(host_matches("shop.xn--mnchen-3ya.de", "*.münchen.de"));
    }

    #[test]
    fn a_null_mode_and_null_lists_behave_as_an_empty_blocklist() {
        let policy = json!({
            "enabled": true,
            "mode": null,
            "blockedDomains": null,
            "allowedDomains": null
        });
        assert!(!is_blocked("https://example.com/", Some(&policy)));
        let absent = json!({ "enabled": true, "blockedDomains": ["evil.com"] });
        assert!(is_blocked("https://www.evil.com/", Some(&absent)));
        assert!(!is_blocked("https://good.com/", Some(&absent)));
    }

    #[test]
    fn is_blocked_is_disabled_when_policy_off_or_absent() {
        let policy = json!({ "enabled": false, "mode": "allowlist", "allowedDomains": [] });
        assert!(!is_blocked("https://anything.com", Some(&policy)));
        assert!(!is_blocked("https://anything.com", None));
    }

    use crate::web_category_packs::{PackState, VerifiedPack};
    use ellmgate_web_category_pack::{Pack, sha256_hex};
    use std::sync::Arc;

    const TINY_PACK: &[u8] =
        include_bytes!("../../../../../web-category-pack/tests/fixtures/tiny.pack");
    const THREAT_FEED_PACK: &[u8] =
        include_bytes!("../../../../../web-category-pack/tests/fixtures/threat-feed.pack");

    fn ready(bytes: &[u8]) -> PackState {
        PackState::Ready(VerifiedPack {
            pack: Arc::new(Pack::from_bytes(bytes).expect("fixture pack")),
            path: std::path::PathBuf::from("/fixture.pack"),
            sha256: sha256_hex(bytes),
        })
    }

    fn packs(categories: PackState, threat_feed: PackState) -> ResolvedPacks {
        ResolvedPacks {
            categories,
            threat_feed,
        }
    }

    fn category_policy(enforcement: &str) -> Value {
        json!({
            "enabled": true,
            "mode": "blocklist",
            "enforcement": enforcement,
            "blockedDomains": ["custom-blocked.test"],
            "allowedDomains": ["allowed.adult-fixture.test"],
            "blockedCategories": ["adult", "piracy"],
            "categoryPack": { "version": "fixture", "sha256": sha256_hex(TINY_PACK) },
            "threatFeedPack": { "sha256": sha256_hex(THREAT_FEED_PACK), "entryCount": 3, "updatedAt": "2026-09-28T00:00:00Z" }
        })
    }

    #[test]
    fn categories_and_threat_feeds_block_with_their_reason_detail() {
        let policy = category_policy("enforce");
        let loaded = packs(ready(TINY_PACK), ready(THREAT_FEED_PACK));
        let assess = |host: &str| assess_host_with(host, &policy, &loaded);
        assert_eq!(
            assess("www.adult-fixture.test"),
            PolicyOutcome::Deny(Denial::category("adult"))
        );
        assert_eq!(
            assess("pirate-fixture.test"),
            PolicyOutcome::Deny(Denial::category("piracy"))
        );
        assert_eq!(
            assess("cdn.evil-feed.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeed))
        );
        assert_eq!(
            assess("custom-blocked.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::Policy))
        );
        assert_eq!(assess("allowed.adult-fixture.test"), PolicyOutcome::Allow);
        assert_eq!(assess("clean.example"), PolicyOutcome::Allow);
        assert_eq!(assess("api.github.com"), PolicyOutcome::Allow);
    }

    #[test]
    fn observe_mode_turns_category_blocks_into_would_deny() {
        let policy = category_policy("observe");
        let loaded = packs(ready(TINY_PACK), ready(THREAT_FEED_PACK));
        assert_eq!(
            assess_host_with("adult-fixture.test", &policy, &loaded),
            PolicyOutcome::WouldDeny(Denial::category("adult"))
        );
    }

    #[test]
    fn missing_category_data_fails_closed_for_the_category_part_only() {
        let policy = category_policy("enforce");
        let missing = packs(PackState::Unavailable, ready(THREAT_FEED_PACK));
        let assess = |host: &str| assess_host_with(host, &policy, &missing);
        assert_eq!(
            assess("clean.example"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::CategoriesUnavailable))
        );
        assert_eq!(
            assess("custom-blocked.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::Policy))
        );
        assert_eq!(
            assess("cdn.evil-feed.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeed))
        );
        assert_eq!(assess("allowed.adult-fixture.test"), PolicyOutcome::Allow);
        assert_eq!(assess("login.microsoftonline.com"), PolicyOutcome::Allow);
        assert_eq!(assess("93.184.216.34"), PolicyOutcome::Allow);
        let observed = category_policy("observe");
        assert_eq!(
            assess_host_with("clean.example", &observed, &missing),
            PolicyOutcome::WouldDeny(Denial::of(WebEgressDetail::CategoriesUnavailable))
        );
    }

    #[test]
    fn a_missing_threat_feed_fails_closed_except_for_exact_safety_net_domains() {
        let policy = category_policy("enforce");
        let missing = packs(ready(TINY_PACK), PackState::Unavailable);
        assert_eq!(
            assess_host_with("clean.example", &policy, &missing),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeedUnavailable))
        );
        assert_eq!(
            assess_host_with("github.com", &policy, &missing),
            PolicyOutcome::Allow
        );
    }

    const SHARED_EXPECTATIONS: &str =
        include_str!("../../../../../web-category-pack/tests/fixtures/expected.json");

    fn strings_of(value: &Value) -> Vec<Value> {
        value.as_array().cloned().unwrap_or_default()
    }

    const FIXTURE_SAFETY_NET: &str =
        include_str!("../../../../../web-category-pack/tests/fixtures/safety-net.txt");

    #[test]
    fn shared_decision_cases_match_the_crate_and_the_typescript_reader() {
        let expected: Value = serde_json::from_str(SHARED_EXPECTATIONS).expect("expected.json");
        let net = SafetyNet::from_text(FIXTURE_SAFETY_NET).expect("fixture safety net");
        let cases = strings_of(&expected["decisions"]);
        assert!(!cases.is_empty());
        for case in cases {
            let host = case["host"].as_str().expect("host");
            let mut policy = json!({
                "enabled": case["enabled"].as_bool().unwrap_or(true),
                "mode": case["mode"].as_str().unwrap_or("blocklist"),
                "enforcement": case["enforcement"].as_str().unwrap_or("enforce"),
                "allowedDomains": strings_of(&case["allowedDomains"]),
                "blockedDomains": strings_of(&case["blockedDomains"]),
                "blockedCategories": strings_of(&case["categories"]),
            });
            let with_feed = case["threatFeed"].as_bool().unwrap_or(true);
            if with_feed {
                policy["threatFeedPack"] = json!({ "sha256": sha256_hex(THREAT_FEED_PACK) });
            }
            let loaded = packs(
                ready(TINY_PACK),
                if with_feed {
                    ready(THREAT_FEED_PACK)
                } else {
                    PackState::NotNeeded
                },
            );
            let outcome = assess_host_against(host, &policy, &loaded, Some(&net));
            let description = case["description"].as_str().expect("description");
            let expected_denial = case["detail"].as_str().map(|detail| Denial {
                detail: serde_json::from_value(json!(detail)).expect("a declared detail"),
                category_id: case["categoryId"].as_str().map(str::to_string),
            });
            let expected_outcome = match (case["outcome"].as_str(), expected_denial) {
                (Some("block"), Some(denial)) => PolicyOutcome::Deny(denial),
                (Some("would_block"), Some(denial)) => PolicyOutcome::WouldDeny(denial),
                _ => PolicyOutcome::Allow,
            };
            assert_eq!(outcome, expected_outcome, "{description}");
        }
    }

    #[test]
    fn without_a_safety_net_categories_fail_closed_and_other_rules_still_apply() {
        let policy = category_policy("enforce");
        let loaded = packs(ready(TINY_PACK), ready(THREAT_FEED_PACK));
        let assess = |host: &str| assess_host_against(host, &policy, &loaded, None);
        assert_eq!(
            assess("clean.example"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::CategoriesUnavailable))
        );
        assert_eq!(
            assess("adult-fixture.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::CategoriesUnavailable))
        );
        assert_eq!(
            assess("custom-blocked.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::Policy))
        );
        assert_eq!(
            assess("cdn.evil-feed.test"),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeed))
        );
        assert_eq!(assess("allowed.adult-fixture.test"), PolicyOutcome::Allow);
        let domains_only = json!({
            "enabled": true,
            "mode": "blocklist",
            "blockedDomains": ["custom-blocked.test"],
            "allowedDomains": []
        });
        let none = ResolvedPacks::none();
        assert_eq!(
            assess_host_against("clean.example", &domains_only, &none, None),
            PolicyOutcome::Allow
        );
    }

    #[test]
    fn a_previous_pack_version_still_enforces_its_categories() {
        let policy = category_policy("enforce");
        let previous = PackState::Previous(VerifiedPack {
            pack: Arc::new(Pack::from_bytes(TINY_PACK).expect("fixture pack")),
            path: std::path::PathBuf::from("/previous.pack"),
            sha256: sha256_hex(TINY_PACK),
        });
        let loaded = packs(previous, ready(THREAT_FEED_PACK));
        assert_eq!(
            assess_host_with("adult-fixture.test", &policy, &loaded),
            PolicyOutcome::Deny(Denial::category("adult"))
        );
        assert_eq!(
            assess_host_with("clean.example", &policy, &loaded),
            PolicyOutcome::Allow
        );
    }

    #[test]
    fn hosts_with_underscore_or_edge_hyphen_labels_do_not_escape_categories_or_feeds() {
        let policy = category_policy("enforce");
        let loaded = packs(ready(TINY_PACK), ready(THREAT_FEED_PACK));
        for host in [
            "x_y.adult-fixture.test",
            "-x.adult-fixture.test",
            "x-.adult-fixture.test",
        ] {
            assert_eq!(
                assess_host_with(host, &policy, &loaded),
                PolicyOutcome::Deny(Denial::category("adult")),
                "{host}"
            );
        }
        assert_eq!(
            assess_url_with("https://x_y.evil-feed.test/login", Some(&policy), &loaded),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeed))
        );
        assert_eq!(
            assess_host_with("a..b.example", &policy, &loaded),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::UnrecognisedHost))
        );
    }

    #[test]
    fn hosts_with_underscore_or_edge_hyphen_labels_do_not_escape_missing_packs() {
        let policy = category_policy("enforce");
        let no_categories = packs(PackState::Unavailable, ready(THREAT_FEED_PACK));
        let no_feed = packs(ready(TINY_PACK), PackState::Unavailable);
        for host in ["x_y.clean.example", "-x.clean.example", "x-.clean.example"] {
            assert_eq!(
                assess_host_with(host, &policy, &no_categories),
                PolicyOutcome::Deny(Denial::of(WebEgressDetail::CategoriesUnavailable)),
                "{host}"
            );
            assert_eq!(
                assess_host_with(host, &policy, &no_feed),
                PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeedUnavailable)),
                "{host}"
            );
        }
        assert_eq!(
            assess_host_with("x_y.github.com", &policy, &no_categories),
            PolicyOutcome::Allow
        );
        assert_eq!(
            assess_host_with("x_y.github.com", &policy, &no_feed),
            PolicyOutcome::Deny(Denial::of(WebEgressDetail::ThreatFeedUnavailable))
        );
    }

    #[test]
    fn denial_messages_name_the_reason() {
        assert_eq!(
            policy_denial("facebook.com"),
            "This organisation's web access policy does not permit facebook.com. Do not try to reach it another way."
        );
        assert_eq!(
            policy_denial_with("facebook.com", Some(&Denial::of(WebEgressDetail::Policy))),
            policy_denial("facebook.com")
        );
        assert!(
            policy_denial_with("a.test", Some(&Denial::category("adult")))
                .contains("does not permit a.test (blocked category: Adult content).")
        );
        assert!(
            policy_denial_with("a.test", Some(&Denial::of(WebEgressDetail::ThreatFeed)))
                .contains("(listed by a threat intelligence feed)")
        );
        let unavailable = policy_denial_with(
            "a.test",
            Some(&Denial::of(WebEgressDetail::CategoriesUnavailable)),
        );
        assert!(unavailable.contains("category data is not available on this device"));
        assert!(unavailable.contains("a.test cannot be checked"));
        assert!(
            policy_denial_with(
                "a..b.example",
                Some(&Denial::of(WebEgressDetail::UnrecognisedHost))
            )
            .contains("is not a host name that can be checked")
        );
    }
}
