use std::time::Duration;

const RELEASE_DEADLINE: Duration = Duration::from_secs(20);
const DEVELOPMENT_DEADLINE: Duration = Duration::from_secs(120);
const FIRST_PROGRESS: Duration = Duration::from_secs(5);
const PROGRESS_EVERY: Duration = Duration::from_secs(10);
const OUTPUT_LINES: usize = 12;

pub(crate) fn deadline(development: bool) -> Duration {
    if development {
        DEVELOPMENT_DEADLINE
    } else {
        RELEASE_DEADLINE
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Stage {
    Silent,
    Started,
    Listening,
}

pub(crate) fn stage(output: &str, listening: bool) -> Stage {
    if listening {
        Stage::Listening
    } else if output.trim().is_empty() {
        Stage::Silent
    } else {
        Stage::Started
    }
}

#[derive(Debug)]
pub(crate) struct Progress {
    next: Duration,
}

impl Default for Progress {
    fn default() -> Self {
        Self {
            next: FIRST_PROGRESS,
        }
    }
}

impl Progress {
    pub(crate) fn due(&mut self, elapsed: Duration, deadline: Duration) -> Option<String> {
        if elapsed < self.next {
            return None;
        }
        self.next = elapsed + PROGRESS_EVERY;
        Some(format!(
            "Still waiting for the Ellmgate engine to start ({} s of up to {} s)...",
            elapsed.as_secs(),
            deadline.as_secs()
        ))
    }
}

fn without_escapes(line: &str) -> String {
    let mut clean = String::with_capacity(line.len());
    let mut chars = line.chars();
    while let Some(character) = chars.next() {
        if character != '\u{1b}' {
            clean.push(character);
            continue;
        }
        if chars.next() == Some('[') {
            for code in chars.by_ref() {
                if code.is_ascii_alphabetic() {
                    break;
                }
            }
        }
    }
    clean
}

pub(crate) fn last_lines(output: &str) -> Vec<String> {
    let lines: Vec<String> = output
        .lines()
        .map(without_escapes)
        .filter(|line| !line.trim().is_empty())
        .collect();
    let start = lines.len().saturating_sub(OUTPUT_LINES);
    lines[start..].to_vec()
}

fn with_output(summary: String, output: &str) -> String {
    let lines = last_lines(output);
    if lines.is_empty() {
        return format!("{summary}\nThe engine printed nothing.");
    }
    let shown: Vec<String> = lines.iter().map(|line| format!("  {line}")).collect();
    format!("{summary}\nThe engine's last output:\n{}", shown.join("\n"))
}

pub(crate) fn exited(status: &str, output: &str) -> String {
    with_output(
        format!("The Ellmgate engine stopped while starting ({status})."),
        output,
    )
}

fn timeout_hint(stage: Stage, development: bool, program: &str) -> String {
    match (stage, development) {
        (Stage::Silent, true) => format!(
            "A freshly built debug engine can be slow to start the first time while antivirus software scans it; run it again. If it still prints nothing, check that `{program} --version` runs."
        ),
        (_, true) => String::from(
            "Check the engine output above. If the engine is still busy, run it again; if it hangs, start it on its own with `bun run serve:agent` to see what it is doing.",
        ),
        (_, false) => String::from("Restart Ellmgate. If this keeps happening, ask IT."),
    }
}

pub(crate) fn timed_out(
    stage: Stage,
    waited: Duration,
    output: &str,
    development: bool,
    program: &str,
) -> String {
    let seconds = waited.as_secs();
    let summary = match stage {
        Stage::Silent => format!("The Ellmgate engine did not start within {seconds} s."),
        Stage::Started => format!(
            "The Ellmgate engine started but did not open its local connection within {seconds} s."
        ),
        Stage::Listening => format!(
            "The Ellmgate engine opened its local connection but did not answer its health check within {seconds} s."
        ),
    };
    format!(
        "{}\n{}",
        with_output(summary, output),
        timeout_hint(stage, development, program)
    )
}

#[cfg(test)]
#[path = "sidecar_wait_tests.rs"]
mod tests;
