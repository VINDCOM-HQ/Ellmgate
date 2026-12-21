use crate::question::QuestionDelivery;

use super::*;

fn submit_answer(state: &mut QuestionState) -> Option<Effect> {
    if !state.commit() {
        return None;
    }
    state.delivery = QuestionDelivery::Sending;
    Some(Effect::AnswerQuestion {
        request_id: state.id.clone(),
        answers: state.answers.clone(),
    })
}

fn dismiss_question(state: &mut QuestionState) -> Option<Effect> {
    state.delivery = QuestionDelivery::Sending;
    Some(Effect::RejectQuestion {
        request_id: state.id.clone(),
    })
}

fn asked_within(question: &QuestionState, session: &str) -> bool {
    question.root_session_id.as_deref() == Some(session)
}

impl AppState {
    pub(super) fn question_session(&self) -> Option<&str> {
        self.loading.as_deref().or_else(|| {
            self.transcript
                .as_ref()
                .map(|transcript| transcript.session_id.as_str())
        })
    }

    fn active_question_index(&self) -> Option<usize> {
        let session = self.question_session()?;
        self.questions
            .iter()
            .position(|question| question.session_id == session)
            .or_else(|| {
                let opened = self.harness.opened_request.as_deref()?;
                self.questions
                    .iter()
                    .position(|question| question.id == opened && asked_within(question, session))
            })
    }

    pub fn active_question(&self) -> Option<&QuestionState> {
        self.questions.get(self.active_question_index()?)
    }

    pub fn question_revision(&self) -> u64 {
        self.question_revision
    }

    pub(super) fn question_requested(&mut self, question: QuestionPrompt) {
        self.question_revision = self.question_revision.wrapping_add(1);
        if !question.items.is_empty() && !self.questions.iter().any(|q| q.id == question.id) {
            self.questions.push_back(QuestionState::new(question));
        }
    }

    pub(super) fn question_resolved(&mut self, request_id: &str) {
        self.question_revision = self.question_revision.wrapping_add(1);
        self.questions.retain(|question| question.id != request_id);
    }

    pub(super) fn question_delivered(
        &mut self,
        request_id: &str,
        accepted: bool,
    ) -> Option<Effect> {
        if accepted {
            self.question_resolved(request_id);
            return None;
        }
        let open = self.question_session().map(str::to_string);
        let question = self.questions.iter_mut().find(|q| q.id == request_id)?;
        question.delivery = QuestionDelivery::Failed;
        Some(Effect::LoadQuestions(
            open.unwrap_or_else(|| question.session_id.clone()),
        ))
    }

    pub(super) fn questions_loaded(
        &mut self,
        session_id: String,
        revision: u64,
        prompts: Vec<QuestionPrompt>,
    ) -> Option<Effect> {
        if self.question_session() != Some(session_id.as_str()) {
            return None;
        }
        if self.question_revision != revision {
            return Some(Effect::LoadQuestions(session_id));
        }
        let pending: Vec<_> = prompts
            .into_iter()
            .filter(|question| {
                (question.session_id == session_id
                    || question.root_session_id.as_deref() == Some(session_id.as_str()))
                    && !question.items.is_empty()
            })
            .collect();
        self.questions.retain(|question| {
            !(question.session_id == session_id || asked_within(question, &session_id))
                || pending.iter().any(|entry| entry.id == question.id)
        });
        for question in pending {
            if !self.questions.iter().any(|entry| entry.id == question.id) {
                self.questions.push_back(QuestionState::new(question));
            }
        }
        None
    }

    pub(crate) fn question_paste(&mut self, text: &str) {
        if let Some(index) = self.active_question_index()
            && let Some(state) = self.questions.get_mut(index)
            && state.custom_mode
            && !state.completed()
            && state.delivery != QuestionDelivery::Sending
        {
            state.paste_custom(text);
        }
    }

    pub(crate) fn question_key(&mut self, code: KeyCode) -> Option<Effect> {
        if self.park_opened_request(code) {
            return None;
        }
        let index = self.active_question_index()?;
        let state = self.questions.get_mut(index)?;
        if state.delivery == QuestionDelivery::Sending {
            return None;
        }
        match code {
            KeyCode::PageUp => {
                state.prompt_page = state.prompt_page.saturating_sub(1);
                return None;
            }
            KeyCode::PageDown => {
                state.prompt_page = state.prompt_page.saturating_add(1);
                return None;
            }
            _ => {}
        }
        if state.completed() {
            return match code {
                KeyCode::Enter => submit_answer(state),
                KeyCode::Esc => dismiss_question(state),
                KeyCode::Left | KeyCode::Char('h') => {
                    state.go_back();
                    None
                }
                _ => None,
            };
        }
        if state.custom_mode {
            match code {
                KeyCode::Enter => return submit_answer(state),
                KeyCode::Backspace => state.pop_custom(),
                KeyCode::Esc => {
                    state.go_back();
                }
                KeyCode::Char(c) => state.push_custom(c),
                _ => {}
            }
            return None;
        }
        match code {
            KeyCode::Down | KeyCode::Char('j') => state.move_down(),
            KeyCode::Up | KeyCode::Char('k') => state.move_up(),
            KeyCode::Left | KeyCode::Char('h') => {
                state.go_back();
            }
            KeyCode::Char(' ') => state.toggle(),
            KeyCode::Char(c @ '1'..='9') => {
                let index = (c as usize) - ('1' as usize);
                if index < state.row_count() {
                    state.select(index);
                    if state.is_custom_row() {
                        state.enter_custom();
                    } else if state.is_multiple() {
                        state.toggle();
                    } else {
                        return submit_answer(state);
                    }
                }
            }
            KeyCode::Enter => {
                if state.is_custom_row() {
                    state.enter_custom();
                } else {
                    return submit_answer(state);
                }
            }
            KeyCode::Esc => return dismiss_question(state),
            _ => {}
        }
        None
    }
}
