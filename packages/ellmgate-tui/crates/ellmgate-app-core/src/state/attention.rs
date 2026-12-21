use std::collections::HashSet;

use super::*;

impl AppState {
    pub(crate) fn note_terminal_focus(&mut self, focused: bool) {
        self.harness.terminal_focus = Some(focused);
    }

    pub fn terminal_focused(&self) -> Option<bool> {
        self.harness.terminal_focus
    }

    fn shown_question(&self, question: &QuestionState) -> bool {
        self.question_session().is_some_and(|open| {
            question.session_id == open || question.root_session_id.as_deref() == Some(open)
        })
    }

    fn held_key(&self) -> Option<String> {
        let open = self.transcript.as_ref()?.session_id.as_str();
        let hold = self
            .sessions
            .iter()
            .find(|session| session.id == open)?
            .policy_hold
            .as_ref()
            .filter(|hold| hold.acknowledgement_required)?;
        Some(format!("hold:{open}:{}", hold.held_at.as_millis()))
    }

    fn waiting_keys(&self) -> HashSet<String> {
        let approvals = self
            .permissions
            .iter()
            .map(|request| format!("approval:{}", request.id));
        let questions = self
            .questions
            .iter()
            .filter(|question| self.shown_question(question))
            .map(|question| format!("question:{}", question.id));
        let lesson = self
            .pending_lesson()
            .map(|lesson| format!("lesson:{}", lesson.id));
        approvals
            .chain(questions)
            .chain(lesson)
            .chain(self.held_key())
            .collect()
    }

    pub(crate) fn note_waiting_items(&mut self) {
        let current = self.waiting_keys();
        let arrived = current.iter().any(|key| !self.harness.rung.contains(key));
        if arrived && self.harness.terminal_focus != Some(true) {
            self.harness.bell_due = true;
        }
        self.harness.rung = current;
    }

    pub fn take_bell(&mut self) -> bool {
        std::mem::take(&mut self.harness.bell_due)
    }
}
