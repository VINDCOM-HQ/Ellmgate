use std::sync::atomic::Ordering;

use ellmgate_web_category_pack::sha256_hex;

use super::*;
use crate::admin::{CategoryPackRef, ThreatFeedPackRef, WebAccessEnforcement};
use crate::web::category_pack::BasePack;
use crate::web::render::{filter_hits, search_cache_key};
use crate::web::request::SearchRequest;
use crate::web::searxng::{SafeSearch, SearchHit, search_url};
use crate::web::test_admin::CountingAdmin;
use crate::web::tool_args::{CollectedUrls, Violation, violations};

const TINY_PACK: &[u8] = include_bytes!("../../../web-category-pack/tests/fixtures/tiny.pack");
const THREAT_FEED_PACK: &[u8] =
    include_bytes!("../../../web-category-pack/tests/fixtures/threat-feed.pack");

fn packs() -> CategoryPacks {
    CategoryPacks::new(Ok(BasePack {
        pack: Arc::new(Pack::from_bytes(TINY_PACK).unwrap()),
        version: String::from("2026.09.28-test"),
        sha256: sha256_hex(TINY_PACK),
    }))
}

fn categories(ids: &[&str]) -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        blocked_domains: vec![String::from("custom.example")],
        blocked_categories: ids.iter().map(|id| id.to_string()).collect(),
        ..WebAccessPolicy::default()
    }
}

fn observing(policy: WebAccessPolicy) -> WebAccessPolicy {
    WebAccessPolicy {
        enforcement: WebAccessEnforcement::Observe,
        ..policy
    }
}

fn with_feed(policy: WebAccessPolicy) -> WebAccessPolicy {
    WebAccessPolicy {
        threat_feed_pack: Some(ThreatFeedPackRef {
            sha256: sha256_hex(THREAT_FEED_PACK),
            entry_count: 5,
            updated_at: None,
        }),
        ..policy
    }
}

fn feed_admin() -> CountingAdmin {
    CountingAdmin::serving(None).with_pack(&sha256_hex(THREAT_FEED_PACK), THREAT_FEED_PACK)
}

async fn resolved(policy: WebAccessPolicy) -> WebPolicy {
    resolve(Arc::new(policy), &packs(), &feed_admin())
        .await
        .unwrap()
}

fn url(raw: &str) -> reqwest::Url {
    reqwest::Url::parse(raw).unwrap()
}

fn search() -> SearchRequest {
    crate::web::request::parse_search_request(br#"{"query":"rust"}"#).unwrap()
}

#[tokio::test]
async fn an_enabled_category_denies_with_the_category_named() {
    let policy = resolved(categories(&["adult"])).await;
    let error = enforce_url(&policy, &url("https://www.adult-fixture.test/x")).unwrap_err();
    assert_eq!(error.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(error.code(), "web_access_denied");
    assert_eq!(error.message(), crate::web::error::ACCESS_DENIED_MESSAGE);
    assert_eq!(
        error.details(),
        serde_json::json!({ "host": "www.adult-fixture.test", "reason": "category", "categoryId": "adult" })
            .as_object()
            .unwrap()
    );
    assert_eq!(
        error.detail(),
        Some(&crate::web::event_detail::EventDetail {
            detail: ellmgate_gateway_api::web::WebAccessDetail::Category,
            category_id: Some(String::from("adult"))
        })
    );
    assert!(enforce_url(&policy, &url("https://gun-fixture.test/")).is_ok());
}

#[tokio::test]
async fn custom_domain_denials_keep_the_contract_wording() {
    let policy = resolved(categories(&["adult"])).await;
    let error = enforce_url(&policy, &url("https://custom.example/")).unwrap_err();
    assert_eq!(error.message(), crate::web::error::ACCESS_DENIED_MESSAGE);
    assert_eq!(error.reason(), Some("custom_domain"));
    assert_eq!(
        error.detail(),
        Some(&crate::web::event_detail::EventDetail::of(
            ellmgate_gateway_api::web::WebAccessDetail::Policy
        ))
    );
}

#[tokio::test]
async fn category_ids_are_normalised_and_unknown_names_dropped() {
    let policy = resolved(categories(&["Piracy", "torrents", "unknown"])).await;
    assert_eq!(policy.enabled_categories(), ["piracy"]);
    assert_eq!(
        policy.denial("pirate-fixture.test"),
        Some(Reason::Category(String::from("piracy")))
    );
}

#[tokio::test]
async fn threat_feed_entries_deny_with_the_threat_feed_detail() {
    let policy = resolved(with_feed(categories(&[]))).await;
    assert!(policy.has_threat_feed());
    let error = enforce_url(&policy, &url("https://cdn.evil-feed.test/")).unwrap_err();
    assert_eq!(
        error.detail(),
        Some(&crate::web::event_detail::EventDetail::of(
            ellmgate_gateway_api::web::WebAccessDetail::ThreatFeed
        ))
    );
    assert_eq!(error.reason(), Some("threat_feed"));
}

#[tokio::test]
async fn hosts_with_underscore_or_edge_hyphen_labels_do_not_escape_categories_or_feeds() {
    let policy = resolved(with_feed(categories(&["adult"]))).await;
    for raw in [
        "https://x_y.adult-fixture.test/",
        "https://-x.adult-fixture.test/",
        "https://x-.adult-fixture.test/",
    ] {
        let error = enforce_url(&policy, &url(raw)).unwrap_err();
        assert_eq!(
            error.detail(),
            Some(&crate::web::event_detail::EventDetail {
                detail: ellmgate_gateway_api::web::WebAccessDetail::Category,
                category_id: Some(String::from("adult"))
            }),
            "{raw}"
        );
    }
    let feed = enforce_url(&policy, &url("https://x_y.evil-feed.test/login")).unwrap_err();
    assert_eq!(
        feed.detail(),
        Some(&crate::web::event_detail::EventDetail::of(
            ellmgate_gateway_api::web::WebAccessDetail::ThreatFeed
        ))
    );
    let unrecognised = enforce_url(&policy, &url("https://a..b.example/")).unwrap_err();
    assert_eq!(
        unrecognised.detail(),
        Some(&crate::web::event_detail::EventDetail::of(
            ellmgate_gateway_api::web::WebAccessDetail::UnrecognisedHost
        ))
    );
    assert_eq!(unrecognised.reason(), Some("unrecognised_host"));
}

#[tokio::test]
async fn threat_feeds_apply_under_the_safety_net_but_not_to_its_domains() {
    let policy = resolved(with_feed(categories(&["adult"])))
        .await
        .with_lists(
            Some(Arc::new(Pack::from_bytes(TINY_PACK).unwrap())),
            Some(Arc::new(Pack::from_bytes(THREAT_FEED_PACK).unwrap())),
            Arc::new(SafetyNet::from_text("evil-feed.test\nadult-fixture.test\n").unwrap()),
        );
    assert_eq!(policy.denial("adult-fixture.test"), None);
    assert_eq!(policy.denial("evil-feed.test"), None);
    assert_eq!(policy.denial("cdn.evil-feed.test"), None);
    assert_eq!(policy.denial("custom.example"), Some(Reason::CustomDomain));
}

#[tokio::test]
async fn observe_mode_records_the_category_of_each_would_be_denial() {
    let policy = resolved(observing(categories(&["gambling"]))).await;
    let (result, observed) =
        observing_denials(async { enforce_url(&policy, &url("https://multi-fixture.test/")) })
            .await;
    assert!(result.is_ok());
    assert_eq!(
        observed,
        vec![ObservedDenial {
            host: String::from("multi-fixture.test"),
            detail: crate::web::event_detail::EventDetail::from_reason(&Reason::Category(
                String::from("gambling")
            )),
        }]
    );
}

#[tokio::test]
async fn categories_without_a_usable_pack_fail_closed_when_enforcing() {
    let admin = feed_admin();
    let error = resolve(
        Arc::new(categories(&["adult"])),
        &CategoryPacks::unavailable(),
        &admin,
    )
    .await
    .unwrap_err();
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code(), "web_search_unavailable");
    assert_eq!(error.reason(), Some("category_pack_unavailable"));
}

#[tokio::test]
async fn policies_without_categories_work_without_a_pack() {
    let admin = feed_admin();
    let policy = resolve(
        Arc::new(categories(&[])),
        &CategoryPacks::unavailable(),
        &admin,
    )
    .await
    .unwrap();
    assert!(url_is_blocked(&policy, "https://custom.example/"));
    let disabled = WebAccessPolicy {
        enabled: false,
        ..categories(&["adult"])
    };
    assert!(
        resolve(Arc::new(disabled), &CategoryPacks::unavailable(), &admin)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn observe_mode_without_a_pack_keeps_working_without_categories() {
    let policy = resolve(
        Arc::new(observing(categories(&["adult"]))),
        &CategoryPacks::unavailable(),
        &feed_admin(),
    )
    .await
    .unwrap();
    assert_eq!(policy.denial("adult-fixture.test"), None);
}

#[tokio::test]
async fn an_unavailable_threat_feed_fails_closed_when_enforcing() {
    let admin = CountingAdmin::serving(None);
    let error = resolve(Arc::new(with_feed(categories(&[]))), &packs(), &admin)
        .await
        .unwrap_err();
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.reason(), Some("threat_feed_unavailable"));
}

#[tokio::test]
async fn a_missing_threat_feed_pack_is_not_refetched_on_every_request() {
    let admin = CountingAdmin::serving(None).with_policy(with_feed(categories(&[])));
    let cache = PolicyCache::with_packs(packs());
    for _ in 0..3 {
        let tenant = TenantId::new(uuid::Uuid::new_v4());
        let error = cache.load(&admin, tenant).await.unwrap_err();
        assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    }
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 1);
    assert_eq!(admin.calls.load(Ordering::SeqCst), 3);
    let tenant = TenantId::new(uuid::Uuid::new_v4());
    for _ in 0..3 {
        assert!(cache.load(&admin, tenant).await.is_err());
    }
    assert_eq!(admin.calls.load(Ordering::SeqCst), 4);
}

#[tokio::test]
async fn tenants_sharing_a_threat_feed_hash_share_one_download() {
    let admin = feed_admin().with_policy(with_feed(categories(&["adult"])));
    let cache = PolicyCache::with_packs(packs());
    for _ in 0..2 {
        let tenant = TenantId::new(uuid::Uuid::new_v4());
        let policy = cache.load(&admin, tenant).await.unwrap();
        assert!(url_is_blocked(&policy, "https://evil-feed.test/"));
    }
    assert_eq!(admin.pack_calls.load(Ordering::SeqCst), 1);
    assert_eq!(admin.calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn a_policy_naming_another_pack_uses_the_loaded_pack() {
    let policy = WebAccessPolicy {
        category_pack: Some(CategoryPackRef {
            version: String::from("2026.10.01-1"),
            sha256: "0".repeat(64),
        }),
        ..categories(&["adult"])
    };
    assert!(pack_mismatch(&policy, &sha256_hex(TINY_PACK)));
    let matching = WebAccessPolicy {
        category_pack: Some(CategoryPackRef {
            version: String::from("2026.09.28-test"),
            sha256: sha256_hex(TINY_PACK).to_ascii_uppercase(),
        }),
        ..categories(&["adult"])
    };
    assert!(!pack_mismatch(&matching, &sha256_hex(TINY_PACK)));
    assert!(!pack_mismatch(
        &categories(&["adult"]),
        &sha256_hex(TINY_PACK)
    ));
    let resolved_policy = resolved(policy).await;
    assert!(url_is_blocked(
        &resolved_policy,
        "https://adult-fixture.test/"
    ));
}

#[tokio::test]
async fn search_results_in_blocked_categories_are_withheld() {
    let policy = resolved(categories(&["adult"])).await;
    let hits: Vec<SearchHit> = ["https://adult-fixture.test/a", "https://docs.rs/b"]
        .iter()
        .map(|raw| SearchHit {
            title: String::from("t"),
            url: raw.to_string(),
            snippet: String::new(),
            engines: Vec::new(),
            published_date: None,
        })
        .collect();
    let filtered = filter_hits(&policy, &hits, 10);
    assert_eq!(filtered.withheld, 1);
    assert_eq!(filtered.allowed.len(), 1);
    let observe = resolved(observing(categories(&["adult"]))).await;
    assert_eq!(
        filter_hits(&filtering_view(&observe), &hits, 10).withheld,
        0
    );
    assert_eq!(
        blocked_count(&observe, &["https://adult-fixture.test/a"]),
        1
    );
}

#[tokio::test]
async fn tool_argument_urls_in_blocked_categories_are_listed_violations() {
    let policy = resolved(categories(&["adult"])).await;
    let collected = CollectedUrls {
        urls: vec![
            String::from("https://adult-fixture.test/x"),
            String::from("https://custom.example/y"),
        ],
        ..CollectedUrls::default()
    };
    let found = violations(&policy, &collected);
    assert_eq!(
        found,
        vec![
            Violation::Listed(
                String::from("adult-fixture.test"),
                Reason::Category(String::from("adult"))
            ),
            Violation::Listed(String::from("custom.example"), Reason::CustomDomain),
        ]
    );
    assert_eq!(
        found[0].detail(),
        crate::web::event_detail::EventDetail::from_reason(&Reason::Category(String::from(
            "adult"
        )))
    );
    assert_eq!(
        found[0].refusal().detail(),
        Some(&crate::web::event_detail::EventDetail {
            detail: ellmgate_gateway_api::web::WebAccessDetail::Category,
            category_id: Some(String::from("adult"))
        })
    );
}

#[tokio::test]
async fn safesearch_is_strict_only_when_adult_content_is_enforced() {
    assert_eq!(
        SafeSearch::for_policy(&resolved(categories(&["adult"])).await),
        SafeSearch::Strict
    );
    assert_eq!(
        SafeSearch::for_policy(&resolved(observing(categories(&["adult"]))).await),
        SafeSearch::Moderate
    );
    assert_eq!(
        SafeSearch::for_policy(&resolved(categories(&["gambling"])).await),
        SafeSearch::Moderate
    );
    let disabled = WebAccessPolicy {
        enabled: false,
        ..categories(&["adult"])
    };
    assert_eq!(
        SafeSearch::for_policy(&WebPolicy::from(disabled)),
        SafeSearch::Moderate
    );
}

#[test]
fn the_search_request_carries_the_safesearch_level() {
    let strict = search_url("http://searxng:8080", &search(), SafeSearch::Strict).unwrap();
    assert!(
        strict
            .query_pairs()
            .any(|(key, value)| key == "safesearch" && value == "2")
    );
    let moderate = search_url("http://searxng:8080", &search(), SafeSearch::Moderate).unwrap();
    assert!(
        moderate
            .query_pairs()
            .any(|(key, value)| key == "safesearch" && value == "1")
    );
}

#[test]
fn the_search_cache_key_separates_safesearch_levels() {
    let tenant = TenantId::new(uuid::Uuid::new_v4());
    let backend = "http://searxng:8080";
    assert_ne!(
        search_cache_key(tenant, backend, &search(), SafeSearch::Strict),
        search_cache_key(tenant, backend, &search(), SafeSearch::Moderate)
    );
    assert_eq!(
        search_cache_key(tenant, backend, &search(), SafeSearch::Strict),
        search_cache_key(tenant, backend, &search(), SafeSearch::Strict)
    );
}
