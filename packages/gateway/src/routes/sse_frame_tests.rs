use super::*;

#[test]
fn a_house_frame_is_numbered_by_the_shared_emitter() {
    let ids = ellmgate_sse::EventIds::default();
    let event = Event::house("turn.finished", String::from("{}"));
    assert_eq!(
        event.encode(&ids).as_deref(),
        Some("id: 1\nevent: turn.finished\ndata: {}\n\n")
    );
    assert_eq!(
        event.encode(&ids).as_deref(),
        Some("id: 2\nevent: turn.finished\ndata: {}\n\n")
    );
}

#[test]
fn openai_and_responses_frames_carry_no_id() {
    let ids = ellmgate_sse::EventIds::default();
    assert_eq!(
        Event::data("[DONE]").encode(&ids).as_deref(),
        Some("data: [DONE]\n\n")
    );
    assert_eq!(
        Event::named_json("response.created", &serde_json::json!({"a": 1}))
            .encode(&ids)
            .as_deref(),
        Some("event: response.created\ndata: {\"a\":1}\n\n")
    );
    assert_eq!(ids.next(), 1);
}

#[test]
fn a_frame_name_that_breaks_framing_is_never_encoded() {
    let ids = ellmgate_sse::EventIds::default();
    assert_eq!(
        Event::house("bad\nname", String::from("{}")).encode(&ids),
        None
    );
    assert_eq!(
        Event::named("bad\nname", String::from("{}")).encode(&ids),
        None
    );
}

#[tokio::test]
async fn the_stream_response_is_an_uncached_event_stream() {
    let response = event_stream_response(futures::stream::iter([String::from("data: x\n\n")]));
    assert_eq!(
        response.headers().get(header::CONTENT_TYPE),
        Some(&HeaderValue::from_static("text/event-stream"))
    );
    assert_eq!(
        response.headers().get(header::CACHE_CONTROL),
        Some(&HeaderValue::from_static("no-store"))
    );
    let body = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    assert_eq!(&body[..], b"data: x\n\n");
}
