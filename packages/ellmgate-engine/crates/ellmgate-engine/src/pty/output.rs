use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use bytes::Bytes;
use tokio::sync::mpsc;
use tokio::sync::mpsc::error::TrySendError;

pub(super) const SCROLLBACK_BYTES: usize = 2 * 1024 * 1024;
pub(super) const OUTPUT_QUEUE_FRAMES: usize = 128;
const MAX_UTF8_CONTINUATION: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum Frame {
    Output(Bytes),
    Exited(i64),
}

pub(super) struct Scrollback {
    bytes: VecDeque<u8>,
    limit: usize,
}

fn is_continuation(byte: u8) -> bool {
    byte & 0b1100_0000 == 0b1000_0000
}

impl Scrollback {
    pub(super) fn new(limit: usize) -> Self {
        Self {
            bytes: VecDeque::new(),
            limit,
        }
    }

    pub(super) fn push(&mut self, chunk: &[u8]) {
        let kept = &chunk[chunk.len().saturating_sub(self.limit)..];
        self.bytes.extend(kept.iter().copied());
        let excess = self.bytes.len().saturating_sub(self.limit);
        if excess == 0 && kept.len() == chunk.len() {
            return;
        }
        self.bytes.drain(..excess);
        let partial = self
            .bytes
            .iter()
            .take(MAX_UTF8_CONTINUATION)
            .take_while(|byte| is_continuation(**byte))
            .count();
        self.bytes.drain(..partial);
    }

    pub(super) fn snapshot(&self) -> Vec<u8> {
        self.bytes.iter().copied().collect()
    }
}

pub(super) struct Subscriber {
    sender: mpsc::Sender<Frame>,
    overflowed: Arc<AtomicBool>,
}

impl Subscriber {
    pub(super) fn channel(capacity: usize) -> (Self, mpsc::Receiver<Frame>, Arc<AtomicBool>) {
        let (sender, receiver) = mpsc::channel(capacity.max(1));
        let overflowed = Arc::new(AtomicBool::new(false));
        let subscriber = Self {
            sender,
            overflowed: Arc::clone(&overflowed),
        };
        (subscriber, receiver, overflowed)
    }

    pub(super) fn offer(&self, frame: Frame) -> bool {
        match self.sender.try_send(frame) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) => {
                self.overflowed.store(true, Ordering::SeqCst);
                false
            }
            Err(TrySendError::Closed(_)) => false,
        }
    }

    pub(super) fn is_closed(&self) -> bool {
        self.sender.is_closed()
    }
}

fn deliver(subscribers: &mut Vec<Subscriber>, frame: &Frame) {
    subscribers.retain(|subscriber| subscriber.offer(frame.clone()));
}

pub(super) struct Attached {
    pub(super) scrollback: Vec<u8>,
    pub(super) output: mpsc::Receiver<Frame>,
    pub(super) overflowed: Arc<AtomicBool>,
}

pub(super) struct Output {
    scrollback: Scrollback,
    subscribers: Vec<Subscriber>,
}

impl Output {
    pub(super) fn new(scrollback_limit: usize) -> Self {
        Self {
            scrollback: Scrollback::new(scrollback_limit),
            subscribers: Vec::new(),
        }
    }

    pub(super) fn publish(&mut self, bytes: Vec<u8>) {
        self.scrollback.push(&bytes);
        deliver(&mut self.subscribers, &Frame::Output(Bytes::from(bytes)));
    }

    pub(super) fn attach(&mut self, capacity: usize) -> Attached {
        let (subscriber, output, overflowed) = Subscriber::channel(capacity);
        self.subscribers.push(subscriber);
        Attached {
            scrollback: self.scrollback.snapshot(),
            output,
            overflowed,
        }
    }

    pub(super) fn exit(&mut self, exit_code: i64) {
        deliver(&mut self.subscribers, &Frame::Exited(exit_code));
        self.subscribers.clear();
    }

    pub(super) fn close_all(&mut self) {
        self.subscribers.clear();
    }

    pub(super) fn prune(&mut self) {
        self.subscribers
            .retain(|subscriber| !subscriber.is_closed());
    }
}

#[cfg(test)]
#[path = "output_tests.rs"]
mod tests;
