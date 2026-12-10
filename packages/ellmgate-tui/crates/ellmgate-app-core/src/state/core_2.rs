use super::*;

impl AppState {
    pub(super) fn on_input(&mut self, event: Event) -> Option<Effect> {
        let transcript_available = self.fatal.is_none()
            && self.shell.is_none()
            && self.overlay.is_none()
            && self.questions.is_empty()
            && self.permissions.is_empty()
            && self.reverse_search.is_none()
            && !self.auth_state.blocks_ui()
            && !self.config_state.blocks_ui();
        if matches!(event, Event::Resize(..)) {
            if let Some(transcript) = &mut self.transcript {
                transcript.set_viewport_area(ratatui::layout::Rect::default());
            }
            return None;
        }
        if let Event::Mouse(mouse) = &event {
            if transcript_available
                && self.mouse_capture_enabled
                && mouse.kind == MouseEventKind::Down(MouseButton::Right)
                && self.transcript.as_ref().is_some_and(|transcript| {
                    transcript.selection_active() && transcript.contains_mouse(*mouse)
                })
            {
                self.quit_armed = false;
                return self.commit_selection();
            }
            if transcript_available
                && self.mouse_capture_enabled
                && let Some(transcript) = &mut self.transcript
            {
                transcript.handle_mouse(*mouse);
            }
            return None;
        }
        if transcript_available
            && self
                .transcript
                .as_ref()
                .is_some_and(|transcript| transcript.selection_active())
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && matches!(key.code, KeyCode::Char('c' | 'C'))
            && key.modifiers.contains(KeyModifiers::CONTROL)
        {
            self.quit_armed = false;
            return self.commit_selection();
        }
        if transcript_available
            && self.focus != Focus::Transcript
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && key.code == KeyCode::Esc
            && let Some(transcript) = &mut self.transcript
            && transcript.selection_active()
        {
            transcript.exit_selection_mode();
            self.toast("selection cancelled");
            return None;
        }

        let carried_pending = self.vim_pending.take();

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && key.code == KeyCode::Char('c')
            && key.modifiers.contains(KeyModifiers::CONTROL)
        {
            return self.ctrl_c();
        }

        if self.fatal.is_some() {
            if let Event::Key(key) = &event
                && key.kind == KeyEventKind::Press
                && matches!(key.code, KeyCode::Char('q') | KeyCode::Esc)
            {
                self.should_quit = true;
            }
            return None;
        }

        if self.focus == Focus::Sessions
            && self.overlay.is_none()
            && self.questions.is_empty()
            && self.permissions.is_empty()
            && !self.policy_hold_shown()
            && self.reverse_search.is_none()
            && !self.auth_state.blocks_ui()
            && !self.config_state.blocks_ui()
            && let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && matches!(key.code, KeyCode::Esc | KeyCode::Char('q'))
        {
            if self.quit_armed {
                self.should_quit = true;
            } else {
                self.quit_armed = true;
                self.toast("press esc or q again to quit · i to go back to the composer");
            }
            return None;
        }

        let quit_was_armed = self.quit_armed;
        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
        {
            self.quit_armed = false;
            if key.code != KeyCode::Esc {
                self.rewind_armed = false;
            }
        }

        if self.auth_state.blocks_ui() {
            if self.overlay.is_some() {
                return self.overlay_key(&event);
            }
            return None;
        }

        if self.config_state.blocks_ui() {
            if let Event::Key(key) = &event
                && key.kind == KeyEventKind::Press
            {
                return self.config_gate_key(key.code);
            }
            return None;
        }

        if !self.permissions.is_empty() {
            if let Event::Key(key) = &event
                && key.kind == KeyEventKind::Press
            {
                return self.permission_key(key.code);
            }
            return None;
        }

        if !self.questions.is_empty() {
            if let Event::Key(key) = &event
                && key.kind == KeyEventKind::Press
            {
                return self.question_key(key.code);
            }
            return None;
        }

        if self.policy_hold_shown() {
            if let Event::Key(key) = &event
                && key.kind == KeyEventKind::Press
            {
                return self.policy_hold_key(key.code);
            }
            return None;
        }

        if self.overlay.is_none() && self.model_availability_shown() {
            if let Event::Key(key) = &event
                && key.kind == KeyEventKind::Press
            {
                return self.model_availability_key(key.code);
            }
            return None;
        }

        if self.overlay.is_some() {
            return self.overlay_key(&event);
        }

        if self.reverse_search.is_some() {
            return self.reverse_search_key(&event);
        }

        if self.shell.is_some() {
            return self.shell_key(&event);
        }

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && !self.slash_popup_active()
            && !self.file_popup_active()
            && let Some(spec) = crate::commands::by_key(key.code, key.modifiers)
        {
            return self.run_command(spec.id, "");
        }

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && key.code == KeyCode::Char('d')
            && key.modifiers.contains(KeyModifiers::CONTROL)
            && self.focus == Focus::Composer
            && !self.composer_has_text()
        {
            if quit_was_armed {
                self.should_quit = true;
            } else {
                self.quit_armed = true;
                self.toast("press Ctrl+D again to quit");
            }
            return None;
        }

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && matches!(key.code, KeyCode::Tab | KeyCode::BackTab)
            && self.focus == Focus::Composer
            && !self.file_popup_active()
            && !self.slash_popup_active()
        {
            let direction = if key.code == KeyCode::BackTab { -1 } else { 1 };
            self.cycle_mode(direction);
            return None;
        }

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && matches!(key.code, KeyCode::PageUp | KeyCode::PageDown)
            && self.focus == Focus::Composer
            && let Some(transcript) = &mut self.transcript
        {
            if key.code == KeyCode::PageUp {
                transcript.scroll_up(TRANSCRIPT_PAGE_LINES);
            } else {
                transcript.scroll_down(TRANSCRIPT_PAGE_LINES);
            }
            return None;
        }

        if let Event::Key(key) = &event
            && key.kind == KeyEventKind::Press
            && key.code == KeyCode::Tab
            && self.focus != Focus::Composer
        {
            self.cycle_focus();
            return None;
        }

        match self.focus {
            Focus::Composer => {
                self.vim_pending = carried_pending;
                self.composer_input(event)
            }
            Focus::Sessions => match event {
                Event::Key(key) if key.kind == KeyEventKind::Press => self.sessions_key(key.code),
                _ => None,
            },
            Focus::Transcript => match event {
                Event::Key(key) if key.kind == KeyEventKind::Press => self.transcript_key(key.code),
                _ => None,
            },
        }
    }

    fn ctrl_c(&mut self) -> Option<Effect> {
        self.rewind_armed = false;
        if let Some(shell) = &self.shell {
            shell.send("\x03");
            return None;
        }
        let composer_reachable = self.fatal.is_none()
            && self.overlay.is_none()
            && self.questions.is_empty()
            && self.permissions.is_empty()
            && self.reverse_search.is_none()
            && !self.auth_state.blocks_ui()
            && !self.config_state.blocks_ui();
        if composer_reachable {
            if self.focus == Focus::Composer && self.composer_has_text() {
                self.quit_armed = false;
                let text = self.composer.lines().join("\n").trim().to_string();
                self.record_history(&text);
                self.clear_composer();
                return None;
            }
            if self.is_current_busy() {
                self.quit_armed = false;
                return self.interrupt_turn();
            }
        }
        if self.quit_armed {
            self.should_quit = true;
        } else {
            self.quit_armed = true;
            self.toast("press Ctrl+C again to quit");
        }
        None
    }
}

#[cfg(test)]
#[path = "keys_tests.rs"]
mod keys_tests;
