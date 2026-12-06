use ellmgate_engine_api::approval::{QuestionItem, QuestionPrompt};

pub struct QuestionState {
    pub id: String,
    pub questions: Vec<QuestionItem>,
    pub current: usize,
    pub answers: Vec<Vec<String>>,
    pub selected: usize,
    pub toggled: Vec<usize>,
    pub custom_mode: bool,
    pub custom_input: String,
}

impl QuestionState {
    pub fn new(request: QuestionPrompt) -> Self {
        Self {
            id: request.id,
            questions: request.items,
            current: 0,
            answers: Vec::new(),
            selected: 0,
            toggled: Vec::new(),
            custom_mode: false,
            custom_input: String::new(),
        }
    }

    pub fn active(&self) -> Option<&QuestionItem> {
        self.questions.get(self.current)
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
        (self.current, self.questions.len())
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
        if self.custom_mode {
            self.custom_mode = false;
            return true;
        }
        if self.current == 0 {
            return false;
        }
        self.current -= 1;
        self.answers.pop();
        self.selected = 0;
        self.toggled.clear();
        self.custom_input.clear();
        true
    }

    pub fn enter_custom(&mut self) {
        self.custom_mode = true;
    }

    pub fn push_custom(&mut self, ch: char) {
        self.custom_input.push(ch);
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
        self.answers.push(answer);
        self.current += 1;
        self.selected = 0;
        self.toggled.clear();
        self.custom_mode = false;
        self.custom_input.clear();
        self.current >= self.questions.len()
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
