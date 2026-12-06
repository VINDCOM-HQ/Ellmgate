use super::*;

async fn body_of(response: axum::response::Response) -> String {
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("the stream body reads");
    String::from_utf8(bytes.to_vec()).expect("the stream body is UTF-8")
}

fn frames(events: &[TurnEvent]) -> BoxStream<'static, std::result::Result<Event, Infallible>> {
    let built: Vec<std::result::Result<Event, Infallible>> =
        events.iter().filter_map(turn_sse).map(Ok).collect();
    futures::stream::iter(built).boxed()
}

fn turn() -> Vec<TurnEvent> {
    vec![
        TurnEvent::Delta(TextDelta {
            content: String::from("hi"),
        }),
        TurnEvent::Done(TurnFinished {
            finish_reason: TurnFinishReason::Stop,
        }),
    ]
}

#[tokio::test]
async fn a_native_turn_stream_opens_with_retry_and_numbers_every_frame() {
    let body = body_of(turn_sse_response(frames(&turn()), WireMode::Native)).await;
    let mut parser = ellmgate_sse::Parser::new(ellmgate_sse::Limits::default());
    let events = parser.push(body.as_bytes()).expect("the stream parses");
    assert_eq!(parser.retry_ms(), Some(ellmgate_sse::RETRY_MS));
    let seen: Vec<(&str, &str)> = events
        .iter()
        .map(|event| (event.id.as_str(), event.event.as_str()))
        .collect();
    assert_eq!(
        seen,
        vec![("1", "turn.text.appended"), ("2", "turn.finished")]
    );
    assert!(TurnEvent::is_terminal(&events[1].event));
}

#[tokio::test]
async fn an_openai_stream_carries_no_ids_and_no_retry() {
    let body = body_of(turn_sse_response(frames(&turn()), WireMode::OpenAi)).await;
    assert!(!body.contains("id:"), "{body}");
    assert!(!body.contains("retry:"), "{body}");
}
