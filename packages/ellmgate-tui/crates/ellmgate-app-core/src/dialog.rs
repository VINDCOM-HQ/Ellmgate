use ratatui::crossterm::event::KeyCode;
use ratatui::style::Color;

pub enum Overlay {
    Sessions(PickerState),
    Models(PickerState),
    Commands(PickerState),
    Revert(PickerState),
    Fork(PickerState),
    Checkpoints(PickerState),
    Tasks(PickerState),
    Timeline(PickerState),
    Todos(PickerState),
    List {
        kind: crate::state::ListKind,
        picker: PickerState,
    },
    Themes {
        picker: PickerState,
        original_name: String,
    },
    Mcp(crate::mcp::McpPanel),
    Login(LoginState),
    Prompt(PromptState),
    Confirm(ConfirmState),
    Help,
    Keys,
    Info {
        title: String,
        lines: Vec<String>,
    },
    Export(ExportState),
    Share(Box<crate::session_export::ShareDialog>),
    Exports(Box<crate::session_export::ExportsPanel>),
    Lesson(LessonPrompt),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LessonPrompt {
    pub lesson_id: String,
    pub note: String,
    pub origin: String,
}

impl LessonPrompt {
    pub fn of(lesson: &ellmgate_engine_api::improvement::HarnessLesson) -> Self {
        Self {
            lesson_id: lesson.id.clone(),
            note: crate::harness::improvement::lesson_note(lesson),
            origin: crate::harness::improvement::lesson_origin(lesson),
        }
    }
}

pub struct ExportState {
    pub filename: String,
    pub include_tools: bool,
    pub include_reasoning: bool,
    pub include_metadata: bool,
    pub open_without_saving: bool,
    pub field: usize,
}

impl ExportState {
    pub fn new(filename: String) -> Self {
        Self {
            filename,
            include_tools: true,
            include_reasoning: false,
            include_metadata: false,
            open_without_saving: false,
            field: 0,
        }
    }

    pub fn next_field(&mut self) {
        self.field = (self.field + 1) % 5;
    }

    pub fn toggle(&mut self) {
        match self.field {
            1 => self.include_tools = !self.include_tools,
            2 => self.include_reasoning = !self.include_reasoning,
            3 => self.include_metadata = !self.include_metadata,
            4 => self.open_without_saving = !self.open_without_saving,
            _ => {}
        }
    }
}

pub struct PromptState {
    pub title: String,
    pub hint: String,
    pub input: String,
    pub action: PromptAction,
}

pub enum PromptAction {
    RenameSession {
        session_id: String,
    },
    CreateCheckpoint {
        session_id: String,
        message_id: String,
    },
}

pub struct ConfirmState {
    pub title: String,
    pub body: String,
    pub selected_yes: bool,
    pub action: ConfirmAction,
}

pub enum ConfirmAction {
    DeleteSession {
        session_id: String,
    },
    RestoreCheckpoint {
        session_id: String,
        checkpoint_id: String,
    },
    DeleteCheckpoint {
        session_id: String,
        checkpoint_id: String,
    },
    ForgetMemory {
        id: String,
    },
    RevokeMcpCredential {
        name: String,
    },
    StopBackgroundProcess {
        session_id: String,
        process_id: String,
    },
    DeleteLesson {
        lesson_id: String,
    },
    ClearLessons,
}

pub struct LoginState {
    pub auth_url: Option<String>,
    pub device_code: Option<ellmgate_tui_core::enterprise::DeviceCodePrompt>,
    pub error: Option<String>,
    pub submitting: bool,
    pub form: Option<crate::login_form::LoginForm>,
}

impl LoginState {
    pub fn browser() -> Self {
        Self {
            auth_url: None,
            device_code: None,
            error: None,
            submitting: true,
            form: None,
        }
    }

    pub fn password(email: String) -> Self {
        Self {
            auth_url: None,
            device_code: None,
            error: None,
            submitting: false,
            form: Some(crate::login_form::LoginForm::credentials(email)),
        }
    }

    pub fn remembered_email(&self) -> String {
        self.form
            .as_ref()
            .map(|form| form.email().to_string())
            .unwrap_or_default()
    }
}

pub enum PickerOutcome {
    Idle,
    Close,
    Choose(Option<String>),
}

pub struct PickerItem {
    pub id: String,
    pub label: String,
    pub detail: String,
    pub selectable: bool,
    pub accent: Option<Color>,
}

impl PickerItem {
    pub fn new(id: impl Into<String>, label: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            detail: detail.into(),
            selectable: true,
            accent: None,
        }
    }

    pub fn header(label: impl Into<String>) -> Self {
        Self {
            id: String::new(),
            label: label.into(),
            detail: String::new(),
            selectable: false,
            accent: None,
        }
    }

    pub fn with_accent(self, accent: Option<Color>) -> Self {
        Self { accent, ..self }
    }
}

pub struct PickerState {
    pub title: String,
    pub query: String,
    pub items: Vec<PickerItem>,
    pub filtered: Vec<usize>,
    pub selected: usize,
}

impl PickerState {
    pub fn new(title: impl Into<String>, items: Vec<PickerItem>) -> Self {
        let mut state = Self {
            title: title.into(),
            query: String::new(),
            items,
            filtered: Vec::new(),
            selected: 0,
        };
        state.refilter();
        state
    }

    fn refilter(&mut self) {
        let query = self.query.to_lowercase();
        if query.is_empty() {
            self.filtered = (0..self.items.len()).collect();
            self.drop_orphan_headers();
        } else {
            let mut result: Vec<usize> = Vec::new();
            let mut index = 0;
            while index < self.items.len() {
                let header = if self.items[index].selectable {
                    None
                } else {
                    Some(index)
                };
                let start = if header.is_some() { index + 1 } else { index };
                let mut group: Vec<(i32, usize)> = Vec::new();
                let mut cursor = start;
                while cursor < self.items.len() && self.items[cursor].selectable {
                    if let Some(score) =
                        fuzzy_score(&query, &self.items[cursor].label.to_lowercase())
                    {
                        group.push((score, cursor));
                    }
                    cursor += 1;
                }
                if !group.is_empty() {
                    group.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
                    if let Some(header) = header {
                        result.push(header);
                    }
                    result.extend(group.into_iter().map(|(_, item)| item));
                }
                index = cursor.max(index + 1);
            }
            self.filtered = result;
        }
        if self.selected >= self.filtered.len() {
            self.selected = self.filtered.len().saturating_sub(1);
        }
        self.snap_to_selectable();
    }

    fn drop_orphan_headers(&mut self) {
        let mut kept: Vec<usize> = Vec::with_capacity(self.filtered.len());
        for position in 0..self.filtered.len() {
            let index = self.filtered[position];
            if self.items[index].selectable {
                kept.push(index);
                continue;
            }
            let has_child = self
                .filtered
                .get(position + 1)
                .is_some_and(|&next| self.items[next].selectable);
            if has_child {
                kept.push(index);
            }
        }
        self.filtered = kept;
    }

    fn is_selectable(&self, position: usize) -> bool {
        self.filtered
            .get(position)
            .is_some_and(|&index| self.items[index].selectable)
    }

    fn snap_to_selectable(&mut self) {
        if self.filtered.is_empty() {
            self.selected = 0;
            return;
        }
        if self.is_selectable(self.selected) {
            return;
        }
        if let Some(position) =
            (self.selected..self.filtered.len()).find(|&p| self.is_selectable(p))
        {
            self.selected = position;
        } else if let Some(position) = (0..self.selected).rev().find(|&p| self.is_selectable(p)) {
            self.selected = position;
        }
    }

    pub fn restore(&mut self, query: String, focus_id: &str) {
        self.query = query;
        self.refilter();
        if let Some(position) = self
            .filtered
            .iter()
            .position(|&index| self.items[index].id == focus_id)
        {
            self.selected = position;
        }
    }

    pub fn push_char(&mut self, ch: char) {
        self.query.push(ch);
        self.refilter();
    }

    pub fn pop_char(&mut self) {
        self.query.pop();
        self.refilter();
    }

    pub fn move_down(&mut self) {
        let mut position = self.selected;
        while position + 1 < self.filtered.len() {
            position += 1;
            if self.is_selectable(position) {
                self.selected = position;
                return;
            }
        }
    }

    pub fn move_up(&mut self) {
        let mut position = self.selected;
        while position > 0 {
            position -= 1;
            if self.is_selectable(position) {
                self.selected = position;
                return;
            }
        }
    }

    pub fn page_down(&mut self) {
        for _ in 0..10 {
            self.move_down();
        }
    }

    pub fn page_up(&mut self) {
        for _ in 0..10 {
            self.move_up();
        }
    }

    pub fn select_first(&mut self) {
        self.selected = 0;
        self.snap_to_selectable();
    }

    pub fn select_last(&mut self) {
        self.selected = self.filtered.len().saturating_sub(1);
        if !self.is_selectable(self.selected) {
            self.move_up();
        }
    }

    pub fn selected_id(&self) -> Option<String> {
        let index = *self.filtered.get(self.selected)?;
        let item = &self.items[index];
        if !item.selectable {
            return None;
        }
        Some(item.id.clone())
    }

    pub fn handle_key(&mut self, code: KeyCode) -> PickerOutcome {
        match code {
            KeyCode::Esc => PickerOutcome::Close,
            KeyCode::Enter => match self.selected_id() {
                Some(id) => PickerOutcome::Choose(Some(id)),
                None => PickerOutcome::Idle,
            },
            KeyCode::Down => {
                self.move_down();
                PickerOutcome::Idle
            }
            KeyCode::Up => {
                self.move_up();
                PickerOutcome::Idle
            }
            KeyCode::PageDown => {
                self.page_down();
                PickerOutcome::Idle
            }
            KeyCode::PageUp => {
                self.page_up();
                PickerOutcome::Idle
            }
            KeyCode::Home => {
                self.select_first();
                PickerOutcome::Idle
            }
            KeyCode::End => {
                self.select_last();
                PickerOutcome::Idle
            }
            KeyCode::Backspace => {
                self.pop_char();
                PickerOutcome::Idle
            }
            KeyCode::Char(c) => {
                self.push_char(c);
                PickerOutcome::Idle
            }
            _ => PickerOutcome::Idle,
        }
    }

    pub fn visible(&self) -> impl Iterator<Item = (bool, &PickerItem)> {
        self.filtered
            .iter()
            .enumerate()
            .map(move |(position, &index)| (position == self.selected, &self.items[index]))
    }
}

fn fuzzy_score(needle: &str, haystack: &str) -> Option<i32> {
    if needle.is_empty() {
        return Some(0);
    }
    let hay: Vec<char> = haystack.chars().collect();
    let mut score = 0i32;
    let mut cursor = 0usize;
    let mut previous: Option<usize> = None;
    for needle_char in needle.chars() {
        let mut matched = false;
        while cursor < hay.len() {
            if hay[cursor] == needle_char {
                score += 1;
                if cursor == 0 {
                    score += 10;
                }
                if previous == Some(cursor.wrapping_sub(1)) {
                    score += 5;
                }
                previous = Some(cursor);
                cursor += 1;
                matched = true;
                break;
            }
            cursor += 1;
        }
        if !matched {
            return None;
        }
    }
    Some(score)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, label: &str) -> PickerItem {
        PickerItem::new(id, label, "")
    }

    fn picker() -> PickerState {
        PickerState::new(
            "sessions",
            vec![
                item("1", "Bazzite Linux terminal"),
                item("2", "Port the TUI to Rust"),
                item("3", "Fix the netproxy"),
            ],
        )
    }

    #[test]
    fn fuzzy_filter_matches_subsequences_case_insensitively() {
        let mut state = picker();
        state.push_char('r');
        state.push_char('u');
        state.push_char('s');
        let ids: Vec<String> = state
            .filtered
            .iter()
            .map(|&i| state.items[i].id.clone())
            .collect();
        assert!(ids.contains(&String::from("2")));
        assert!(!ids.contains(&String::from("1")));
    }

    #[test]
    fn fuzzy_ranking_prefers_prefix_matches() {
        let mut state = PickerState::new("cmds", vec![item("1", "cat"), item("2", "atlas")]);
        state.push_char('a');
        state.push_char('t');
        let ids: Vec<String> = state
            .filtered
            .iter()
            .map(|&i| state.items[i].id.clone())
            .collect();
        assert_eq!(ids, vec![String::from("2"), String::from("1")]);
        assert_eq!(state.selected_id().as_deref(), Some("2"));
    }

    #[test]
    fn selection_clamps_when_the_filter_shrinks_the_list() {
        let mut state = picker();
        state.move_down();
        state.move_down();
        assert_eq!(state.selected, 2);
        state.push_char('z');
        assert!(state.selected < state.filtered.len().max(1));
    }

    #[test]
    fn selected_id_follows_the_filtered_view() {
        let mut state = picker();
        state.push_char('n');
        state.push_char('e');
        state.push_char('t');
        assert_eq!(state.selected_id().as_deref(), Some("3"));
    }

    #[test]
    fn empty_query_keeps_every_item() {
        let state = picker();
        assert_eq!(state.filtered.len(), 3);
    }

    #[test]
    fn home_end_jump_to_first_and_last_selectable() {
        let mut state = picker();
        state.select_last();
        assert_eq!(state.selected_id().as_deref(), Some("3"));
        state.select_first();
        assert_eq!(state.selected_id().as_deref(), Some("1"));
    }

    #[test]
    fn page_down_moves_toward_the_end_and_clamps() {
        let mut state = picker();
        state.page_down();
        assert_eq!(state.selected_id().as_deref(), Some("3"));
        state.page_up();
        assert_eq!(state.selected_id().as_deref(), Some("1"));
    }

    fn grouped() -> PickerState {
        PickerState::new(
            "models",
            vec![
                PickerItem::header("Anthropic"),
                item("a1", "claude-opus"),
                item("a2", "claude-haiku"),
                PickerItem::header("OpenAI"),
                item("o1", "gpt-5"),
            ],
        )
    }

    #[test]
    fn navigation_skips_header_rows() {
        let mut state = grouped();
        assert_eq!(state.selected_id().as_deref(), Some("a1"));
        state.move_down();
        assert_eq!(state.selected_id().as_deref(), Some("a2"));
        state.move_down();
        assert_eq!(state.selected_id().as_deref(), Some("o1"));
        state.move_down();
        assert_eq!(state.selected_id().as_deref(), Some("o1"));
    }

    #[test]
    fn filtering_hides_headers_that_lose_all_children() {
        let mut state = grouped();
        for ch in "gpt".chars() {
            state.push_char(ch);
        }
        let labels: Vec<&str> = state
            .filtered
            .iter()
            .map(|&i| state.items[i].label.as_str())
            .collect();
        assert!(labels.contains(&"OpenAI"));
        assert!(labels.contains(&"gpt-5"));
        assert!(!labels.contains(&"Anthropic"));
        assert_eq!(state.selected_id().as_deref(), Some("o1"));
    }

    #[test]
    fn restore_reapplies_query_and_focuses_the_matching_row() {
        let mut state = picker();
        state.restore(String::from("net"), "3");
        assert_eq!(state.query, "net");
        assert_eq!(state.selected_id().as_deref(), Some("3"));
    }

    #[test]
    fn enter_on_a_header_only_list_does_nothing() {
        let mut state = PickerState::new("empty", vec![PickerItem::header("Only")]);
        assert!(state.selected_id().is_none());
        assert!(matches!(
            state.handle_key(KeyCode::Enter),
            PickerOutcome::Idle
        ));
    }
}
