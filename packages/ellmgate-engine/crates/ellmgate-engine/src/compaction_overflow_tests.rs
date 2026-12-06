use super::*;

const TEST_DIR: &str = "/tmp/ellmgate-engine-compaction-overflow-test-dir-does-not-exist";

fn tokens(input: i64, cache_read: i64, output: i64) -> Value {
    json!({ "input": input, "cache": { "read": cache_read, "write": 0 }, "output": output })
}

#[test]
fn context_exhausted_is_false_when_the_model_has_no_known_context_limit() {
    let limit = json!({});
    assert!(!context_exhausted(TEST_DIR, &tokens(999_999, 0, 0), &limit));
}

#[test]
fn context_exhausted_fires_when_real_usage_exceeds_context_minus_reserved_output() {
    let limit = json!({ "context": 100_000, "output": 8_000 });
    assert!(!context_exhausted(TEST_DIR, &tokens(91_000, 0, 0), &limit));
    assert!(context_exhausted(TEST_DIR, &tokens(93_000, 0, 0), &limit));
}

#[test]
fn context_exhausted_prefers_an_explicit_input_limit_over_context_minus_output() {
    let limit = json!({ "context": 1_050_000, "input": 922_000, "output": 128_000 });
    assert!(!context_exhausted(TEST_DIR, &tokens(900_000, 0, 0), &limit));
    assert!(context_exhausted(TEST_DIR, &tokens(930_000, 0, 0), &limit));
}

#[test]
fn cached_reads_already_inside_input_are_not_counted_twice() {
    let limit = json!({ "context": 100_000, "output": 8_000 });
    assert!(!context_exhausted(
        TEST_DIR,
        &tokens(90_000, 60_000, 1_000),
        &limit
    ));
    let with_writes =
        json!({ "input": 85_000, "cache": { "read": 0, "write": 6_000 }, "output": 2_000 });
    assert!(context_exhausted(TEST_DIR, &with_writes, &limit));
}

#[test]
fn the_real_170k_incident_does_not_trip_this_check_on_gpt_5_6_luna() {
    let limit = json!({ "context": 1_050_000, "input": 922_000, "output": 128_000 });
    assert!(!context_exhausted(TEST_DIR, &tokens(170_172, 0, 0), &limit));
}

#[test]
fn has_headroom_is_true_comfortably_under_the_default_seventy_percent_threshold() {
    let limit = json!({ "context": 100_000, "output": 0 });
    assert!(has_headroom(&tokens(40_000, 0, 0), &limit, None));
    assert!(!has_headroom(&tokens(60_000, 0, 0), &limit, None));
}

#[test]
fn has_headroom_respects_a_custom_threshold() {
    let limit = json!({ "context": 100_000, "output": 20_000 });
    assert!(has_headroom(&tokens(35_000, 0, 0), &limit, Some(0.5)));
    assert!(!has_headroom(&tokens(45_000, 0, 0), &limit, Some(0.5)));
}

#[test]
fn has_headroom_is_false_when_the_model_has_no_known_context_limit() {
    assert!(!has_headroom(&tokens(1, 0, 0), &json!({}), None));
}

#[test]
fn estimate_messages_tokens_counts_string_content_plus_per_message_overhead() {
    let messages = vec![json!({ "role": "user", "content": "a".repeat(400) })];
    assert_eq!(estimate_messages_tokens(&messages), 104);
}

#[test]
fn estimate_messages_tokens_json_stringifies_non_string_content() {
    let messages = vec![json!({
        "role": "user",
        "content": [{ "type": "text", "text": "hi" }],
    })];
    let expected_chars = serde_json::to_string(&json!([{ "type": "text", "text": "hi" }]))
        .unwrap()
        .chars()
        .count() as f64
        + 16.0;
    assert_eq!(
        estimate_messages_tokens(&messages),
        (expected_chars / CHARS_PER_TOKEN).round() as i64
    );
}

#[test]
fn estimate_messages_tokens_sums_across_multiple_messages() {
    let one = vec![json!({ "role": "user", "content": "abcd" })];
    let two = vec![
        json!({ "role": "user", "content": "abcd" }),
        json!({ "role": "assistant", "content": "abcd" }),
    ];
    assert_eq!(estimate_messages_tokens(&one), 5);
    assert_eq!(
        estimate_messages_tokens(&two),
        estimate_messages_tokens(&one) * 2
    );
}

#[test]
fn estimate_exceeds_limit_falls_back_to_the_conservative_default_when_context_is_unknown() {
    let limit = json!({});
    assert!(!estimate_exceeds_limit(TEST_DIR, 86_000, &limit));
    assert!(estimate_exceeds_limit(TEST_DIR, 87_000, &limit));
}

#[test]
fn estimate_exceeds_limit_applies_the_ninety_percent_safety_margin() {
    let limit = json!({ "context": 100_000, "output": 20_000 });
    assert!(!estimate_exceeds_limit(TEST_DIR, 70_000, &limit));
    assert!(estimate_exceeds_limit(TEST_DIR, 75_000, &limit));
}
