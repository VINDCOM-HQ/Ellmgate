use ellmgate_engine_api::improvement::{HarnessLesson, ImprovementPhase, ImprovementProgressEvent};

use crate::dialog::LessonPrompt;

use super::*;

const PROGRESS_CAP: usize = 16;
const LESSON_ID_SEPARATOR: char = '\u{1f}';
pub const IMPROVE_USAGE: &str = "Type the task after /improve, for example /improve fix the parser";
pub const IMPROVEMENT_NOT_OFFERED_NOTICE: &str =
    "This agent does not offer the improvement loop. Your task is back in the message box.";
pub const IMPROVEMENT_SUB_AGENT_NOTICE: &str = "Improve runs only in a top-level chat, not in a sub-agent. Your task is back in the message box.";
pub const IMPROVEMENT_RUNNING_NOTICE: &str =
    "An improvement loop is already running in this chat. Your task is back in the message box.";
const IMPROVE_COMMAND: &str = "improve";
pub const LESSONS_TITLE: &str = "lessons · Enter keep or discard · Ctrl+D delete";
const PENDING: &str = "pending";

pub fn lesson_row_id(lesson: &HarnessLesson) -> String {
    let status = match lesson.status {
        ellmgate_engine_api::improvement::LessonStatus::Pending => PENDING,
        ellmgate_engine_api::improvement::LessonStatus::Kept => "kept",
    };
    format!("{status}{LESSON_ID_SEPARATOR}{}", lesson.id)
}

pub fn lesson_row(lesson: &HarnessLesson) -> (String, String, String) {
    let status = match lesson.status {
        ellmgate_engine_api::improvement::LessonStatus::Pending => "pending",
        ellmgate_engine_api::improvement::LessonStatus::Kept => "kept",
    };
    (
        lesson_row_id(lesson),
        crate::harness::improvement::lesson_note(lesson),
        format!(
            "{status} · {}",
            crate::harness::improvement::lesson_origin(lesson)
        ),
    )
}

fn split_row_id(id: &str) -> Option<(bool, &str)> {
    let (status, lesson_id) = id.split_once(LESSON_ID_SEPARATOR)?;
    Some((status == PENDING, lesson_id))
}

impl AppState {
    pub fn improvement_offered(&self) -> bool {
        self.transcript.is_some() && self.improve_refusal().is_none()
    }

    fn persona_offers_improvement(&self) -> bool {
        let Some(persona) = self.current_agent().or_else(|| self.default_agent()) else {
            return false;
        };
        self.agents
            .iter()
            .any(|agent| agent.name == persona && agent.improvement_offered == Some(true))
    }

    fn improvement_running(&self) -> bool {
        self.current_session_id()
            .and_then(|open| self.harness.improvements.get(&open))
            .is_some_and(|progress| progress.phase != ImprovementPhase::Finished)
    }

    fn improve_refusal(&self) -> Option<&'static str> {
        if !self.persona_offers_improvement() {
            Some(IMPROVEMENT_NOT_OFFERED_NOTICE)
        } else if self.current_parent_id().is_some() {
            Some(IMPROVEMENT_SUB_AGENT_NOTICE)
        } else if self.improvement_running() {
            Some(IMPROVEMENT_RUNNING_NOTICE)
        } else {
            None
        }
    }

    pub(crate) fn improve_command_visible(&self, id: &str) -> bool {
        id != IMPROVE_COMMAND || self.improvement_offered()
    }

    pub fn improvement_view(&self) -> Option<&ImprovementProgressEvent> {
        let open = self.transcript.as_ref()?.session_id.as_str();
        let progress = self.harness.improvements.get(open)?;
        let lesson_waits = progress
            .pending_lesson
            .as_ref()
            .is_some_and(|lesson| !self.harness.settled_lessons.contains(&lesson.id));
        (progress.phase != ImprovementPhase::Finished || lesson_waits).then_some(progress)
    }

    pub fn pending_lesson(&self) -> Option<&HarnessLesson> {
        self.improvement_view()?
            .pending_lesson
            .as_ref()
            .filter(|lesson| !self.harness.settled_lessons.contains(&lesson.id))
    }

    pub(crate) fn improvement_progress(&mut self, progress: &ImprovementProgressEvent) {
        let improvements = &mut self.harness.improvements;
        if !improvements.contains_key(&progress.session_id) && improvements.len() >= PROGRESS_CAP {
            improvements.clear();
        }
        improvements.insert(progress.session_id.clone(), progress.clone());
        let finished = progress.phase == ImprovementPhase::Finished;
        let open = self.current_session_id().as_deref() == Some(progress.session_id.as_str());
        if finished && open && progress.pending_lesson.is_none() {
            self.toast(format!(
                "Improvement finished · spent {} of {}",
                crate::harness::cost::usd(progress.cost_usd),
                crate::harness::cost::usd(progress.ceiling_usd)
            ));
        }
    }

    pub(crate) fn start_improvement(&mut self, task: &str) -> Option<Effect> {
        let text = task.trim().to_string();
        if text.is_empty() {
            self.toast(IMPROVE_USAGE);
            return None;
        }
        let Some(session_id) = self.transcript.as_ref().map(|t| t.session_id.clone()) else {
            self.toast("Open a session first, then use /improve.");
            return None;
        };
        if let Some(notice) = self.improve_refusal() {
            self.improvement_refused(&session_id, text, notice);
            return None;
        }
        if self.hold_blocks_send() {
            return None;
        }
        if self.busy.contains(&session_id) {
            self.toast("Wait for the current turn to finish, then use /improve.");
            return None;
        }
        self.busy.insert(session_id.clone());
        Some(Effect::Harness(HarnessEffect::StartImprovement {
            session_id,
            text,
            model: self.selected_model.clone(),
            agent: self.selected_agent.clone(),
            variant: self.send_variant(),
        }))
    }

    pub(crate) fn improvement_refused(&mut self, session_id: &str, task: String, notice: &str) {
        self.busy.remove(session_id);
        if self.current_session_id().as_deref() == Some(session_id) && !self.composer_has_text() {
            self.set_composer_text(&task);
        }
        self.toast(notice.to_string());
    }

    pub(crate) fn lesson_key(&mut self, code: KeyCode) -> Option<Effect> {
        let Some(Overlay::Lesson(prompt)) = self.overlay.as_ref() else {
            return None;
        };
        let lesson_id = prompt.lesson_id.clone();
        let effect = match code {
            KeyCode::Char('k') | KeyCode::Char('K') | KeyCode::Enter => {
                HarnessEffect::KeepLesson { lesson_id }
            }
            KeyCode::Char('d') | KeyCode::Char('D') => HarnessEffect::DiscardLesson { lesson_id },
            KeyCode::Esc => {
                self.overlay = None;
                return None;
            }
            _ => return None,
        };
        self.overlay = None;
        Some(Effect::Harness(effect))
    }

    pub(crate) fn lesson_settled(&mut self, lesson_id: String, kept: bool, ok: bool) {
        let notice = match (kept, ok) {
            (true, true) => "Lesson kept. It applies to later turns of this agent.",
            (false, true) => "Lesson discarded.",
            (_, false) => "That lesson is no longer waiting. It may have expired.",
        };
        self.harness.settled_lessons.insert(lesson_id);
        self.toast(notice);
    }

    pub(crate) fn lessons_list_key(&mut self, key: &ratatui::crossterm::event::KeyEvent) -> bool {
        let Some(Overlay::List {
            kind: ListKind::Lessons,
            picker,
        }) = self.overlay.as_ref()
        else {
            return false;
        };
        if key.code != KeyCode::Char('d') || !key.modifiers.contains(KeyModifiers::CONTROL) {
            return false;
        }
        let Some(lesson_id) = picker
            .selected_id()
            .as_deref()
            .and_then(split_row_id)
            .map(|(_, id)| id.to_string())
        else {
            return true;
        };
        self.overlay = Some(Overlay::Confirm(ConfirmState {
            title: String::from("delete lesson"),
            body: String::from(
                "Delete this lesson? The agent stops using it. This cannot be undone.",
            ),
            selected_yes: false,
            action: ConfirmAction::DeleteLesson { lesson_id },
        }));
        true
    }

    pub(crate) fn choose_lesson_row(&mut self, id: &str, note: String) -> Option<Effect> {
        let (pending, lesson_id) = split_row_id(id)?;
        if !pending {
            self.toast("This lesson is kept. Ctrl+D in /lessons deletes it.");
            return None;
        }
        self.overlay = Some(Overlay::Lesson(LessonPrompt {
            lesson_id: lesson_id.to_string(),
            note,
            origin: String::new(),
        }));
        None
    }

    pub(crate) fn confirm_clear_lessons(&mut self) {
        self.overlay = Some(Overlay::Confirm(ConfirmState {
            title: String::from("clear lessons"),
            body: String::from(
                "Remove every lesson in this workspace? Agents stop using them. This cannot be undone.",
            ),
            selected_yes: false,
            action: ConfirmAction::ClearLessons,
        }));
    }
}
