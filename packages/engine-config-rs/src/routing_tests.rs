use serde_json::json;

use super::*;

fn text(value: &str) -> RoutingValue {
    RoutingValue::Text(value.to_string())
}

fn number(value: Value) -> RoutingValue {
    serde_json::from_value(value).expect("a routing value")
}

#[test]
fn text_values_read_as_javascript_numbers() {
    assert_eq!(js_number(&text("12")), 12.0);
    assert_eq!(js_number(&text("\u{FEFF} 12\u{00A0}")), 12.0);
    assert_eq!(js_number(&text("")), 0.0);
    assert_eq!(js_number(&text("1e3")), 1000.0);
    assert_eq!(js_number(&text(".5")), 0.5);
    assert_eq!(js_number(&text("1.")), 1.0);
    assert_eq!(js_number(&text("0x10")), 16.0);
    assert_eq!(js_number(&text("0b101")), 5.0);
    assert_eq!(js_number(&text("-Infinity")), f64::NEG_INFINITY);
    for not_a_number in [
        "five",
        "inf",
        "infinity",
        "NaN",
        "0x",
        "0xZ",
        "-0x10",
        "1_000",
        "\u{0085}1",
    ] {
        assert!(js_number(&text(not_a_number)).is_nan(), "{not_a_number:?}");
    }
}

#[test]
fn numeric_values_print_as_javascript_does() {
    assert_eq!(js_string(&number(json!(42))), "42");
    assert_eq!(js_string(&number(json!(-3))), "-3");
    assert_eq!(js_string(&number(json!(2.5))), "2.5");
    assert_eq!(js_string(&number(json!(1e21))), "1e+21");
    assert_eq!(js_string(&number(json!(1e-7))), "1e-7");
    assert_eq!(js_string(&text("deploy")), "deploy");
}

#[test]
fn unreadable_rules_are_skipped_and_readable_ones_kept() {
    let rules = readable_rules(&[
        json!({ "conditions": [{ "type": "token_count", "operator": "gt", "value": 1 }],
                "model": { "providerId": "gateway", "modelId": "bad" }, "priority": 0 }),
        json!({ "conditions": [{ "type": "message_length", "operator": "gt", "value": 1 }],
                "model": { "providerId": "gateway", "modelId": "good" }, "priority": 1 }),
    ]);
    assert_eq!(rules.len(), 1);
    assert_eq!(rules[0].model.model_id, "good");
    assert!(readable_rules(&[]).is_empty());
}

#[test]
fn an_oversized_keyword_pattern_never_matches() {
    let huge = String::from(r"(?:\w{1000}){20}");
    let condition = RoutingCondition {
        kind: RoutingConditionType::KeywordMatch,
        operator: RoutingOperator::Eq,
        value: text(&huge),
    };
    assert!(!keyword_matches(&condition, "abc"));
    let small = RoutingCondition {
        value: text("deploy"),
        ..condition
    };
    assert!(keyword_matches(&small, "abc"));
}

#[test]
fn the_built_in_patterns_compile() {
    assert!(file_reference().is_some());
    assert!(complex_words().is_some());
    assert!(multi_step_words().is_some());
    assert!(decimal_literal().is_some());
}
