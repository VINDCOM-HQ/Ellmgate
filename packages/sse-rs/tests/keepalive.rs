#![cfg(feature = "stream")]

use std::time::Duration;

use ellmgate_sse::{KEEPALIVE_FRAME, with_keepalive};
use futures_util::StreamExt;

#[tokio::test(start_paused = true)]
async fn frames_pass_through_and_the_stream_ends_with_them() {
    let frames = futures_util::stream::iter([String::from("a"), String::from("b")]);
    let out: Vec<String> = with_keepalive(frames, Duration::from_secs(15))
        .collect()
        .await;
    assert_eq!(out, vec![String::from("a"), String::from("b")]);
}

#[tokio::test(start_paused = true)]
async fn an_idle_stream_sends_the_keepalive_comment() {
    let (tx, rx) = tokio::sync::mpsc::channel::<String>(1);
    let frames = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|frame| (frame, rx))
    });
    let mut out = Box::pin(with_keepalive(frames, Duration::from_secs(15)));
    assert_eq!(out.next().await.as_deref(), Some(KEEPALIVE_FRAME));
    tx.send(String::from("x")).await.unwrap();
    assert_eq!(out.next().await.as_deref(), Some("x"));
    drop(tx);
    assert_eq!(out.next().await, None);
}
