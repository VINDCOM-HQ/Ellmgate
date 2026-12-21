use axum::http::StatusCode;

use super::*;
use crate::outbound::OutboundSettings;
use crate::outbound::test_support::{ScratchFile, TestCa, TlsUpstream, UPSTREAM_HOST};
use crate::web::searxng_wire::SearxngConfig;
use ellmgate_gateway_api::web::{SearchCategory, TimeRange};

fn request() -> SearchRequest {
    SearchRequest {
        query: String::from("rust axum & tower"),
        num_results: 8,
        category: SearchCategory::It,
        time_range: Some(TimeRange::Month),
        language: Some(String::from("en-AU")),
        page: 2,
        include_content: true,
    }
}

#[test]
fn search_url_carries_every_parameter_and_safesearch() {
    let url = search_url("http://searxng:8080/", &request(), SafeSearch::Moderate).unwrap();
    assert_eq!(url.path(), "/search");
    let pairs: Vec<(String, String)> = url
        .query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    let expected = [
        ("q", "rust axum & tower"),
        ("format", "json"),
        ("categories", "it"),
        ("time_range", "month"),
        ("language", "en-AU"),
        ("pageno", "2"),
        ("safesearch", "1"),
    ];
    for (key, value) in expected {
        assert!(
            pairs.contains(&(key.to_string(), value.to_string())),
            "missing {key}={value}"
        );
    }
}

#[test]
fn good_results_are_normalised_and_deduplicated() {
    let body = serde_json::json!({
        "results": [
            {
                "url": "https://docs.rs/axum",
                "title": "<b>axum</b> &amp; friends",
                "content": "Ergonomic <em>web</em> framework",
                "engines": ["duckduckgo", "brave"],
                "publishedDate": "2026-09-01T00:00:00"
            },
            { "url": "https://www.docs.rs/axum/", "title": "duplicate", "content": "" },
            { "url": "ftp://files.example/x", "title": "not web" },
            { "url": null, "title": "no url" },
            { "url": "https://example.com/untitled", "title": "   ", "content": "x".repeat(700) }
        ],
        "unresponsive_engines": [["google", "timeout"]]
    })
    .to_string();
    let parsed = parse_searxng(body.as_bytes()).unwrap();
    assert_eq!(parsed.hits.len(), 2);
    let first = &parsed.hits[0];
    assert_eq!(first.title, "axum & friends");
    assert_eq!(first.snippet, "Ergonomic web framework");
    assert_eq!(first.engines, vec!["duckduckgo", "brave"]);
    assert_eq!(first.published_date.as_deref(), Some("2026-09-01T00:00:00"));
    let second = &parsed.hits[1];
    assert_eq!(second.title, "https://example.com/untitled");
    assert_eq!(second.snippet.chars().count(), MAX_SNIPPET_CHARS);
    assert!(second.snippet.ends_with('…'));
    assert_eq!(parsed.unresponsive_engines, vec!["google"]);
}

#[test]
fn a_non_json_body_is_unavailable_not_empty() {
    let error = parse_searxng(b"<html>Too many requests</html>").unwrap_err();
    assert_eq!(error.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(error.code(), "web_search_unavailable");
}

#[test]
fn a_wrong_shape_is_unavailable() {
    assert!(parse_searxng(br#"{"query":"x"}"#).is_err());
    assert!(parse_searxng(br#"{"results":{"url":"https://a.example"}}"#).is_err());
    assert!(parse_searxng(b"[]").is_err());
}

fn searxng_config() -> SearxngConfig {
    serde_json::from_value(serde_json::json!({
        "engines": [
            {"name": "google", "categories": ["general", "web", "it"], "enabled": true},
            {"name": "brave", "categories": ["general", "web"], "enabled": true},
            {"name": "github", "categories": ["it", "repos"], "enabled": true},
            {"name": "bing", "categories": ["general"], "enabled": false}
        ]
    }))
    .unwrap()
}

#[test]
fn enabled_engines_are_read_per_category() {
    let general = enabled_engines(&searxng_config(), "general");
    assert_eq!(general.len(), 2);
    assert!(general.contains("google") && general.contains("brave"));
    assert!(!general.contains("bing"));
    assert_eq!(
        enabled_engines(&SearxngConfig::default(), "general").len(),
        0
    );
}

#[test]
fn no_results_with_every_engine_unresponsive_is_unavailable() {
    let parsed = parse_searxng(
        br#"{"results":[],"unresponsive_engines":[["google","CAPTCHA"],["brave","timeout"]]}"#,
    )
    .unwrap();
    let enabled = enabled_engines(&searxng_config(), "general");
    assert!(every_engine_failed(&enabled, &parsed.unresponsive_engines));
}

#[test]
fn one_suspended_engine_does_not_turn_no_results_into_an_outage() {
    let parsed =
        parse_searxng(br#"{"results":[],"unresponsive_engines":[["brave","too many requests"]]}"#)
            .unwrap();
    let enabled = enabled_engines(&searxng_config(), "general");
    assert!(!every_engine_failed(&enabled, &parsed.unresponsive_engines));
}

#[test]
fn an_unreadable_engine_list_is_treated_as_an_outage_when_engines_failed() {
    assert!(every_engine_failed(
        &HashSet::new(),
        &[String::from("brave")]
    ));
    assert!(!every_engine_failed(&HashSet::new(), &[]));
}

#[test]
fn an_unresponsive_engine_is_read_as_a_pair_or_a_bare_name() {
    let parsed =
        parse_searxng(br#"{"results":[],"unresponsive_engines":[["google","timeout"],"brave"]}"#)
            .unwrap();
    assert_eq!(parsed.unresponsive_engines, vec!["google", "brave"]);
}

#[test]
fn an_engine_entry_outside_the_typed_shape_is_unavailable() {
    assert!(parse_searxng(br#"{"results":[],"unresponsive_engines":[{"name":"brave"}]}"#).is_err());
    assert!(parse_searxng(br#"{"results":[{"url":42}]}"#).is_err());
}

#[test]
fn genuinely_empty_results_are_not_an_error() {
    let parsed = parse_searxng(br#"{"results":[],"unresponsive_engines":[]}"#).unwrap();
    assert!(parsed.hits.is_empty());
}

#[test]
fn url_keys_ignore_www_case_and_trailing_slashes() {
    assert_eq!(
        normalised_url_key("https://WWW.Docs.rs/axum/"),
        normalised_url_key("http://docs.rs/axum")
    );
    assert_ne!(
        normalised_url_key("https://docs.rs/axum?v=1"),
        normalised_url_key("https://docs.rs/axum?v=2")
    );
}

#[tokio::test]
#[ignore = "needs a live search index: GATEWAY_WEB_SEARCH_LIVE_URL"]
async fn the_live_search_index_answers_every_category() {
    let base = std::env::var("GATEWAY_WEB_SEARCH_LIVE_URL")
        .expect("set GATEWAY_WEB_SEARCH_LIVE_URL to the search index address");
    let cases = [
        (
            SearchCategory::General,
            "rust async runtime comparison",
            None,
        ),
        (SearchCategory::News, "reserve bank interest rates", None),
        (SearchCategory::It, "axum middleware example", None),
        (
            SearchCategory::Science,
            "transformer attention survey",
            None,
        ),
        (
            SearchCategory::General,
            "bun javascript runtime",
            Some(TimeRange::Year),
        ),
    ];
    let client = search_client().unwrap();
    for (category, query, time_range) in cases {
        let request = SearchRequest {
            query: String::from(query),
            num_results: 8,
            category,
            time_range,
            language: None,
            page: 1,
            include_content: false,
        };
        let hits = query_searxng(&client, &base, &request)
            .await
            .unwrap_or_else(|error| panic!("{query}: {}", error.status()));
        assert!(!hits.is_empty(), "{query} returned no results");
        assert!(hits.iter().all(|hit| hit.url.starts_with("http")));
    }
}

#[test]
fn strict_search_transport_requires_https_and_valid_settings() {
    let http = "http://searxng:8080";
    let https = "https://searxng:8080";
    assert!(SearchTransport::from_settings(Some(http), None, None).is_ok());
    assert!(SearchTransport::from_settings(Some(http), Some("true"), None).is_err());
    assert!(SearchTransport::from_settings(None, Some("true"), None).is_err());
    assert!(SearchTransport::from_settings(Some(https), Some("typo"), None).is_err());
    assert!(SearchTransport::from_settings(Some(https), Some("true"), None).is_ok());
    assert!(SearchTransport::from_settings(Some(https), None, Some("missing.pem")).is_err());
    let leaf = rcgen::generate_simple_self_signed(vec![String::from("searxng")]).unwrap();
    let leaf_file = ScratchFile::with_contents("leaf.pem", leaf.cert.pem().as_bytes());
    assert!(
        SearchTransport::from_settings(Some(https), None, Some(&leaf_file.path_str())).is_err()
    );
    for url in [
        "https://secret@searxng:8080",
        "https://searxng:8080/?token=secret",
        "https://searxng:8080/#fragment",
    ] {
        assert!(SearchTransport::from_settings(Some(url), Some("true"), None).is_err());
    }
}

#[tokio::test]
async fn strict_search_transport_checks_the_ca_and_hostname_before_sending_a_request() {
    let ca = TestCa::new("Search CA");
    let other_ca = TestCa::new("Separate CA");
    let ca_file = ScratchFile::with_contents("search-ca.pem", ca.pem.as_bytes());
    let global = ScratchFile::with_contents("general-ca.pem", other_ca.pem.as_bytes());
    let network = OutboundNetwork::from_settings(&OutboundSettings {
        extra_ca_file: Some(global.path_str()),
        ..OutboundSettings::default()
    })
    .unwrap();
    let valid = TlsUpstream::start(&ca, UPSTREAM_HOST).await;
    let wrong_name = TlsUpstream::start(&ca, "wrong-search.test").await;
    let wrong_ca = TlsUpstream::start(&other_ca, UPSTREAM_HOST).await;
    for (upstream, should_reach) in [(&valid, true), (&wrong_name, false), (&wrong_ca, false)] {
        let url = upstream.url("/search");
        let config =
            SearchTransport::from_settings(Some(&url), Some("true"), Some(&ca_file.path_str()))
                .unwrap();
        let client = config
            .builder(&network)
            .resolve(UPSTREAM_HOST, upstream.address())
            .build()
            .unwrap();
        assert_eq!(client.get(&url).send().await.is_ok(), should_reach);
        let plaintext = format!("http://{UPSTREAM_HOST}:{}/search", upstream.port);
        assert!(client.get(plaintext).send().await.unwrap_err().is_builder());
        assert_eq!(upstream.request_lines().len(), usize::from(should_reach));
    }
    let url = wrong_ca.url("/search");
    let config = SearchTransport::from_settings(Some(&url), Some("true"), None).unwrap();
    let legacy_trust = config
        .builder(&network)
        .resolve(UPSTREAM_HOST, wrong_ca.address())
        .build()
        .unwrap();
    assert!(legacy_trust.get(url).send().await.is_ok());
}

#[test]
fn production_search_cannot_disable_tls() {
    for setting in [None, Some("false"), Some("true")] {
        assert!(
            SearchTransport::from_policy(Some("http://127.0.0.1:8080"), setting, None, false)
                .is_err()
        );
        assert!(
            SearchTransport::from_policy(Some("https://search.example"), setting, None, false)
                .is_ok()
        );
    }
    assert!(SearchTransport::from_policy(None, None, None, false).is_ok());
    assert!(SearchTransport::from_policy(Some("http://127.0.0.1:8080"), None, None, true).is_ok());
}
