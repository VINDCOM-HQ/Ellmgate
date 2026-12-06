use ellmgate_web_category_pack::{
    CATEGORY_IDS, Decision, Enforcement, Mode, Pack, PolicyInput, SafetyNet, decide, domain_hash,
};
use serde_json::Value;

const TINY_PACK: &[u8] = include_bytes!("fixtures/tiny.pack");
const THREAT_FEED_PACK: &[u8] = include_bytes!("fixtures/threat-feed.pack");
const SAFETY_NET: &str = include_str!("fixtures/safety-net.txt");
const EXPECTED: &str = include_str!("fixtures/expected.json");

fn expected() -> Result<Value, serde_json::Error> {
    serde_json::from_str(EXPECTED)
}

fn strings(value: &Value) -> Option<Vec<String>> {
    value
        .as_array()?
        .iter()
        .map(|item| item.as_str().map(str::to_string))
        .collect()
}

#[test]
fn the_fixture_pack_uses_the_canonical_category_order() {
    let pack = Pack::from_bytes(TINY_PACK).expect("fixture pack parses");
    assert_eq!(pack.category_ids(), CATEGORY_IDS);
    assert_eq!(
        strings(&expected().expect("expected.json parses")["categoryIds"]).expect("string array"),
        CATEGORY_IDS
    );
}

#[test]
fn domain_hashes_match_the_typescript_vectors() {
    for vector in expected().expect("expected.json parses")["hashVectors"]
        .as_array()
        .expect("vectors")
    {
        let domain = vector["domain"].as_str().expect("domain");
        let hash = vector["hash"].as_str().expect("hash");
        assert_eq!(format!("{:016x}", domain_hash(domain)), hash, "{domain}");
    }
    assert_eq!(domain_hash("example.com"), 0xa379_a6f6_eeaf_b9a5);
}

#[test]
fn lookups_match_the_typescript_reader() {
    let pack = Pack::from_bytes(TINY_PACK).expect("fixture pack parses");
    let net = SafetyNet::from_text(SAFETY_NET).expect("fixture safety net parses");
    for case in expected().expect("expected.json parses")["lookups"]
        .as_array()
        .expect("lookups")
    {
        let host = case["host"].as_str().expect("host");
        let covered = net.covers(host);
        let categories: Vec<&str> = if covered {
            Vec::new()
        } else {
            pack.lookup_ids(host)
        };
        assert_eq!(
            covered,
            case["safetyNet"].as_bool().expect("safetyNet"),
            "{host}"
        );
        assert_eq!(
            categories,
            strings(&case["categories"]).expect("string array"),
            "{host}"
        );
    }
}

#[test]
fn threat_feed_lookups_match_the_typescript_reader() {
    let feed = Pack::from_bytes(THREAT_FEED_PACK).expect("threat feed pack parses");
    assert_eq!(feed.category_ids(), ["threat-feed"]);
    for case in expected().expect("expected.json parses")["threatFeedLookups"]
        .as_array()
        .expect("threat feed lookups")
    {
        let host = case["host"].as_str().expect("host");
        assert_eq!(
            !feed.lookup(host).is_empty(),
            case["matched"].as_bool().expect("matched"),
            "{host}"
        );
    }
}

#[test]
fn exact_entries_only_match_the_full_host() {
    let pack = Pack::from_bytes(TINY_PACK).expect("fixture pack parses");
    assert_eq!(pack.lookup_ids("exact-only.test"), ["adult"]);
    assert_eq!(pack.lookup_ids("www.exact-only.test"), ["adult"]);
    assert!(pack.lookup("sub.exact-only.test").is_empty());
}

#[test]
fn suffix_walk_reaches_tld_rules() {
    let pack = Pack::from_bytes(TINY_PACK).expect("fixture pack parses");
    assert_eq!(pack.lookup_ids("deep.site.xxx"), ["adult"]);
    assert_eq!(pack.lookup_ids("a.b.casino"), ["gambling"]);
}

#[test]
fn category_sets_ignore_unknown_ids() {
    let pack = Pack::from_bytes(TINY_PACK).expect("fixture pack parses");
    let set = pack.category_set(["Piracy", "torrents", "hate-speech", "unknown"]);
    assert_eq!(pack.category_ids_of(set), ["piracy"]);
}

fn optional_strings(value: &Value) -> Option<Vec<String>> {
    if value.is_null() {
        Some(Vec::new())
    } else {
        strings(value)
    }
}

type Detail<'a> = (Option<&'static str>, Option<&'a str>);

fn outcome_and_detail(decision: &Decision) -> (&'static str, Detail<'_>) {
    match decision {
        Decision::Allow => ("allow", (None, None)),
        Decision::Block(reason) => (
            "block",
            (Some(reason.code().as_str()), reason.category_id()),
        ),
        Decision::WouldBlock(reason) => (
            "would_block",
            (Some(reason.code().as_str()), reason.category_id()),
        ),
    }
}

#[test]
fn shared_decision_cases_match_the_typescript_reader() {
    let pack = Pack::from_bytes(TINY_PACK).expect("fixture pack parses");
    let feed = Pack::from_bytes(THREAT_FEED_PACK).expect("threat feed pack parses");
    let net = SafetyNet::from_text(SAFETY_NET).expect("fixture safety net parses");
    let cases = expected().expect("expected.json parses")["decisions"]
        .as_array()
        .expect("decisions")
        .clone();
    assert!(!cases.is_empty());
    for case in cases {
        let description = case["description"].as_str().expect("description");
        let allowed = optional_strings(&case["allowedDomains"]).expect("string array");
        let blocked = optional_strings(&case["blockedDomains"]).expect("string array");
        let categories = optional_strings(&case["categories"]).expect("string array");
        let input = PolicyInput {
            enabled: case["enabled"].as_bool().unwrap_or(true),
            mode: if case["mode"].as_str() == Some("allowlist") {
                Mode::Allowlist
            } else {
                Mode::Blocklist
            },
            enforcement: if case["enforcement"].as_str() == Some("observe") {
                Enforcement::Observe
            } else {
                Enforcement::Enforce
            },
            allowed_domains: &allowed,
            blocked_domains: &blocked,
            enabled_categories: &categories,
            safety_net: &net,
            pack: Some(&pack),
            threat_feed: case["threatFeed"]
                .as_bool()
                .unwrap_or(true)
                .then_some(&feed),
        };
        let decision = decide(&input, case["host"].as_str().expect("host"));
        let (outcome, detail) = outcome_and_detail(&decision);
        assert_eq!(
            outcome,
            case["outcome"].as_str().expect("outcome"),
            "{description}"
        );
        assert_eq!(
            detail,
            (case["detail"].as_str(), case["categoryId"].as_str()),
            "{description}"
        );
    }
}
