use super::*;

impl AppState {
    pub(crate) fn commit_question(&mut self) -> Option<Effect> {
        let done = self
            .questions
            .front_mut()
            .map(|state| state.commit())
            .unwrap_or(false);
        if done {
            let state = self.questions.pop_front()?;
            Some(Effect::AnswerQuestion {
                request_id: state.id,
                answers: state.answers,
            })
        } else {
            None
        }
    }

    pub(crate) fn question_key(&mut self, code: KeyCode) -> Option<Effect> {
        let in_custom = self
            .questions
            .front()
            .map(|state| state.custom_mode)
            .unwrap_or(false);
        if in_custom {
            match code {
                KeyCode::Enter => return self.commit_question(),
                KeyCode::Backspace => {
                    if let Some(state) = self.questions.front_mut() {
                        state.pop_custom();
                    }
                    return None;
                }
                KeyCode::Esc => {
                    if let Some(state) = self.questions.front_mut() {
                        state.go_back();
                    }
                    return None;
                }
                KeyCode::Char(c) => {
                    if let Some(state) = self.questions.front_mut() {
                        state.push_custom(c);
                    }
                    return None;
                }
                _ => return None,
            }
        }

        match code {
            KeyCode::Down | KeyCode::Char('j') => {
                if let Some(state) = self.questions.front_mut() {
                    state.move_down();
                }
                None
            }
            KeyCode::Up | KeyCode::Char('k') => {
                if let Some(state) = self.questions.front_mut() {
                    state.move_up();
                }
                None
            }
            KeyCode::Left | KeyCode::Char('h') => {
                if let Some(state) = self.questions.front_mut() {
                    state.go_back();
                }
                None
            }
            KeyCode::Char(' ') => {
                if let Some(state) = self.questions.front_mut() {
                    state.toggle();
                }
                None
            }
            KeyCode::Char(c @ '1'..='9') => {
                let index = (c as usize) - ('1' as usize);
                let mut commit = false;
                if let Some(state) = self.questions.front_mut()
                    && index < state.row_count()
                {
                    state.select(index);
                    if state.is_custom_row() {
                        state.enter_custom();
                    } else if state.is_multiple() {
                        state.toggle();
                    } else {
                        commit = true;
                    }
                }
                if commit { self.commit_question() } else { None }
            }
            KeyCode::Enter => {
                let on_custom_row = self
                    .questions
                    .front()
                    .map(|state| state.is_custom_row())
                    .unwrap_or(false);
                if on_custom_row {
                    if let Some(state) = self.questions.front_mut() {
                        state.enter_custom();
                    }
                    return None;
                }
                self.commit_question()
            }
            KeyCode::Esc => {
                let state = self.questions.pop_front()?;
                Some(Effect::RejectQuestion {
                    request_id: state.id,
                })
            }
            _ => None,
        }
    }
}
