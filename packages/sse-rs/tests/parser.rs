use ellmgate_sse::{Event, Limits, ParseError, Parser};

fn parse_all(chunks: &[&[u8]]) -> Vec<Event> {
    let mut parser = Parser::new(Limits::default());
    let mut events = Vec::new();
    for chunk in chunks {
        match parser.push(chunk) {
            Ok(parsed) => events.extend(parsed),
            Err(error) => panic!("parse failed: {error}"),
        }
    }
    events.extend(parser.finish());
    events
}

fn event(name: &str, data: &str, id: &str) -> Event {
    Event {
        event: name.to_string(),
        data: data.to_string(),
        id: id.to_string(),
    }
}

#[test]
fn lf_crlf_and_cr_line_endings_all_end_lines() {
    let lf = parse_all(&[b"event: a\ndata: 1\n\n"]);
    let crlf = parse_all(&[b"event: a\r\ndata: 1\r\n\r\n"]);
    let cr = parse_all(&[b"event: a\rdata: 1\r\r"]);
    assert_eq!(lf, vec![event("a", "1", "")]);
    assert_eq!(crlf, lf);
    assert_eq!(cr, lf);
}

#[test]
fn a_crlf_split_across_chunks_is_one_line_ending() {
    let events = parse_all(&[b"data: 1\r", b"\n\r", b"\ndata: 2\n\n"]);
    assert_eq!(
        events,
        vec![event("message", "1", ""), event("message", "2", "")]
    );
}

#[test]
fn an_empty_or_missing_event_name_means_message() {
    let events = parse_all(&[b"event:\ndata: x\n\ndata: y\n\n"]);
    assert_eq!(
        events,
        vec![event("message", "x", ""), event("message", "y", "")]
    );
}

#[test]
fn only_frames_with_data_are_dispatched() {
    let events = parse_all(&[b"event: a\n\nid: 7\n\n: keepalive\n\nretry: 10\n\n"]);
    assert!(events.is_empty());
}

#[test]
fn data_lines_join_with_a_line_feed_and_one_leading_space_is_stripped() {
    let events = parse_all(&[b"data:one\ndata:  two\ndata\n\n"]);
    assert_eq!(events, vec![event("message", "one\n two\n", "")]);
}

#[test]
fn the_last_event_id_carries_across_frames_until_replaced() {
    let events = parse_all(&[b"id: 1\ndata: a\n\ndata: b\n\nid\ndata: c\n\n"]);
    assert_eq!(
        events,
        vec![
            event("message", "a", "1"),
            event("message", "b", "1"),
            event("message", "c", "")
        ]
    );
}

#[test]
fn an_id_with_a_null_is_ignored() {
    let events = parse_all(&[b"id: 1\n\nid: 2\0\ndata: a\n\n"]);
    assert_eq!(events, vec![event("message", "a", "1")]);
}

#[test]
fn retry_takes_only_ascii_digits() {
    let mut parser = Parser::new(Limits::default());
    parser.push(b"retry: 5000\n\nretry: 12a\n\n").unwrap();
    assert_eq!(parser.retry_ms(), Some(5000));
}

#[test]
fn a_leading_byte_order_mark_is_skipped_once() {
    let events = parse_all(&[b"\xEF\xBB", b"\xBFdata: a\n\n"]);
    assert_eq!(events, vec![event("message", "a", "")]);
}

#[test]
fn utf8_split_across_chunks_decodes_intact() {
    let text = "data: caf\u{e9} \u{1F600}\n\n".as_bytes();
    let (first, second) = text.split_at(10);
    let events = parse_all(&[first, second]);
    assert_eq!(events, vec![event("message", "caf\u{e9} \u{1F600}", "")]);
}

#[test]
fn an_unterminated_frame_at_end_of_stream_is_discarded() {
    let events = parse_all(&[b"data: a\n\ndata: partial\n"]);
    assert_eq!(events, vec![event("message", "a", "")]);
    let tail = parse_all(&[b"data: a\n\ndata: no line end"]);
    assert_eq!(tail, vec![event("message", "a", "")]);
}

#[test]
fn unknown_fields_and_comments_are_ignored() {
    let events = parse_all(&[b": hi\nfoo: bar\nevent: x\ndata: 1\n\n"]);
    assert_eq!(events, vec![event("x", "1", "")]);
}

#[test]
fn the_line_cap_applies_after_complete_lines_are_drained() {
    let limits = Limits {
        max_line_bytes: 16,
        max_event_bytes: 1024,
    };
    let mut parser = Parser::new(limits);
    let many_short_lines = b"data: 1\n\ndata: 2\n\ndata: 3\n\ndata: 4\n\n";
    assert_eq!(parser.push(many_short_lines).unwrap().len(), 4);
    let error = parser.push(b"data: 0123456789abcdef").unwrap_err();
    assert_eq!(error, ParseError::LineTooLong);
}

#[test]
fn an_event_over_the_data_cap_is_refused() {
    let limits = Limits {
        max_line_bytes: 64,
        max_event_bytes: 8,
    };
    let mut parser = Parser::new(limits);
    let error = parser.push(b"data: 12345\ndata: 67890\n\n").unwrap_err();
    assert_eq!(error, ParseError::EventTooLarge);
}

#[test]
fn a_parser_refuses_input_after_an_error() {
    let limits = Limits {
        max_line_bytes: 4,
        max_event_bytes: 8,
    };
    let mut parser = Parser::new(limits);
    assert!(parser.push(b"data: toolong").is_err());
    assert_eq!(parser.push(b"\n\n").unwrap_err(), ParseError::Failed);
}

#[test]
fn the_event_stream_content_type_is_recognised_by_its_essence() {
    assert!(ellmgate_sse::is_event_stream(Some("text/event-stream")));
    assert!(ellmgate_sse::is_event_stream(Some(
        "Text/Event-Stream; charset=utf-8"
    )));
    assert!(!ellmgate_sse::is_event_stream(Some("application/json")));
    assert!(!ellmgate_sse::is_event_stream(Some("text/event-streams")));
    assert!(!ellmgate_sse::is_event_stream(None));
}
