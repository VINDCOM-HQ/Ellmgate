use super::*;

impl AppState {
    pub(crate) fn transcript_key(&mut self, code: KeyCode) -> Option<Effect> {
        if matches!(&self.transcript, Some(transcript) if transcript.selection_active()) {
            return self.selection_key(code);
        }
        match code {
            KeyCode::Char('q') => {
                self.should_quit = true;
                return None;
            }
            KeyCode::Esc => {
                self.focus = Focus::Sessions;
                return None;
            }
            KeyCode::Char('i') => {
                if self.transcript.is_some() {
                    self.focus = Focus::Composer;
                }
                return None;
            }
            KeyCode::Char('?') => {
                self.overlay = Some(Overlay::Help);
                return None;
            }
            _ => {}
        }
        if let Some(transcript) = &mut self.transcript {
            match code {
                KeyCode::Down | KeyCode::Char('j') => transcript.scroll_down(1),
                KeyCode::Up | KeyCode::Char('k') => transcript.scroll_up(1),
                KeyCode::PageDown => transcript.scroll_down(10),
                KeyCode::PageUp => transcript.scroll_up(10),
                KeyCode::Char('d') => transcript.scroll_down(5),
                KeyCode::Char('u') => transcript.scroll_up(5),
                KeyCode::Char('G') | KeyCode::End => transcript.scroll_to_bottom(),
                KeyCode::Char('g') | KeyCode::Home => transcript.scroll_to_top(),
                _ => {}
            }
        }
        None
    }

    pub(crate) fn selection_key(&mut self, code: KeyCode) -> Option<Effect> {
        let Some(transcript) = &mut self.transcript else {
            return None;
        };
        match code {
            KeyCode::Esc | KeyCode::Char('q') => {
                transcript.exit_selection_mode();
                self.toast("selection cancelled");
                None
            }
            KeyCode::Down | KeyCode::Char('j') => {
                transcript.selection_move(1);
                None
            }
            KeyCode::Up | KeyCode::Char('k') => {
                transcript.selection_move(-1);
                None
            }
            KeyCode::PageDown => {
                transcript.selection_move(10);
                None
            }
            KeyCode::PageUp => {
                transcript.selection_move(-10);
                None
            }
            KeyCode::Char('d') => {
                transcript.selection_move(5);
                None
            }
            KeyCode::Char('u') => {
                transcript.selection_move(-5);
                None
            }
            KeyCode::Char('G') | KeyCode::End => {
                transcript.selection_move_to_bottom();
                None
            }
            KeyCode::Char('g') | KeyCode::Home => {
                transcript.selection_move_to_top();
                None
            }
            KeyCode::Char('y') | KeyCode::Enter => self.commit_selection(),
            _ => None,
        }
    }

    pub(crate) fn commit_selection(&mut self) -> Option<Effect> {
        let transcript = self.transcript.as_mut()?;
        let text = transcript.selected_text();
        transcript.exit_selection_mode();
        let text = text?;
        if text.is_empty() {
            self.toast("no text selected");
            return None;
        }
        self.last_copy_frame = Some(self.spinner_frame);
        self.toast("copying selection");
        Some(Effect::CopyToClipboard { text })
    }
}
