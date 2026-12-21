use serde_json::{Map, Value, json};

use crate::event_kind::EventKind;

const MAX_SUBJECT_CHARS: usize = 128;
const MAX_OUTCOME_CHARS: usize = 64;
const OTHER_OUTCOME: &str = "other";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HarnessAction {
    TriggerFired,
    TriggerRefused,
    LoopStarted,
    LoopCandidate,
    LoopSelected,
    LoopFinished,
    LessonStored,
    LessonRefused,
    LessonRetired,
}

pub(crate) const ACTIONS: [HarnessAction; 9] = [
    HarnessAction::TriggerFired,
    HarnessAction::TriggerRefused,
    HarnessAction::LoopStarted,
    HarnessAction::LoopCandidate,
    HarnessAction::LoopSelected,
    HarnessAction::LoopFinished,
    HarnessAction::LessonStored,
    HarnessAction::LessonRefused,
    HarnessAction::LessonRetired,
];

impl HarnessAction {
    pub(crate) const fn name(self) -> &'static str {
        match self {
            Self::TriggerFired => "trigger_fired",
            Self::TriggerRefused => "trigger_refused",
            Self::LoopStarted => "loop_started",
            Self::LoopCandidate => "loop_candidate",
            Self::LoopSelected => "loop_selected",
            Self::LoopFinished => "loop_finished",
            Self::LessonStored => "lesson_stored",
            Self::LessonRefused => "lesson_refused",
            Self::LessonRetired => "lesson_retired",
        }
    }

    pub(crate) const fn event_id(self) -> u64 {
        match self {
            Self::TriggerFired => 2008,
            Self::TriggerRefused => 2009,
            Self::LoopStarted => 2010,
            Self::LoopCandidate => 2011,
            Self::LoopSelected => 2012,
            Self::LoopFinished => 2013,
            Self::LessonStored => 2014,
            Self::LessonRefused => 2015,
            Self::LessonRetired => 2016,
        }
    }

    pub(crate) const fn needs_full_detail(self) -> bool {
        matches!(
            self,
            Self::TriggerFired | Self::LoopCandidate | Self::LessonStored | Self::LessonRetired
        )
    }

    pub(crate) fn from_name(name: &str) -> Option<Self> {
        ACTIONS.into_iter().find(|action| action.name() == name)
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct CandidateUsage {
    pub(crate) cost_usd: f64,
    pub(crate) tokens: u64,
}

fn bounded_subject(subject: &str) -> String {
    subject
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_SUBJECT_CHARS)
        .collect()
}

fn outcome_code(outcome: &str) -> &str {
    let mut characters = outcome.chars();
    let starts_with_letter = characters
        .next()
        .is_some_and(|first| first.is_ascii_lowercase());
    let well_formed = starts_with_letter
        && outcome.len() <= MAX_OUTCOME_CHARS
        && characters.all(|rest| rest.is_ascii_lowercase() || rest.is_ascii_digit() || rest == '_');
    if well_formed { outcome } else { OTHER_OUTCOME }
}

pub(crate) fn payload(
    session_id: &str,
    action: HarnessAction,
    subject: &str,
    outcome: &str,
    index: Option<u32>,
    usage: Option<CandidateUsage>,
) -> Value {
    let mut properties = Map::new();
    properties.insert(String::from("sessionId"), json!(session_id));
    properties.insert(String::from("action"), json!(action.name()));
    properties.insert(String::from("subject"), json!(bounded_subject(subject)));
    properties.insert(String::from("outcome"), json!(outcome_code(outcome)));
    if let Some(index) = index {
        properties.insert(String::from("index"), json!(index));
    }
    if let Some(usage) = usage {
        properties.insert(String::from("costUsd"), json!(usage.cost_usd));
        properties.insert(String::from("tokens"), json!(usage.tokens));
    }
    Value::Object(properties)
}

pub(crate) fn publish(
    directory: &str,
    session_id: &str,
    action: HarnessAction,
    subject: &str,
    outcome: &str,
    index: Option<u32>,
) {
    publish_with_usage(
        directory,
        session_id,
        action,
        (subject, outcome),
        index,
        None,
    );
}

pub(crate) fn publish_with_usage(
    directory: &str,
    session_id: &str,
    action: HarnessAction,
    decision: (&str, &str),
    index: Option<u32>,
    usage: Option<CandidateUsage>,
) {
    let (subject, outcome) = decision;
    crate::event_hub::publish(
        directory,
        EventKind::HarnessAudit,
        payload(session_id, action, subject, outcome, index, usage),
    );
}

#[cfg(test)]
#[path = "harness_audit_tests.rs"]
mod tests;
