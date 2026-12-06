use futures_util::StreamExt;
use serde_json::json;

use super::*;

fn notice(directory: &str, kind: EventKind) -> event_hub::Notice {
    let properties = json!({ "code": "session_expired", "reason": "idle" });
    event_hub::Notice {
        directory: directory.to_string(),
        kind: Some(kind),
        payload: json!({ "type": kind.name(), "properties": properties }),
        frame: crate::api_v1::events::frame(
            kind,
            event_hub::frame_workspace(directory),
            &properties,
        ),
    }
}

fn data(text: &str) -> Frame {
    Frame {
        name: String::from("session.status.changed"),
        data: String::from(text),
        terminal: false,
    }
}

fn expired() -> Frame {
    Frame::from_notice(&notice("global", EventKind::SignInExpired)).expect("expiry frames")
}

#[test]
fn account_wide_events_reach_every_workspace_stream() {
    assert!(is_broadcast(&notice(
        "global",
        EventKind::UsageStatusChanged
    )));
    assert!(is_broadcast(&notice(
        "global",
        EventKind::ProvisioningChanged
    )));
    assert!(!is_broadcast(&notice("global", EventKind::SettingsChanged)));
    assert!(!is_broadcast(&notice(
        "/other/project",
        EventKind::UsageStatusChanged
    )));
}

#[test]
fn sign_in_expiry_is_the_terminal_frame() {
    assert!(is_broadcast(&notice("global", EventKind::SignInExpired)));
    assert!(is_session_expiry(&notice(
        "global",
        EventKind::SignInExpired
    )));
    assert!(!is_session_expiry(&notice(
        "/project",
        EventKind::SignInExpired
    )));
    assert!(expired().terminal);
}

#[test]
fn engine_wide_frames_carry_a_null_workspace() {
    let built = notice("global", EventKind::SignInExpired)
        .frame
        .expect("frame");
    assert_eq!(built.event, "sign_in.expired");
    assert_eq!(built.workspace, None);
    let rendered = serde_json::to_value(&built).expect("json");
    assert_eq!(rendered["workspace"], serde_json::Value::Null);
    assert_eq!(rendered["data"]["code"], "session_expired");
}

#[test]
fn an_internal_notice_has_no_frame_to_send() {
    let internal = event_hub::Notice {
        directory: String::from("/work"),
        kind: Some(EventKind::AgentPermissionDenied),
        payload: json!({}),
        frame: None,
    };
    assert!(Frame::from_notice(&internal).is_none());
}

#[tokio::test]
async fn the_expiry_frame_is_delivered_after_the_credential_was_dropped() {
    let (tx, rx) = mpsc::channel::<Frame>(8);
    tx.send(expired()).await.expect("send");
    tx.send(data("after")).await.expect("send");
    drop(tx);
    assert_eq!(gated(rx, || false).collect::<Vec<_>>().await.len(), 1);

    let (tx, rx) = mpsc::channel::<Frame>(8);
    tx.send(data("queued-before-expiry")).await.expect("send");
    tx.send(expired()).await.expect("send");
    drop(tx);
    assert_eq!(gated(rx, || false).collect::<Vec<_>>().await.len(), 1);

    let (tx, rx) = mpsc::channel::<Frame>(8);
    tx.send(data("revoked")).await.expect("send");
    assert!(gated(rx, || false).collect::<Vec<_>>().await.is_empty());
    drop(tx);

    let (tx, rx) = mpsc::channel::<Frame>(8);
    tx.send(data("one")).await.expect("send");
    tx.send(data("two")).await.expect("send");
    drop(tx);
    assert_eq!(gated(rx, || true).collect::<Vec<_>>().await.len(), 2);
}

#[tokio::test]
async fn a_stream_opens_with_stream_opened() {
    let (tx, mut rx) = mpsc::channel::<Frame>(8);
    opening_frames(&tx);
    let first = rx.recv().await.expect("an opening frame");
    assert!(!first.terminal);
    let opened =
        crate::api_v1::events::frame(EventKind::StreamOpened, None, &json!({})).expect("frame");
    assert_eq!(opened.event, "stream.opened");
    assert_eq!(opened.data["apiRevision"], crate::api_v1::API_REVISION);
}

#[tokio::test]
async fn frames_open_with_one_retry_then_carry_monotonic_ids() {
    let frames = futures_util::stream::iter([data("a"), data("b")]);
    let rendered: Vec<String> = numbered(frames).collect().await;
    assert_eq!(
        rendered,
        vec![
            String::from("retry: 5000\n\n"),
            String::from("id: 1\nevent: session.status.changed\ndata: a\n\n"),
            String::from("id: 2\nevent: session.status.changed\ndata: b\n\n"),
        ]
    );
}

#[tokio::test]
async fn a_frame_with_a_line_break_in_its_name_is_dropped_not_sent() {
    let broken = Frame {
        name: String::from("bad\nname"),
        data: String::from("{}"),
        terminal: false,
    };
    let rendered: Vec<String> = numbered(futures_util::stream::iter([broken, data("ok")]))
        .collect()
        .await;
    assert_eq!(rendered.len(), 2);
    assert!(rendered[1].starts_with("id: 2\nevent: session.status.changed\n"));
}

#[tokio::test]
async fn the_event_stream_answers_text_event_stream_and_is_never_stored() {
    let response = event_stream_response(futures_util::stream::iter([String::from("x")]));
    assert_eq!(
        response.headers().get(header::CONTENT_TYPE),
        Some(&HeaderValue::from_static("text/event-stream"))
    );
    assert_eq!(
        response.headers().get(header::CACHE_CONTROL),
        Some(&HeaderValue::from_static("no-store"))
    );
}

#[test]
fn dropped_frames_are_announced_as_a_resync() {
    let frame = resync_frame().expect("resync frame");
    assert!(!frame.terminal);
    let built = crate::api_v1::events::frame(EventKind::StreamResyncRequired, None, &json!({}))
        .expect("frame");
    assert_eq!(built.event, "stream.resync_required");
    assert_eq!(built.workspace, None);
}

#[test]
fn the_stream_has_no_heartbeat_event() {
    assert!(EventKind::from_name("stream.heartbeat").is_none());
}
