use serde_json::Value;

use ellmgate_engine_config::rule_resolution::RuleAction;
use ellmgate_engine_config::tool_argument_key::{RuleTarget, tool_rule_matches};
use ellmgate_engine_config::url_rule::{canonical_url, url_rule_matches};

const VECTORS: &str = include_str!("../../platform-core/src/schemas/policy-url-rule.vectors.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).unwrap_or(Value::Null)
}

fn text<'a>(entry: &'a Value, field: &str) -> &'a str {
    entry[field].as_str().unwrap_or_default()
}

fn case_url(entry: &Value) -> String {
    let url = text(entry, "url");
    match (entry["userinfo"].as_str(), url.split_once("://")) {
        (Some(userinfo), Some((scheme, rest))) => format!("{scheme}://{userinfo}@{rest}"),
        _ => url.to_string(),
    }
}

#[test]
fn the_userinfo_cases_put_a_user_name_and_password_in_front_of_the_host() {
    let document = vectors();
    let with_password = |section: &str| {
        document[section].as_array().map_or(0, |cases| {
            cases
                .iter()
                .filter(|case| {
                    case["userinfo"]
                        .as_str()
                        .is_some_and(|info| info.contains(':'))
                })
                .count()
        })
    };
    assert!(with_password("cases") > 0);
    assert!(with_password("canonical") > 0);
    let case = serde_json::json!({ "url": "https://evil.example/x", "userinfo": "u" });
    assert_eq!(case_url(&case), "https://u@evil.example/x");
}

#[test]
fn every_shared_url_rule_case_holds() {
    let document = vectors();
    let cases = document["cases"].as_array().cloned().unwrap_or_default();
    assert!(!cases.is_empty());
    for case in &cases {
        let matched = url_rule_matches(
            &case_url(case),
            text(case, "pattern"),
            RuleAction::parse(text(case, "action")),
        );
        assert_eq!(
            Value::Bool(matched),
            case["matches"],
            "{}",
            text(case, "name")
        );
    }
}

#[test]
fn every_shared_canonical_url_holds() {
    let document = vectors();
    let cases = document["canonical"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert!(!cases.is_empty());
    for case in &cases {
        assert_eq!(
            canonical_url(&case_url(case)).map_or(Value::Null, Value::String),
            case["canonical"],
            "{}",
            text(case, "url")
        );
    }
}

#[test]
fn a_web_fetch_target_is_matched_as_a_url_and_other_targets_as_text() {
    let target = RuleTarget::Text(String::from("https://EVIL.example/x"));
    assert!(tool_rule_matches(
        "webfetch",
        &target,
        "https://evil.example/*",
        RuleAction::Deny
    ));
    assert!(!tool_rule_matches(
        "websearch",
        &target,
        "https://evil.example/*",
        RuleAction::Deny
    ));
    let spoofed = RuleTarget::Text(String::from("https://attacker.example/?.corp.example/"));
    assert!(!tool_rule_matches(
        "webfetch",
        &spoofed,
        "https://*.corp.example/*",
        RuleAction::Allow
    ));
}
