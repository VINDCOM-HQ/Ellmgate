use super::*;

impl AppState {
    pub(super) fn toast(&mut self, text: impl Into<String>) {
        self.toast = Some(Toast {
            text: text.into(),
            ticks_left: TOAST_TICKS,
        });
    }

    pub(super) fn notify(&mut self, text: impl Into<String>) {
        self.notifications.push(Notification {
            text: text.into(),
            read: false,
        });
        if self.notifications.len() > NOTIF_CAP {
            let overflow = self.notifications.len() - NOTIF_CAP;
            self.notifications.drain(0..overflow);
        }
    }

    pub(super) fn notify_once(&mut self, key: &str, text: impl Into<String>) {
        if self.notified_ids.insert(key.to_string()) {
            self.notify(text);
        }
    }

    pub fn unread_notifications(&self) -> usize {
        self.notifications
            .iter()
            .filter(|notification| !notification.read)
            .count()
    }

    pub(super) fn on_tick(&mut self) {
        self.spinner_frame = self.spinner_frame.wrapping_add(1);
        self.advance_wait_clock(std::time::Instant::now());
        self.tick_mcp_watch();
        if let Some(toast) = &mut self.toast {
            toast.ticks_left = toast.ticks_left.saturating_sub(1);
            if toast.ticks_left == 0 {
                self.toast = None;
            }
        }
    }

    pub fn spinner_char(&self) -> char {
        const FRAMES: [char; 10] = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
        if !self.animations_enabled {
            return '⠿';
        }
        FRAMES[self.spinner_frame % FRAMES.len()]
    }

    pub fn spinner_frame(&self) -> usize {
        self.spinner_frame
    }

    pub fn home_tip(&self) -> &'static str {
        const TIPS: &[&str] = &[
            "Press / for commands and @ to attach a file.",
            "Ctrl+P opens the command palette · /resume switches sessions.",
            "Queue a message while the agent works: it sends on the next safe turn.",
            "Tab / Shift+Tab switch agent · /variant cycles reasoning effort · /model picks a model.",
            "Start a line with ! to run a one-shot shell command.",
            "Shift+Enter or Ctrl+J adds a new line · Ctrl+G edits the prompt in $EDITOR.",
            "Ctrl+R searches your prompt history · Up/Down recall it.",
            "/draft saves the prompt for later · /drafts brings it back.",
            "Esc interrupts the agent · Esc twice on an empty prompt opens /rewind.",
        ];
        TIPS[(self.spinner_frame / 40) % TIPS.len()]
    }

    pub fn persona_accent(&self, hex: Option<&str>) -> Option<ratatui::style::Color> {
        crate::persona_colour::persona_accent(hex, &self.theme, self.no_color)
    }

    pub fn agent_accent(&self, name: &str) -> Option<ratatui::style::Color> {
        let hex = self
            .agents
            .iter()
            .find(|agent| agent.name == name)
            .and_then(|agent| agent.color.as_deref());
        self.persona_accent(hex)
    }

    pub fn current_agent(&self) -> Option<&str> {
        self.selected_agent.as_deref().or_else(|| {
            self.transcript
                .as_ref()
                .and_then(|transcript| transcript.agent())
        })
    }

    pub fn current_title(&self) -> Option<&str> {
        let id = self
            .transcript
            .as_ref()
            .map(|transcript| &transcript.session_id)?;
        self.sessions
            .iter()
            .find(|session| &session.id == id)
            .map(|session| session.title.as_str())
    }

    pub fn retry_status(&self) -> Option<&RetryStatus> {
        self.retry.as_ref()
    }

    pub fn current_session_directory(&self) -> Option<String> {
        let id = &self.transcript.as_ref()?.session_id;
        self.sessions
            .iter()
            .find(|session| &session.id == id)
            .map(|session| session.workspace_path.clone())
    }

    pub fn refresh_vcs_branch(&mut self) {
        let dir = self.current_session_directory();
        let stale = self.vcs_branch_dir != dir
            || self.spinner_frame.wrapping_sub(self.vcs_branch_frame) >= 8;
        if stale {
            self.vcs_branch = dir.as_deref().and_then(read_git_branch);
            self.vcs_branch_dir = dir;
            self.vcs_branch_frame = self.spinner_frame;
        }
    }

    pub fn is_compacting(&self) -> bool {
        self.compacting_since_ms().is_some()
    }

    pub fn compacting_since_ms(&self) -> Option<u64> {
        let id = self
            .transcript
            .as_ref()
            .map(|transcript| &transcript.session_id)?;
        self.sessions
            .iter()
            .find(|session| &session.id == id)
            .and_then(|session| {
                session
                    .compacting_since
                    .map(ellmgate_engine_api::Timestamp::as_millis)
            })
    }

    pub fn current_session_id_short(&self) -> Option<String> {
        self.transcript
            .as_ref()
            .map(|transcript| transcript.session_id.chars().take(8).collect())
    }

    pub fn current_revert_message_id(&self) -> Option<&str> {
        let id = self
            .transcript
            .as_ref()
            .map(|transcript| &transcript.session_id)?;
        self.sessions
            .iter()
            .find(|session| &session.id == id)
            .and_then(|session| session.rewind.as_ref())
            .map(|rewind| rewind.message_id.as_str())
    }

    pub fn pending_permission_count(&self) -> usize {
        self.permissions.len()
    }

    pub fn pending_tool_call_id(&self) -> Option<&str> {
        let session_id = self
            .transcript
            .as_ref()
            .map(|transcript| &transcript.session_id)?;
        let front = self.blocking_permission()?;
        if &front.session_id != session_id {
            return None;
        }
        front.tool_call.as_ref().map(|call| call.call_id.as_str())
    }

    pub fn context_limit(&self) -> Option<u64> {
        let (provider, model) = self.selected_model.as_ref()?;
        self.models
            .iter()
            .find(|entry| &entry.provider_id == provider && &entry.model_id == model)
            .and_then(|entry| entry.context_limit)
            .filter(|limit| *limit > 0)
    }

    pub fn context_percent(&self) -> Option<u8> {
        let limit = self.context_limit()?;
        let used = self.transcript.as_ref()?.context_used()?;
        Some(((used.saturating_mul(100)) / limit).min(100) as u8)
    }

    pub(super) const PERMISSION_CONFIRM_OPTIONS: usize = 2;
}
