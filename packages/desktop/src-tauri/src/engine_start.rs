use std::time::Duration;

use crate::ipc_error::{IpcError, IpcErrorCode};

const RELEASE_DEADLINE: Duration = Duration::from_secs(30);
const DEVELOPMENT_DEADLINE: Duration = Duration::from_secs(120);
const READY_MARGIN: Duration = Duration::from_secs(15);
const OUTPUT_LINES: usize = 4;
const MESSAGE_CHARS: usize = 480;

pub(crate) fn spawn_deadline(development: bool) -> Duration {
    if development {
        DEVELOPMENT_DEADLINE
    } else {
        RELEASE_DEADLINE
    }
}

pub(crate) fn ready_timeout(development: bool) -> Duration {
    spawn_deadline(development) + READY_MARGIN
}

fn last_lines(transcript: &str) -> Vec<&str> {
    let lines: Vec<&str> = transcript
        .lines()
        .map(str::trim)
        .filter(|line| {
            !line
                .trim_start_matches("[STDOUT]")
                .trim_start_matches("[STDERR]")
                .trim()
                .is_empty()
        })
        .collect();
    let start = lines.len().saturating_sub(OUTPUT_LINES);
    lines[start..].to_vec()
}

fn capped(message: &str) -> String {
    match message.char_indices().nth(MESSAGE_CHARS) {
        Some((end, _)) => format!("{}...", &message[..end]),
        None => message.to_string(),
    }
}

pub(crate) fn timed_out(deadline: Duration, transcript: &str) -> String {
    let summary = format!(
        "The Ellmgate engine did not start within {} s.",
        deadline.as_secs()
    );
    let lines = last_lines(transcript);
    if lines.is_empty() {
        return format!("{summary} It printed nothing. Restart Ellmgate and try again.");
    }
    capped(&format!(
        "{summary} Its last output: {} Restart Ellmgate and try again.",
        lines.join(" | ")
    ))
}

pub(crate) fn unavailable(reason: &str) -> IpcError {
    let trimmed = reason.trim();
    if trimmed.is_empty() {
        return IpcError::new(IpcErrorCode::EngineUnavailable);
    }
    IpcError {
        code: IpcErrorCode::EngineUnavailable,
        message: capped(trimmed),
    }
}

#[cfg(test)]
#[path = "engine_start_tests.rs"]
mod tests;
