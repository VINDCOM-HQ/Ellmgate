use super::*;

#[test]
fn the_scrollback_keeps_the_most_recent_bytes_within_its_limit() {
    let mut scrollback = Scrollback::new(8);
    scrollback.push(b"abcdef");
    scrollback.push(b"ghijkl");
    assert_eq!(scrollback.snapshot(), b"efghijkl".to_vec());
    scrollback.push(b"0123456789abc");
    assert_eq!(scrollback.snapshot(), b"56789abc".to_vec());
}

#[test]
fn a_snapshot_is_a_copy_that_leaves_the_scrollback_in_place() {
    let mut scrollback = Scrollback::new(64);
    scrollback.push(b"prompt$ ");
    let first = scrollback.snapshot();
    let second = scrollback.snapshot();
    assert_eq!(first, b"prompt$ ".to_vec());
    assert_eq!(second, first);
}

#[test]
fn trimming_never_starts_the_scrollback_inside_a_utf8_sequence() {
    let mut scrollback = Scrollback::new(4);
    scrollback.push("aé€".as_bytes());
    let kept = scrollback.snapshot();
    assert!(std::str::from_utf8(&kept).is_ok(), "{kept:?}");
    assert_eq!(kept, "€".as_bytes().to_vec());
}

#[test]
fn raw_bytes_are_kept_unchanged() {
    let mut scrollback = Scrollback::new(16);
    scrollback.push(&[b'a', 0xFF, b'b']);
    assert_eq!(scrollback.snapshot(), vec![b'a', 0xFF, b'b']);
}

#[test]
fn delivery_reaches_every_open_subscriber_in_order() {
    let (first, mut first_rx, _) = Subscriber::channel(4);
    let (second, mut second_rx, _) = Subscriber::channel(4);
    let mut subscribers = vec![first, second];
    deliver(&mut subscribers, &Frame::Output(Bytes::from_static(b"one")));
    deliver(&mut subscribers, &Frame::Output(Bytes::from_static(b"two")));
    for rx in [&mut first_rx, &mut second_rx] {
        assert_eq!(
            rx.try_recv().ok(),
            Some(Frame::Output(Bytes::from_static(b"one")))
        );
        assert_eq!(
            rx.try_recv().ok(),
            Some(Frame::Output(Bytes::from_static(b"two")))
        );
    }
    assert_eq!(subscribers.len(), 2);
}

#[test]
fn a_subscriber_that_falls_behind_is_dropped_and_marked() {
    let (slow, mut slow_rx, overflowed) = Subscriber::channel(1);
    let (fast, mut fast_rx, _) = Subscriber::channel(8);
    let mut subscribers = vec![slow, fast];
    deliver(&mut subscribers, &Frame::Output(Bytes::from_static(b"a")));
    deliver(&mut subscribers, &Frame::Output(Bytes::from_static(b"b")));
    assert_eq!(subscribers.len(), 1);
    assert!(overflowed.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(
        slow_rx.try_recv().ok(),
        Some(Frame::Output(Bytes::from_static(b"a")))
    );
    assert!(slow_rx.try_recv().is_err());
    assert!(slow_rx.is_closed());
    assert_eq!(
        fast_rx.try_recv().ok(),
        Some(Frame::Output(Bytes::from_static(b"a")))
    );
    assert_eq!(
        fast_rx.try_recv().ok(),
        Some(Frame::Output(Bytes::from_static(b"b")))
    );
}

#[test]
fn a_closed_subscriber_is_dropped_without_being_marked() {
    let (gone, gone_rx, overflowed) = Subscriber::channel(4);
    drop(gone_rx);
    let mut subscribers = vec![gone];
    deliver(&mut subscribers, &Frame::Exited(0));
    assert!(subscribers.is_empty());
    assert!(!overflowed.load(std::sync::atomic::Ordering::SeqCst));
}

#[test]
fn every_attach_receives_a_copy_of_the_scrollback() {
    let mut output = Output::new(64);
    output.publish(b"$ ls\r\n".to_vec());
    let mut first = output.attach(4);
    let mut second = output.attach(4);
    assert_eq!(first.scrollback, b"$ ls\r\n".to_vec());
    assert_eq!(second.scrollback, first.scrollback);
    output.publish(b"README.md\r\n".to_vec());
    for attached in [&mut first, &mut second] {
        assert_eq!(
            attached.output.try_recv().ok(),
            Some(Frame::Output(Bytes::from_static(b"README.md\r\n")))
        );
    }
    let third = output.attach(4);
    assert_eq!(third.scrollback, b"$ ls\r\nREADME.md\r\n".to_vec());
}

#[test]
fn output_is_kept_while_clients_are_attached() {
    let mut output = Output::new(64);
    let _attached = output.attach(4);
    output.publish(b"live".to_vec());
    assert_eq!(output.attach(4).scrollback, b"live".to_vec());
}

#[test]
fn exit_reaches_attached_clients_and_then_closes_them() {
    let mut output = Output::new(64);
    let mut attached = output.attach(4);
    output.exit(2);
    assert_eq!(attached.output.try_recv().ok(), Some(Frame::Exited(2)));
    assert!(attached.output.try_recv().is_err());
    assert!(attached.output.is_closed());
}

#[test]
fn pruning_forgets_clients_that_went_away() {
    let mut output = Output::new(64);
    let gone = output.attach(4);
    let _kept = output.attach(4);
    drop(gone);
    output.prune();
    assert_eq!(output.subscribers.len(), 1);
    output.close_all();
    assert!(output.subscribers.is_empty());
}
