use futures::StreamExt;

use super::*;

fn response_with(content_type: Option<&str>, chunks: Vec<&'static [u8]>) -> reqwest::Response {
    let body = reqwest::Body::wrap_stream(futures::stream::iter(
        chunks
            .into_iter()
            .map(|chunk| Ok::<_, std::io::Error>(bytes::Bytes::from_static(chunk))),
    ));
    let builder = axum::http::Response::builder();
    let builder = match content_type {
        Some(value) => builder.header("content-type", value),
        None => builder,
    };
    reqwest::Response::from(builder.body(body).unwrap())
}

async fn collect(response: reqwest::Response) -> Vec<Result<Event, ProviderError>> {
    upstream_events(response).unwrap().collect().await
}

fn names_and_data(results: Vec<Result<Event, ProviderError>>) -> Vec<(String, String)> {
    results
        .into_iter()
        .map(|result| {
            let event = result.unwrap();
            (event.event, event.data)
        })
        .collect()
}

#[tokio::test]
async fn a_reply_that_is_not_an_event_stream_is_refused_before_reading() {
    for content_type in [Some("application/json"), Some("text/plain"), None] {
        let refused = upstream_events(response_with(content_type, vec![b"data: {}\n\n"]));
        assert!(
            matches!(refused, Err(ProviderError::Parse(_))),
            "{content_type:?} must be refused"
        );
    }
}

#[tokio::test]
async fn an_event_stream_with_parameters_is_accepted() {
    let results = collect(response_with(
        Some("Text/Event-Stream; charset=utf-8"),
        vec![b"data: {}\n\n"],
    ))
    .await;
    assert_eq!(
        names_and_data(results),
        vec![("message".to_string(), "{}".to_string())]
    );
}

#[tokio::test]
async fn named_events_crlf_comments_and_multi_line_data_follow_the_whatwg_rules() {
    let results = collect(response_with(
        Some("text/event-stream"),
        vec![b": ping\r\nevent: message_start\r\ndata: {\"a\":\r\ndata:  1}\r\n\r\ndata:x\r\r"],
    ))
    .await;
    assert_eq!(
        names_and_data(results),
        vec![
            ("message_start".to_string(), "{\"a\":\n 1}".to_string()),
            ("message".to_string(), "x".to_string()),
        ]
    );
}

#[tokio::test]
async fn a_frame_split_across_chunks_and_inside_a_crlf_is_reassembled() {
    let results = collect(response_with(
        Some("text/event-stream"),
        vec![
            b"event: content_block_delta\r",
            b"\ndata: {\"te",
            b"xt\":\"hi\"}\r",
            b"\n\r\n",
        ],
    ))
    .await;
    assert_eq!(
        names_and_data(results),
        vec![(
            "content_block_delta".to_string(),
            "{\"text\":\"hi\"}".to_string()
        )]
    );
}

#[tokio::test]
async fn an_unterminated_final_frame_is_discarded() {
    let results = collect(response_with(
        Some("text/event-stream"),
        vec![b"data: first\n\n", b"data: [DONE]"],
    ))
    .await;
    assert_eq!(
        names_and_data(results),
        vec![("message".to_string(), "first".to_string())]
    );
}

#[tokio::test]
async fn a_provider_event_larger_than_the_house_default_still_parses() {
    let payload: &'static [u8] = Box::leak(
        format!("data: {}\n\n", "x".repeat(2 * 1024 * 1024))
            .into_bytes()
            .into_boxed_slice(),
    );
    let results = collect(response_with(Some("text/event-stream"), vec![payload])).await;
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].as_ref().unwrap().data.len(), 2 * 1024 * 1024);
}

#[tokio::test]
async fn an_event_over_the_upstream_cap_fails_once_and_ends_the_stream() {
    let payload: &'static [u8] = Box::leak(
        format!(
            "data: {}\n\ndata: after\n\n",
            "x".repeat(UPSTREAM_EVENT_BYTES + 1)
        )
        .into_bytes()
        .into_boxed_slice(),
    );
    let results = collect(response_with(Some("text/event-stream"), vec![payload])).await;
    assert_eq!(results.len(), 1);
    assert!(matches!(results[0], Err(ProviderError::Parse(_))));
}
