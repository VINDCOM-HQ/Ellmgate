use ellmgate_web_category_pack::{
    Decision, DenialCode, Enforcement, MissingPacks, Mode, Pack, PackError, PolicyInput, Reason,
    SafetyNet, assess, decide, decide_url, domain_hash, unavailable_detail,
};

const TINY_PACK: &[u8] = include_bytes!("fixtures/tiny.pack");
const THREAT_FEED_PACK: &[u8] = include_bytes!("fixtures/threat-feed.pack");
const SAFETY_NET: &str = include_str!("fixtures/safety-net.txt");

struct Fixture {
    pack: Pack,
    feed: Pack,
    net: SafetyNet,
    allowed: Vec<String>,
    blocked: Vec<String>,
    categories: Vec<String>,
}

fn owned(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

fn fixture(allowed: &[&str], blocked: &[&str], categories: &[&str]) -> Result<Fixture, String> {
    Ok(Fixture {
        pack: Pack::from_bytes(TINY_PACK).map_err(|error| error.to_string())?,
        feed: Pack::from_bytes(THREAT_FEED_PACK).map_err(|error| error.to_string())?,
        net: SafetyNet::from_text(SAFETY_NET).map_err(|error| error.to_string())?,
        allowed: owned(allowed),
        blocked: owned(blocked),
        categories: owned(categories),
    })
}

fn input(fixture: &Fixture, mode: Mode, enforcement: Enforcement) -> PolicyInput<'_> {
    PolicyInput {
        enabled: true,
        mode,
        enforcement,
        allowed_domains: &fixture.allowed,
        blocked_domains: &fixture.blocked,
        enabled_categories: &fixture.categories,
        safety_net: &fixture.net,
        pack: Some(&fixture.pack),
        threat_feed: Some(&fixture.feed),
    }
}

fn enforce(fixture: &Fixture) -> PolicyInput<'_> {
    input(fixture, Mode::Blocklist, Enforcement::Enforce)
}

#[test]
fn an_enabled_category_blocks_with_its_id() {
    let f = fixture(&[], &[], &["adult"]).expect("fixture loads");
    let decision = decide(&enforce(&f), "www.adult-fixture.test");
    assert_eq!(decision, Decision::Block(Reason::Category("adult".into())));
    assert_eq!(
        decision
            .reason()
            .map(|reason| (reason.code(), reason.category_id())),
        Some((DenialCode::Category, Some("adult")))
    );
}

#[test]
fn a_disabled_category_does_not_block() {
    let f = fixture(&[], &[], &["gambling"]).expect("fixture loads");
    assert_eq!(decide(&enforce(&f), "adult-fixture.test"), Decision::Allow);
    assert_eq!(
        decide(&enforce(&f), "multi-fixture.test"),
        Decision::Block(Reason::Category("gambling".into()))
    );
}

#[test]
fn retired_category_names_enable_nothing() {
    let f = fixture(&[], &[], &["torrents", "hate-speech"]).expect("fixture loads");
    assert_eq!(decide(&enforce(&f), "pirate-fixture.test"), Decision::Allow);
    assert_eq!(
        decide(&enforce(&f), "extreme-fixture.test"),
        Decision::Allow
    );
}

#[test]
fn the_admin_allow_list_wins_over_everything() {
    let f = fixture(
        &["adult-fixture.test", "evil-feed.test"],
        &["adult-fixture.test"],
        &["adult"],
    )
    .expect("fixture loads");
    assert_eq!(decide(&enforce(&f), "adult-fixture.test"), Decision::Allow);
    assert_eq!(decide(&enforce(&f), "evil-feed.test"), Decision::Allow);
}

#[test]
fn custom_blocks_apply_even_under_the_safety_net() {
    let f = fixture(&[], &["safe-fixture.test"], &["malware"]).expect("fixture loads");
    let decision = decide(&enforce(&f), "blocked.safe-fixture.test");
    assert_eq!(decision, Decision::Block(Reason::CustomDomain));
    assert_eq!(
        decision.reason().map(Reason::code),
        Some(DenialCode::Policy)
    );
}

fn feed_pack(domains: &[&str]) -> Result<Pack, PackError> {
    let mut hashes: Vec<u64> = domains.iter().map(|domain| domain_hash(domain)).collect();
    hashes.sort_unstable();
    hashes.dedup();
    let id = b"threat-feed";
    let mut bytes = b"EGCP".to_vec();
    bytes.extend_from_slice(&1_u16.to_le_bytes());
    bytes.extend_from_slice(&0_u16.to_le_bytes());
    bytes.extend_from_slice(&1_u16.to_le_bytes());
    bytes.push(id.len() as u8);
    bytes.extend_from_slice(id);
    bytes.extend_from_slice(&(hashes.len() as u32).to_le_bytes());
    for hash in hashes {
        bytes.extend_from_slice(&hash.to_le_bytes());
        bytes.extend_from_slice(&1_u32.to_le_bytes());
        bytes.push(0);
    }
    Pack::from_bytes(&bytes)
}

fn with_feed<'a>(f: &'a Fixture, feed: &'a Pack) -> PolicyInput<'a> {
    PolicyInput {
        threat_feed: Some(feed),
        ..enforce(f)
    }
}

#[test]
fn the_safety_net_skips_bundled_categories() {
    let f = fixture(&[], &[], &["malware"]).expect("fixture loads");
    assert_eq!(
        decide(&enforce(&f), "blocked.safe-fixture.test"),
        Decision::Allow
    );
}

#[test]
fn threat_feeds_still_apply_under_a_safety_net_domain() {
    let f = fixture(&[], &[], &[]).expect("fixture loads");
    let feed = feed_pack(&["evil.safe-fixture.test"]).expect("synthetic feed");
    let policy = with_feed(&f, &feed);
    assert_eq!(
        decide(&policy, "evil.safe-fixture.test"),
        Decision::Block(Reason::ThreatFeed)
    );
    assert_eq!(
        decide(&policy, "cdn.evil.safe-fixture.test"),
        Decision::Block(Reason::ThreatFeed)
    );
    assert_eq!(decide(&policy, "good.safe-fixture.test"), Decision::Allow);
}

#[test]
fn a_threat_feed_entry_equal_to_a_safety_net_domain_is_ignored() {
    let f = fixture(&[], &[], &[]).expect("fixture loads");
    let feed = feed_pack(&["safe-fixture.test", "test"]).expect("synthetic feed");
    let policy = with_feed(&f, &feed);
    assert_eq!(decide(&policy, "safe-fixture.test"), Decision::Allow);
    assert_eq!(decide(&policy, "www.safe-fixture.test"), Decision::Allow);
    assert_eq!(decide(&policy, "api.safe-fixture.test"), Decision::Allow);
    assert_eq!(
        decide(&policy, "elsewhere.test"),
        Decision::Block(Reason::ThreatFeed)
    );
}

#[test]
fn threat_feeds_under_the_safety_net_are_reported_in_observe_mode() {
    let f = fixture(&[], &[], &[]).expect("fixture loads");
    let feed = feed_pack(&["evil.safe-fixture.test"]).expect("synthetic feed");
    let observe = PolicyInput {
        enforcement: Enforcement::Observe,
        ..with_feed(&f, &feed)
    };
    assert_eq!(
        decide(&observe, "evil.safe-fixture.test"),
        Decision::WouldBlock(Reason::ThreatFeed)
    );
}

#[test]
fn the_safety_net_does_not_bypass_allowlist_mode() {
    let f = fixture(&["docs.example"], &[], &[]).expect("fixture loads");
    assert_eq!(
        decide(
            &input(&f, Mode::Allowlist, Enforcement::Enforce),
            "safe-fixture.test"
        ),
        Decision::Block(Reason::NotAllowlisted)
    );
}

#[test]
fn threat_feed_matches_block_after_categories() {
    let f = fixture(&[], &[], &[]).expect("fixture loads");
    let decision = decide(&enforce(&f), "cdn.evil-feed.test");
    assert_eq!(decision, Decision::Block(Reason::ThreatFeed));
    assert_eq!(
        decision.reason().map(Reason::code),
        Some(DenialCode::ThreatFeed)
    );
    assert_eq!(decide(&enforce(&f), "sub.exact-feed.test"), Decision::Allow);
}

#[test]
fn allowlist_mode_blocks_unlisted_hosts_with_the_policy_reason() {
    let f = fixture(&["docs.example"], &[], &["adult"]).expect("fixture loads");
    let allowlist = input(&f, Mode::Allowlist, Enforcement::Enforce);
    assert_eq!(decide(&allowlist, "api.docs.example"), Decision::Allow);
    assert_eq!(
        decide(&allowlist, "unlisted.example"),
        Decision::Block(Reason::NotAllowlisted)
    );
    assert_eq!(
        decide(&allowlist, "adult-fixture.test"),
        Decision::Block(Reason::Category("adult".into()))
    );
}

#[test]
fn observe_mode_reports_would_block_instead_of_blocking() {
    let f = fixture(&[], &["custom.example"], &["adult"]).expect("fixture loads");
    let observe = input(&f, Mode::Blocklist, Enforcement::Observe);
    assert_eq!(
        decide(&observe, "adult-fixture.test"),
        Decision::WouldBlock(Reason::Category("adult".into()))
    );
    assert_eq!(
        decide(&observe, "custom.example"),
        Decision::WouldBlock(Reason::CustomDomain)
    );
    assert!(decide(&observe, "adult-fixture.test").is_would_block());
    assert!(!decide(&observe, "adult-fixture.test").is_blocked());
}

#[test]
fn a_disabled_policy_allows_everything() {
    let f = fixture(&[], &["custom.example"], &["adult"]).expect("fixture loads");
    let disabled = PolicyInput {
        enabled: false,
        ..enforce(&f)
    };
    assert_eq!(decide(&disabled, "adult-fixture.test"), Decision::Allow);
    assert_eq!(decide(&disabled, "custom.example"), Decision::Allow);
}

#[test]
fn urls_are_reduced_to_their_host() {
    let f = fixture(&[], &[], &["adult"]).expect("fixture loads");
    assert_eq!(
        decide_url(
            &enforce(&f),
            "https://user:pw@WWW.Adult-Fixture.Test:8443/x?y#z"
        ),
        Decision::Block(Reason::Category("adult".into()))
    );
    assert_eq!(decide_url(&enforce(&f), "not a url"), Decision::Allow);
}

#[test]
fn a_missing_pack_disables_category_blocking_only() {
    let f = fixture(&[], &["custom.example"], &["adult"]).expect("fixture loads");
    let without_pack = PolicyInput {
        pack: None,
        threat_feed: None,
        ..enforce(&f)
    };
    assert_eq!(decide(&without_pack, "adult-fixture.test"), Decision::Allow);
    assert_eq!(
        decide(&without_pack, "custom.example"),
        Decision::Block(Reason::CustomDomain)
    );
}

#[test]
fn missing_packs_fail_closed_for_hosts_with_underscore_or_edge_hyphen_labels() {
    let net = SafetyNet::from_text(SAFETY_NET).expect("safety net");
    let categories = MissingPacks {
        categories: true,
        threat_feed: false,
    };
    let feed = MissingPacks {
        categories: false,
        threat_feed: true,
    };
    for host in [
        "unlisted.example",
        "x_y.unlisted.example",
        "-x.unlisted.example",
        "x-.unlisted.example",
        "a..b.example",
        "bad host.test",
    ] {
        assert_eq!(
            unavailable_detail(host, &[], &net, categories),
            Some(DenialCode::CategoriesUnavailable),
            "{host}"
        );
        assert_eq!(
            unavailable_detail(host, &[], &net, feed),
            Some(DenialCode::ThreatFeedUnavailable),
            "{host}"
        );
    }
}

#[test]
fn missing_packs_respect_the_safety_net_allowed_domains_and_addresses() {
    let net = SafetyNet::from_text(SAFETY_NET).expect("safety net");
    let both = MissingPacks {
        categories: true,
        threat_feed: true,
    };
    let feed = MissingPacks {
        categories: false,
        threat_feed: true,
    };
    assert_eq!(
        unavailable_detail("x_y.safe-fixture.test", &[], &net, both),
        Some(DenialCode::ThreatFeedUnavailable)
    );
    assert_eq!(
        unavailable_detail("safe-fixture.test", &[], &net, both),
        None
    );
    assert_eq!(
        unavailable_detail("x_y.safe-fixture.test", &[], &net, feed),
        Some(DenialCode::ThreatFeedUnavailable)
    );
    assert_eq!(
        unavailable_detail(
            "x_y.unlisted.example",
            &owned(&["unlisted.example"]),
            &net,
            both
        ),
        None
    );
    assert_eq!(unavailable_detail("93.184.216.34", &[], &net, both), None);
    assert_eq!(
        unavailable_detail("x_y.unlisted.example", &[], &net, MissingPacks::default()),
        None
    );
}

#[test]
fn an_unrecognised_host_only_fails_closed_while_a_listing_is_active() {
    let f = fixture(&[], &[], &["adult"]).expect("fixture loads");
    assert_eq!(
        decide(&enforce(&f), "a..b.example"),
        Decision::Block(Reason::UnrecognisedHost)
    );
    assert_eq!(
        Reason::UnrecognisedHost.code().as_str(),
        "unrecognised_host"
    );
    let unknown_only = fixture(&[], &[], &["not-a-category"]).expect("fixture loads");
    let no_feed = PolicyInput {
        threat_feed: None,
        ..enforce(&unknown_only)
    };
    assert_eq!(decide(&no_feed, "a..b.example"), Decision::Allow);
    let pack_missing = PolicyInput {
        pack: None,
        threat_feed: None,
        ..enforce(&f)
    };
    assert_eq!(
        decide(&pack_missing, "a..b.example"),
        Decision::Block(Reason::UnrecognisedHost)
    );
}

const NOTHING_MISSING: MissingPacks = MissingPacks {
    categories: false,
    threat_feed: false,
};
const CATEGORIES_MISSING: MissingPacks = MissingPacks {
    categories: true,
    threat_feed: false,
};
const FEED_MISSING: MissingPacks = MissingPacks {
    categories: false,
    threat_feed: true,
};

fn without_packs(fixture: &Fixture, enforcement: Enforcement) -> PolicyInput<'_> {
    PolicyInput {
        pack: None,
        threat_feed: None,
        ..input(fixture, Mode::Blocklist, enforcement)
    }
}

#[test]
fn assess_matches_decide_when_every_pack_is_present() {
    let f = fixture(
        &["allowed.adult-fixture.test"],
        &["custom.test"],
        &["adult"],
    )
    .expect("fixture loads");
    for host in [
        "adult-fixture.test",
        "allowed.adult-fixture.test",
        "custom.test",
        "cdn.evil-feed.test",
        "clean.example",
        "a..b.example",
        "",
    ] {
        assert_eq!(
            assess(&enforce(&f), host, NOTHING_MISSING),
            decide(&enforce(&f), host),
            "{host}"
        );
    }
}

#[test]
fn assess_fails_closed_for_missing_category_data() {
    let f = fixture(&["allowed.example"], &["custom.test"], &["adult"]).expect("fixture loads");
    let enforced = without_packs(&f, Enforcement::Enforce);
    assert_eq!(
        assess(&enforced, "clean.example", CATEGORIES_MISSING),
        Decision::Block(Reason::CategoriesUnavailable)
    );
    assert_eq!(
        assess(&enforced, "custom.test", CATEGORIES_MISSING),
        Decision::Block(Reason::CustomDomain)
    );
    assert_eq!(
        assess(&enforced, "allowed.example", CATEGORIES_MISSING),
        Decision::Allow
    );
    assert_eq!(
        assess(&enforced, "blocked.safe-fixture.test", CATEGORIES_MISSING),
        Decision::Allow
    );
    assert_eq!(
        assess(&enforced, "93.184.216.34", CATEGORIES_MISSING),
        Decision::Allow
    );
    assert_eq!(
        Reason::CategoriesUnavailable.code().as_str(),
        "categories_unavailable"
    );
}

#[test]
fn assess_fails_closed_for_a_missing_threat_feed_except_exact_safety_net_domains() {
    let f = fixture(&[], &[], &[]).expect("fixture loads");
    let enforced = without_packs(&f, Enforcement::Enforce);
    assert_eq!(
        assess(&enforced, "clean.example", FEED_MISSING),
        Decision::Block(Reason::ThreatFeedUnavailable)
    );
    assert_eq!(
        assess(&enforced, "x_y.safe-fixture.test", FEED_MISSING),
        Decision::Block(Reason::ThreatFeedUnavailable)
    );
    assert_eq!(
        assess(&enforced, "safe-fixture.test", FEED_MISSING),
        Decision::Allow
    );
    assert_eq!(
        Reason::ThreatFeedUnavailable.code().as_str(),
        "threat_feed_unavailable"
    );
}

#[test]
fn assess_only_records_missing_packs_under_observe() {
    let f = fixture(&[], &[], &["adult"]).expect("fixture loads");
    assert_eq!(
        assess(
            &without_packs(&f, Enforcement::Observe),
            "clean.example",
            CATEGORIES_MISSING
        ),
        Decision::WouldBlock(Reason::CategoriesUnavailable)
    );
}

#[test]
fn assess_allows_everything_when_the_policy_is_disabled() {
    let f = fixture(&[], &["custom.test"], &["adult"]).expect("fixture loads");
    let disabled = PolicyInput {
        enabled: false,
        ..without_packs(&f, Enforcement::Enforce)
    };
    assert_eq!(
        assess(&disabled, "custom.test", CATEGORIES_MISSING),
        Decision::Allow
    );
    assert_eq!(
        assess(&disabled, "clean.example", FEED_MISSING),
        Decision::Allow
    );
}

#[test]
fn unavailable_detail_agrees_with_assess() {
    let f = fixture(&[], &[], &["adult"]).expect("fixture loads");
    let enforced = without_packs(&f, Enforcement::Enforce);
    for (host, missing) in [
        ("clean.example", CATEGORIES_MISSING),
        ("clean.example", FEED_MISSING),
        ("safe-fixture.test", FEED_MISSING),
        ("x_y.safe-fixture.test", CATEGORIES_MISSING),
    ] {
        let detail = unavailable_detail(host, &f.allowed, &f.net, missing);
        let assessed = assess(&enforced, host, missing);
        assert_eq!(assessed.reason().map(Reason::code), detail, "{host}");
    }
}
