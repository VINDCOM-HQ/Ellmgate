use super::composer::new_composer;
use super::*;

impl AppState {
    pub(crate) fn shell_key(&mut self, event: &Event) -> Option<Effect> {
        if let Event::Paste(text) = event {
            if let Some(shell) = &self.shell {
                shell.send(text);
            }
            return None;
        }
        let Event::Key(key) = event else {
            return None;
        };
        if key.kind != KeyEventKind::Press {
            return None;
        }
        match key.code {
            KeyCode::Esc => self.shell.take().map(|shell| Effect::CloseShell {
                pty_id: shell.pty_id,
            }),
            KeyCode::Char('d') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                if let Some(shell) = &self.shell {
                    shell.send("\x04");
                }
                None
            }
            KeyCode::Enter => {
                let line = self.composer.lines().join("");
                self.composer = new_composer();
                if let Some(shell) = &self.shell {
                    shell.send(&format!("{line}\n"));
                }
                None
            }
            _ => {
                self.composer.input(event.clone());
                None
            }
        }
    }

    pub(crate) fn submit_shell_command(&mut self) -> Option<Effect> {
        let command = self.composer.lines().join("\n").trim().to_string();
        self.shell_mode = false;
        self.composer = new_composer();
        if command.is_empty() {
            return None;
        }
        if self.auth_state.blocks_ui() {
            self.toast("sign in to start chatting");
            return None;
        }
        let Some(session_id) = self.current_session_id() else {
            self.toast("open a session first");
            return None;
        };
        self.busy.insert(session_id.clone());
        Some(Effect::RunSessionShell {
            session_id,
            command,
            model: self.selected_model.clone(),
            agent: self.selected_agent.clone(),
            variant: self.send_variant(),
        })
    }
}
