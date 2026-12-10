use std::io::Write;
use std::sync::mpsc;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use tracing_subscriber::fmt::MakeWriter;

use super::{spawn, RecordSink, FLUSH_WAIT};

#[derive(Clone, Default)]
struct Collected(Arc<Mutex<Vec<String>>>);

impl Collected {
    fn lines(&self) -> Vec<String> {
        self.0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

struct SlowSink {
    collected: Collected,
    gate: mpsc::Receiver<()>,
}

impl RecordSink for SlowSink {
    fn write_record(&mut self, record: &[u8]) {
        let _ = self.gate.recv_timeout(Duration::from_secs(5));
        self.collected
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(String::from_utf8_lossy(record).into_owned());
    }
}

fn write_line(writer: &super::BackgroundWriter, line: &str) {
    let mut handle = writer.make_writer();
    let _ = handle.write_all(line.as_bytes());
}

#[test]
fn a_stalled_log_destination_never_blocks_the_code_that_logs() {
    let collected = Collected::default();
    let (open_gate, gate) = mpsc::channel();
    let sink = SlowSink {
        collected: collected.clone(),
        gate,
    };
    let Ok((writer, flush)) = spawn("log-test-stalled", sink, 4) else {
        panic!("the writer thread did not start");
    };
    let started = Instant::now();
    for index in 0..100 {
        write_line(&writer, &format!("line {index}\n"));
    }
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "logging blocked for {:?}",
        started.elapsed()
    );
    for _ in 0..200 {
        let _ = open_gate.send(());
    }
    assert!(flush.flush(FLUSH_WAIT));
    let lines = collected.lines();
    assert!(lines.iter().any(|line| line == "line 0\n"), "{lines:?}");
    assert!(
        lines
            .iter()
            .any(|line| line.contains("log lines were dropped")),
        "{lines:?}"
    );
}

#[test]
fn records_arrive_in_order_and_a_flush_waits_for_them() {
    let collected = Collected::default();
    let sink_lines = collected.clone();
    let sink = move |record: &[u8]| {
        sink_lines
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(String::from_utf8_lossy(record).into_owned());
    };
    let Ok((writer, flush)) = spawn("log-test-order", sink, 64) else {
        panic!("the writer thread did not start");
    };
    for index in 0..20 {
        write_line(&writer, &format!("record {index}\n"));
    }
    assert!(flush.flush(FLUSH_WAIT));
    let expected: Vec<String> = (0..20).map(|index| format!("record {index}\n")).collect();
    assert_eq!(collected.lines(), expected);
}

#[test]
fn an_empty_write_sends_nothing() {
    let collected = Collected::default();
    let sink_lines = collected.clone();
    let sink = move |record: &[u8]| {
        sink_lines
            .0
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(String::from_utf8_lossy(record).into_owned());
    };
    let Ok((writer, flush)) = spawn("log-test-empty", sink, 8) else {
        panic!("the writer thread did not start");
    };
    drop(writer.make_writer());
    assert!(flush.flush(FLUSH_WAIT));
    assert!(collected.lines().is_empty());
}
