use super::*;

impl AppState {
    pub(crate) fn vim_visual_key(&mut self, code: KeyCode) -> Option<Effect> {
        use tui_textarea::CursorMove;
        match code {
            KeyCode::Char('h') | KeyCode::Left => self.composer.move_cursor(CursorMove::Back),
            KeyCode::Char('l') | KeyCode::Right => self.composer.move_cursor(CursorMove::Forward),
            KeyCode::Char('j') | KeyCode::Down => self.composer.move_cursor(CursorMove::Down),
            KeyCode::Char('k') | KeyCode::Up => self.composer.move_cursor(CursorMove::Up),
            KeyCode::Char('w') => self.composer.move_cursor(CursorMove::WordForward),
            KeyCode::Char('b') => self.composer.move_cursor(CursorMove::WordBack),
            KeyCode::Char('0') => self.composer.move_cursor(CursorMove::Head),
            KeyCode::Char('$') => self.composer.move_cursor(CursorMove::End),
            KeyCode::Char('y') => {
                self.composer.copy();
                self.composer.cancel_selection();
                self.vim_visual = false;
            }
            KeyCode::Char('d') | KeyCode::Char('x') => {
                self.composer.cut();
                self.vim_visual = false;
            }
            KeyCode::Esc => {
                self.composer.cancel_selection();
                self.vim_visual = false;
            }
            _ => {}
        }
        None
    }

    pub(crate) fn vim_normal_key(
        &mut self,
        code: KeyCode,
        _modifiers: KeyModifiers,
    ) -> Option<Effect> {
        use tui_textarea::CursorMove;
        if self.vim_visual {
            return self.vim_visual_key(code);
        }
        if code == KeyCode::Char('v') {
            self.vim_pending = None;
            self.composer.start_selection();
            self.vim_visual = true;
            return None;
        }
        if let Some(pending) = self.vim_pending.take() {
            match (pending, code) {
                ('d', KeyCode::Char('d')) => {
                    self.composer.move_cursor(CursorMove::Head);
                    self.composer.delete_line_by_end();
                    self.composer.delete_next_char();
                    return None;
                }
                ('g', KeyCode::Char('g')) => {
                    self.composer.move_cursor(CursorMove::Top);
                    return None;
                }
                _ => {}
            }
        }
        match code {
            KeyCode::Char('h') | KeyCode::Left => self.composer.move_cursor(CursorMove::Back),
            KeyCode::Char('l') | KeyCode::Right => self.composer.move_cursor(CursorMove::Forward),
            KeyCode::Char('j') | KeyCode::Down => self.composer.move_cursor(CursorMove::Down),
            KeyCode::Char('k') | KeyCode::Up => self.composer.move_cursor(CursorMove::Up),
            KeyCode::Char('w') => self.composer.move_cursor(CursorMove::WordForward),
            KeyCode::Char('b') => self.composer.move_cursor(CursorMove::WordBack),
            KeyCode::Char('0') => self.composer.move_cursor(CursorMove::Head),
            KeyCode::Char('$') => self.composer.move_cursor(CursorMove::End),
            KeyCode::Char('G') => self.composer.move_cursor(CursorMove::Bottom),
            KeyCode::Char('i') => self.vim_normal = false,
            KeyCode::Char('a') => {
                self.composer.move_cursor(CursorMove::Forward);
                self.vim_normal = false;
            }
            KeyCode::Char('A') => {
                self.composer.move_cursor(CursorMove::End);
                self.vim_normal = false;
            }
            KeyCode::Char('I') => {
                self.composer.move_cursor(CursorMove::Head);
                self.vim_normal = false;
            }
            KeyCode::Char('o') => {
                self.composer.move_cursor(CursorMove::End);
                self.composer.insert_newline();
                self.vim_normal = false;
            }
            KeyCode::Char('O') => {
                self.composer.move_cursor(CursorMove::Head);
                self.composer.insert_newline();
                self.composer.move_cursor(CursorMove::Up);
                self.vim_normal = false;
            }
            KeyCode::Char('x') => {
                self.composer.delete_next_char();
            }
            KeyCode::Char('D') => {
                self.composer.delete_line_by_end();
            }
            KeyCode::Char('d') => self.vim_pending = Some('d'),
            KeyCode::Char('g') => self.vim_pending = Some('g'),
            KeyCode::Enter => return self.submit_prompt(),
            _ => {}
        }
        None
    }
}
