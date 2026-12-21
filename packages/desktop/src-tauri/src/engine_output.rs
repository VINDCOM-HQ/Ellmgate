use std::{
    collections::VecDeque,
    sync::{Arc, Mutex, PoisonError},
};

use tauri_plugin_shell::process::CommandEvent;
use tokio::sync::{mpsc, oneshot};

use crate::constants::MAX_LOG_ENTRIES;

#[derive(Clone, Copy)]
pub(crate) enum Stream {
    Out,
    Err,
}

impl Stream {
    fn tag(self) -> &'static str {
        match self {
            Self::Out => "[STDOUT]",
            Self::Err => "[STDERR]",
        }
    }
}

#[derive(Clone, Default)]
pub(crate) struct EngineOutput {
    recent: Arc<Mutex<VecDeque<String>>>,
    capacity: Option<usize>,
}

impl EngineOutput {
    pub(crate) fn record(&self, stream: Stream, line: &str) {
        let limit = self.capacity.unwrap_or(MAX_LOG_ENTRIES);
        let mut recent = self.recent.lock().unwrap_or_else(PoisonError::into_inner);
        recent.push_back(format!("{} {line}", stream.tag()));
        let excess = recent.len().saturating_sub(limit);
        recent.drain(..excess);
    }

    pub(crate) fn transcript(&self) -> String {
        self.recent
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .iter()
            .map(String::as_str)
            .collect()
    }
}

fn mirror_to_console(stream: Stream, line: &str) {
    match stream {
        Stream::Out => print!("{line}"),
        Stream::Err => eprint!("{line}"),
    }
}

pub(crate) fn follow_engine_output(
    mut events: mpsc::Receiver<CommandEvent>,
    output: EngineOutput,
    mut announcement: Option<oneshot::Sender<String>>,
) {
    let allow_http = ellmgate_engine_api::launch::allow_development_http_listener();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = events.recv().await {
            let (stream, bytes) = match event {
                CommandEvent::Stdout(bytes) => (Stream::Out, bytes),
                CommandEvent::Stderr(bytes) => (Stream::Err, bytes),
                _ => continue,
            };
            let line = String::from_utf8_lossy(&bytes);
            if matches!(stream, Stream::Out)
                && announcement.is_some()
                && let Some(url) = ellmgate_engine_api::launch::listening_url(&line, allow_http)
                && let Some(listener) = announcement.take()
            {
                let _ = listener.send(url);
            }
            mirror_to_console(stream, &line);
            output.record(stream, &line);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bounded(capacity: usize) -> EngineOutput {
        EngineOutput {
            capacity: Some(capacity),
            ..EngineOutput::default()
        }
    }

    #[test]
    fn the_transcript_tags_each_stream() {
        let output = bounded(10);
        output.record(Stream::Out, "listening\n");
        output.record(Stream::Err, "warning\n");
        assert_eq!(
            output.transcript(),
            "[STDOUT] listening\n[STDERR] warning\n"
        );
    }

    #[test]
    fn only_the_newest_lines_are_kept() {
        let output = bounded(2);
        for line in ["one\n", "two\n", "three\n"] {
            output.record(Stream::Out, line);
        }
        assert_eq!(output.transcript(), "[STDOUT] two\n[STDOUT] three\n");
    }

    #[test]
    fn the_default_capacity_is_the_shared_log_limit() {
        let output = EngineOutput::default();
        for index in 0..(MAX_LOG_ENTRIES + 5) {
            output.record(Stream::Out, &format!("{index}\n"));
        }
        assert_eq!(output.transcript().lines().count(), MAX_LOG_ENTRIES);
    }
}
