use super::*;
use serde_json::Value;

fn detail_of(assessment: &Assessment) -> Option<(&'static str, Option<&str>)> {
    assessment
        .reason
        .as_ref()
        .map(|reason| (reason.code().as_str(), reason.category_id()))
}

const FIXTURE: &str =
    include_str!("../../platform-core/src/web-search/parity-fixtures/policy-decisions.json");

fn policy(json: Value) -> WebPolicy {
    WebPolicy::from_json(json.to_string().as_bytes()).expect("valid test policy")
}

fn url_host(raw: &str) -> Option<String> {
    url::Url::parse(raw)
        .ok()
        .and_then(|parsed| parsed.host_str().map(str::to_string))
        .filter(|host| !host.is_empty())
}

#[test]
fn matcher_agrees_with_every_shared_parity_fixture_case() {
    let fixture: Value = serde_json::from_str(FIXTURE).expect("fixture parses");
    let policies = fixture["policies"].as_object().expect("policies object");
    let cases = fixture["cases"].as_array().expect("cases array");
    assert!(!cases.is_empty());
    for case in cases {
        let name = case["policy"].as_str().expect("policy name");
        let url = case["url"].as_str().expect("url");
        let expected = case["blocked"].as_bool().expect("blocked flag");
        let description = case["description"].as_str().unwrap_or(url);
        let managed = policy(policies[name].clone());
        let actual = match url_host(url) {
            Some(host) => managed.blocks(&host),
            None => false,
        };
        assert_eq!(actual, expected, "{description} ({url})");
    }
}

#[test]
fn observe_mode_turns_denials_into_would_deny() {
    let observed = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["evil.test"],
        "allowedDomains": [], "enforcement": "observe"
    }));
    assert_eq!(observed.verdict("api.evil.test"), WebVerdict::WouldDeny);
    assert_eq!(observed.verdict("good.test"), WebVerdict::Allow);
}

#[test]
fn enforcement_defaults_to_enforce_when_absent() {
    let enforced = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["evil.test"], "allowedDomains": []
    }));
    assert_eq!(enforced.verdict("evil.test"), WebVerdict::Deny);
}

#[test]
fn loopback_and_private_targets_are_outside_the_public_web() {
    let empty_allowlist = policy(serde_json::json!({
        "enabled": true, "mode": "allowlist", "blockedDomains": [], "allowedDomains": []
    }));
    for host in [
        "localhost",
        "app.localhost",
        "127.0.0.1",
        "10.1.2.3",
        "192.168.0.10",
        "169.254.169.254",
        "::1",
        "[::1]",
        "printer.local",
        "service.internal",
    ] {
        assert_eq!(empty_allowlist.verdict(host), WebVerdict::Allow, "{host}");
    }
    assert_eq!(empty_allowlist.verdict("example.com"), WebVerdict::Deny);
}

#[test]
fn public_ip_literals_are_denied_in_allowlist_mode_and_allowed_in_blocklist_mode() {
    let allowlist = policy(serde_json::json!({
        "enabled": true, "mode": "allowlist", "blockedDomains": [], "allowedDomains": ["docs.rs"]
    }));
    let blocklist = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["facebook.com"], "allowedDomains": []
    }));
    assert_eq!(allowlist.verdict("93.184.216.34"), WebVerdict::Deny);
    assert_eq!(allowlist.verdict("2606:4700::1111"), WebVerdict::Deny);
    assert_eq!(blocklist.verdict("93.184.216.34"), WebVerdict::Allow);
}

#[test]
fn an_ip_literal_listed_explicitly_is_matched_exactly() {
    let blocklist = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["93.184.216.34"], "allowedDomains": []
    }));
    assert_eq!(blocklist.verdict("93.184.216.34"), WebVerdict::Deny);
    assert_eq!(blocklist.verdict("93.184.216.35"), WebVerdict::Allow);
}

#[test]
fn unicode_hosts_match_their_punycode_patterns() {
    let blocklist = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["例え.jp"], "allowedDomains": []
    }));
    assert!(blocklist.blocks("xn--r8jz45g.jp"));
    assert!(blocklist.blocks("api.例え.jp"));
}

#[test]
fn www_and_wildcard_patterns_follow_the_shared_rules() {
    let blocklist = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist",
        "blockedDomains": ["*.evil.com", "www.host.com", "*.", ""], "allowedDomains": []
    }));
    assert!(blocklist.blocks("www.evil.com"));
    assert!(!blocklist.blocks("evil.com"));
    assert!(blocklist.blocks("host.com"));
    assert!(blocklist.blocks("www.host.com"));
    assert!(!blocklist.blocks("other.host.com"));
    assert!(!blocklist.blocks("example.com"));
}

#[test]
fn punycode_hosts_match_unicode_wildcard_patterns() {
    let blocklist = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["*.münchen.de"], "allowedDomains": []
    }));
    assert!(blocklist.blocks("shop.xn--mnchen-3ya.de"));
    assert!(!blocklist.blocks("münchen.de"));
}

#[test]
fn a_null_or_absent_mode_and_lists_make_an_empty_blocklist() {
    let nulls = policy(serde_json::json!({
        "enabled": true, "mode": null, "blockedDomains": null, "allowedDomains": null
    }));
    assert!(!nulls.blocks("example.com"));
    let absent = policy(serde_json::json!({ "enabled": true, "blockedDomains": ["evil.com"] }));
    assert!(absent.blocks("www.evil.com"));
    assert!(!absent.blocks("good.com"));
}

#[test]
fn malformed_policies_are_rejected() {
    assert!(WebPolicy::from_json(b"not json").is_err());
    assert!(WebPolicy::from_json(br#"{"enabled":true,"mode":"denylist"}"#).is_err());
    assert!(WebPolicy::from_json(br#"{"mode":"blocklist"}"#).is_err());
    assert!(WebPolicy::from_json(
        br#"{"enabled":true,"mode":"blocklist","blockedDomains":["a\r\nb"]}"#
    )
    .is_err());
}

#[test]
fn unrelated_managed_fields_are_ignored() {
    let parsed = WebPolicy::from_json(
        br#"{"enabled":true,"mode":"blocklist","blockedDomains":[],"allowedDomains":[],"searchBackend":"searxng","searxngUrl":"http://s","recordSearchTerms":true}"#,
    );
    assert!(parsed.is_ok());
}

#[test]
fn the_denial_body_never_echoes_unsafe_bytes() {
    assert!(denial_body_with("facebook.com", None).contains("does not permit facebook.com."));
    assert!(denial_body_with("a\r\nb", None).contains("does not permit this host."));
    let response = String::from_utf8(forbidden_response_with("facebook.com", None)).unwrap();
    assert!(response.starts_with("HTTP/1.1 403 Forbidden\r\n"));
    let body = response.split("\r\n\r\n").nth(1).unwrap();
    assert!(response.contains(&format!("Content-Length: {}\r\n", body.len())));
}

const TINY_PACK: &[u8] = include_bytes!("../../web-category-pack/tests/fixtures/tiny.pack");
const THREAT_FEED_PACK: &[u8] =
    include_bytes!("../../web-category-pack/tests/fixtures/threat-feed.pack");

fn pack_file(tag: &str, bytes: &[u8]) -> (std::path::PathBuf, String) {
    let path = std::env::temp_dir().join(format!(
        "netproxy-pack-{tag}-{}-{}.pack",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::write(&path, bytes).expect("write pack");
    (path, sha256_hex(bytes))
}

fn category_policy(extra: Value) -> Value {
    let mut base = serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": ["custom-blocked.test"],
        "allowedDomains": ["allowed-adult.adult-fixture.test"], "blockedCategories": ["adult", "piracy"]
    });
    if let (Some(target), Some(source)) = (base.as_object_mut(), extra.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

#[test]
fn a_verified_category_pack_blocks_enabled_categories_with_their_detail() {
    let (path, sha) = pack_file("cat", TINY_PACK);
    let managed = policy(category_policy(serde_json::json!({
        "categoryPackPath": path, "categoryPackSha256": sha
    })));
    let denied = managed.assess("www.adult-fixture.test");
    assert_eq!(denied.verdict, WebVerdict::Deny);
    assert_eq!(detail_of(&denied), Some(("category", Some("adult"))));
    assert_eq!(
        detail_of(&managed.assess("pirate-fixture.test")),
        Some(("category", Some("piracy")))
    );
    assert_eq!(
        managed.verdict("allowed-adult.adult-fixture.test"),
        WebVerdict::Allow
    );
    assert_eq!(
        detail_of(&managed.assess("custom-blocked.test")),
        Some(("policy", None))
    );
    assert_eq!(managed.verdict("clean.example"), WebVerdict::Allow);
    assert!(
        denial_body_with("adult-fixture.test", denied.reason.as_ref())
            .contains("(blocked category: Adult content)")
    );
    std::fs::remove_file(path).ok();
}

#[test]
fn observe_mode_records_category_matches_as_would_deny() {
    let (path, sha) = pack_file("observe", TINY_PACK);
    let managed = policy(category_policy(serde_json::json!({
        "categoryPackPath": path, "categoryPackSha256": sha, "enforcement": "observe"
    })));
    let observed = managed.assess("adult-fixture.test");
    assert_eq!(observed.verdict, WebVerdict::WouldDeny);
    assert_eq!(detail_of(&observed), Some(("category", Some("adult"))));
    std::fs::remove_file(path).ok();
}

#[test]
fn a_threat_feed_pack_blocks_with_the_threat_feed_detail() {
    let (path, sha) = pack_file("feed", THREAT_FEED_PACK);
    let managed = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "allowedDomains": [],
        "threatFeedPack": { "sha256": sha, "entryCount": 2, "updatedAt": "2026-09-28T00:00:00Z" },
        "threatFeedPackPath": path, "threatFeedPackSha256": sha
    }));
    let denied = managed.assess("cdn.evil-feed.test");
    assert_eq!(denied.verdict, WebVerdict::Deny);
    assert_eq!(detail_of(&denied), Some(("threat_feed", None)));
    assert_eq!(managed.verdict("clean.example"), WebVerdict::Allow);
    std::fs::remove_file(path).ok();
}

#[test]
fn a_pack_that_fails_verification_stops_the_policy_from_loading() {
    let (path, _) = pack_file("tampered", TINY_PACK);
    let wrong = sha256_hex(b"something else");
    let tampered = WebPolicy::from_json(
        category_policy(
            serde_json::json!({ "categoryPackPath": path, "categoryPackSha256": wrong }),
        )
        .to_string()
        .as_bytes(),
    );
    assert!(tampered.is_err());
    let missing_digest = WebPolicy::from_json(
        category_policy(serde_json::json!({ "categoryPackPath": path }))
            .to_string()
            .as_bytes(),
    );
    assert!(missing_digest.is_err());
    let (garbage, garbage_sha) = pack_file("garbage", b"not a pack");
    let invalid = WebPolicy::from_json(
        category_policy(
            serde_json::json!({ "categoryPackPath": garbage, "categoryPackSha256": garbage_sha }),
        )
        .to_string()
        .as_bytes(),
    );
    assert!(invalid.is_err());
    let absent = WebPolicy::from_json(
        category_policy(serde_json::json!({
            "categoryPackPath": "/nonexistent/ellmgate/categories.pack",
            "categoryPackSha256": sha256_hex(TINY_PACK)
        }))
        .to_string()
        .as_bytes(),
    );
    assert!(absent.is_err());
    std::fs::remove_file(path).ok();
    std::fs::remove_file(garbage).ok();
}

#[test]
fn without_category_data_only_the_category_part_fails_closed() {
    let managed = policy(category_policy(serde_json::json!({})));
    let refused = managed.assess("unknown-site.example");
    assert_eq!(refused.verdict, WebVerdict::Deny);
    assert_eq!(detail_of(&refused), Some(("categories_unavailable", None)));
    assert_eq!(
        detail_of(&managed.assess("custom-blocked.test")),
        Some(("policy", None))
    );
    assert_eq!(
        managed.verdict("allowed-adult.adult-fixture.test"),
        WebVerdict::Allow
    );
    assert_eq!(managed.verdict("api.github.com"), WebVerdict::Allow);
    assert_eq!(managed.verdict("localhost"), WebVerdict::Allow);
    assert_eq!(managed.verdict("93.184.216.34"), WebVerdict::Allow);
    let observed = policy(category_policy(
        serde_json::json!({ "enforcement": "observe" }),
    ));
    assert_eq!(
        observed.verdict("unknown-site.example"),
        WebVerdict::WouldDeny
    );
}

#[test]
fn a_declared_but_missing_threat_feed_fails_closed_except_for_exact_safety_net_domains() {
    let managed = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "allowedDomains": [],
        "threatFeedPack": { "sha256": sha256_hex(THREAT_FEED_PACK), "entryCount": 2, "updatedAt": "2026-09-28T00:00:00Z" }
    }));
    assert_eq!(
        detail_of(&managed.assess("unknown-site.example")),
        Some(("threat_feed_unavailable", None))
    );
    assert_eq!(managed.verdict("github.com"), WebVerdict::Allow);
    let without_feed = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "allowedDomains": [], "threatFeedPack": null
    }));
    assert_eq!(
        without_feed.verdict("unknown-site.example"),
        WebVerdict::Allow
    );
}

const FIXTURE_SAFETY_NET: &str =
    include_str!("../../web-category-pack/tests/fixtures/safety-net.txt");

const SHARED_EXPECTATIONS: &str =
    include_str!("../../web-category-pack/tests/fixtures/expected.json");

fn list_of(value: &Value) -> Vec<Value> {
    value.as_array().cloned().unwrap_or_default()
}

#[test]
fn shared_decision_cases_match_the_crate_and_the_typescript_reader() {
    let (pack_path, pack_sha) = pack_file("shared-cat", TINY_PACK);
    let (feed_path, feed_sha) = pack_file("shared-feed", THREAT_FEED_PACK);
    let expected: Value = serde_json::from_str(SHARED_EXPECTATIONS).expect("expected.json");
    let cases = list_of(&expected["decisions"]);
    assert!(!cases.is_empty());
    let net = SafetyNet::from_text(FIXTURE_SAFETY_NET).expect("fixture safety net");
    for case in cases {
        let host = case["host"].as_str().expect("host");
        let mut managed = serde_json::json!({
            "enabled": case["enabled"].as_bool().unwrap_or(true),
            "mode": case["mode"].as_str().unwrap_or("blocklist"),
            "enforcement": case["enforcement"].as_str().unwrap_or("enforce"),
            "allowedDomains": list_of(&case["allowedDomains"]),
            "blockedDomains": list_of(&case["blockedDomains"]),
            "blockedCategories": list_of(&case["categories"]),
            "categoryPackPath": pack_path,
            "categoryPackSha256": pack_sha,
        });
        if case["threatFeed"].as_bool().unwrap_or(true) {
            managed["threatFeedPack"] = serde_json::json!({ "sha256": feed_sha });
            managed["threatFeedPackPath"] = serde_json::json!(feed_path);
            managed["threatFeedPackSha256"] = serde_json::json!(feed_sha);
        }
        let description = case["description"].as_str().expect("description");
        let assessment = policy(managed).with_safety_net(net.clone()).assess(host);
        let verdict = match case["outcome"].as_str() {
            Some("block") => WebVerdict::Deny,
            Some("would_block") => WebVerdict::WouldDeny,
            _ => WebVerdict::Allow,
        };
        assert_eq!(assessment.verdict, verdict, "{description}");
        assert_eq!(
            detail_of(&assessment),
            case["detail"]
                .as_str()
                .map(|detail| (detail, case["categoryId"].as_str())),
            "{description}"
        );
    }
    std::fs::remove_file(pack_path).ok();
    std::fs::remove_file(feed_path).ok();
}

#[test]
fn hosts_with_underscore_or_edge_hyphen_labels_do_not_escape_packs() {
    let (pack_path, pack_sha) = pack_file("lenient-cat", TINY_PACK);
    let (feed_path, feed_sha) = pack_file("lenient-feed", THREAT_FEED_PACK);
    let managed = policy(category_policy(serde_json::json!({
        "categoryPackPath": pack_path, "categoryPackSha256": pack_sha,
        "threatFeedPack": { "sha256": feed_sha },
        "threatFeedPackPath": feed_path, "threatFeedPackSha256": feed_sha
    })));
    for host in [
        "x_y.adult-fixture.test",
        "-x.adult-fixture.test",
        "x-.adult-fixture.test",
    ] {
        assert_eq!(
            detail_of(&managed.assess(host)),
            Some(("category", Some("adult"))),
            "{host}"
        );
    }
    assert_eq!(
        detail_of(&managed.assess("x_y.evil-feed.test")),
        Some(("threat_feed", None))
    );
    let unrecognised = managed.assess("a..b.example");
    assert_eq!(unrecognised.verdict, WebVerdict::Deny);
    assert_eq!(detail_of(&unrecognised), Some(("unrecognised_host", None)));
    assert!(
        denial_body_with("a..b.example", unrecognised.reason.as_ref())
            .contains("not a host name that can be checked")
    );
    std::fs::remove_file(pack_path).ok();
    std::fs::remove_file(feed_path).ok();
}

#[test]
fn hosts_with_underscore_or_edge_hyphen_labels_do_not_escape_missing_packs() {
    let no_categories = policy(category_policy(serde_json::json!({})));
    let no_feed = policy(serde_json::json!({
        "enabled": true, "mode": "blocklist", "blockedDomains": [], "allowedDomains": [],
        "threatFeedPack": { "sha256": sha256_hex(THREAT_FEED_PACK) }
    }));
    for host in [
        "x_y.unknown-site.example",
        "-x.unknown-site.example",
        "x-.unknown-site.example",
    ] {
        assert_eq!(
            detail_of(&no_categories.assess(host)),
            Some(("categories_unavailable", None)),
            "{host}"
        );
        assert_eq!(
            detail_of(&no_feed.assess(host)),
            Some(("threat_feed_unavailable", None)),
            "{host}"
        );
    }
    assert_eq!(no_categories.verdict("x_y.github.com"), WebVerdict::Allow);
    assert_eq!(no_feed.verdict("x_y.github.com"), WebVerdict::Deny);
}

#[test]
fn ip_literals_keep_the_proxy_canonical_form_and_numeric_names_stay_names() {
    assert_eq!(
        normalise_host("[::FFFF:127.0.0.1]").as_deref(),
        Some("::ffff:127.0.0.1")
    );
    assert_eq!(
        normalise_host("2606:4700:0::1111").as_deref(),
        Some("2606:4700::1111")
    );
    assert_eq!(normalise_host("0x7f.0.0.1").as_deref(), Some("0x7f.0.0.1"));
    assert_eq!(
        normalise_host("BÜCHER.de.").as_deref(),
        Some("xn--bcher-kva.de")
    );
    assert_eq!(normalise_host(" . "), None);
    let allowlist = policy(serde_json::json!({
        "enabled": true, "mode": "allowlist", "blockedDomains": [], "allowedDomains": ["docs.rs"]
    }));
    assert_eq!(allowlist.verdict("0x7f.0.0.1"), WebVerdict::Deny);
    assert_eq!(allowlist.verdict("[::ffff:127.0.0.1]"), WebVerdict::Allow);
}
