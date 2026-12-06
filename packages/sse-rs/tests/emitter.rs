use ellmgate_sse::{
    EncodeError, EventIds, KEEPALIVE_FRAME, KEEPALIVE_INTERVAL, Limits, Parser, RETRY_MS,
    encode_event, encode_retry,
};

#[test]
fn an_encoded_event_round_trips_through_the_parser() {
    let frame = encode_event("config.changed", "42", "{\"a\":1}").unwrap();
    assert_eq!(frame, "id: 42\nevent: config.changed\ndata: {\"a\":1}\n\n");
    let mut parser = Parser::new(Limits::default());
    let events = parser.push(frame.as_bytes()).unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].event, "config.changed");
    assert_eq!(events[0].id, "42");
    assert_eq!(events[0].data, "{\"a\":1}");
}

#[test]
fn multi_line_data_is_split_into_data_lines() {
    let frame = encode_event("x", "1", "a\nb\r\nc\rd").unwrap();
    assert_eq!(
        frame,
        "id: 1\nevent: x\ndata: a\ndata: b\ndata: c\ndata: d\n\n"
    );
}

#[test]
fn a_line_break_in_the_event_name_or_id_is_refused() {
    assert_eq!(
        encode_event("a\nb", "1", "{}").unwrap_err(),
        EncodeError::InvalidField
    );
    assert_eq!(
        encode_event("a", "1\r", "{}").unwrap_err(),
        EncodeError::InvalidField
    );
    assert_eq!(
        encode_event("", "1", "{}").unwrap_err(),
        EncodeError::InvalidField
    );
}

#[test]
fn the_house_keepalive_and_retry_frames() {
    assert_eq!(KEEPALIVE_FRAME, ": keepalive\n\n");
    assert_eq!(KEEPALIVE_INTERVAL.as_secs(), 15);
    assert_eq!(RETRY_MS, 5_000);
    assert_eq!(encode_retry(RETRY_MS), "retry: 5000\n\n");
}

#[test]
fn event_ids_are_monotonic_and_start_after_the_seed() {
    let ids = EventIds::starting_after(41);
    assert_eq!(ids.next(), 42);
    assert_eq!(ids.next(), 43);
    assert_eq!(EventIds::default().next(), 1);
}

#[test]
fn a_data_only_frame_has_no_id_or_event_line() {
    assert_eq!(ellmgate_sse::encode_data("[DONE]"), "data: [DONE]\n\n");
    assert_eq!(ellmgate_sse::encode_data("a\nb"), "data: a\ndata: b\n\n");
    let mut parser = Parser::new(Limits::default());
    let events = parser
        .push(ellmgate_sse::encode_data("{}").as_bytes())
        .unwrap();
    assert_eq!(events[0].event, "message");
    assert_eq!(events[0].data, "{}");
}

#[test]
fn a_named_frame_has_an_event_line_and_no_id() {
    assert_eq!(
        ellmgate_sse::encode_named("response.created", "{}").unwrap(),
        "event: response.created\ndata: {}\n\n"
    );
    assert_eq!(
        ellmgate_sse::encode_named("a\nb", "{}").unwrap_err(),
        EncodeError::InvalidField
    );
}
