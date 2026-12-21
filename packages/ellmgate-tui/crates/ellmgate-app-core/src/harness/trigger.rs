use ellmgate_engine_api::harness::{
    HarnessTriggerAction, HarnessTriggerOutcome, HarnessTriggerRanEvent,
};
use ratatui::style::Style;
use ratatui::text::{Line, Span};

use super::labels::{event_phrase, safe_name};
use crate::theme::Theme;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    Passed,
    Failed,
    Neutral,
    Warning,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TriggerNote {
    pub text: String,
    pub tone: Tone,
}

fn subject(event: &HarnessTriggerRanEvent) -> String {
    let name = safe_name(&event.name).unwrap_or_else(|| String::from("unnamed"));
    match event.action {
        HarnessTriggerAction::RunScript => format!("Check `{name}`"),
        HarnessTriggerAction::DelegateCheck => format!("Reviewer `{name}`"),
        HarnessTriggerAction::Remind => String::from("Reminder"),
    }
}

fn outcome_text(outcome: HarnessTriggerOutcome, exit_code: Option<i32>) -> String {
    let text = match outcome {
        HarnessTriggerOutcome::Passed => "passed",
        HarnessTriggerOutcome::Failed => {
            return match exit_code {
                Some(code) => format!("failed (exit {code})"),
                None => String::from("failed"),
            };
        }
        HarnessTriggerOutcome::Delegated => "started a reviewer sub-agent",
        HarnessTriggerOutcome::Reminded => "reminded the agent",
        HarnessTriggerOutcome::Rejected => "was rejected",
        HarnessTriggerOutcome::Denied => "was denied by policy",
        HarnessTriggerOutcome::Stopped => "was stopped",
        HarnessTriggerOutcome::NotRun => "did not run",
        HarnessTriggerOutcome::Limit => "skipped: the check limit was reached",
        HarnessTriggerOutcome::UnknownScript => "skipped: the script is not configured",
        HarnessTriggerOutcome::DigestMismatch => {
            "refused: the script does not match its approved version"
        }
        HarnessTriggerOutcome::StageFailed => "could not be prepared",
        HarnessTriggerOutcome::UnsupportedShell => "skipped: the shell is not supported here",
        HarnessTriggerOutcome::DelegationRefused => "could not start the reviewer",
    };
    text.to_string()
}

fn tone(outcome: HarnessTriggerOutcome) -> Tone {
    match outcome {
        HarnessTriggerOutcome::Passed => Tone::Passed,
        HarnessTriggerOutcome::Failed => Tone::Failed,
        HarnessTriggerOutcome::Delegated | HarnessTriggerOutcome::Reminded => Tone::Neutral,
        _ => Tone::Warning,
    }
}

fn glyph(tone: Tone) -> &'static str {
    match tone {
        Tone::Passed => "✔",
        Tone::Failed => "✖",
        Tone::Neutral => "→",
        Tone::Warning => "!",
    }
}

impl TriggerNote {
    pub fn from_event(event: &HarnessTriggerRanEvent, in_sub_agent: bool) -> Self {
        let tone = tone(event.outcome);
        let place = if in_sub_agent {
            " · in a sub-agent"
        } else {
            ""
        };
        Self {
            text: format!(
                "{} {} {} · {}{place}",
                glyph(tone),
                subject(event),
                outcome_text(event.outcome, event.exit_code),
                event_phrase(event.event)
            ),
            tone,
        }
    }

    fn style(&self, theme: &Theme) -> Style {
        match self.tone {
            Tone::Passed => theme.tool_ok,
            Tone::Failed => theme.tool_err,
            Tone::Neutral => theme.dim,
            Tone::Warning => theme.conn_warn,
        }
    }

    pub fn line(&self, theme: &Theme) -> Line<'static> {
        Line::from(vec![
            Span::styled("  ⚑ ", theme.dim),
            Span::styled(self.text.clone(), self.style(theme)),
        ])
    }
}
