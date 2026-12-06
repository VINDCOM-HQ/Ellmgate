use super::*;
use crate::admin::{WebAccessEnforcement, WebAccessMode, WebAccessPolicy};
use crate::web::error::WEB_ACCESS_DENIED;
use crate::web::policy::WebPolicy;

fn policy(enforcement: WebAccessEnforcement) -> WebPolicy {
    policy_fields(enforcement).into()
}

fn policy_fields(enforcement: WebAccessEnforcement) -> WebAccessPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: vec![String::from("facebook.com"), String::from("evil.test")],
        allowed_domains: Vec::new(),
        enforcement,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
}

#[test]
fn urls_are_collected_from_nested_objects_arrays_and_embedded_text() {
    let arguments = serde_json::json!({
        "url": "https://docs.rs/serde",
        "nested": {
            "targets": ["http://m.facebook.com/profile", { "deep": { "deeper": "see https://evil.test/x?y=1 now" } }],
            "count": 3,
            "enabled": true,
            "nothing": null
        },
        "https://key.test/in-a-key": "value"
    })
    .to_string();
    let urls = urls_in_arguments(&arguments).urls;
    assert!(urls.contains(&String::from("https://docs.rs/serde")));
    assert!(urls.contains(&String::from("http://m.facebook.com/profile")));
    assert!(urls.contains(&String::from("https://evil.test/x?y=1")));
    assert!(urls.contains(&String::from("https://key.test/in-a-key")));
    assert_eq!(urls.len(), 4);
}

#[test]
fn escaped_and_mixed_case_schemes_are_found() {
    let arguments = r#"{"a":"HTTPS://Evil.Test/path","b":"<a href=\"https://facebook.com/x\">"}"#;
    let urls = urls_in_arguments(arguments).urls;
    assert!(urls.iter().any(|url| url.starts_with("HTTPS://Evil.Test")));
    assert!(urls.contains(&String::from("https://facebook.com/x")));
}

#[test]
fn arguments_that_are_not_json_are_still_scanned_as_text() {
    let urls = urls_in_arguments("fetch https://evil.test/page please").urls;
    assert_eq!(urls, vec![String::from("https://evil.test/page")]);
}

#[test]
fn file_paths_and_scheme_less_hosts_carry_no_urls() {
    let arguments =
        serde_json::json!({ "path": "/etc/hosts", "mail": "mailto:a@evil.test", "note": "evil.test" })
            .to_string();
    assert!(urls_in_arguments(&arguments).is_empty());
}

#[test]
fn websocket_and_ftp_urls_are_detected_and_checked() {
    let arguments = serde_json::json!({
        "socket": "wss://evil.test/stream",
        "plain": "ws://docs.rs/live",
        "files": "ftp://facebook.com/pub"
    })
    .to_string();
    let collected = urls_in_arguments(&arguments);
    assert_eq!(collected.urls.len(), 3);
    let mut blocked = blocked_hosts(&policy(WebAccessEnforcement::Enforce), &collected.urls);
    blocked.sort();
    assert_eq!(
        blocked,
        vec![String::from("evil.test"), String::from("facebook.com")]
    );
}

fn enforce(arguments: &str) -> ArgumentDecision {
    decide(
        &policy(WebAccessEnforcement::Enforce),
        &urls_in_arguments(arguments),
    )
}

#[test]
fn markdown_links_do_not_hide_a_blocked_host() {
    let arguments =
        serde_json::json!({ "body": "see [profile](https://facebook.com) for details" })
            .to_string();
    assert_eq!(
        enforce(&arguments),
        ArgumentDecision::Refused(Violation::Listed(
            String::from("facebook.com"),
            Reason::CustomDomain
        ))
    );
}

#[test]
fn trailing_commas_periods_and_brackets_are_not_part_of_the_host() {
    for text in [
        "visit https://facebook.com, then leave",
        "visit https://facebook.com.",
        "(https://evil.test)",
        "[https://evil.test/]",
        "https://facebook.com;",
    ] {
        let arguments = serde_json::json!({ "text": text }).to_string();
        assert!(
            matches!(
                enforce(&arguments),
                ArgumentDecision::Refused(Violation::Listed(_, _))
            ),
            "{text}"
        );
    }
}

#[test]
fn a_url_whose_host_cannot_be_read_is_refused_when_the_policy_is_enabled() {
    for text in [
        "https://facebook.com),next",
        "https://{host}/api",
        "see https://...",
    ] {
        let arguments = serde_json::json!({ "text": text }).to_string();
        assert_eq!(
            enforce(&arguments),
            ArgumentDecision::Refused(Violation::Unparseable),
            "{text}"
        );
    }
    let disabled: WebPolicy = WebAccessPolicy {
        enabled: false,
        ..policy_fields(WebAccessEnforcement::Enforce)
    }
    .into();
    let arguments = serde_json::json!({ "text": "https://{host}/api" }).to_string();
    assert_eq!(
        decide(&disabled, &urls_in_arguments(&arguments)),
        ArgumentDecision::Allowed
    );
}

fn nested(levels: usize, leaf: serde_json::Value) -> String {
    let mut value = leaf;
    for _ in 0..levels {
        value = serde_json::json!({ "next": value });
    }
    value.to_string()
}

#[test]
fn arguments_nested_past_the_depth_cap_are_refused_not_waved_through() {
    let deep = nested(70, serde_json::json!("https://docs.rs/allowed"));
    let collected = urls_in_arguments(&deep);
    assert!(collected.too_deep);
    assert_eq!(
        enforce(&deep),
        ArgumentDecision::Refused(Violation::TooDeep)
    );
    let shallow = nested(10, serde_json::json!("https://docs.rs/allowed"));
    assert_eq!(enforce(&shallow), ArgumentDecision::Allowed);
    let beyond_parser = format!("{}1{}", "[".repeat(200), "]".repeat(200));
    assert_eq!(
        enforce(&beyond_parser),
        ArgumentDecision::Refused(Violation::TooDeep)
    );
}

#[test]
fn braces_inside_strings_do_not_count_as_nesting() {
    let arguments =
        serde_json::json!({ "code": "{".repeat(500), "url": "https://docs.rs" }).to_string();
    assert_eq!(enforce(&arguments), ArgumentDecision::Allowed);
}

#[test]
fn more_urls_than_the_cap_are_refused_not_waved_through() {
    let at_cap: Vec<String> = (0..MAX_URLS_CHECKED)
        .map(|index| format!("https://site{index}.docs.rs/"))
        .collect();
    assert_eq!(
        enforce(&serde_json::json!({ "urls": at_cap }).to_string()),
        ArgumentDecision::Allowed
    );
    let over_cap: Vec<String> = (0..=MAX_URLS_CHECKED)
        .map(|index| format!("https://site{index}.docs.rs/"))
        .collect();
    let arguments = serde_json::json!({ "urls": over_cap }).to_string();
    assert!(urls_in_arguments(&arguments).too_many);
    assert_eq!(
        enforce(&arguments),
        ArgumentDecision::Refused(Violation::TooManyUrls)
    );
    assert_eq!(
        decide(
            &policy(WebAccessEnforcement::Observe),
            &urls_in_arguments(&arguments)
        ),
        ArgumentDecision::Observed(vec![Violation::TooManyUrls])
    );
}

#[test]
fn cap_refusals_explain_themselves_with_the_denied_code() {
    for violation in [
        Violation::TooManyUrls,
        Violation::TooDeep,
        Violation::Unparseable,
    ] {
        let refusal = violation.refusal();
        assert_eq!(refusal.code(), WEB_ACCESS_DENIED);
        assert_eq!(refusal.status(), axum::http::StatusCode::FORBIDDEN);
        assert!(violation.host().is_none());
    }
}

#[test]
fn enforce_mode_refuses_the_first_blocked_host() {
    let urls = vec![
        String::from("https://docs.rs/a"),
        String::from("https://www.facebook.com/b"),
        String::from("https://evil.test/c"),
    ];
    let collected = CollectedUrls {
        urls,
        ..CollectedUrls::default()
    };
    assert_eq!(
        decide(&policy(WebAccessEnforcement::Enforce), &collected),
        ArgumentDecision::Refused(Violation::Listed(
            String::from("www.facebook.com"),
            Reason::CustomDomain
        ))
    );
}

#[test]
fn observe_mode_lets_the_call_through_and_lists_every_blocked_host() {
    let urls = vec![
        String::from("https://facebook.com/a"),
        String::from("https://facebook.com/b"),
        String::from("https://evil.test/c"),
        String::from("https://docs.rs/d"),
    ];
    let collected = CollectedUrls {
        urls,
        ..CollectedUrls::default()
    };
    assert_eq!(
        decide(&policy(WebAccessEnforcement::Observe), &collected),
        ArgumentDecision::Observed(vec![
            Violation::Listed(String::from("facebook.com"), Reason::CustomDomain),
            Violation::Listed(String::from("evil.test"), Reason::CustomDomain)
        ])
    );
}

#[test]
fn allowed_urls_pass_in_both_modes() {
    let collected = CollectedUrls {
        urls: vec![String::from("https://docs.rs/a")],
        ..CollectedUrls::default()
    };
    for enforcement in [WebAccessEnforcement::Enforce, WebAccessEnforcement::Observe] {
        assert_eq!(
            decide(&policy(enforcement), &collected),
            ArgumentDecision::Allowed
        );
    }
}

#[test]
fn refusals_map_to_the_web_access_denied_gateway_error() {
    let denied = WebError::denied_for("facebook.com", &Reason::CustomDomain);
    assert_eq!(denied.code(), WEB_ACCESS_DENIED);
    let mapped = refusal_error(&denied);
    assert_eq!(mapped.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(mapped.ellmgate_error_code(), Some("web_access_denied"));
    assert_eq!(
        mapped.client_message(),
        "This organisation's web access policy does not permit an address in this tool call. Do not try to reach it another way."
    );
    let house = serde_json::to_value(mapped.house_error()).expect("house error");
    assert_eq!(
        house["error"]["details"],
        serde_json::json!({ "host": "facebook.com", "reason": "custom_domain" })
    );
    let unchecked = refusal_error(&Violation::TooManyUrls.refusal());
    let unchecked = serde_json::to_value(unchecked.house_error()).expect("house error");
    assert_eq!(
        unchecked["error"]["details"],
        serde_json::json!({ "reason": "too_many_urls", "maximum": MAX_URLS_CHECKED })
    );
    assert_eq!(refusal_outcome(&denied), "web_access_denied");
    let unavailable = WebError::policy_unavailable();
    assert!(matches!(
        refusal_error(&unavailable),
        GatewayError::AdminConsoleUnavailable
    ));
    assert_eq!(refusal_outcome(&unavailable), "policy_unavailable");
}

#[test]
fn mcp_events_are_recorded_only_as_blocked_or_would_block_with_the_host() {
    let host = Violation::Listed(String::from("facebook.com"), Reason::CustomDomain);
    let blocked = mcp_event("user-1", &host, false);
    assert_eq!(blocked.kind, WebAccessEventKind::Mcp);
    assert_eq!(blocked.outcome, WebAccessOutcome::Blocked);
    assert_eq!(blocked.host.as_deref(), Some("facebook.com"));
    assert_eq!(
        blocked.detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::Policy)
    );
    assert_eq!(
        mcp_event("user-1", &host, true).outcome,
        WebAccessOutcome::WouldBlock
    );
    let capped = mcp_event("user-1", &Violation::TooManyUrls, false);
    assert_eq!(capped.host, None);
    assert_eq!(
        capped.detail,
        Some(ellmgate_gateway_api::web::WebAccessDetail::TooManyUrls)
    );
}
