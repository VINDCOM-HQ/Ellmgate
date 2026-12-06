use super::*;

#[test]
fn a_frame_decodes_into_its_typed_event() {
    let event = decode_frame(
        r#"{"event":"session.turn.finished","workspace":"/w","data":{"sessionId":"sn_1"}}"#,
    )
    .expect("frame")
    .expect("known");
    assert_eq!(event.name(), "session.turn.finished");
}

#[test]
fn an_unknown_event_name_is_skipped_not_fatal() {
    assert!(
        decode_frame(r#"{"event":"later.thing","workspace":null,"data":{}}"#)
            .expect("frame")
            .is_none()
    );
    assert!(decode_frame("not json").is_err());
}

fn chunks(parts: &[&'static str]) -> BoxStream<'static, std::io::Result<Bytes>> {
    let owned: Vec<std::io::Result<Bytes>> = parts
        .iter()
        .map(|part| Ok(Bytes::from_static(part.as_bytes())))
        .collect();
    futures_util::stream::iter(owned).boxed()
}

async fn names(parts: &[&'static str]) -> Vec<String> {
    engine_events(chunks(parts))
        .map(|event| event.expect("event").name().to_string())
        .collect()
        .await
}

const OPENED: &str =
    "{\"event\":\"stream.opened\",\"workspace\":null,\"data\":{\"apiRevision\":1}}";

#[tokio::test]
async fn crlf_frames_split_across_chunks_are_read_with_ids() {
    let frame =
        format!("retry: 5000\r\n\r\nid: 1\r\nevent: stream.opened\r\ndata: {OPENED}\r\n\r\n");
    let leaked: &'static str = Box::leak(frame.into_boxed_str());
    let (head, tail) = leaked.split_at(30);
    assert_eq!(names(&[head, tail]).await, vec!["stream.opened"]);
}

#[tokio::test]
async fn keepalives_and_unknown_events_are_skipped() {
    let frame = format!(
        ": keepalive\n\nid: 1\nevent: later.thing\ndata: {{\"event\":\"later.thing\",\"workspace\":null,\"data\":{{}}}}\n\nid: 2\nevent: stream.opened\ndata: {OPENED}\n\n"
    );
    let leaked: &'static str = Box::leak(frame.into_boxed_str());
    assert_eq!(names(&[leaked]).await, vec!["stream.opened"]);
}

#[tokio::test]
async fn an_unterminated_final_frame_is_discarded() {
    let frame = format!("id: 1\nevent: stream.opened\ndata: {OPENED}");
    let leaked: &'static str = Box::leak(frame.into_boxed_str());
    assert!(names(&[leaked]).await.is_empty());
}

#[tokio::test]
async fn the_resync_event_decodes() {
    let frame = "id: 3\nevent: stream.resync_required\ndata: {\"event\":\"stream.resync_required\",\"workspace\":null,\"data\":{}}\n\n";
    assert_eq!(names(&[frame]).await, vec!["stream.resync_required"]);
}
