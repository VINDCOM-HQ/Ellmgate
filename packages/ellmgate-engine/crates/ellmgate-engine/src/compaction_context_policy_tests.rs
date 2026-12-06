use super::*;

const FIXTURES: &str =
    include_str!("../../../../platform-core/src/schemas/context-policy-fixtures.json");

fn fixtures() -> Value {
    serde_json::from_str(FIXTURES).expect("context policy fixtures parse")
}

fn int(case: &Value, key: &str) -> i64 {
    case.get(key).and_then(Value::as_i64).unwrap_or(0)
}

fn threshold(case: &Value) -> Option<f64> {
    case.get("thresholdPercent")
        .and_then(Value::as_f64)
        .map(|percent| percent / 100.0)
}

fn evaluate(case: &Value) -> (Option<i64>, bool) {
    let runtime = case.get("runtime").and_then(Value::as_str).unwrap_or("");
    let context = int(case, "context");
    let input = int(case, "input");
    let output = int(case, "output");
    let prompt = int(case, "promptTokens");
    let context = match runtime {
        "engine_estimate" if context <= 0 => budget::ASSUMED_CONTEXT,
        _ => context,
    };
    if context <= 0 {
        return (None, false);
    }
    let usable = ContextBudget::new(context, input, output).prompt_budget();
    let result = match runtime {
        "engine_real" => exceeds_window(
            prompt,
            usable,
            trigger_ratio(ContextCheck::Real, threshold(case)),
        ),
        "engine_estimate" => exceeds_window(
            prompt,
            usable,
            trigger_ratio(ContextCheck::Estimate, threshold(case)),
        ),
        "engine_headroom" => below_window(
            prompt,
            usable,
            trigger_ratio(ContextCheck::Headroom, threshold(case)),
        ),
        other => panic!("not an engine runtime: {other}"),
    };
    (Some(usable), result)
}

fn engine_cases() -> Vec<Value> {
    fixtures()["cases"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|case| {
            case.get("runtime")
                .and_then(Value::as_str)
                .is_some_and(|runtime| runtime.starts_with("engine_"))
        })
        .collect()
}

#[test]
fn every_engine_fixture_case_matches_the_shared_contract() {
    let cases = engine_cases();
    assert!(cases.len() >= 20);
    for runtime in ["engine_real", "engine_estimate", "engine_headroom"] {
        assert!(cases.iter().any(|case| case["runtime"] == runtime));
    }
    for case in &cases {
        let name = case["name"].as_str().unwrap_or("");
        let (usable, result) = evaluate(case);
        if let Some(usable) = usable {
            assert_eq!(usable, int(case, "usable"), "usable for {name}");
        }
        assert_eq!(result, case["expected"].as_bool().unwrap(), "{name}");
    }
}

#[test]
fn the_value_based_checks_agree_with_the_fixture() {
    for case in engine_cases() {
        let name = case["name"].as_str().unwrap_or("");
        let mut limit = json!({ "context": int(&case, "context"), "output": int(&case, "output") });
        if int(&case, "input") > 0 {
            limit["input"] = json!(int(&case, "input"));
        }
        let tokens = json!({ "input": int(&case, "promptTokens") });
        let expected = case["expected"].as_bool().unwrap();
        match case["runtime"].as_str().unwrap_or("") {
            "engine_real" => assert_eq!(
                real_usage_exceeds(&tokens, &limit, threshold(&case)),
                expected,
                "{name}"
            ),
            "engine_headroom" => assert_eq!(
                has_headroom(&tokens, &limit, threshold(&case)),
                expected,
                "{name}"
            ),
            _ => {}
        }
    }
}

#[test]
fn the_double_precision_edge_case_triggers() {
    let case = engine_cases()
        .into_iter()
        .find(|case| case["name"] == "engine_real_threshold_70_double_precision_edge")
        .expect("edge case present");
    assert_eq!(evaluate(&case), (Some(92_000), true));
}

#[test]
fn a_non_positive_usable_window_never_triggers() {
    assert!(!exceeds_window(1, -16_000, 1.0));
    assert!(!exceeds_window(1, 0, 0.9));
    assert!(!below_window(0, -1, 0.7));
    let limit = json!({ "context": 16_000, "output": 32_000 });
    assert!(!real_usage_exceeds(&json!({ "input": 1 }), &limit, None));
}

#[test]
fn the_engine_messages_match_the_shared_wording() {
    let messages = &fixtures()["messages"];
    assert_eq!(messages["overflow"], OVERFLOW_MESSAGE);
    assert_eq!(messages["overflowAutoOff"], OVERFLOW_AUTO_OFF_MESSAGE);
    assert_eq!(overflow_message(true, false), OVERFLOW_MESSAGE);
    let organisation = overflow_message(false, true);
    assert!(organisation.starts_with(OVERFLOW_AUTO_OFF_MESSAGE));
    assert!(organisation.contains("/compact"));
    let user = overflow_message(false, false);
    assert!(user.starts_with(OVERFLOW_MESSAGE));
    assert!(user.contains("/compact"));
    assert!(!user.contains("organisation"));
    assert_eq!(overflow_error(true, false)["name"], "ContextLimitExceeded");
}

#[test]
fn the_loop_stops_on_overflow_only_when_auto_compaction_is_off() {
    let limit = json!({ "context": 100_000, "output": 8_000 });
    let over = json!({ "input": 92_001 });
    let under = json!({ "input": 92_000 });
    assert!(overflows_with_auto_off(false, false, Some(&over), &limit));
    assert!(!overflows_with_auto_off(true, false, Some(&over), &limit));
    assert!(!overflows_with_auto_off(false, true, Some(&over), &limit));
    assert!(!overflows_with_auto_off(false, false, Some(&under), &limit));
    assert!(!overflows_with_auto_off(false, false, None, &limit));
    assert!(!overflows_with_auto_off(
        false,
        false,
        Some(&over),
        &json!({})
    ));
}

#[test]
fn the_configured_threshold_is_clamped_to_the_supported_range() {
    let with = |value: Value| json!({ "compaction": { "threshold": value } });
    assert_eq!(compaction_threshold_from(&with(json!(0.7))), Some(0.7));
    assert_eq!(compaction_threshold_from(&with(json!(0.3))), Some(0.5));
    assert_eq!(compaction_threshold_from(&with(json!(0.99))), Some(0.95));
    assert_eq!(compaction_threshold_from(&with(json!(null))), None);
    assert_eq!(compaction_threshold_from(&with(json!("0.7"))), None);
    assert_eq!(compaction_threshold_from(&with(json!(0))), None);
    assert_eq!(
        compaction_threshold_from(&json!({ "compaction": { "auto": true } })),
        None
    );
}

#[test]
fn the_headroom_ratio_never_exceeds_seventy_percent() {
    assert_eq!(trigger_ratio(ContextCheck::Headroom, Some(0.9)), 0.7);
    assert_eq!(trigger_ratio(ContextCheck::Headroom, Some(0.5)), 0.5);
    assert_eq!(trigger_ratio(ContextCheck::Headroom, None), 0.7);
    assert_eq!(trigger_ratio(ContextCheck::Real, None), 1.0);
    assert_eq!(trigger_ratio(ContextCheck::Estimate, None), 0.9);
    assert_eq!(trigger_ratio(ContextCheck::Real, Some(0.6)), 0.6);
}

#[test]
fn the_admin_model_comes_first_and_falls_back_to_the_user_model() {
    let admin = json!({ "providerId": "openai", "modelId": "mini" });
    let agent = json!({ "providerId": "anthropic", "modelId": "haiku" });
    let user = json!({ "providerId": "anthropic", "modelId": "opus" });
    assert_eq!(
        choose_summary_models(Some(admin.clone()), Some(agent.clone()), user.clone()),
        SummaryModels {
            primary: admin.clone(),
            fallback: Some(user.clone()),
        }
    );
    assert_eq!(
        choose_summary_models(None, Some(agent.clone()), user.clone()),
        SummaryModels {
            primary: agent,
            fallback: None,
        }
    );
    assert_eq!(
        choose_summary_models(None, None, user.clone()),
        SummaryModels {
            primary: user.clone(),
            fallback: None,
        }
    );
    assert_eq!(
        choose_summary_models(Some(user.clone()), None, user.clone()).fallback,
        None
    );
}

#[test]
fn the_admin_model_is_read_only_when_both_ids_are_set() {
    assert_eq!(
        admin_compaction_model_from(&json!({
            "compaction": { "model": { "providerId": "openai", "modelId": "mini" } }
        })),
        Some(json!({ "providerId": "openai", "modelId": "mini" }))
    );
    assert_eq!(
        admin_compaction_model_from(&json!({
            "compaction": { "model": { "providerId": "openai", "modelId": " " } }
        })),
        None
    );
    assert_eq!(
        admin_compaction_model_from(&json!({ "compaction": {} })),
        None
    );
}
