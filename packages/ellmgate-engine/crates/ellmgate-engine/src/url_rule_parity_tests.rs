use serde_json::{Value, json};

use super::{TargetKind, evaluate_rule_for};

const URL_VECTORS: &str =
    include_str!("../../../../platform-core/src/schemas/policy-url-rule.vectors.json");
const SURFACE_VECTORS: &str =
    include_str!("../../../../platform-core/src/schemas/policy-surface.vectors.json");

fn text<'a>(value: &'a Value, pointer: &str) -> &'a str {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
}

fn parsed(source: &str) -> Value {
    serde_json::from_str(source).unwrap_or(Value::Null)
}

fn case_url(case: &Value) -> String {
    let url = text(case, "/url");
    match (case["userinfo"].as_str(), url.split_once("://")) {
        (Some(userinfo), Some((scheme, rest))) => format!("{scheme}://{userinfo}@{rest}"),
        _ => url.to_string(),
    }
}

#[test]
fn every_shared_url_rule_vector_holds_for_web_fetch_rules() {
    let vectors = parsed(URL_VECTORS);
    let cases = vectors["cases"].as_array().cloned().unwrap_or_default();
    assert!(!cases.is_empty());
    for case in &cases {
        let rule = json!({
            "permission": "webfetch",
            "pattern": text(case, "/pattern"),
            "action": text(case, "/action"),
        });
        let rules = [rule];
        let matched = evaluate_rule_for(TargetKind::Text, "webfetch", &case_url(case), &[&rules]);
        assert_eq!(
            Value::Bool(matched.is_some()),
            case["matches"],
            "{}",
            text(case, "/name")
        );
    }
}

#[test]
fn every_shared_url_rule_vector_holds_for_shell_network_targets() {
    let vectors = parsed(URL_VECTORS);
    let cases = vectors["cases"].as_array().cloned().unwrap_or_default();
    for case in cases
        .iter()
        .filter(|case| text(case, "/url").contains("://"))
    {
        let rule = json!({
            "permission": "capability:network_outbound",
            "pattern": text(case, "/pattern"),
            "action": text(case, "/action"),
        });
        let rules = [rule];
        let matched = evaluate_rule_for(
            TargetKind::Text,
            "capability:network_outbound",
            &case_url(case),
            &[&rules],
        );
        assert_eq!(
            Value::Bool(matched.is_some()),
            case["matches"],
            "{}",
            text(case, "/name")
        );
    }
}

fn web_fetch_rules_only(input: &Value) -> bool {
    text(input, "/tool/name") == "webfetch"
        && input["controls"].as_array().is_some_and(Vec::is_empty)
        && input["rules"].as_array().is_some_and(|rules| {
            !rules.is_empty()
                && rules.iter().all(|rule| {
                    text(rule, "/permission") == "webfetch" && rule.get("intent").is_none()
                })
        })
}

#[test]
fn the_shared_web_fetch_surface_vectors_decide_the_same_rule_in_the_engine() {
    let vectors = parsed(SURFACE_VECTORS);
    let cases: Vec<Value> = vectors["vectors"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|case| web_fetch_rules_only(&case["input"]))
        .collect();
    assert!(cases.len() >= 10);
    for case in &cases {
        let mut rules = case["input"]["rules"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        rules.sort_by_key(|rule| rule["position"].as_u64().unwrap_or_default());
        let decided = evaluate_rule_for(
            TargetKind::Text,
            "webfetch",
            text(case, "/input/target"),
            &[&rules],
        );
        let name = text(case, "/name");
        if text(case, "/expect/source") == "custom_rule" {
            let rule = decided.unwrap_or(&Value::Null);
            assert_eq!(
                text(rule, "/ruleId"),
                text(case, "/expect/ruleId"),
                "{name}"
            );
            assert_eq!(
                text(rule, "/action"),
                text(case, "/expect/action"),
                "{name}"
            );
        } else {
            assert!(decided.is_none(), "{name}");
        }
    }
}

#[test]
fn a_host_wildcard_never_matches_across_query_fragment_or_credentials() {
    for url in [
        "https://attacker.example/?.corp.example/",
        "https://attacker.example/#.corp.example/",
        "https://x.corp.example@attacker.example/",
        "https://attacker.example:443.corp.example/",
    ] {
        let rules = [json!({
            "permission": "webfetch",
            "pattern": "https://*.corp.example/*",
            "action": "allow",
        })];
        assert!(
            evaluate_rule_for(TargetKind::Text, "webfetch", url, &[&rules]).is_none(),
            "{url}"
        );
    }
    let deny = [json!({
        "permission": "capability:network_outbound",
        "pattern": "https://evil.example/*",
        "action": "deny",
    })];
    for url in [
        "HTTPS://EVIL.EXAMPLE/x",
        "https://evil.example:443/x",
        "https://user@evil.example/x",
        "https://evil.example./x",
        "http://evil.example/x",
    ] {
        assert!(
            evaluate_rule_for(
                TargetKind::Text,
                "capability:network_outbound",
                url,
                &[&deny]
            )
            .is_some(),
            "{url}"
        );
    }
}
