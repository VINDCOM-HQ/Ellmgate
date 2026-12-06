use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use axum::extract::ws::{CloseFrame, Message};
use bytes::Bytes;
use ellmgate_engine_api::terminal::{
    TERMINAL_CLOSE_NORMAL, TERMINAL_CLOSE_POLICY, TERMINAL_CLOSE_TRY_AGAIN_LATER,
    TERMINAL_CLOSE_UNSUPPORTED_DATA, TerminalServerMessage,
};
use futures_util::{StreamExt, stream};

use super::output::{Frame, Subscriber};
use super::stream::{FRAME_BYTES, Link, serve};

type Sent = Arc<Mutex<Vec<Message>>>;

fn recording_sink(sent: Sent) -> impl futures_util::Sink<Message, Error = axum::Error> + Unpin {
    Box::pin(futures_util::sink::unfold(
        sent,
        |sent, message: Message| async move {
            sent.lock().expect("sent").push(message);
            Ok::<_, axum::Error>(sent)
        },
    ))
}

fn client(
    messages: Vec<Message>,
) -> impl futures_util::Stream<Item = Result<Message, axum::Error>> + Unpin {
    stream::iter(messages.into_iter().map(Ok)).chain(stream::pending())
}

struct Run {
    sent: Vec<Message>,
    written: Vec<Vec<u8>>,
}

async fn run(
    scrollback: Vec<u8>,
    frames: Vec<Frame>,
    overflow: bool,
    input: Vec<Message>,
    admit: bool,
) -> Run {
    let (subscriber, output, overflowed) = Subscriber::channel(16);
    for frame in frames {
        assert!(subscriber.offer(frame));
    }
    if overflow {
        overflowed.store(true, Ordering::SeqCst);
    }
    drop(subscriber);
    run_link(scrollback, Link { output, overflowed }, input, admit).await
}

async fn run_link(scrollback: Vec<u8>, link: Link, input: Vec<Message>, admit: bool) -> Run {
    let sent: Sent = Arc::new(Mutex::new(Vec::new()));
    let written: Arc<Mutex<Vec<Vec<u8>>>> = Arc::new(Mutex::new(Vec::new()));
    let mut sink = recording_sink(Arc::clone(&sent));
    let mut incoming = client(input);
    let record = Arc::clone(&written);
    tokio::time::timeout(
        std::time::Duration::from_secs(10),
        serve(
            &mut sink,
            &mut incoming,
            scrollback,
            link,
            move || admit,
            move |bytes: Vec<u8>| {
                let record = Arc::clone(&record);
                async move {
                    record.lock().expect("written").push(bytes);
                }
            },
        ),
    )
    .await
    .expect("the socket finished in time");
    let sent = sent.lock().expect("sent").clone();
    let written = written.lock().expect("written").clone();
    Run { sent, written }
}

fn close_code(message: Option<&Message>) -> Option<u16> {
    match message {
        Some(Message::Close(Some(CloseFrame { code, .. }))) => Some(*code),
        _ => None,
    }
}

#[tokio::test]
async fn the_scrollback_copy_then_output_travel_as_binary_and_exit_closes_normally() {
    let run = run(
        b"earlier output".to_vec(),
        vec![Frame::Output(Bytes::from_static(b"live")), Frame::Exited(7)],
        false,
        Vec::new(),
        true,
    )
    .await;
    assert_eq!(run.sent.len(), 4, "{:?}", run.sent);
    assert_eq!(run.sent[0], Message::Binary(b"earlier output".to_vec()));
    assert_eq!(run.sent[1], Message::Binary(b"live".to_vec()));
    let Message::Text(text) = &run.sent[2] else {
        panic!("the exit message is not a text frame: {:?}", run.sent[2]);
    };
    let exited: TerminalServerMessage = serde_json::from_str(text).expect("exited message");
    assert_eq!(exited, TerminalServerMessage::Exited { exit_code: 7 });
    assert_eq!(close_code(run.sent.get(3)), Some(TERMINAL_CLOSE_NORMAL));
}

#[tokio::test]
async fn a_large_scrollback_is_split_into_bounded_binary_frames() {
    let scrollback = vec![b'x'; FRAME_BYTES * 2 + 5];
    let run = run(scrollback.clone(), Vec::new(), false, Vec::new(), true).await;
    let binary: Vec<usize> = run
        .sent
        .iter()
        .filter_map(|message| match message {
            Message::Binary(bytes) => Some(bytes.len()),
            _ => None,
        })
        .collect();
    assert_eq!(binary, vec![FRAME_BYTES, FRAME_BYTES, 5]);
    assert_eq!(close_code(run.sent.last()), Some(TERMINAL_CLOSE_NORMAL));
}

#[tokio::test]
async fn binary_input_reaches_the_terminal_unchanged() {
    let (subscriber, output, overflowed) = Subscriber::channel(4);
    let link = Link { output, overflowed };
    let keep_open = tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        assert!(subscriber.offer(Frame::Exited(0)));
    });
    let run = run_link(
        Vec::new(),
        link,
        vec![
            Message::Binary(b"ls\r".to_vec()),
            Message::Binary(vec![0x03]),
        ],
        true,
    )
    .await;
    keep_open.await.expect("join");
    assert_eq!(run.written, vec![b"ls\r".to_vec(), vec![0x03]]);
    assert_eq!(close_code(run.sent.last()), Some(TERMINAL_CLOSE_NORMAL));
}

#[tokio::test]
async fn a_text_frame_from_the_client_closes_with_unsupported_data() {
    let (subscriber, output, overflowed) = Subscriber::channel(4);
    let run = run_link(
        Vec::new(),
        Link { output, overflowed },
        vec![Message::Text(String::from("ls\n"))],
        true,
    )
    .await;
    drop(subscriber);
    assert!(run.written.is_empty());
    assert_eq!(
        close_code(run.sent.last()),
        Some(TERMINAL_CLOSE_UNSUPPORTED_DATA)
    );
}

#[tokio::test]
async fn input_after_the_session_expired_closes_with_policy_violation() {
    let (subscriber, output, overflowed) = Subscriber::channel(4);
    let run = run_link(
        Vec::new(),
        Link { output, overflowed },
        vec![Message::Binary(b"whoami\r".to_vec())],
        false,
    )
    .await;
    drop(subscriber);
    assert!(run.written.is_empty());
    assert_eq!(close_code(run.sent.last()), Some(TERMINAL_CLOSE_POLICY));
}

#[tokio::test]
async fn a_client_that_fell_behind_is_closed_with_try_again_later() {
    let run = run(
        Vec::new(),
        vec![Frame::Output(Bytes::from_static(b"queued"))],
        true,
        Vec::new(),
        true,
    )
    .await;
    assert_eq!(run.sent[0], Message::Binary(b"queued".to_vec()));
    assert_eq!(
        close_code(run.sent.last()),
        Some(TERMINAL_CLOSE_TRY_AGAIN_LATER)
    );
}

#[tokio::test]
async fn a_client_close_ends_the_socket_without_writing() {
    let (subscriber, output, overflowed) = Subscriber::channel(4);
    let run = run_link(
        Vec::new(),
        Link { output, overflowed },
        vec![Message::Close(None)],
        true,
    )
    .await;
    drop(subscriber);
    assert!(run.written.is_empty());
    assert!(run.sent.is_empty(), "{:?}", run.sent);
}
