use std::io::{self, Write};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use tracing_subscriber::fmt::MakeWriter;

pub const QUEUED_RECORDS: usize = 8192;
pub const FLUSH_WAIT: Duration = Duration::from_secs(2);

enum Message {
    Record(Vec<u8>),
    Flush(mpsc::Sender<()>),
}

pub trait RecordSink: Send + 'static {
    fn write_record(&mut self, record: &[u8]);
    fn flush_records(&mut self) {}
}

impl<F> RecordSink for F
where
    F: FnMut(&[u8]) + Send + 'static,
{
    fn write_record(&mut self, record: &[u8]) {
        self(record);
    }
}

#[derive(Clone)]
pub struct BackgroundWriter {
    sender: SyncSender<Message>,
    dropped: Arc<AtomicU64>,
}

pub struct BackgroundFlush {
    sender: SyncSender<Message>,
}

fn dropped_notice(count: u64) -> String {
    format!("{count} log lines were dropped because the log destination was too slow\n")
}

fn drain(receiver: Receiver<Message>, mut sink: impl RecordSink, dropped: Arc<AtomicU64>) {
    for message in receiver {
        match message {
            Message::Record(record) => {
                let missed = dropped.swap(0, Ordering::Relaxed);
                if missed > 0 {
                    sink.write_record(dropped_notice(missed).as_bytes());
                }
                sink.write_record(&record);
            }
            Message::Flush(done) => {
                sink.flush_records();
                let _ = done.send(());
            }
        }
    }
}

pub fn spawn(
    name: &str,
    sink: impl RecordSink,
    capacity: usize,
) -> io::Result<(BackgroundWriter, BackgroundFlush)> {
    let (sender, receiver) = mpsc::sync_channel(capacity.max(1));
    let dropped = Arc::new(AtomicU64::new(0));
    let counter = Arc::clone(&dropped);
    thread::Builder::new()
        .name(name.to_string())
        .spawn(move || drain(receiver, sink, counter))?;
    Ok((
        BackgroundWriter {
            sender: sender.clone(),
            dropped,
        },
        BackgroundFlush { sender },
    ))
}

impl BackgroundWriter {
    fn enqueue(&self, record: Vec<u8>) {
        match self.sender.try_send(Message::Record(record)) {
            Ok(()) | Err(TrySendError::Disconnected(_)) => {}
            Err(TrySendError::Full(_)) => {
                self.dropped.fetch_add(1, Ordering::Relaxed);
            }
        }
    }
}

impl BackgroundFlush {
    pub fn flush(&self, wait: Duration) -> bool {
        let (done, finished) = mpsc::channel();
        let deadline = Instant::now() + wait;
        let mut request = Message::Flush(done);
        loop {
            match self.sender.try_send(request) {
                Ok(()) => break,
                Err(TrySendError::Disconnected(_)) => return false,
                Err(TrySendError::Full(returned)) => {
                    if Instant::now() >= deadline {
                        return false;
                    }
                    request = returned;
                    thread::sleep(Duration::from_millis(5));
                }
            }
        }
        let remaining = deadline.saturating_duration_since(Instant::now());
        finished.recv_timeout(remaining).is_ok()
    }
}

pub struct QueuedWriter<'a> {
    target: &'a BackgroundWriter,
    buffer: Vec<u8>,
}

impl Write for QueuedWriter<'_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buffer.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if !self.buffer.is_empty() {
            self.target.enqueue(std::mem::take(&mut self.buffer));
        }
        Ok(())
    }
}

impl Drop for QueuedWriter<'_> {
    fn drop(&mut self) {
        let _ = self.flush();
    }
}

impl<'a> MakeWriter<'a> for BackgroundWriter {
    type Writer = QueuedWriter<'a>;

    fn make_writer(&'a self) -> Self::Writer {
        QueuedWriter {
            target: self,
            buffer: Vec::new(),
        }
    }
}

#[cfg(test)]
#[path = "background_tests.rs"]
mod tests;
