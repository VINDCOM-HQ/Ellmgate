use super::*;
use crate::admin::{WebAccessEnforcement, WebAccessMode};
use crate::web::policy::ObservedDenial;
use ellmgate_gateway_api::web::WebSearchResult;
use ellmgate_web_category_pack::Reason;

fn denial(host: &str) -> ObservedDenial {
    ObservedDenial {
        host: host.to_string(),
        detail: crate::web::event_detail::EventDetail::of(WebAccessDetail::Policy),
    }
}

const GITHUB_TOKEN_SAMPLE: &str = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";

fn policy(enforcement: WebAccessEnforcement, record_search_terms: bool) -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: vec![String::from("facebook.com")],
        allowed_domains: Vec::new(),
        enforcement,
        record_search_terms,
        ..WebAccessPolicy::default()
    }
}

fn response(results: usize, withheld: usize) -> WebSearchResponse {
    WebSearchResponse {
        query: String::from("q"),
        results: (0..results)
            .map(|index| WebSearchResult {
                title: format!("t{index}"),
                url: format!("https://site{index}.test/"),
                snippet: String::new(),
                engines: Vec::new(),
                published_date: None,
                content: None,
            })
            .collect(),
        withheld,
        text: String::new(),
    }
}

fn fetched(url: &str) -> WebFetchResponse {
    WebFetchResponse {
        url: url.to_string(),
        content_type: String::from("text/html"),
        title: None,
        content: String::new(),
        truncated: false,
    }
}

#[test]
fn search_terms_are_recorded_only_when_the_policy_opts_in() {
    let off = policy(WebAccessEnforcement::Enforce, false);
    let on = policy(WebAccessEnforcement::Enforce, true);
    assert_eq!(recorded_query(Some(&off), "rust async"), None);
    assert_eq!(recorded_query(None, "rust async"), None);
    assert_eq!(
        recorded_query(Some(&on), "  rust async  ").as_deref(),
        Some("rust async")
    );
}

#[test]
fn recorded_search_terms_are_capped_at_five_hundred_characters() {
    let on = policy(WebAccessEnforcement::Enforce, true);
    let recorded = recorded_query(Some(&on), &"x".repeat(900)).unwrap();
    assert_eq!(recorded.chars().count(), MAX_RECORDED_QUERY_CHARS);
}

#[test]
fn a_search_event_records_counts_and_the_scanned_query_only_when_enabled() {
    let on = policy(WebAccessEnforcement::Enforce, true);
    let audit = SearchAudit {
        user_subject: "user-1",
        policy: Some(&on),
        category: "news",
        scanned_query: "[REDACTED] budget",
        would_withhold: 0,
    };
    let recorded = search_event(&audit, &Ok(response(4, 2)));
    assert_eq!(recorded.kind, WebAccessEventKind::Search);
    assert_eq!(recorded.outcome, WebAccessOutcome::Allowed);
    assert_eq!(recorded.result_count, Some(4));
    assert_eq!(recorded.withheld_count, Some(2));
    assert_eq!(recorded.category.as_deref(), Some("news"));
    assert_eq!(recorded.query.as_deref(), Some("[REDACTED] budget"));
    assert!(recorded.host.is_none());

    let off = policy(WebAccessEnforcement::Enforce, false);
    let silent = search_event(
        &SearchAudit {
            policy: Some(&off),
            ..audit
        },
        &Ok(response(1, 0)),
    );
    assert!(silent.query.is_none());
    let wire = serde_json::to_value(&silent).unwrap();
    assert!(wire.get("query").is_none());
}

#[test]
fn an_observed_search_reports_what_would_have_been_withheld() {
    let observing = policy(WebAccessEnforcement::Observe, false);
    let recorded = search_event(
        &SearchAudit {
            user_subject: "user-1",
            policy: Some(&observing),
            category: "general",
            scanned_query: "q",
            would_withhold: 3,
        },
        &Ok(response(8, 0)),
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::WouldBlock);
    assert_eq!(recorded.withheld_count, Some(3));
    assert_eq!(recorded.detail, Some(WebAccessDetail::ObserveMode));
}

#[test]
fn a_failed_search_is_an_error_event_naming_the_reason() {
    let recorded = search_event(
        &SearchAudit {
            user_subject: "user-1",
            policy: None,
            category: "general",
            scanned_query: "q",
            would_withhold: 0,
        },
        &Err(WebError::unavailable(
            crate::web::error::Unavailability::ServiceUnavailable,
        )),
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::Error);
    assert_eq!(recorded.detail, Some(WebAccessDetail::IndexUnavailable));
}

#[test]
fn a_fetch_event_names_the_final_host_never_the_full_url() {
    let recorded = fetch_event(
        "user-1",
        Some("start.test"),
        &Ok(fetched("https://Final.Test/private/path?token=abc")),
        &[],
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::Allowed);
    assert_eq!(recorded.host.as_deref(), Some("final.test"));
    let wire = serde_json::to_string(&recorded).unwrap();
    assert!(!wire.contains("private/path"));
    assert!(!wire.contains("token=abc"));
}

#[test]
fn a_fetch_denied_on_a_redirect_hop_names_the_denied_host() {
    let recorded = fetch_event(
        "user-1",
        Some("start.test"),
        &Err(WebError::denied_for("blocked.test", &Reason::CustomDomain)),
        &[],
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::Blocked);
    assert_eq!(recorded.host.as_deref(), Some("blocked.test"));
    assert_eq!(recorded.detail, Some(WebAccessDetail::Policy));
}

#[test]
fn an_observed_fetch_is_would_block_naming_the_first_denied_hop() {
    let recorded = fetch_event(
        "user-1",
        Some("start.test"),
        &Ok(fetched("https://final.test/")),
        &[denial("hop.test"), denial("final.test")],
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::WouldBlock);
    assert_eq!(recorded.host.as_deref(), Some("hop.test"));
}

#[test]
fn private_address_refusals_are_blocked_events() {
    let recorded = fetch_event(
        "user-1",
        Some("intranet.local"),
        &Err(WebError::private_address("10.0.0.5")),
        &[],
    );
    assert_eq!(recorded.outcome, WebAccessOutcome::Blocked);
    assert_eq!(recorded.detail, Some(WebAccessDetail::PrivateAddress));
    assert_eq!(recorded.host.as_deref(), Some("10.0.0.5"));
}

#[test]
fn a_category_detail_serialises_as_a_closed_code_with_a_separate_category() {
    let recorded = with_detail(
        event("u", WebAccessEventKind::Mcp, WebAccessOutcome::Blocked),
        crate::web::event_detail::EventDetail::from_reason(&Reason::Category(String::from(
            "adult",
        ))),
    );
    let wire = serde_json::to_value(&recorded).unwrap();
    assert_eq!(wire["detail"], "category");
    assert_eq!(wire["categoryId"], "adult");
    assert_eq!(wire["clientReported"], false);
}

#[test]
fn events_serialise_with_the_contract_field_names() {
    let recorded = WebAccessEvent {
        result_count: Some(1),
        withheld_count: Some(0),
        ..event(
            "u",
            WebAccessEventKind::ShellEgress,
            WebAccessOutcome::WouldBlock,
        )
    };
    let wire = serde_json::to_value(&recorded).unwrap();
    assert_eq!(wire["kind"], "shell_egress");
    assert_eq!(wire["outcome"], "would_block");
    assert_eq!(wire["userSubject"], "u");
    assert_eq!(wire["resultCount"], 1);
    assert_eq!(wire["withheldCount"], 0);
    assert!(wire["occurredAt"].as_str().unwrap().ends_with('Z'));
    assert!(wire.get("host").is_none());
    assert!(wire.get("detail").is_none());
    assert!(wire.get("categoryId").is_none());
    assert_eq!(wire["clientReported"], false);
}

#[test]
fn secrets_in_queries_and_urls_are_detected_including_percent_encoded() {
    assert!(contains_secret(&format!(
        "how do I rotate {GITHUB_TOKEN_SAMPLE}"
    )));
    assert!(contains_secret(
        "https://example.com/?q=%67hp_0123456789abcdefghijklmnopqrstuvwxyz"
    ));
    assert!(!contains_secret("rust async trait objects"));
    assert!(!contains_secret(
        "https://docs.rs/tokio/latest/tokio/task/fn.spawn.html"
    ));
}

#[test]
fn secret_refusals_apply_to_every_query_and_url_that_still_holds_a_credential() {
    let query = format!("find {GITHUB_TOKEN_SAMPLE}");
    let refused = refuse_secret_query(&query).unwrap_err();
    assert_eq!(refused.status(), axum::http::StatusCode::BAD_REQUEST);
    assert!(refuse_secret_query("find [REDACTED:github_token]").is_ok());
    assert!(refuse_secret_url(&format!("https://x.test/{GITHUB_TOKEN_SAMPLE}")).is_err());
    assert!(refuse_secret_url("https://x.test/page").is_ok());
    assert_eq!(
        dlp_refusal_outcome(&refused),
        WebAccessOutcome::Blocked,
        "a secret refusal is recorded as blocked"
    );
}

#[test]
fn an_observed_denial_is_still_recorded_when_the_fetch_then_fails() {
    let recorded = fetch_events(
        "user-1",
        Some("docs.rs"),
        &Err(WebError::fetch_failed(
            crate::web::error::FetchFailure::FetchFailed,
        )),
        &[denial("facebook.com")],
    );
    assert_eq!(recorded.len(), 2);
    assert_eq!(recorded[0].outcome, WebAccessOutcome::WouldBlock);
    assert_eq!(recorded[0].host.as_deref(), Some("facebook.com"));
    assert_eq!(recorded[1].outcome, WebAccessOutcome::Error);
    let clean = fetch_events(
        "user-1",
        Some("docs.rs"),
        &Err(WebError::fetch_failed(
            crate::web::error::FetchFailure::FetchFailed,
        )),
        &[],
    );
    assert_eq!(clean.len(), 1);
}

#[test]
fn event_hosts_for_ipv6_urls_are_bare_addresses() {
    assert_eq!(
        crate::web::policy::url_hostname("http://[2001:db8::1]:8443/path").as_deref(),
        Some("2001:db8::1")
    );
}
