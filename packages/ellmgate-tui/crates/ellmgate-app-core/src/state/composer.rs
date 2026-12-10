use super::mentions::{is_image_path, parse_file_mentions};
use super::pickers::picker_nav_code;
use super::*;

pub(crate) fn new_composer() -> TextArea<'static> {
    let mut composer = TextArea::default();
    composer.set_placeholder_text(SESSION_PLACEHOLDER);
    composer
}

pub(crate) fn combine_mentions(attachments: Vec<String>, text: &str) -> Vec<String> {
    let mut mentions = attachments;
    for mention in parse_file_mentions(text) {
        if !mentions.contains(&mention) {
            mentions.push(mention);
        }
    }
    mentions
}

impl AppState {
    pub(crate) fn composer_input(&mut self, event: Event) -> Option<Effect> {
        if let Event::Paste(text) = &event {
            if let Some(copied) = self.last_copy_frame
                && self.spinner_frame.wrapping_sub(copied) <= 1
            {
                self.last_copy_frame = None;
                return None;
            }
            let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
            let trimmed = normalized.trim();
            let candidate = trimmed.trim_matches('\'').replace("\\ ", " ");
            if !candidate.is_empty()
                && !candidate.contains('\n')
                && candidate.to_lowercase().ends_with(".svg")
                && let Ok(svg) = std::fs::read_to_string(&candidate)
            {
                self.composer.insert_str(svg);
                self.toast("inlined SVG content");
                return self.refresh_completions();
            }
            if !candidate.is_empty() && !candidate.contains('\n') && is_image_path(&candidate) {
                if !self.pending_attachments.contains(&candidate) {
                    self.pending_attachments.push(candidate.clone());
                }
                self.composer.insert_str(format!("{candidate} "));
                self.toast("attached image path");
                return self.refresh_completions();
            }
            let line_count = trimmed.matches('\n').count() + 1;
            if !trimmed.is_empty() && (line_count >= 3 || trimmed.chars().count() > 150) {
                let placeholder = format!("[Pasted ~{line_count} lines]");
                self.composer.insert_str(format!("{placeholder} "));
                self.paste_expansions
                    .push((placeholder, trimmed.to_string()));
                return self.refresh_completions();
            }
            self.composer.insert_str(&normalized);
            return self.refresh_completions();
        }

        if self.vim_enabled
            && !self.slash_popup_active()
            && !self.file_popup_active()
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
        {
            if self.vim_normal {
                let effect = self.vim_normal_key(key.code, key.modifiers);
                let refresh = self.refresh_completions();
                return effect.or(refresh);
            }
            if key.code == KeyCode::Esc {
                self.vim_normal = true;
                return None;
            }
        }

        if self.slash_popup_active()
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
        {
            match picker_nav_code(key) {
                KeyCode::Down => {
                    self.slash_selected =
                        (self.slash_selected + 1).min(self.slash_matches.len() - 1);
                    return None;
                }
                KeyCode::Up => {
                    self.slash_selected = self.slash_selected.saturating_sub(1);
                    return None;
                }
                KeyCode::Esc => {
                    self.slash_query = None;
                    self.slash_matches.clear();
                    return None;
                }
                KeyCode::Tab => {
                    self.insert_slash_command();
                    return None;
                }
                KeyCode::Enter => {
                    if let Some((id, _, _)) = self.slash_matches.get(self.slash_selected).cloned() {
                        if self.command_takes_arguments(&id) {
                            self.insert_slash_command();
                            return None;
                        }
                        self.slash_query = None;
                        self.slash_matches.clear();
                        self.slash_selected = 0;
                        self.composer = new_composer();
                        return self.slash_dispatch(&id, "", Vec::new());
                    }
                    return None;
                }
                _ => {}
            }
        }

        if self.file_popup_active()
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
        {
            match picker_nav_code(key) {
                KeyCode::Down => {
                    let count = self.at_items().len().min(8);
                    self.file_selected = (self.file_selected + 1).min(count.saturating_sub(1));
                    return None;
                }
                KeyCode::Up => {
                    self.file_selected = self.file_selected.saturating_sub(1);
                    return None;
                }
                KeyCode::Esc => {
                    self.file_query = None;
                    self.file_matches.clear();
                    self.at_agents.clear();
                    self.at_resources.clear();
                    return None;
                }
                KeyCode::Tab => {
                    if self.drill_into_directory() {
                        return self.refresh_file_query();
                    }
                    self.insert_file_path();
                    return None;
                }
                KeyCode::Enter => {
                    self.insert_file_path();
                    return None;
                }
                _ => {}
            }
        }

        if !self.shell_mode
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && key.code == KeyCode::Char('!')
            && self.composer.cursor() == (0, 0)
            && self.composer.lines().join("").is_empty()
        {
            self.shell_mode = true;
            return None;
        }

        if self.shell_mode
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
        {
            match key.code {
                KeyCode::Esc => {
                    self.shell_mode = false;
                    return None;
                }
                KeyCode::Backspace if self.composer.cursor() == (0, 0) => {
                    self.shell_mode = false;
                    return None;
                }
                KeyCode::Enter
                    if !key.modifiers.contains(KeyModifiers::ALT)
                        && !key.modifiers.contains(KeyModifiers::SHIFT) =>
                {
                    return self.submit_shell_command();
                }
                _ => {}
            }
        }

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
        {
            match key.code {
                KeyCode::Esc => {
                    return self.composer_escape();
                }
                KeyCode::Enter
                    if key.modifiers.intersects(
                        KeyModifiers::ALT | KeyModifiers::SHIFT | KeyModifiers::CONTROL,
                    ) =>
                {
                    return self.insert_newline();
                }
                KeyCode::Char('j' | 'J') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                    return self.insert_newline();
                }
                KeyCode::Char('v' | 'V')
                    if key.modifiers.contains(KeyModifiers::CONTROL)
                        && self.attach_clipboard_image(false) =>
                {
                    return self.refresh_completions();
                }
                KeyCode::Enter if self.ends_with_line_continuation() => {
                    self.composer.delete_char();
                    return self.insert_newline();
                }
                KeyCode::Enter => {
                    self.slash_query = None;
                    self.slash_matches.clear();
                    return self.submit_prompt();
                }
                KeyCode::Up
                    if self.composer.cursor().0 == 0
                        && !key.modifiers.contains(KeyModifiers::SHIFT) =>
                {
                    let empty = self.composer.lines().join("").trim().is_empty();
                    if empty && !self.message_queue.is_empty() {
                        self.retract_queued();
                        return self.refresh_completions();
                    }
                    self.recall_history_prev();
                    return self.refresh_completions();
                }
                KeyCode::Down
                    if self.composer.cursor().0 + 1 == self.composer.lines().len()
                        && !key.modifiers.contains(KeyModifiers::SHIFT) =>
                {
                    self.recall_history_next();
                    return self.refresh_completions();
                }
                _ if self.composer_edit(key.code, key.modifiers) => {
                    return self.refresh_completions();
                }
                _ => {}
            }
        }
        self.composer.input(event);
        self.refresh_completions()
    }

    pub(crate) fn composer_edit(&mut self, code: KeyCode, modifiers: KeyModifiers) -> bool {
        use tui_textarea::CursorMove;
        let ctrl = modifiers.contains(KeyModifiers::CONTROL);
        let alt = modifiers.contains(KeyModifiers::ALT);
        match code {
            KeyCode::Char('a') if ctrl => self.composer.move_cursor(CursorMove::Head),
            KeyCode::Char('e') if ctrl => self.composer.move_cursor(CursorMove::End),
            KeyCode::Char('a') if alt => self.composer.move_cursor(CursorMove::Head),
            KeyCode::Char('e') if alt => self.composer.move_cursor(CursorMove::End),
            KeyCode::Char('b') if alt => self.composer.move_cursor(CursorMove::WordBack),
            KeyCode::Char('f') if alt => self.composer.move_cursor(CursorMove::WordForward),
            KeyCode::Char('w') if ctrl => {
                self.composer.delete_word();
            }
            KeyCode::Char('d') if alt => {
                self.composer.delete_next_word();
            }
            KeyCode::Char('u') if ctrl => {
                self.composer.delete_line_by_head();
            }
            KeyCode::Char('k') if ctrl => {
                self.composer.delete_line_by_end();
            }
            KeyCode::Char('u') if alt && !ctrl => {
                self.composer.undo();
            }
            KeyCode::Char('_' | '7') if ctrl && !alt => {
                self.composer.undo();
            }
            KeyCode::Char('r') if alt && !ctrl => {
                self.composer.redo();
            }
            KeyCode::Char('y') if ctrl => {
                self.composer.redo();
            }
            _ => return false,
        }
        true
    }

    pub(crate) fn slash_dispatch(
        &mut self,
        name: &str,
        arguments: &str,
        mentions: Vec<String>,
    ) -> Option<Effect> {
        if name.is_empty() {
            return None;
        }
        if let Some(spec) = crate::commands::by_slash(name) {
            return self.run_command(spec.id, arguments);
        }
        if let Some(matched) = self
            .server_commands
            .iter()
            .find(|cmd| cmd.name.eq_ignore_ascii_case(name))
        {
            let command = matched.name.clone();
            return self.run_engine_command(command, arguments, mentions);
        }
        self.last_event = Some(format!("unknown command: /{name}"));
        self.toast(format!("unknown command: /{name}"));
        None
    }

    fn command_takes_arguments(&self, name: &str) -> bool {
        crate::commands::by_slash(name).is_none()
            && self
                .server_commands
                .iter()
                .find(|cmd| cmd.name.eq_ignore_ascii_case(name))
                .is_some_and(|cmd| !cmd.hints.is_empty())
    }

    pub(crate) fn run_engine_command(
        &mut self,
        command: String,
        arguments: &str,
        mentions: Vec<String>,
    ) -> Option<Effect> {
        let arguments = arguments.trim().to_string();
        let Some(session_id) = self.transcript.as_ref().map(|t| t.session_id.clone()) else {
            self.pending_command = Some((command, arguments, mentions));
            return Some(Effect::CreateSession);
        };
        Some(Effect::RunCommand {
            session_id,
            command,
            arguments,
            mentions,
        })
    }

    pub(crate) fn composer_escape(&mut self) -> Option<Effect> {
        self.slash_query = None;
        self.slash_matches.clear();
        self.file_query = None;
        self.file_matches.clear();
        self.at_agents.clear();
        self.at_resources.clear();
        if self.is_current_busy() {
            self.rewind_armed = false;
            return self.interrupt_turn();
        }
        if self.composer_has_text() {
            self.rewind_armed = false;
            let text = self.composer.lines().join("\n").trim().to_string();
            self.record_history(&text);
            self.clear_composer();
            return None;
        }
        if std::mem::take(&mut self.rewind_armed) {
            return self.run_command(crate::commands::CommandId::Rewind, "");
        }
        if self.current_session_id().is_some() {
            self.rewind_armed = true;
            self.toast("press Esc again to rewind");
        }
        None
    }

    pub(crate) fn composer_has_text(&self) -> bool {
        self.composer.lines().iter().any(|line| !line.is_empty())
    }

    pub(crate) fn clear_composer(&mut self) {
        self.composer = new_composer();
        self.pending_attachments.clear();
        self.paste_expansions.clear();
    }

    fn insert_newline(&mut self) -> Option<Effect> {
        self.composer.insert_newline();
        self.refresh_completions()
    }

    fn ends_with_line_continuation(&self) -> bool {
        let (row, col) = self.composer.cursor();
        self.composer
            .lines()
            .get(row)
            .is_some_and(|line| col > 0 && col == line.chars().count() && line.ends_with('\\'))
    }

    pub(crate) fn record_history(&mut self, text: &str) {
        if self.prompt_history.last().map(String::as_str) != Some(text) {
            self.prompt_history.push(text.to_string());
            if self.prompt_history.len() > HISTORY_CAP {
                let overflow = self.prompt_history.len() - HISTORY_CAP;
                self.prompt_history.drain(0..overflow);
            }
            self.history_dirty = true;
        }
        self.history_index = None;
    }

    pub(crate) fn set_composer_text(&mut self, text: &str) {
        let mut composer = new_composer();
        composer.insert_str(text);
        self.composer = composer;
        self.vim_visual = false;
    }

    pub fn apply_editor_output(&mut self, text: &str) {
        self.set_composer_text(text.trim_end_matches('\n'));
    }

    pub(crate) fn reverse_match_count(&self) -> usize {
        let Some(reverse) = self.reverse_search.as_ref() else {
            return 0;
        };
        if reverse.query.is_empty() {
            return 0;
        }
        let needle = reverse.query.to_lowercase();
        self.prompt_history
            .iter()
            .filter(|entry| entry.to_lowercase().contains(&needle))
            .count()
    }

    pub fn reverse_current(&self) -> Option<String> {
        let reverse = self.reverse_search.as_ref()?;
        if reverse.query.is_empty() {
            return None;
        }
        let needle = reverse.query.to_lowercase();
        let matches: Vec<&String> = self
            .prompt_history
            .iter()
            .rev()
            .filter(|entry| entry.to_lowercase().contains(&needle))
            .collect();
        if matches.is_empty() {
            return None;
        }
        let index = reverse.index.min(matches.len() - 1);
        Some(matches[index].clone())
    }

    pub(crate) fn reverse_search_key(&mut self, event: &Event) -> Option<Effect> {
        let Event::Key(key) = event else {
            return None;
        };
        if key.kind != KeyEventKind::Press {
            return None;
        }
        match key.code {
            KeyCode::Char('r') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                let count = self.reverse_match_count();
                if count > 0
                    && let Some(reverse) = self.reverse_search.as_mut()
                {
                    reverse.index = (reverse.index + 1).min(count - 1);
                }
            }
            KeyCode::Enter => {
                let accepted = self.reverse_current();
                self.reverse_search = None;
                if let Some(text) = accepted {
                    self.set_composer_text(&text);
                }
            }
            KeyCode::Esc => {
                self.reverse_search = None;
            }
            KeyCode::Backspace => {
                if let Some(reverse) = self.reverse_search.as_mut() {
                    if reverse.query.is_empty() {
                        self.reverse_search = None;
                    } else {
                        reverse.query.pop();
                        reverse.index = 0;
                    }
                }
            }
            KeyCode::Char(ch) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                if let Some(reverse) = self.reverse_search.as_mut() {
                    reverse.query.push(ch);
                    reverse.index = 0;
                }
            }
            _ => {}
        }
        None
    }

    pub(crate) fn recall_history_prev(&mut self) {
        if self.prompt_history.is_empty() {
            return;
        }
        let index = match self.history_index {
            None => self.prompt_history.len() - 1,
            Some(0) => 0,
            Some(current) => current - 1,
        };
        self.history_index = Some(index);
        let text = self.prompt_history[index].clone();
        self.set_composer_text(&text);
    }

    pub(crate) fn recall_history_next(&mut self) {
        match self.history_index {
            Some(current) if current + 1 < self.prompt_history.len() => {
                let index = current + 1;
                self.history_index = Some(index);
                let text = self.prompt_history[index].clone();
                self.set_composer_text(&text);
            }
            Some(_) => {
                self.history_index = None;
                self.composer = new_composer();
            }
            None => {}
        }
    }

    pub fn queued_count(&self) -> usize {
        self.message_queue.len()
    }

    pub fn queued_messages(&self) -> &[String] {
        &self.message_queue
    }

    pub(crate) fn drain_queue(&mut self, event_session: Option<&str>) -> Option<Effect> {
        if self.message_queue.is_empty() {
            return None;
        }
        if self.auth_state.blocks_ui() {
            return None;
        }
        let session_id = self.current_session_id()?;
        if let Some(event_session) = event_session
            && event_session != session_id
        {
            return None;
        }
        if self.session_held(&session_id) {
            return None;
        }
        if self.busy.contains(&session_id) {
            if self.steering {
                return None;
            }
            if !self.permissions.is_empty() {
                return None;
            }
            if self
                .transcript
                .as_ref()
                .map(|transcript| transcript.has_running_tool())
                .unwrap_or(false)
            {
                return None;
            }
            let text = self.message_queue.remove(0);
            self.steering = true;
            return Some(Effect::Steer {
                session_id,
                text,
                model: self.selected_model.clone(),
                agent: self.selected_agent.clone(),
                variant: self.send_variant(),
            });
        }
        let text = self.message_queue.remove(0);
        self.busy.insert(session_id.clone());
        if let Some(transcript) = &mut self.transcript {
            transcript.scroll_to_bottom();
        }
        let mentions = combine_mentions(Vec::new(), &text);
        Some(Effect::SendPrompt {
            session_id,
            text,
            model: self.selected_model.clone(),
            agent: self.selected_agent.clone(),
            variant: self.send_variant(),
            mentions,
        })
    }

    pub(crate) fn retract_queued(&mut self) -> bool {
        if let Some(text) = self.message_queue.pop() {
            self.set_composer_text(&text);
            let count = self.message_queue.len();
            if count > 0 {
                self.toast(format!("Retracted from queue ({count} still queued)"));
            } else {
                self.toast("Retracted from queue");
            }
            true
        } else {
            false
        }
    }

    pub(crate) fn submit_prompt(&mut self) -> Option<Effect> {
        let mut text = self.composer.lines().join("\n").trim().to_string();
        if text.is_empty() {
            self.paste_expansions.clear();
            return None;
        }
        for (placeholder, full) in self.paste_expansions.drain(..) {
            text = text.replacen(&placeholder, &full, 1);
        }
        self.file_query = None;
        self.file_matches.clear();
        self.at_agents.clear();
        self.at_resources.clear();
        if matches!(text.as_str(), "exit" | "quit" | ":q") {
            self.should_quit = true;
            return None;
        }
        if self.auth_state.blocks_ui() {
            self.toast("sign in to start chatting");
            return None;
        }
        if self.is_current_busy() && self.current_session_id().is_some() {
            self.record_history(&text);
            self.composer = new_composer();
            self.pending_attachments.clear();
            self.message_queue.push(text);
            let count = self.message_queue.len();
            self.toast(format!("Queued for next safe turn ({count} in queue)"));
            return None;
        }
        if let Some(rest) = text.strip_prefix('/') {
            let mut parts = rest.splitn(2, char::is_whitespace);
            let name = parts.next().unwrap_or("").to_string();
            let arguments = parts.next().unwrap_or("").to_string();
            self.composer = new_composer();
            let mentions = combine_mentions(std::mem::take(&mut self.pending_attachments), &text);
            return self.slash_dispatch(&name, &arguments, mentions);
        }
        if self.loading.is_some() {
            self.toast("still loading, try again");
            return None;
        }
        if self.hold_blocks_send() {
            self.set_composer_text(&text);
            return None;
        }
        if self.model_send_blocked() {
            return None;
        }
        self.composer = new_composer();
        match self.transcript.as_mut() {
            Some(transcript) => {
                let session_id = transcript.session_id.clone();
                transcript.scroll_to_bottom();
                self.busy.insert(session_id.clone());
                self.record_history(&text);
                let mentions =
                    combine_mentions(std::mem::take(&mut self.pending_attachments), &text);
                Some(Effect::SendPrompt {
                    session_id,
                    text,
                    model: self.selected_model.clone(),
                    agent: self.selected_agent.clone(),
                    variant: self.send_variant(),
                    mentions,
                })
            }
            None => {
                self.pending_prompt = Some(text);
                Some(Effect::CreateSession)
            }
        }
    }
}

#[cfg(test)]
#[path = "composer_undo_tests.rs"]
mod undo_tests;
