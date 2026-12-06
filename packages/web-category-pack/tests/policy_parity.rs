use ellmgate_web_category_pack::{Enforcement, Mode, PolicyInput, SafetyNet, decide_url};
use serde_json::Value;

const POLICY_DECISIONS_JSON: &str =
    include_str!("../../platform-core/src/web-search/parity-fixtures/policy-decisions.json");

fn domains(policy: &Value, key: &str) -> Vec<String> {
    policy
        .get(key)
        .and_then(Value::as_array)
        .map(|entries| {
            entries
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

#[test]
fn shared_decisions_match_every_policy_fixture() {
    let file: Value = serde_json::from_str(POLICY_DECISIONS_JSON).expect("fixture parses");
    let policies = file["policies"].as_object().expect("policies");
    let cases = file["cases"].as_array().expect("cases");
    assert!(!cases.is_empty());
    let safety_net = SafetyNet::empty();
    for case in cases {
        let description = case["description"].as_str().expect("description");
        let policy = policies
            .get(case["policy"].as_str().expect("policy name"))
            .unwrap_or_else(|| panic!("{description}: unknown policy"));
        let allowed = domains(policy, "allowedDomains");
        let blocked = domains(policy, "blockedDomains");
        let input = PolicyInput {
            enabled: policy["enabled"].as_bool().unwrap_or(false),
            mode: if policy["mode"].as_str() == Some("allowlist") {
                Mode::Allowlist
            } else {
                Mode::Blocklist
            },
            enforcement: Enforcement::Enforce,
            allowed_domains: &allowed,
            blocked_domains: &blocked,
            enabled_categories: &[],
            safety_net: &safety_net,
            pack: None,
            threat_feed: None,
        };
        let url = case["url"].as_str().expect("url");
        assert_eq!(
            decide_url(&input, url).is_blocked(),
            case["blocked"].as_bool().expect("blocked"),
            "{description}: {url}"
        );
    }
}
