use ellmgate_engine_config::argument_path::resolved_path_value;
use ellmgate_engine_config::rule_resolution::{MatchedRule, RuleAction, resolve};
use ellmgate_engine_config::tool_argument_key::{
    PARITY_FIXTURE, RuleTarget, argument_key, argument_pattern_matches, argument_rule_matches,
    rule_target, text_pattern_matches,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct KeyCase {
    description: String,
    tool: String,
    arguments: Value,
    key: String,
}

#[derive(Deserialize)]
struct MatchCase {
    description: String,
    key: String,
    pattern: String,
    matches: bool,
}

#[derive(Deserialize)]
struct PathValueCase {
    description: String,
    value: String,
    resolved: Option<String>,
}

#[derive(Deserialize)]
struct RuleMatchCase {
    description: String,
    key: String,
    pattern: String,
    action: String,
    matches: bool,
}

#[derive(Deserialize)]
struct ResolutionCase {
    description: String,
    permission: Value,
    tool: String,
    arguments: Value,
    verdict: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    keys: Vec<KeyCase>,
    matches: Vec<MatchCase>,
    path_values: Vec<PathValueCase>,
    rule_matches: Vec<RuleMatchCase>,
    resolutions: Vec<ResolutionCase>,
}

fn fixture() -> Fixture {
    match serde_json::from_str(PARITY_FIXTURE) {
        Ok(fixture) => fixture,
        Err(error) => panic!("the parity fixture does not parse: {error}"),
    }
}

#[test]
fn every_fixture_key_is_built_exactly() {
    let cases = fixture().keys;
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            argument_key(&case.tool, &case.arguments),
            case.key,
            "{}",
            case.description
        );
    }
}

#[test]
fn every_fixture_pattern_matches_as_recorded() {
    let cases = fixture().matches;
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            argument_pattern_matches(&case.key, &case.pattern),
            case.matches,
            "{}",
            case.description
        );
    }
}

#[test]
fn a_model_cannot_forge_a_value_that_reaches_a_narrower_allow() {
    let forged = argument_key(
        "lookup_find",
        &json!({ "mode": "read;path=docs/x", "path": "/etc/passwd" }),
    );
    assert!(!argument_pattern_matches(
        &forged,
        "lookup_find(mode=read;path=docs/*)"
    ));
    assert!(!argument_pattern_matches(
        &forged,
        "lookup_find(mode=read;path=*)"
    ));
    let honest = argument_key("lookup_find", &json!({ "mode": "read", "path": "docs/x" }));
    assert!(argument_pattern_matches(
        &honest,
        "lookup_find(mode=read;path=docs/*)"
    ));
}

#[test]
fn a_model_cannot_smuggle_an_extra_field_past_a_single_field_allow() {
    let smuggled = argument_key("lookup_find", &json!({ "path": "docs/a", "zdelete": true }));
    assert!(!argument_pattern_matches(
        &smuggled,
        "lookup_find(path=docs/*)"
    ));
}

#[test]
fn a_forged_field_name_does_not_pass_for_the_real_field() {
    let forged = argument_key("lookup_find", &json!({ "q=public": "x" }));
    assert!(!argument_pattern_matches(&forged, "lookup_find(q=public*)"));
}

#[test]
fn the_optional_arguments_suffix_keeps_its_meaning() {
    assert!(argument_pattern_matches("lookup_find()", "lookup_find() *"));
}

#[test]
fn the_engine_targets_of_the_managed_tools_are_their_main_argument() {
    assert_eq!(
        rule_target("websearch", &json!({ "query": "rust news" })),
        RuleTarget::Text(String::from("rust news"))
    );
    assert_eq!(
        rule_target("webfetch", &json!({ "url": "https://example.com/a" })),
        RuleTarget::Text(String::from("https://example.com/a"))
    );
    assert_eq!(
        rule_target(
            "task",
            &json!({ "subagent_type": "reviewer", "prompt": "x" })
        ),
        RuleTarget::Text(String::from("reviewer"))
    );
    assert_eq!(
        rule_target("webfetch", &json!({})),
        RuleTarget::Text(String::new())
    );
}

#[test]
fn every_other_tool_is_targeted_by_its_argument_key() {
    assert_eq!(
        rule_target("lookup_find", &json!({ "q": "x" })),
        RuleTarget::ArgumentKey(String::from("lookup_find(q=x)"))
    );
}

#[test]
fn a_text_target_matches_like_the_engine_glob_and_a_key_target_by_fields() {
    let text = RuleTarget::Text(String::from("https://example.com/a;b"));
    assert!(text.matches("https://example.com/*"));
    let key = RuleTarget::ArgumentKey(String::from("lookup_find(q=a;z=b)"));
    assert!(!key.matches("lookup_find(q=a*)"));
    assert!(key.matches("*"));
}

#[test]
fn every_fixture_path_value_resolves_as_recorded() {
    let cases = fixture().path_values;
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            resolved_path_value(&case.value),
            case.resolved,
            "{}",
            case.description
        );
    }
}

#[test]
fn every_fixture_rule_match_holds_for_its_action() {
    let cases = fixture().rule_matches;
    assert!(!cases.is_empty());
    for case in cases {
        assert_eq!(
            argument_rule_matches(&case.key, &case.pattern, RuleAction::parse(&case.action)),
            case.matches,
            "{}",
            case.description
        );
    }
}

fn stored_rules(permission: &Value) -> Vec<(String, String, RuleAction)> {
    permission
        .as_object()
        .map(|entries| {
            entries
                .iter()
                .flat_map(|(key, value)| match value {
                    Value::Object(patterns) => patterns
                        .iter()
                        .map(|(pattern, action)| {
                            (
                                key.clone(),
                                pattern.clone(),
                                RuleAction::parse(action.as_str().unwrap_or_default()),
                            )
                        })
                        .collect::<Vec<_>>(),
                    other => vec![(
                        key.clone(),
                        String::from("*"),
                        RuleAction::parse(other.as_str().unwrap_or_default()),
                    )],
                })
                .collect()
        })
        .unwrap_or_default()
}

fn resolved_verdict(case: &ResolutionCase) -> Option<&'static str> {
    let target = rule_target(&case.tool, &case.arguments);
    let rules = stored_rules(&case.permission);
    let matching = rules
        .iter()
        .filter(|(permission, pattern, action)| {
            text_pattern_matches(&case.tool, permission) && target.matches_rule(pattern, *action)
        })
        .map(|(permission, pattern, action)| MatchedRule {
            permission,
            pattern,
            action: *action,
        });
    resolve(matching).map(RuleAction::name)
}

#[test]
fn every_fixture_resolution_gives_its_verdict() {
    let cases = fixture().resolutions;
    assert!(!cases.is_empty());
    for case in &cases {
        assert_eq!(
            resolved_verdict(case),
            case.verdict.as_deref(),
            "{}",
            case.description
        );
    }
}

fn matched(
    permission: &'static str,
    pattern: &'static str,
    action: RuleAction,
) -> MatchedRule<'static> {
    MatchedRule {
        permission,
        pattern,
        action,
    }
}

#[test]
fn the_most_specific_matching_rule_decides_whatever_its_order() {
    for rules in [
        [
            matched("*", "*", RuleAction::Deny),
            matched("read", "*", RuleAction::Allow),
        ],
        [
            matched("read", "*", RuleAction::Allow),
            matched("*", "*", RuleAction::Deny),
        ],
    ] {
        assert_eq!(resolve(rules), Some(RuleAction::Allow));
    }
    for rules in [
        [
            matched("bash", "rm *", RuleAction::Deny),
            matched("bash", "*", RuleAction::Allow),
        ],
        [
            matched("bash", "*", RuleAction::Allow),
            matched("bash", "rm *", RuleAction::Deny),
        ],
    ] {
        assert_eq!(resolve(rules), Some(RuleAction::Deny));
    }
    assert_eq!(resolve([]), None);
}

#[test]
fn an_exact_tie_of_specificity_goes_to_the_stricter_action() {
    for (weaker, stronger) in [
        (RuleAction::Allow, RuleAction::AskAllowSession),
        (RuleAction::AskAllowSession, RuleAction::Ask),
        (RuleAction::Ask, RuleAction::AskEveryTime),
        (RuleAction::AskEveryTime, RuleAction::Deny),
    ] {
        assert_eq!(
            resolve([
                matched("bash", "a*", stronger),
                matched("bash", "*a", weaker)
            ]),
            Some(stronger)
        );
        assert_eq!(
            resolve([
                matched("bash", "a*", weaker),
                matched("bash", "*a", stronger)
            ]),
            Some(stronger)
        );
    }
}

#[test]
fn ask_offers_the_session_and_ask_every_time_never_does() {
    assert_eq!(
        RuleAction::parse("ask_every_time"),
        RuleAction::AskEveryTime
    );
    assert_eq!(RuleAction::AskEveryTime.name(), "ask_every_time");
    assert!(RuleAction::parse("ask").offers_session_approval());
    assert!(RuleAction::parse("ask_allow_session").offers_session_approval());
    assert!(!RuleAction::parse("ask_every_time").offers_session_approval());
    assert!(RuleAction::parse("ask_every_time").prompts());
    assert!(!RuleAction::parse("allow").prompts());
}

#[test]
fn an_unknown_action_is_a_deny() {
    assert_eq!(RuleAction::parse("maybe"), RuleAction::Deny);
    assert!(!RuleAction::parse("maybe").grants());
    assert!(RuleAction::parse("allow").grants());
}

#[test]
fn a_text_target_is_matched_as_sent_whatever_the_action() {
    let target = RuleTarget::Text(String::from("https://docs.example.com/public/../private"));
    assert!(target.matches_rule("https://docs.example.com/*", RuleAction::Allow));
    let key = RuleTarget::ArgumentKey(argument_key(
        "lookup_find",
        &json!({ "path": "docs/../secret/key" }),
    ));
    assert!(!key.matches_rule("lookup_find(path=docs/*)", RuleAction::Allow));
    assert!(key.matches_rule("lookup_find(path=docs/*)", RuleAction::Deny));
    assert!(key.matches_rule("lookup_find(path=secret/*)", RuleAction::Deny));
}
