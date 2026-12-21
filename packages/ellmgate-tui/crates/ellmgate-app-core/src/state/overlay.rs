use super::pickers::picker_nav_code;
use super::*;

impl AppState {
    pub(crate) fn overlay_paste(&mut self, text: &str) {
        let normalized = text.replace(['\r', '\n'], "");
        if matches!(self.overlay, Some(Overlay::Login(_))) {
            self.local_login_paste(&normalized);
            return;
        }
        match self.overlay.as_mut() {
            Some(Overlay::Prompt(state)) => state.input.push_str(&normalized),
            Some(Overlay::Sessions(picker))
            | Some(Overlay::Models(picker))
            | Some(Overlay::Commands(picker))
            | Some(Overlay::Revert(picker))
            | Some(Overlay::Checkpoints(picker)) => {
                for ch in normalized.chars() {
                    picker.push_char(ch);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn overlay_key(&mut self, event: &Event) -> Option<Effect> {
        if let Event::Paste(text) = event {
            self.overlay_paste(text);
            return None;
        }
        let Event::Key(key) = event else {
            return None;
        };
        if key.kind != KeyEventKind::Press {
            return None;
        }

        if matches!(self.overlay, Some(Overlay::Mcp(_))) {
            return self.mcp_key(key);
        }

        if matches!(self.overlay, Some(Overlay::Lesson(_))) {
            return self.lesson_key(key.code);
        }

        if self.lessons_list_key(key) {
            return None;
        }

        if matches!(
            self.overlay,
            Some(Overlay::Share(_)) | Some(Overlay::Exports(_))
        ) {
            return self.session_export_key(picker_nav_code(key));
        }

        if matches!(self.overlay, Some(Overlay::Login(_))) {
            return self.login_key(key.code);
        }

        if matches!(
            self.overlay,
            Some(Overlay::Help) | Some(Overlay::Keys) | Some(Overlay::Info { .. })
        ) {
            if matches!(
                key.code,
                KeyCode::Esc | KeyCode::Char('q') | KeyCode::Char('?')
            ) {
                self.overlay = None;
            }
            return None;
        }

        if matches!(self.overlay, Some(Overlay::Themes { .. })) {
            let outcome = match self.overlay.as_mut() {
                Some(Overlay::Themes { picker, .. }) => picker.handle_key(picker_nav_code(key)),
                _ => PickerOutcome::Idle,
            };
            match outcome {
                PickerOutcome::Idle => {
                    let selected = match self.overlay.as_ref() {
                        Some(Overlay::Themes { picker, .. }) => picker.selected_id(),
                        _ => None,
                    };
                    if let Some(name) = selected {
                        self.preview_theme(&name);
                    }
                    return None;
                }
                PickerOutcome::Close => {
                    if let Some(Overlay::Themes { original_name, .. }) = self.overlay.take() {
                        self.theme = Theme::named(&original_name).unwrap_or_default();
                        self.theme_name = original_name;
                    }
                    return None;
                }
                PickerOutcome::Choose(name) => {
                    self.overlay = None;
                    if let Some(name) = name {
                        self.preview_theme(&name);
                        self.prefs.theme = Some(self.theme_name.clone());
                        self.toast(format!("theme: {}", self.theme_name));
                        return Some(Effect::SavePrefs {
                            contents: crate::prefs::serialize(&self.prefs),
                        });
                    }
                    return None;
                }
            }
        }

        if let Some(Overlay::Export(state)) = self.overlay.as_mut() {
            match key.code {
                KeyCode::Esc => {
                    self.overlay = None;
                    return None;
                }
                KeyCode::Tab | KeyCode::Down | KeyCode::Up => {
                    state.next_field();
                    return None;
                }
                KeyCode::Char(' ') if state.field != 0 => {
                    state.toggle();
                    return None;
                }
                KeyCode::Backspace if state.field == 0 => {
                    state.filename.pop();
                    return None;
                }
                KeyCode::Char(c) if state.field == 0 => {
                    state.filename.push(c);
                    return None;
                }
                KeyCode::Enter => {
                    if let Some(Overlay::Export(state)) = self.overlay.take() {
                        let markdown = self.transcript.as_ref()?.to_markdown_with(
                            state.include_tools,
                            state.include_reasoning,
                            state.include_metadata,
                        );
                        let path = if state.open_without_saving {
                            crate::scratch_files::new_scratch_path("ellmgate-export", "md")?
                                .to_string_lossy()
                                .to_string()
                        } else {
                            state.filename
                        };
                        return Some(Effect::ExportTranscript {
                            path,
                            markdown,
                            open_after: true,
                        });
                    }
                    return None;
                }
                _ => return None,
            }
        }

        if let Some(Overlay::Prompt(state)) = self.overlay.as_mut() {
            match key.code {
                KeyCode::Esc => {
                    self.overlay = None;
                    return None;
                }
                KeyCode::Backspace => {
                    state.input.pop();
                    return None;
                }
                KeyCode::Char(c) => {
                    state.input.push(c);
                    return None;
                }
                KeyCode::Enter => {
                    if let Some(Overlay::Prompt(state)) = self.overlay.take() {
                        return self.submit_prompt_action(state);
                    }
                    return None;
                }
                _ => return None,
            }
        }

        if let Some(Overlay::Confirm(state)) = self.overlay.as_mut() {
            match key.code {
                KeyCode::Char('n') | KeyCode::Char('N') | KeyCode::Esc => {
                    self.overlay = None;
                    return None;
                }
                KeyCode::Left | KeyCode::Right | KeyCode::Tab => {
                    state.selected_yes = !state.selected_yes;
                    return None;
                }
                KeyCode::Char('y') | KeyCode::Char('Y') => {
                    if let Some(Overlay::Confirm(state)) = self.overlay.take() {
                        return self.confirm_action(state.action);
                    }
                    return None;
                }
                KeyCode::Enter => {
                    if let Some(Overlay::Confirm(state)) = self.overlay.take()
                        && state.selected_yes
                    {
                        return self.confirm_action(state.action);
                    }
                    return None;
                }
                _ => return None,
            }
        }

        if let Some(Overlay::Sessions(picker)) = self.overlay.as_ref() {
            let is_rename = key.code == KeyCode::F(2);
            let is_delete =
                key.code == KeyCode::Char('d') && key.modifiers.contains(KeyModifiers::CONTROL);
            if (is_rename || is_delete)
                && let Some(session_id) = picker.selected_id()
            {
                if is_rename {
                    let input = self.session_title(&session_id);
                    self.overlay = Some(Overlay::Prompt(PromptState {
                        title: String::from("rename session"),
                        hint: String::from("Enter save · Esc cancel"),
                        input,
                        action: PromptAction::RenameSession { session_id },
                    }));
                } else {
                    let title = self.session_title(&session_id);
                    self.overlay = Some(Overlay::Confirm(ConfirmState {
                        title: String::from("delete session"),
                        body: format!("Permanently delete \"{title}\"? This cannot be undone."),
                        selected_yes: false,
                        action: ConfirmAction::DeleteSession { session_id },
                    }));
                }
                return None;
            }
        }

        if matches!(self.overlay, Some(Overlay::Models(_)))
            && key.code == KeyCode::Char('f')
            && key.modifiers.contains(KeyModifiers::CONTROL)
        {
            let (selected, query) = match self.overlay.as_ref() {
                Some(Overlay::Models(picker)) => (picker.selected_id(), picker.query.clone()),
                _ => (None, String::new()),
            };
            if let Some(id) = selected
                && let Some((provider, model)) = id.split_once('\u{1f}')
            {
                let provider = provider.to_string();
                let model = model.to_string();
                self.prefs.toggle_favorite(&provider, &model);
                self.open_model_picker();
                if let Some(Overlay::Models(picker)) = self.overlay.as_mut() {
                    picker.restore(query, &id);
                }
                return Some(Effect::SavePrefs {
                    contents: crate::prefs::serialize(&self.prefs),
                });
            }
            return None;
        }

        if let Some(Overlay::List {
            kind: ListKind::Drafts,
            picker,
        }) = self.overlay.as_ref()
            && key.code == KeyCode::Char('d')
            && key.modifiers.contains(KeyModifiers::CONTROL)
            && let Some(id) = picker.selected_id()
            && let Ok(index) = id.parse::<usize>()
            && index < self.saved_drafts.len()
        {
            self.saved_drafts.remove(index);
            self.drafts_dirty = true;
            if self.saved_drafts.is_empty() {
                self.overlay = None;
                self.toast("No saved drafts");
            } else {
                self.open_drafts();
            }
            return None;
        }

        if let Some(Overlay::List {
            kind: ListKind::Memory,
            picker,
        }) = self.overlay.as_ref()
            && key.code == KeyCode::Char('d')
            && key.modifiers.contains(KeyModifiers::CONTROL)
            && let Some(id) = picker.selected_id()
        {
            self.overlay = Some(Overlay::Confirm(ConfirmState {
                title: String::from("forget memory"),
                body: String::from("Forget this memory? This cannot be undone."),
                selected_yes: false,
                action: ConfirmAction::ForgetMemory { id },
            }));
            return None;
        }

        if let Some(Overlay::Checkpoints(picker)) = self.overlay.as_ref()
            && key.code == KeyCode::Char('d')
            && key.modifiers.contains(KeyModifiers::CONTROL)
            && let Some(checkpoint_id) = picker.selected_id()
            && let Some(session_id) = self.current_session_id()
        {
            self.overlay = Some(Overlay::Confirm(ConfirmState {
                title: String::from("delete checkpoint"),
                body: String::from("Remove this checkpoint? This cannot be undone."),
                selected_yes: false,
                action: ConfirmAction::DeleteCheckpoint {
                    session_id,
                    checkpoint_id,
                },
            }));
            return None;
        }

        let code = picker_nav_code(key);
        let outcome = match self.overlay.as_mut() {
            Some(Overlay::Sessions(picker))
            | Some(Overlay::Models(picker))
            | Some(Overlay::Commands(picker))
            | Some(Overlay::Revert(picker))
            | Some(Overlay::Fork(picker))
            | Some(Overlay::Checkpoints(picker))
            | Some(Overlay::Tasks(picker))
            | Some(Overlay::Timeline(picker))
            | Some(Overlay::Todos(picker))
            | Some(Overlay::List { picker, .. }) => picker.handle_key(code),
            _ => PickerOutcome::Idle,
        };

        match outcome {
            PickerOutcome::Idle => None,
            PickerOutcome::Close => {
                self.overlay = None;
                None
            }
            PickerOutcome::Choose(chosen) => match (self.overlay.take(), chosen) {
                (Some(Overlay::Sessions(_)), Some(id)) => self.open_session(id),
                (Some(Overlay::Tasks(_)), Some(id)) => self.open_session(id),
                (Some(Overlay::Checkpoints(_)), Some(checkpoint_id)) => {
                    let session_id = self.current_session_id()?;
                    self.overlay = Some(Overlay::Confirm(ConfirmState {
                        title: String::from("restore checkpoint"),
                        body: String::from("Restore this checkpoint? Files will be overwritten."),
                        selected_yes: false,
                        action: ConfirmAction::RestoreCheckpoint {
                            session_id,
                            checkpoint_id,
                        },
                    }));
                    None
                }
                (Some(Overlay::Models(_)), Some(id)) => self.set_model(&id),
                (Some(Overlay::Commands(_)), Some(id)) => self.dispatch_command(&id),
                (Some(Overlay::Revert(_)), Some(message_id)) => {
                    let session_id = self.current_session_id()?;
                    self.loading = Some(session_id.clone());
                    self.pending.clear();
                    Some(Effect::RevertSession {
                        session_id,
                        message_id,
                    })
                }
                (Some(Overlay::Fork(_)), Some(message_id)) => {
                    let session_id = self.current_session_id()?;
                    self.toast("forking session");
                    Some(Effect::ForkSession {
                        session_id,
                        message_id: Some(message_id),
                    })
                }
                (Some(Overlay::Timeline(_)), Some(message_id)) => {
                    if let Some(transcript) = &mut self.transcript {
                        transcript.scroll_to_message(&message_id);
                    }
                    self.focus = Focus::Transcript;
                    None
                }
                (
                    Some(Overlay::List {
                        kind: ListKind::BackgroundProcesses,
                        picker,
                    }),
                    Some(id),
                ) => {
                    let label = picker
                        .items
                        .iter()
                        .find(|item| item.id == id)
                        .map(|item| item.label.clone());
                    self.confirm_stop_background_process(id, label)
                }
                (
                    Some(Overlay::List {
                        kind: ListKind::Lessons,
                        picker,
                    }),
                    Some(id),
                ) => {
                    let note = picker
                        .items
                        .iter()
                        .find(|item| item.id == id)
                        .map(|item| item.label.clone())
                        .unwrap_or_default();
                    self.choose_lesson_row(&id, note)
                }
                (Some(Overlay::List { kind, .. }), Some(id)) => self.list_choose(kind, id),
                _ => None,
            },
        }
    }
}
