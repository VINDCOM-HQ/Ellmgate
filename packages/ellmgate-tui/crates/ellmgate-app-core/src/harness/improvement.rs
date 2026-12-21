use ellmgate_engine_api::improvement::{
    HarnessLesson, ImprovementPhase, ImprovementProbeStatus, ImprovementProgressEvent,
    ProbeProgress,
};

use super::cost::usd;
use super::labels::{attempt_name, safe_name};
use crate::untrusted_text::plain_text;

const NOTE_LIMIT: usize = 400;

pub fn phase_text(phase: ImprovementPhase) -> &'static str {
    match phase {
        ImprovementPhase::Starting => "starting",
        ImprovementPhase::Base => "running the base attempt",
        ImprovementPhase::Proposing => "proposing changes",
        ImprovementPhase::Probing => "trying attempts",
        ImprovementPhase::Composing => "combining the best ideas",
        ImprovementPhase::Selecting => "choosing the best attempt",
        ImprovementPhase::Applying => "applying the chosen attempt",
        ImprovementPhase::Reflecting => "reflecting",
        ImprovementPhase::Finished => "finished",
    }
}

fn probe_status(status: ImprovementProbeStatus) -> (&'static str, &'static str) {
    match status {
        ImprovementProbeStatus::Waiting => ("◌", "waiting"),
        ImprovementProbeStatus::Running => ("▸", "running"),
        ImprovementProbeStatus::Finished => ("✔", "finished"),
        ImprovementProbeStatus::Failed => ("✖", "failed"),
        ImprovementProbeStatus::Stopped => ("■", "stopped"),
    }
}

pub fn probe_text(probe: &ProbeProgress) -> String {
    let (glyph, word) = probe_status(probe.status);
    format!(
        "{} {glyph} {word} {}",
        attempt_name(probe.index),
        usd(probe.cost_usd)
    )
}

pub fn heading(progress: &ImprovementProgressEvent) -> String {
    format!(
        "improving · {} · {} of {}",
        phase_text(progress.phase),
        usd(progress.cost_usd),
        usd(progress.ceiling_usd)
    )
}

pub fn probes_line(progress: &ImprovementProgressEvent) -> String {
    if progress.probes.is_empty() {
        return String::from("no attempts yet");
    }
    progress
        .probes
        .iter()
        .map(probe_text)
        .collect::<Vec<_>>()
        .join(" · ")
}

pub fn lesson_note(lesson: &HarnessLesson) -> String {
    plain_text(&lesson.note, NOTE_LIMIT).unwrap_or_else(|| String::from("A lesson was suggested."))
}

pub fn lesson_origin(lesson: &HarnessLesson) -> String {
    let persona = safe_name(&lesson.persona).unwrap_or_else(|| String::from("this agent"));
    let subject = lesson
        .subject
        .as_deref()
        .and_then(|subject| plain_text(subject, 80))
        .map(|subject| format!(" · {subject}"))
        .unwrap_or_default();
    format!("for {persona}{subject}")
}
