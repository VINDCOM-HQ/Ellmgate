use std::collections::{HashMap, HashSet};

use ellmgate_engine_api::improvement::{HarnessLesson, ImprovementProgressEvent};
use ellmgate_engine_api::sub_agent::SubAgentRun;

use super::*;

#[derive(Default)]
pub(crate) struct HarnessState {
    pub(crate) tree_root: Option<String>,
    pub(crate) tree: Vec<SubAgentRun>,
    pub(crate) tree_due: Option<u8>,
    pub(crate) trigger_history_due: Option<String>,
    pub(crate) improvements: HashMap<String, ImprovementProgressEvent>,
    pub(crate) settled_lessons: HashSet<String>,
    pub(crate) opened_request: Option<String>,
    pub(crate) terminal_focus: Option<bool>,
    pub(crate) rung: HashSet<String>,
    pub(crate) bell_due: bool,
}

pub enum WaitingCard<'a> {
    Approval(&'a ApprovalRequest),
    Question(&'a QuestionState),
    Lesson(&'a HarnessLesson),
}

impl WaitingCard<'_> {
    pub fn labels(&self) -> Vec<String> {
        match self {
            Self::Approval(request) => {
                crate::harness::labels::RequestOrigin::of_approval(request).labels()
            }
            Self::Question(question) => question.labels.clone(),
            Self::Lesson(lesson) => vec![format!(
                "Lesson from the improvement loop {}",
                crate::harness::improvement::lesson_origin(lesson)
            )],
        }
    }

    pub fn summary(&self) -> String {
        use crate::untrusted_text::plain_text;
        match self {
            Self::Approval(request) => {
                let permission =
                    plain_text(&request.permission, 40).unwrap_or_else(|| String::from("action"));
                let pattern = request
                    .patterns
                    .first()
                    .and_then(|pattern| plain_text(pattern, 200))
                    .map(|pattern| format!(" · {pattern}"))
                    .unwrap_or_default();
                format!("wants to run {permission}{pattern}")
            }
            Self::Question(question) => question
                .active()
                .and_then(|item| plain_text(&item.text, 300))
                .unwrap_or_else(|| String::from("has a question")),
            Self::Lesson(lesson) => crate::harness::improvement::lesson_note(lesson),
        }
    }

    pub fn action(&self) -> &'static str {
        match self {
            Self::Approval(_) => "Ctrl+L review",
            Self::Question(_) => "Ctrl+L answer",
            Self::Lesson(_) => "Ctrl+L keep or discard",
        }
    }
}
