use super::*;

fn one(state: &mut OpenAiStreamState, data: &str) -> Vec<ChatEvent> {
    state
        .handle(data, "test")
        .into_iter()
        .map(|r| r.unwrap())
        .collect()
}

#[test]
fn content_delta_passes_through() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{"content":"Hello"},"finish_reason":null}]}"#,
    );
    assert_eq!(evts.len(), 1);
    match &evts[0] {
        ChatEvent::Delta(t) => assert_eq!(t, "Hello"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn empty_content_delta_emits_nothing() {
    let mut s = OpenAiStreamState::default();
    let evts = one(&mut s, r#"{"choices":[{"delta":{},"finish_reason":null}]}"#);
    assert!(evts.is_empty());
}

#[test]
fn complete_tool_names_include_every_provider_fragment() {
    let mut state = OpenAiStreamState::default();
    one(
        &mut state,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_example","function":{"name":"approved","arguments":"{}"}}]},"finish_reason":null}]}"#,
    );
    let output = one(
        &mut state,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"_other"}}]},"finish_reason":"tool_calls"}]}"#,
    );
    assert!(output.iter().any(|event| matches!(
        event,
        ChatEvent::ToolCall { name, .. } if name == "approved_other"
    )));
}

#[test]
fn explicit_null_tool_calls_on_text_delta_parses() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{"content":"hi","tool_calls":null},"finish_reason":null}]}"#,
    );
    assert_eq!(evts.len(), 1);
    match &evts[0] {
        ChatEvent::Delta(t) => assert_eq!(t, "hi"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn reasoning_delta_emits_reasoning() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{"reasoning":"thinking..."},"finish_reason":null}]}"#,
    );
    match &evts[0] {
        ChatEvent::Reasoning { thinking } => assert_eq!(thinking, "thinking..."),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn reasoning_content_field_also_emits_reasoning() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{"reasoning_content":"step 1"},"finish_reason":null}]}"#,
    );
    match &evts[0] {
        ChatEvent::Reasoning { thinking } => assert_eq!(thinking, "step 1"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn usage_chunk_emits_usage() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[],"usage":{"prompt_tokens":12,"completion_tokens":34}}"#,
    );
    match &evts[0] {
        ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        } => {
            assert_eq!(*prompt_tokens, 12);
            assert_eq!(*completion_tokens, 34);
            assert_eq!(*reasoning_tokens, None);
            assert_eq!(*cache_read_tokens, None);
            assert_eq!(*cache_write_tokens, None);
        }
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn usage_chunk_parses_cache_and_reasoning_details() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":40,"prompt_tokens_details":{"cached_tokens":900},"completion_tokens_details":{"reasoning_tokens":12}}}"#,
    );
    match &evts[0] {
        ChatEvent::Usage {
            prompt_tokens,
            completion_tokens,
            reasoning_tokens,
            cache_read_tokens,
            cache_write_tokens,
        } => {
            assert_eq!(*prompt_tokens, 1000);
            assert_eq!(*completion_tokens, 40);
            assert_eq!(*reasoning_tokens, Some(12));
            assert_eq!(*cache_read_tokens, Some(900));
            assert_eq!(*cache_write_tokens, None);
        }
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn finish_frame_then_finalize_emits_single_done() {
    let mut s = OpenAiStreamState::default();
    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{},"finish_reason":"stop"}]}"#,
    );
    assert!(evts.is_empty());
    let term: Vec<ChatEvent> = s.finalize().into_iter().map(|r| r.unwrap()).collect();
    assert_eq!(term.len(), 1);
    match &term[0] {
        ChatEvent::Done { finish_reason } => assert_eq!(finish_reason, "stop"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn finalize_without_finish_frame_defaults_to_stop() {
    let mut s = OpenAiStreamState::default();
    let term: Vec<ChatEvent> = s.finalize().into_iter().map(|r| r.unwrap()).collect();
    match &term[0] {
        ChatEvent::Done { finish_reason } => assert_eq!(finish_reason, "stop"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn streamed_tool_call_emits_single_tool_call_at_finish() {
    let mut s = OpenAiStreamState::default();

    let first = one(
        &mut s,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"get_weather","arguments":"{\"ci"}}]},"finish_reason":null}]}"#,
    );
    assert_eq!(first.len(), 3);
    assert!(matches!(first[0], ChatEvent::ToolCallDelta { .. }));

    let second = one(
        &mut s,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ty\":\"Perth\"}"}}]},"finish_reason":null}]}"#,
    );
    assert_eq!(second.len(), 1);
    assert!(matches!(second[0], ChatEvent::ToolCallDelta { .. }));

    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
    );
    assert_eq!(evts.len(), 1);
    match &evts[0] {
        ChatEvent::ToolCall {
            id,
            name,
            arguments,
        } => {
            assert_eq!(id, "call_1");
            assert_eq!(name, "get_weather");
            assert_eq!(arguments, r#"{"city":"Perth"}"#);
        }
        other => panic!("wrong variant: {other:?}"),
    }

    let term: Vec<ChatEvent> = s.finalize().into_iter().map(|r| r.unwrap()).collect();
    assert_eq!(term.len(), 1);
    match &term[0] {
        ChatEvent::Done { finish_reason } => assert_eq!(finish_reason, "tool_calls"),
        other => panic!("wrong variant: {other:?}"),
    }
}

#[test]
fn parallel_tool_calls_flush_in_index_order() {
    let mut s = OpenAiStreamState::default();
    one(
        &mut s,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","function":{"name":"f0","arguments":"{}"}}]},"finish_reason":null}]}"#,
    );
    one(
        &mut s,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","function":{"name":"f1","arguments":"{\"x\":1}"}}]},"finish_reason":null}]}"#,
    );
    let evts = one(
        &mut s,
        r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
    );
    assert_eq!(evts.len(), 2);
    match (&evts[0], &evts[1]) {
        (
            ChatEvent::ToolCall {
                id: id0,
                name: n0,
                arguments: a0,
            },
            ChatEvent::ToolCall {
                id: id1,
                name: n1,
                arguments: a1,
            },
        ) => {
            assert_eq!(id0, "call_a");
            assert_eq!(n0, "f0");
            assert_eq!(a0, "{}");
            assert_eq!(id1, "call_b");
            assert_eq!(n1, "f1");
            assert_eq!(a1, r#"{"x":1}"#);
        }
        other => panic!("wrong variants: {other:?}"),
    }
}

#[test]
fn absent_arguments_are_not_synthesized() {
    let mut s = OpenAiStreamState::default();
    one(
        &mut s,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_x","function":{"name":"ping"}}]},"finish_reason":null}]}"#,
    );
    let events = s.handle(
        r#"{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}"#,
        "fixture",
    );
    assert!(matches!(events.as_slice(), [Err(_)]));
}

#[test]
fn tool_call_without_finish_frame_is_rejected() {
    let mut s = OpenAiStreamState::default();
    one(
        &mut s,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_z","function":{"name":"f","arguments":"{}"}}]},"finish_reason":null}]}"#,
    );
    assert!(matches!(s.finalize().as_slice(), [Err(_)]));
}

#[test]
fn maps_finish_reasons() {
    assert_eq!(map_finish_reason("stop"), "stop");
    assert_eq!(map_finish_reason("tool_calls"), "tool_calls");
    assert_eq!(map_finish_reason("function_call"), "tool_calls");
    assert_eq!(map_finish_reason("length"), "length");
    assert_eq!(map_finish_reason("content_filter"), "content_filter");
    assert_eq!(map_finish_reason("something_new"), "stop");
}

fn header_map(pairs: &[(&str, &str)]) -> reqwest::header::HeaderMap {
    let mut headers = reqwest::header::HeaderMap::new();
    for (name, value) in pairs {
        headers.insert(
            reqwest::header::HeaderName::from_bytes(name.as_bytes()).unwrap(),
            reqwest::header::HeaderValue::from_str(value).unwrap(),
        );
    }
    headers
}

#[test]
fn parse_openai_rate_limit_snapshot_reads_real_incident_headers() {
    let snapshot = parse_openai_rate_limit_snapshot(&header_map(&[
        ("x-ratelimit-limit-tokens", "200000"),
        ("x-ratelimit-remaining-tokens", "2472"),
        ("x-ratelimit-reset-tokens", "59.258s"),
    ]));
    assert_eq!(snapshot.limit_tokens, Some(200_000));
    assert_eq!(snapshot.remaining_tokens, Some(2_472));
    assert_eq!(snapshot.reset_tokens_ms, Some(59_258));
}

#[test]
fn parse_openai_rate_limit_snapshot_reads_the_milliseconds_form() {
    let snapshot =
        parse_openai_rate_limit_snapshot(&header_map(&[("x-ratelimit-reset-tokens", "120ms")]));
    assert_eq!(snapshot.reset_tokens_ms, Some(120));
}

#[test]
fn parse_openai_rate_limit_snapshot_is_all_none_when_headers_are_absent() {
    let snapshot = parse_openai_rate_limit_snapshot(&reqwest::header::HeaderMap::new());
    assert_eq!(snapshot.remaining_tokens, None);
    assert_eq!(snapshot.limit_tokens, None);
    assert_eq!(snapshot.reset_tokens_ms, None);
}

#[test]
fn log_openai_rate_limit_headers_does_not_panic_when_present() {
    log_openai_rate_limit_headers(
        &header_map(&[
            ("x-ratelimit-limit-requests", "500"),
            ("x-ratelimit-remaining-requests", "499"),
            ("x-ratelimit-limit-tokens", "500000"),
            ("x-ratelimit-remaining-tokens", "412658"),
            ("x-ratelimit-reset-requests", "120ms"),
            ("x-ratelimit-reset-tokens", "8.64s"),
        ]),
        "openai",
    );
}

#[test]
fn log_openai_rate_limit_headers_does_not_panic_when_absent() {
    log_openai_rate_limit_headers(&reqwest::header::HeaderMap::new(), "openai");
}

#[test]
fn tool_batches_reject_conflicting_identity_truncation_and_oversized_fragments() {
    for bad in [
        serde_json::json!({"delta":{"tool_calls":[{"index":0,"id":"different"}]}}),
        serde_json::json!({"delta":{"tool_calls":[{"index":0,"function":{"arguments":"x".repeat(65537)}}]}}),
        serde_json::json!({"delta":{"tool_calls":[{"index":4294967296u64}]}}),
        serde_json::json!({"delta":{},"finish_reason":"length"}),
        serde_json::json!({"delta":{},"finish_reason":"stop"}),
    ] {
        let mut state = OpenAiStreamState::default();
        one(
            &mut state,
            r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"fixture","function":{"name":"read","arguments":"{}"}}]}}]}"#,
        );
        let events = state.handle(&serde_json::json!({"choices":[bad]}).to_string(), "fixture");
        assert!(matches!(events.as_slice(), [Err(_)]));
    }
}

#[test]
fn usage_and_tool_finish_in_one_frame_preserve_both() {
    let mut state = OpenAiStreamState::default();
    let events = one(
        &mut state,
        r#"{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"fixture","function":{"name":"read","arguments":"{}"}}]},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":2,"completion_tokens":3}}"#,
    );
    assert!(events.iter().any(|e| matches!(e, ChatEvent::Usage { .. })));
    assert!(
        events
            .iter()
            .any(|e| matches!(e, ChatEvent::ToolCall { .. }))
    );
}
