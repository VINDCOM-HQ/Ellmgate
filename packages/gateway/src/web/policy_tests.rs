use std::collections::HashMap;
use std::sync::Arc;
use std::sync::atomic::Ordering;

use serde::Deserialize;

use super::*;
use crate::web::test_admin::CountingAdmin;

const POLICY_DECISIONS_JSON: &str =
    include_str!("../../../platform-core/src/web-search/parity-fixtures/policy-decisions.json");

#[derive(Deserialize)]
struct PolicyDecisionCase {
    description: String,
    policy: String,
    url: String,
    blocked: bool,
}

#[derive(Deserialize)]
struct PolicyDecisionFile {
    policies: HashMap<String, WebAccessPolicy>,
    cases: Vec<PolicyDecisionCase>,
}

fn blocklist(blocked: &[&str], allowed: &[&str]) -> WebPolicy {
    blocklist_policy(blocked, allowed).into()
}

fn blocklist_policy(blocked: &[&str], allowed: &[&str]) -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: blocked.iter().map(|entry| entry.to_string()).collect(),
        allowed_domains: allowed.iter().map(|entry| entry.to_string()).collect(),
        enforcement: crate::admin::WebAccessEnforcement::Enforce,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
}

#[test]
fn gateway_matcher_agrees_with_every_shared_policy_fixture() {
    let file: PolicyDecisionFile =
        serde_json::from_str(POLICY_DECISIONS_JSON).expect("fixture parses");
    assert!(!file.cases.is_empty());
    for case in &file.cases {
        let policy = file
            .policies
            .get(&case.policy)
            .unwrap_or_else(|| panic!("{}: unknown policy {}", case.description, case.policy));
        assert_eq!(
            url_is_blocked(&WebPolicy::from(policy.clone()), &case.url),
            case.blocked,
            "{}: {}",
            case.description,
            case.url
        );
    }
}

#[test]
fn enforce_url_denies_with_the_user_facing_message() {
    let policy = blocklist(&["facebook.com"], &[]);
    let url = reqwest::Url::parse("https://m.facebook.com/x").unwrap();
    let error = enforce_url(&policy, &url).expect_err("blocked");
    assert_eq!(error.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(error.code(), "web_access_denied");
    assert_eq!(error.message(), crate::web::error::ACCESS_DENIED_MESSAGE);
    assert_eq!(error.details()["host"], "m.facebook.com");
}

fn observing(blocked: &[&str]) -> WebPolicy {
    WebAccessPolicy {
        enforcement: crate::admin::WebAccessEnforcement::Observe,
        ..blocklist_policy(blocked, &[])
    }
    .into()
}

#[test]
fn policies_from_older_consoles_default_to_enforce_without_recording_terms() {
    let policy: WebAccessPolicy = serde_json::from_str(
        r#"{"enabled":true,"mode":"blocklist","blockedDomains":["x.com"],"allowedDomains":[]}"#,
    )
    .unwrap();
    assert_eq!(
        policy.enforcement,
        crate::admin::WebAccessEnforcement::Enforce
    );
    assert!(!policy.record_search_terms);
    assert!(!policy.is_observing());
}

#[test]
fn the_managed_policy_fields_parse_from_the_console_shape() {
    let policy: WebAccessPolicy = serde_json::from_str(
        r#"{"enabled":true,"mode":"blocklist","blockedDomains":[],"allowedDomains":[],"enforcement":"observe","recordSearchTerms":true}"#,
    )
    .unwrap();
    assert!(policy.is_observing());
    assert!(policy.record_search_terms);
    assert!(
        serde_json::from_str::<WebAccessPolicy>(
            r#"{"enabled":true,"mode":"blocklist","enforcement":"audit"}"#
        )
        .is_err()
    );
}

#[test]
fn a_policy_with_a_null_or_absent_mode_and_lists_is_an_empty_blocklist() {
    let nulls: WebAccessPolicy = serde_json::from_str(
        r#"{"enabled":true,"mode":null,"blockedDomains":null,"allowedDomains":null}"#,
    )
    .unwrap();
    assert_eq!(nulls.mode, WebAccessMode::Blocklist);
    assert!(nulls.blocked_domains.is_empty());
    assert!(!url_is_blocked(
        &WebPolicy::from(nulls.clone()),
        "https://example.com/"
    ));
    let absent: WebAccessPolicy =
        serde_json::from_str(r#"{"enabled":true,"blockedDomains":["evil.com"]}"#).unwrap();
    assert!(url_is_blocked(
        &WebPolicy::from(absent.clone()),
        "https://www.evil.com/"
    ));
    assert!(!url_is_blocked(
        &WebPolicy::from(absent.clone()),
        "https://good.com/"
    ));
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
    assert!(url_is_blocked(
        &blocklist(&["bücher.de"], &[]),
        "https://www.bücher.de/"
    ));
}

#[tokio::test]
async fn observe_mode_lets_every_hop_through_and_records_each_would_be_denial() {
    let policy = observing(&["facebook.com", "evil.test"]);
    let hops = [
        "https://docs.rs/a",
        "https://m.facebook.com/b",
        "https://evil.test/c",
    ];
    let (results, observed) = observing_denials(async {
        hops.iter()
            .map(|raw| enforce_url(&policy, &reqwest::Url::parse(raw).unwrap()))
            .collect::<Vec<_>>()
    })
    .await;
    assert!(results.iter().all(Result::is_ok));
    assert_eq!(
        observed,
        vec![
            ObservedDenial {
                host: String::from("m.facebook.com"),
                detail: crate::web::event_detail::EventDetail::of(
                    ellmgate_gateway_api::web::WebAccessDetail::Policy
                ),
            },
            ObservedDenial {
                host: String::from("evil.test"),
                detail: crate::web::event_detail::EventDetail::of(
                    ellmgate_gateway_api::web::WebAccessDetail::Policy
                ),
            },
        ]
    );
}

#[tokio::test]
async fn enforce_mode_still_denies_inside_an_observing_scope() {
    let policy = blocklist(&["facebook.com"], &[]);
    let (result, observed) = observing_denials(async {
        enforce_url(
            &policy,
            &reqwest::Url::parse("https://facebook.com/").unwrap(),
        )
    })
    .await;
    assert_eq!(result.unwrap_err().code(), "web_access_denied");
    assert!(observed.is_empty());
}

#[test]
fn observe_mode_outside_a_scope_allows_without_panicking() {
    let policy = observing(&["facebook.com"]);
    assert!(
        enforce_url(
            &policy,
            &reqwest::Url::parse("https://facebook.com/").unwrap()
        )
        .is_ok()
    );
}

#[test]
fn the_filtering_view_withholds_nothing_in_observe_mode() {
    let enforcing = blocklist(&["facebook.com"], &[]);
    assert!(url_is_blocked(
        &filtering_view(&enforcing),
        "https://facebook.com/"
    ));
    let observe = observing(&["facebook.com"]);
    assert!(!url_is_blocked(
        &filtering_view(&observe),
        "https://facebook.com/"
    ));
    assert_eq!(
        blocked_count(
            &observe,
            &[
                "https://facebook.com/",
                "https://docs.rs/",
                "https://www.facebook.com/x"
            ]
        ),
        2
    );
}

#[test]
fn a_policy_with_fields_outside_the_contract_is_refused() {
    let refused = serde_json::from_str::<WebAccessPolicy>(
        r#"{"enabled":true,"mode":"allowlist","blockedDomains":[],"allowedDomains":["docs.rs"],"searchBackend":"searxng"}"#,
    );
    assert!(refused.is_err());
}

fn tenant() -> TenantId {
    TenantId::new(uuid::Uuid::new_v4())
}

#[tokio::test]
async fn policy_cache_serves_repeat_loads_without_calling_the_console() {
    let admin = Arc::new(CountingAdmin::serving(Some(blocklist_policy(
        &["facebook.com"],
        &[],
    ))));
    let cache = PolicyCache::new();
    let tenant = tenant();
    let first = cache.load(admin.as_ref(), tenant).await.unwrap();
    let second = cache.load(admin.as_ref(), tenant).await.unwrap();
    assert_eq!(first.policy(), second.policy());
    assert_eq!(admin.calls.load(Ordering::SeqCst), 1);
}

#[tokio::test]
async fn policy_cache_fails_closed_when_the_console_is_unreachable() {
    let admin = CountingAdmin::serving(None);
    let error = PolicyCache::new()
        .load(&admin, tenant())
        .await
        .expect_err("fails closed");
    assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code(), "web_search_unavailable");
}

#[tokio::test]
async fn policy_cache_remembers_a_failed_load_briefly_and_keeps_failing_closed() {
    let admin = CountingAdmin::serving(None);
    let cache = PolicyCache::new();
    let failing = tenant();
    for _ in 0..3 {
        let error = cache.load(&admin, failing).await.expect_err("fails closed");
        assert_eq!(error.status(), axum::http::StatusCode::SERVICE_UNAVAILABLE);
    }
    assert_eq!(admin.calls.load(Ordering::SeqCst), 1);
    let other = cache.load(&admin, tenant()).await;
    assert!(other.is_err());
    assert_eq!(admin.calls.load(Ordering::SeqCst), 2);
}
