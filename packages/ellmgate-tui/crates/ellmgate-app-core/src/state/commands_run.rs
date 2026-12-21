use super::*;
use crate::commands::{self, CommandId};

pub(crate) const DOCS_TOAST: &str =
    "Documentation ships with the repository under packages/webdocs/src/content/docs";

fn flip(flag: &mut bool, on: &'static str, off: &'static str) -> &'static str {
    *flag = !*flag;
    if *flag { on } else { off }
}

impl AppState {
    pub(crate) fn dispatch_command(&mut self, slash: &str) -> Option<Effect> {
        let spec = commands::by_slash(slash)?;
        self.run_command(spec.id, "")
    }

    pub fn run_command(&mut self, id: CommandId, args: &str) -> Option<Effect> {
        tracing::debug!(command = ?id, "tui: command dispatched");
        match id {
            CommandId::New => Some(Effect::CreateSession),
            CommandId::Resume => {
                self.open_session_switcher();
                None
            }
            CommandId::Rename => self.prompt_rename(),
            CommandId::Delete => self.confirm_delete_session(),
            CommandId::Fork => {
                self.open_fork_picker();
                None
            }
            CommandId::Background => {
                if self.current_session_id().is_some() {
                    self.transcript = None;
                    self.focus = Focus::Sessions;
                    self.toast("running in background");
                }
                None
            }
            CommandId::Recover => Some(Effect::LoadList(ListKind::Recovery)),
            CommandId::Branches => {
                self.open_branch_tree();
                None
            }
            CommandId::Parent => self.go_to_parent(),
            CommandId::NextSubagent => self.cycle_sibling(true),
            CommandId::PrevSubagent => self.cycle_sibling(false),
            CommandId::Tasks => self.open_tasks_picker(),
            CommandId::Waiting => self.open_waiting(),
            CommandId::Cost => {
                self.open_cost_details();
                None
            }
            CommandId::Improve => self.start_improvement(args),
            CommandId::Lessons => Some(Effect::LoadList(ListKind::Lessons)),
            CommandId::ClearLessons => {
                self.confirm_clear_lessons();
                None
            }
            CommandId::Kill => {
                self.open_kill_agents_picker();
                None
            }
            CommandId::Processes => self.open_background_processes(),
            CommandId::Share => self.open_share_dialog(),
            CommandId::Exports => self.open_exports_panel(),
            CommandId::Interrupt => self.interrupt_turn(),
            CommandId::Compact => self.compact_session(),
            CommandId::Undo => self.undo(),
            CommandId::Redo => {
                let session_id = self.current_session_id()?;
                self.loading = Some(session_id.clone());
                self.pending.clear();
                Some(Effect::UnrevertSession { session_id })
            }
            CommandId::Revert => {
                self.open_revert_picker();
                None
            }
            CommandId::Checkpoint => self.prompt_checkpoint(),
            CommandId::Rewind => self
                .current_session_id()
                .map(|session_id| Effect::LoadCheckpoints { session_id }),
            CommandId::Timeline => {
                self.open_timeline_picker();
                None
            }
            CommandId::JumpUser => {
                if let Some(transcript) = &mut self.transcript
                    && transcript.jump_to_last_user_message()
                {
                    self.focus = Focus::Transcript;
                }
                None
            }
            CommandId::NextMessage => self.step_message(1),
            CommandId::PrevMessage => self.step_message(-1),
            CommandId::Context => {
                self.open_context_preview();
                None
            }
            CommandId::Copy => self.copy_last_reply(),
            CommandId::CopyAll => {
                let markdown = self.transcript.as_ref()?.to_markdown();
                self.last_copy_frame = Some(self.spinner_frame);
                self.toast("copying transcript");
                Some(Effect::CopyToClipboard { text: markdown })
            }
            CommandId::Export => {
                let transcript = self.transcript.as_ref()?;
                let short: String = transcript.session_id.chars().take(12).collect();
                let path =
                    crate::scratch_files::new_scratch_path(&format!("ellmgate-{short}"), "md")?
                        .to_string_lossy()
                        .to_string();
                self.overlay = Some(Overlay::Export(ExportState::new(path)));
                None
            }
            CommandId::Select => {
                if let Some(transcript) = &mut self.transcript {
                    transcript.request_selection_mode();
                    self.focus = Focus::Transcript;
                    self.toast("select: j/k/g/G move · y or Enter copies · Esc cancels");
                }
                None
            }
            CommandId::Draft => {
                self.save_draft(args);
                None
            }
            CommandId::Drafts => {
                self.open_drafts();
                None
            }
            CommandId::History => {
                self.open_history_search();
                None
            }
            CommandId::Editor => {
                self.editor_request = Some(self.composer.lines().join("\n"));
                None
            }
            CommandId::PasteImage => {
                self.attach_clipboard_image(true);
                None
            }
            CommandId::Shell => match self.shell.take() {
                Some(shell) => Some(Effect::CloseShell {
                    pty_id: shell.pty_id,
                }),
                None => Some(Effect::OpenShell),
            },
            CommandId::Vim => {
                self.vim_enabled = !self.vim_enabled;
                self.vim_normal = self.vim_enabled;
                self.vim_visual = false;
                self.vim_pending = None;
                self.toast(if self.vim_enabled {
                    "vim mode on (Esc for normal)"
                } else {
                    "vim mode off"
                });
                None
            }
            CommandId::Model => {
                self.open_model_picker();
                None
            }
            CommandId::NextModel => self.cycle_model(1),
            CommandId::PrevModel => self.cycle_model(-1),
            CommandId::Variant => {
                self.variant_cycle();
                None
            }
            CommandId::Mode => {
                self.cycle_mode(1);
                None
            }
            CommandId::Plan => {
                if self.selected_agent.as_deref() == Some("plan") {
                    self.selected_agent = None;
                    self.toast("build mode");
                } else {
                    self.selected_agent = Some(String::from("plan"));
                    self.toast("plan mode");
                }
                None
            }
            CommandId::Agents => Some(Effect::LoadList(ListKind::Agents)),
            CommandId::Skills => Some(Effect::LoadList(ListKind::Skills)),
            CommandId::Mcp => self.open_mcp_panel(),
            CommandId::Memory => Some(Effect::LoadList(ListKind::Memory)),
            CommandId::Theme => {
                self.open_theme_picker();
                None
            }
            CommandId::Appearance => {
                let target = if self.theme.is_light() {
                    "dusk"
                } else {
                    "light"
                };
                self.preview_theme(target);
                self.prefs.theme = Some(self.theme_name.clone());
                self.toast(format!("Appearance: {}", self.theme_name));
                Some(self.save_prefs_effect())
            }
            CommandId::HighContrast => {
                let target = if self.theme_name == "contrast" {
                    "dusk"
                } else {
                    "contrast"
                };
                self.preview_theme(target);
                self.animations_enabled = self.theme_name != "contrast";
                self.prefs.theme = Some(self.theme_name.clone());
                self.toast(if self.theme_name == "contrast" {
                    "high-contrast mode on (reduced motion)"
                } else {
                    "high-contrast mode off"
                });
                Some(self.save_prefs_effect())
            }
            CommandId::Sidebar => {
                self.sidebar_initialized = true;
                let text = flip(&mut self.show_sidebar, "sidebar shown", "sidebar hidden");
                self.toast(text);
                None
            }
            CommandId::Todos => {
                self.open_todos_picker();
                None
            }
            CommandId::Details => {
                let text = flip(
                    &mut self.show_tool_details,
                    "tool details shown",
                    "tool details hidden",
                );
                self.toast_and_redraw(text)
            }
            CommandId::Thinking => {
                let text = flip(
                    &mut self.show_thinking,
                    "reasoning shown",
                    "reasoning hidden",
                );
                self.toast_and_redraw(text)
            }
            CommandId::DiffWrap => {
                let text = flip(
                    &mut self.diff_wrap,
                    "diff word-wrap on",
                    "diff word-wrap off",
                );
                self.toast_and_redraw(text)
            }
            CommandId::Conceal => {
                let text = flip(
                    &mut self.conceal_code,
                    "code markers hidden",
                    "code markers shown",
                );
                self.toast_and_redraw(text)
            }
            CommandId::Timestamps => {
                let text = flip(
                    &mut self.show_timestamps,
                    "timestamps shown",
                    "timestamps hidden",
                );
                self.toast(text);
                None
            }
            CommandId::Scrollbar => {
                let text = flip(
                    &mut self.show_scrollbar,
                    "scrollbar shown",
                    "scrollbar hidden",
                );
                self.toast(text);
                None
            }
            CommandId::Animations => {
                let text = flip(
                    &mut self.animations_enabled,
                    "animations on",
                    "animations off",
                );
                self.toast(text);
                None
            }
            CommandId::Accessibility => {
                let text = flip(
                    &mut self.accessibility,
                    "screen-reader mode on",
                    "screen-reader mode off",
                );
                self.toast(text);
                None
            }
            CommandId::TerminalTitle => {
                let text = flip(
                    &mut self.terminal_title,
                    "terminal title on",
                    "terminal title off",
                );
                self.toast(text);
                None
            }
            CommandId::Statusline => {
                self.open_status_config();
                None
            }
            CommandId::Mouse => {
                let text = flip(
                    &mut self.mouse_capture_enabled,
                    "mouse capture on: drag to select, right-click or Ctrl+C to copy; wheel scrolls",
                    "mouse capture off: drag to select natively; the wheel scrolls the terminal",
                );
                self.toast(text);
                Some(Effect::SetMouseCapture(self.mouse_capture_enabled))
            }
            CommandId::Notifications => {
                self.open_notifications();
                None
            }
            CommandId::Commands => {
                self.open_command_palette();
                None
            }
            CommandId::Keys => {
                self.overlay = Some(Overlay::Keys);
                None
            }
            CommandId::Help => {
                self.overlay = Some(Overlay::Help);
                None
            }
            CommandId::Status => Some(Effect::LoadList(ListKind::Status)),
            CommandId::Debug => {
                self.open_debug();
                None
            }
            CommandId::Docs => {
                self.toast(DOCS_TOAST);
                None
            }
            CommandId::Logout => self.sign_out_user(),
            CommandId::Suspend => {
                if cfg!(unix) && self.shell.is_none() {
                    self.should_suspend = true;
                } else if !cfg!(unix) {
                    self.toast("suspend is not available on Windows");
                }
                None
            }
            CommandId::Exit => {
                self.should_quit = true;
                None
            }
        }
    }

    fn save_prefs_effect(&self) -> Effect {
        Effect::SavePrefs {
            contents: crate::prefs::serialize(&self.prefs),
        }
    }

    fn toast_and_redraw(&mut self, text: &'static str) -> Option<Effect> {
        if let Some(transcript) = &mut self.transcript {
            transcript.clear_cache();
        }
        self.toast(text);
        None
    }

    fn step_message(&mut self, direction: i32) -> Option<Effect> {
        if let Some(transcript) = &mut self.transcript {
            transcript.step_message(direction);
            self.focus = Focus::Transcript;
        }
        None
    }

    pub(crate) fn interrupt_turn(&mut self) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        self.busy.remove(&session_id);
        self.toast("interrupting");
        Some(Effect::AbortSession { session_id })
    }

    fn compact_session(&mut self) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        match &self.selected_model {
            Some((provider, model)) => Some(Effect::SummarizeSession {
                session_id,
                provider: provider.clone(),
                model: model.clone(),
            }),
            None => {
                self.last_event = Some(String::from("select a model first (/model)"));
                None
            }
        }
    }

    fn copy_last_reply(&mut self) -> Option<Effect> {
        match self
            .transcript
            .as_ref()
            .and_then(|transcript| transcript.last_assistant_text())
        {
            Some(text) => {
                self.last_copy_frame = Some(self.spinner_frame);
                self.toast("copying message");
                Some(Effect::CopyToClipboard { text })
            }
            None => {
                self.toast("no assistant message to copy");
                None
            }
        }
    }

    fn prompt_rename(&mut self) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        let input = self.session_title(&session_id);
        self.overlay = Some(Overlay::Prompt(PromptState {
            title: String::from("rename session"),
            hint: String::from("Enter save · Esc cancel"),
            input,
            action: PromptAction::RenameSession { session_id },
        }));
        None
    }

    fn confirm_delete_session(&mut self) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        let title = self.session_title(&session_id);
        self.overlay = Some(Overlay::Confirm(ConfirmState {
            title: String::from("delete session"),
            body: format!("Permanently delete \"{title}\"? This cannot be undone."),
            selected_yes: false,
            action: ConfirmAction::DeleteSession { session_id },
        }));
        None
    }

    fn prompt_checkpoint(&mut self) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        let Some(message_id) = self.last_user_message_id() else {
            self.toast("nothing to checkpoint");
            return None;
        };
        self.overlay = Some(Overlay::Prompt(PromptState {
            title: String::from("name this checkpoint"),
            hint: String::from("Enter save · Esc cancel"),
            input: String::new(),
            action: PromptAction::CreateCheckpoint {
                session_id,
                message_id,
            },
        }));
        None
    }

    pub(crate) fn attach_clipboard_image(&mut self, report_missing: bool) -> bool {
        match crate::clipboard::read_clipboard_image() {
            Some(path) => {
                let path_str = path.to_string_lossy().to_string();
                if !self.pending_attachments.contains(&path_str) {
                    self.pending_attachments.push(path_str);
                }
                self.composer.insert_str("[image] ");
                self.toast("attached image from clipboard");
                true
            }
            None => {
                if report_missing {
                    self.toast("no image in the clipboard");
                }
                false
            }
        }
    }

    pub(crate) fn open_history_search(&mut self) {
        if self.shell.is_some() {
            return;
        }
        self.focus = Focus::Composer;
        self.file_query = None;
        self.file_matches.clear();
        self.at_agents.clear();
        self.at_resources.clear();
        self.slash_query = None;
        self.slash_matches.clear();
        self.reverse_search = Some(ReverseSearch::default());
    }

    pub(crate) fn cycle_mode(&mut self, direction: i32) {
        if self.mode_agents().len() < 2 {
            self.toast("no other modes are available");
            return;
        }
        self.cycle_agent(direction);
    }

    pub(crate) fn is_default_agent(&self, name: &str) -> bool {
        self.agents
            .iter()
            .any(|agent| agent.name == name && agent.is_default == Some(true))
    }

    pub fn default_agent(&self) -> Option<&str> {
        self.agents
            .iter()
            .find(|agent| agent.is_default == Some(true))
            .map(|agent| agent.name.as_str())
    }

    pub(crate) fn mode_agents(&self) -> Vec<String> {
        self.agents
            .iter()
            .filter(|agent| agent.mode != AgentMode::Subagent && agent.hidden != Some(true))
            .map(|agent| agent.name.clone())
            .collect()
    }
}

#[cfg(test)]
#[path = "dialogs_tests.rs"]
mod tests;
