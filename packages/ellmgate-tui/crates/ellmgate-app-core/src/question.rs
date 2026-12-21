use ellmgate_engine_api::approval::{QuestionItem, QuestionPrompt};

use crate::untrusted_text::plain_text;

const AGENT_NAME_LIMIT: usize = 40;

pub fn asked_by(agent: Option<&str>) -> Option<String> {
    let name = plain_text(agent?, AGENT_NAME_LIMIT)?;
    Some(format!("Asked by the {name} sub-agent"))
}

#[derive(Default)]
struct QuestionDraft {
    selected: usize,
    toggled: Vec<usize>,
    custom_mode: bool,
    custom_input: String,
}

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum QuestionDelivery {
    #[default]
    Ready,
    Sending,
    Failed,
}

pub struct QuestionState {
    pub id: String,
    pub session_id: String,
    pub root_session_id: Option<String>,
    pub agent: Option<String>,
    pub labels: Vec<String>,
    pub questions: Vec<QuestionItem>,
    pub current: usize,
    pub answers: Vec<Vec<String>>,
    pub selected: usize,
    pub toggled: Vec<usize>,
    pub custom_mode: bool,
    pub custom_input: String,
    pub delivery: QuestionDelivery,
    pub prompt_page: usize,
    drafts: Vec<Option<QuestionDraft>>,
}

impl QuestionState {
    pub fn new(request: QuestionPrompt) -> Self {
        let drafts = (0..request.items.len()).map(|_| None).collect();
        let labels = crate::harness::labels::RequestOrigin::of_question(&request).labels();
        Self {
            labels,
            id: request.id,
            session_id: request.session_id,
            root_session_id: request.root_session_id,
            agent: request.agent,
            questions: request.items,
            current: 0,
            answers: Vec::new(),
            selected: 0,
            toggled: Vec::new(),
            custom_mode: false,
            custom_input: String::new(),
            delivery: QuestionDelivery::Ready,
            prompt_page: 0,
            drafts,
        }
    }

    pub fn active(&self) -> Option<&QuestionItem> {
        self.questions.get(self.question_index().0)
    }

    pub fn completed(&self) -> bool {
        self.current >= self.questions.len()
    }

    pub fn option_count(&self) -> usize {
        self.active().map(|q| q.choices.len()).unwrap_or(0)
    }

    pub fn has_custom(&self) -> bool {
        self.active()
            .is_some_and(|q| q.allow_custom.unwrap_or(true))
    }

    pub fn row_count(&self) -> usize {
        self.option_count() + usize::from(self.has_custom())
    }

    pub fn is_custom_row(&self) -> bool {
        self.has_custom() && self.selected == self.option_count()
    }

    pub fn is_multiple(&self) -> bool {
        self.active()
            .is_some_and(|q| q.allow_multiple.unwrap_or(false))
    }

    pub fn is_toggled(&self, index: usize) -> bool {
        self.toggled.contains(&index)
    }

    pub fn question_index(&self) -> (usize, usize) {
        (
            self.current.min(self.questions.len().saturating_sub(1)),
            self.questions.len(),
        )
    }

    fn save_draft(&mut self) {
        self.drafts[self.current] = Some(QuestionDraft {
            selected: self.selected,
            toggled: std::mem::take(&mut self.toggled),
            custom_mode: self.custom_mode,
            custom_input: std::mem::take(&mut self.custom_input),
        });
    }

    fn restore_draft(&mut self) {
        let draft = self.drafts[self.current].take().unwrap_or_default();
        self.selected = draft.selected;
        self.toggled = draft.toggled;
        self.custom_mode = draft.custom_mode;
        self.custom_input = draft.custom_input;
    }

    pub fn move_down(&mut self) {
        let count = self.row_count();
        if count > 0 {
            self.selected = (self.selected + 1).min(count - 1);
        }
    }

    pub fn move_up(&mut self) {
        self.selected = self.selected.saturating_sub(1);
    }

    pub fn select(&mut self, index: usize) {
        if index < self.row_count() {
            self.selected = index;
        }
    }

    pub fn go_back(&mut self) -> bool {
        if self.completed() {
            if self.current == 0 {
                return false;
            }
        } else if self.custom_mode {
            self.custom_mode = false;
            return true;
        } else {
            if self.current == 0 {
                return false;
            }
            self.save_draft();
        }
        self.current -= 1;
        self.prompt_page = 0;
        self.answers.pop();
        self.delivery = QuestionDelivery::Ready;
        self.restore_draft();
        true
    }

    pub fn enter_custom(&mut self) {
        self.custom_mode = true;
    }

    pub fn push_custom(&mut self, ch: char) {
        self.custom_input.push(ch);
    }

    pub fn paste_custom(&mut self, text: &str) {
        self.custom_input.extend(text.chars().filter_map(|ch| {
            if ch.is_whitespace() {
                Some(' ')
            } else {
                (!ch.is_control()).then_some(ch)
            }
        }));
    }

    pub fn pop_custom(&mut self) {
        self.custom_input.pop();
    }

    pub fn toggle(&mut self) {
        if !self.is_multiple() || self.is_custom_row() {
            return;
        }
        if let Some(position) = self.toggled.iter().position(|&i| i == self.selected) {
            self.toggled.remove(position);
        } else {
            self.toggled.push(self.selected);
        }
    }

    pub fn commit(&mut self) -> bool {
        if self.completed() {
            return !self.answers.is_empty();
        }
        let answer: Vec<String> = if self.custom_mode {
            let text = self.custom_input.trim().to_string();
            if text.is_empty() {
                return false;
            }
            let multiple = self.is_multiple();
            if multiple {
                let mut combined: Vec<String> = self
                    .questions
                    .get(self.current)
                    .map(|question| {
                        question
                            .choices
                            .iter()
                            .enumerate()
                            .filter(|(index, _)| self.toggled.contains(index))
                            .map(|(_, option)| option.label.clone())
                            .collect()
                    })
                    .unwrap_or_default();
                combined.push(text);
                combined
            } else {
                vec![text]
            }
        } else if let Some(question) = self.questions.get(self.current) {
            if question.allow_multiple.unwrap_or(false) {
                question
                    .choices
                    .iter()
                    .enumerate()
                    .filter(|(index, _)| self.toggled.contains(index))
                    .map(|(_, option)| option.label.clone())
                    .collect()
            } else {
                question
                    .choices
                    .get(self.selected)
                    .map(|option| vec![option.label.clone()])
                    .unwrap_or_default()
            }
        } else {
            Vec::new()
        };
        if answer.is_empty() {
            return false;
        }
        self.answers.push(answer);
        self.save_draft();
        self.current += 1;
        self.prompt_page = 0;
        if !self.completed() {
            self.restore_draft();
        }
        self.completed()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(multiple: bool) -> QuestionPrompt {
        let flag = if multiple { "true" } else { "false" };
        serde_json::from_str(&format!(
            r#"{{"id":"q1","sessionId":"s","items":[{{"text":"Pick","heading":"H","allowMultiple":{flag},"allowCustom":false,"choices":[{{"label":"A","description":""}},{{"label":"B","description":""}},{{"label":"C","description":""}}]}}]}}"#
        ))
        .unwrap()
    }

    #[test]
    fn single_select_commits_the_highlighted_label() {
        let mut state = QuestionState::new(request(false));
        state.move_down();
        assert!(state.commit());
        assert_eq!(state.answers, vec![vec![String::from("B")]]);
    }

    #[test]
    fn multi_select_commits_all_toggled_labels() {
        let mut state = QuestionState::new(request(true));
        state.toggle();
        state.move_down();
        state.move_down();
        state.toggle();
        assert!(state.commit());
        assert_eq!(
            state.answers,
            vec![vec![String::from("A"), String::from("C")]]
        );
    }

    #[test]
    fn move_down_clamps_at_the_last_option() {
        let mut state = QuestionState::new(request(false));
        for _ in 0..10 {
            state.move_down();
        }
        assert_eq!(state.selected, 2);
    }

    fn custom_request() -> QuestionPrompt {
        serde_json::from_str(
            r#"{"id":"q1","sessionId":"s","items":[{"text":"Name?","heading":"H","allowMultiple":false,"allowCustom":true,"choices":[{"label":"A","description":""}]}]}"#,
        )
        .unwrap()
    }

    #[test]
    fn custom_row_follows_the_options() {
        let mut state = QuestionState::new(custom_request());
        assert_eq!(state.row_count(), 2);
        state.move_down();
        assert!(state.is_custom_row());
    }

    #[test]
    fn custom_free_text_commits_typed_answer() {
        let mut state = QuestionState::new(custom_request());
        state.move_down();
        assert!(state.is_custom_row());
        state.enter_custom();
        for ch in "my answer".chars() {
            state.push_custom(ch);
        }
        assert!(state.commit());
        assert_eq!(state.answers, vec![vec![String::from("my answer")]]);
    }

    #[test]
    fn multi_select_custom_answer_keeps_toggled_options() {
        let request: QuestionPrompt = serde_json::from_str(
            r#"{"id":"q","sessionId":"s","items":[{"text":"Pick","heading":"H","allowMultiple":true,"allowCustom":true,"choices":[{"label":"A","description":""},{"label":"B","description":""},{"label":"C","description":""}]}]}"#,
        )
        .unwrap();
        let mut state = QuestionState::new(request);
        state.select(0);
        state.toggle();
        state.select(2);
        state.toggle();
        state.select(state.option_count());
        assert!(state.is_custom_row());
        state.enter_custom();
        for ch in "D".chars() {
            state.push_custom(ch);
        }
        assert!(state.commit());
        assert_eq!(
            state.answers,
            vec![vec![
                String::from("A"),
                String::from("C"),
                String::from("D")
            ]]
        );
    }

    #[test]
    fn empty_custom_answer_does_not_commit() {
        let mut state = QuestionState::new(custom_request());
        state.enter_custom();
        assert!(!state.commit());
        assert!(state.answers.is_empty());
    }

    #[test]
    fn a_batch_keeps_typed_and_selected_answers_when_moving_back() {
        let request: QuestionPrompt = serde_json::from_str(
            r#"{"id":"q","sessionId":"s","items":[{"text":"First?","heading":"H","allowMultiple":true,"allowCustom":true,"choices":[{"label":"A","description":""}]},{"text":"Second?","heading":"H","choices":[{"label":"B","description":""}]}]}"#,
        )
        .unwrap();
        let mut state = QuestionState::new(request);
        assert!(!state.commit());
        assert_eq!(state.current, 0);
        state.toggle();
        state.select(state.option_count());
        state.enter_custom();
        state.paste_custom("typed choice");
        assert!(!state.commit());
        assert_eq!(state.current, 1);
        assert!(state.go_back());
        assert!(state.custom_mode);
        assert_eq!(state.custom_input, "typed choice");
        assert!(state.is_toggled(0));
        assert!(!state.commit());
        assert!(state.commit());
        assert_eq!(
            state.answers,
            vec![
                vec![String::from("A"), String::from("typed choice")],
                vec![String::from("B")]
            ]
        );
    }

    #[test]
    fn go_back_pops_the_previous_answer() {
        let request: QuestionPrompt = serde_json::from_str(
            r#"{"id":"q","sessionId":"s","items":[{"text":"1","heading":"H","allowMultiple":false,"choices":[{"label":"A","description":""}]},{"text":"2","heading":"H","allowMultiple":false,"choices":[{"label":"B","description":""}]}]}"#,
        )
        .unwrap();
        let mut state = QuestionState::new(request);
        assert!(!state.commit());
        assert_eq!(state.current, 1);
        assert!(state.go_back());
        assert_eq!(state.current, 0);
        assert!(state.answers.is_empty());
    }
}
