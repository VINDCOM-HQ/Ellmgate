use super::*;
use serde_json::json;

#[test]
fn tool_choice_reads_the_modes_and_a_named_function_only() {
    assert_eq!(
        serde_json::from_value::<ToolChoice>(json!("required")).ok(),
        Some(ToolChoice::Mode(ToolChoiceMode::Required))
    );
    let named: ToolChoice =
        serde_json::from_value(json!({"type": "function", "function": {"name": "lookup"}}))
            .expect("named");
    assert_eq!(named.function_name(), Some("lookup"));
    assert_eq!(
        serde_json::to_value(&named).ok(),
        Some(json!({"type": "function", "function": {"name": "lookup"}}))
    );
    for refused in [
        json!("sometimes"),
        json!({"type": "allowed_tools", "mode": "auto"}),
        json!({"type": "function", "function": {"name": "x", "extra": 1}}),
        json!({"type": "function"}),
    ] {
        assert!(
            serde_json::from_value::<ToolChoice>(refused.clone()).is_err(),
            "{refused}"
        );
    }
}

#[test]
fn response_format_is_a_closed_tagged_union() {
    let schema: ResponseFormat = serde_json::from_value(json!({
        "type": "json_schema",
        "json_schema": {"name": "answer", "strict": true, "schema": {"type": "object"}}
    }))
    .expect("json schema");
    assert!(schema.wants_json());
    assert!(
        !serde_json::from_value::<ResponseFormat>(json!({"type": "text"}))
            .expect("text")
            .wants_json()
    );
    for refused in [
        json!({"type": "yaml"}),
        json!({"type": "json_object", "extra": true}),
        json!({"type": "json_schema", "json_schema": {"strict": true}}),
    ] {
        assert!(
            serde_json::from_value::<ResponseFormat>(refused.clone()).is_err(),
            "{refused}"
        );
    }
}

#[test]
fn stop_is_one_sequence_or_a_list() {
    let one: StopSequences = serde_json::from_value(json!("END")).expect("one");
    assert_eq!(one.sequences(), vec!["END"]);
    let many: StopSequences = serde_json::from_value(json!(["a", "b"])).expect("many");
    assert_eq!(many.sequences(), vec!["a", "b"]);
    assert!(serde_json::from_value::<StopSequences>(json!(3)).is_err());
    assert!(serde_json::from_value::<StopSequences>(json!([1])).is_err());
}
