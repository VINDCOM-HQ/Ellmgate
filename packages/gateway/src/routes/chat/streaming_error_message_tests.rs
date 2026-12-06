use super::*;

fn event_wire(event: &Event) -> String {
    format!("{event:?}")
}

fn state() -> ResponsesStreamState {
    ResponsesStreamState::new(compat::ResponsesSseMeta::new(
        Uuid::now_v7(),
        Uuid::now_v7(),
        "openai/gpt-4o".into(),
        std::sync::Arc::default(),
    ))
}

fn data_json(event: &Event) -> serde_json::Value {
    let wire = format!("{event:?}");
    let start = wire.find("data: ").expect("data line") + "data: ".len();
    let rest = &wire[start..];
    let end = rest.find("\\n").unwrap_or(rest.len());
    let raw = rest[..end].replace("\\\"", "\"").replace("\\\\", "\\");
    serde_json::from_str(&raw).unwrap_or_else(|error| panic!("{error}: {raw}"))
}

fn usage() -> compat::WireUsage {
    compat::WireUsage {
        prompt_tokens: 3,
        completion_tokens: 5,
        ..compat::WireUsage::default()
    }
}

#[test]
fn the_completed_response_lists_every_output_item_in_index_order() {
    let mut state = state();
    let mut events = state.initial_events().into_iter().collect::<Vec<_>>();
    events.extend(state.function_done_events("call_1", "get_weather", "{}"));
    events.extend(state.text_delta_events("Hello"));
    events.extend(state.done_events("stop", &usage()));
    let last = data_json(events.last().expect("events"));
    assert_eq!(last["type"], "response.completed");
    let output = &last["response"]["output"];
    assert_eq!(output[0]["type"], "function_call");
    assert_eq!(output[0]["call_id"], "call_1");
    assert_eq!(output[1]["type"], "message");
    assert_eq!(output[1]["content"][0]["text"], "Hello");
    assert_eq!(last["response"]["usage"]["total_tokens"], 8);
    let text_delta = events
        .iter()
        .map(data_json)
        .find(|data| data["type"] == "response.output_text.delta")
        .expect("text delta");
    assert_eq!(text_delta["output_index"], 1);
    let numbers = events
        .iter()
        .map(|event| data_json(event)["sequence_number"].as_u64())
        .collect::<Vec<_>>();
    let expected = (0..events.len() as u64).map(Some).collect::<Vec<_>>();
    assert_eq!(numbers, expected);
}

#[test]
fn a_length_cut_stream_ends_with_response_incomplete() {
    let mut state = state();
    let _ = state.text_delta_events("partial");
    let events = state.done_events("length", &usage());
    let wire = events.iter().map(event_wire).collect::<Vec<_>>().join("\n");
    assert!(wire.contains("response.content_part.done"), "{wire}");
    let last = data_json(events.last().expect("events"));
    assert_eq!(last["type"], "response.incomplete");
    assert_eq!(
        last["response"]["incomplete_details"]["reason"],
        "max_output_tokens"
    );
}

#[test]
fn responses_stream_text_and_function_events_keep_openai_order() {
    let mut state = state();
    let mut events = state.initial_events().into_iter().collect::<Vec<_>>();
    events.extend(state.text_delta_events("Hello"));
    events.extend(state.function_delta_events(
        0,
        Some("call_weather"),
        Some("get_weather"),
        Some(r#"{\"city\":\"Paris\"}"#),
    ));
    events.extend(state.function_done_events(
        "call_weather",
        "get_weather",
        r#"{\"city\":\"Paris\"}"#,
    ));
    events.extend(state.done_events("stop", &usage()));

    let wire = events.iter().map(event_wire).collect::<Vec<_>>().join("\n");
    for event in [
        "response.created",
        "response.in_progress",
        "response.output_text.delta",
        "response.function_call_arguments.delta",
        "response.function_call_arguments.done",
        "response.output_text.done",
        "response.completed",
    ] {
        assert!(wire.contains(event), "missing {event}: {wire}");
    }
    let text_delta = wire.find("response.output_text.delta").unwrap();
    let function_delta = wire.find("response.function_call_arguments.delta").unwrap();
    let function_done = wire.find("response.function_call_arguments.done").unwrap();
    let text_done = wire.find("response.output_text.done").unwrap();
    let completed = wire.find("response.completed").unwrap();
    assert!(text_delta < function_delta);
    assert!(function_delta < function_done);
    assert!(function_done < text_done);
    assert!(text_done < completed);
    assert!(wire.contains("Hello"));
    assert!(wire.contains("get_weather"));
}

#[test]
fn responses_stream_failure_emits_error_before_failed_response() {
    let state = state();
    let wire = state
        .error_events("provider error")
        .iter()
        .map(event_wire)
        .collect::<Vec<_>>()
        .join("\n");
    let error = wire.find("event: error").unwrap();
    let failed = wire.find("event: response.failed").unwrap();
    assert!(error < failed);
    assert!(wire.contains("provider error"));
}

#[test]
fn no_detail_falls_back_to_the_bare_placeholder() {
    assert_eq!(stream_error_message(None), "provider error");
}

#[test]
fn empty_detail_falls_back_to_the_bare_placeholder() {
    assert_eq!(stream_error_message(Some("")), "provider error");
}

#[test]
fn real_detail_is_folded_into_the_message() {
    assert_eq!(
        stream_error_message(Some("connection timed out")),
        "provider error: connection timed out"
    );
}

#[test]
fn provider_error_display_is_not_doubled_when_folded_through_to_string() {
    let err = ProviderError::Upstream(gateway_core::providers::UpstreamFault::ReportedFailure);
    assert_eq!(
        stream_error_message(Some(&err.to_string())),
        "provider error: provider reported a failure"
    );
}

#[test]
fn other_provider_error_variants_still_read_naturally_through_to_string() {
    let err = ProviderError::RateLimited(None);
    assert_eq!(
        stream_error_message(Some(&err.to_string())),
        "provider error: provider rate limited"
    );
}
