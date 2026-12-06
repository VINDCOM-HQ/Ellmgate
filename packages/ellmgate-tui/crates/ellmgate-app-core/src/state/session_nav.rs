use super::composer::new_composer;
use super::*;

pub(crate) fn read_git_branch(dir: &str) -> Option<String> {
    let mut current = std::path::Path::new(dir);
    loop {
        let git_path = current.join(".git");
        if git_path.exists() {
            let git_dir = if git_path.is_dir() {
                git_path
            } else {
                let pointer = std::fs::read_to_string(&git_path).ok()?;
                let rest = pointer.trim().strip_prefix("gitdir:")?.trim();
                current.join(rest)
            };
            let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
            let head = head.trim();
            return if let Some(branch) = head.strip_prefix("ref: refs/heads/") {
                Some(branch.to_string())
            } else if head.len() >= 7 && head.chars().all(|c| c.is_ascii_hexdigit()) {
                Some(format!("{}\u{2026}", &head[..7]))
            } else {
                None
            };
        }
        current = current.parent()?;
    }
}

impl AppState {
    pub(crate) fn sessions_key(&mut self, code: KeyCode) -> Option<Effect> {
        match code {
            KeyCode::Down | KeyCode::Char('j') => {
                self.select_next();
                None
            }
            KeyCode::Up | KeyCode::Char('k') => {
                self.select_prev();
                None
            }
            KeyCode::Enter => self.request_transcript(),
            KeyCode::Char('i') => {
                if self.transcript.is_some() {
                    self.focus = Focus::Composer;
                }
                None
            }
            KeyCode::Char('?') => {
                self.overlay = Some(Overlay::Help);
                None
            }
            _ => None,
        }
    }

    pub(crate) fn request_transcript(&mut self) -> Option<Effect> {
        if self.new_session_row {
            return Some(Effect::CreateSession);
        }
        let id = self.selected_session_id()?;
        self.open_session(id)
    }

    pub(crate) fn open_session(&mut self, id: String) -> Option<Effect> {
        let switching = self
            .transcript
            .as_ref()
            .map(|transcript| transcript.session_id != id)
            .unwrap_or(true);
        if switching {
            self.message_queue.clear();
            self.steering = false;
        }
        self.new_session_row = false;
        if let Some(index) = self.sessions.iter().position(|session| session.id == id) {
            self.selected = index;
        }
        self.loading = Some(id.clone());
        self.pending.clear();
        self.pending_prompt = None;
        self.pending_command = None;
        self.pending_attachments.clear();
        self.focus_composer_next = true;
        Some(Effect::LoadTranscript(id))
    }

    pub(crate) fn current_session_id(&self) -> Option<String> {
        self.transcript
            .as_ref()
            .map(|transcript| transcript.session_id.clone())
            .or_else(|| self.selected_session_id())
    }

    pub fn session_title(&self, session_id: &str) -> String {
        self.sessions
            .iter()
            .find(|session| session.id == session_id)
            .map(|session| session.title.clone())
            .unwrap_or_default()
    }

    pub fn session_is_busy(&self, session_id: &str) -> bool {
        self.busy.contains(session_id)
    }

    pub fn current_child_sessions(&self) -> Vec<String> {
        match self.current_session_id() {
            Some(parent) => self.child_session_ids(&parent),
            None => Vec::new(),
        }
    }

    pub(crate) fn upsert_session(&mut self, session: AgentSession) {
        if let Some(existing) = self
            .sessions
            .iter_mut()
            .find(|candidate| candidate.id == session.id)
        {
            *existing = session;
        } else {
            self.sessions.insert(0, session);
            if !self.sessions.is_empty() {
                self.selected = (self.selected + 1).min(self.sessions.len() - 1);
            }
        }
    }

    pub(crate) fn remove_session(&mut self, id: &str) {
        self.sessions.retain(|session| session.id != id);
        if self.selected >= self.sessions.len() {
            self.selected = self.sessions.len().saturating_sub(1);
        }
        let gone = self
            .transcript
            .as_ref()
            .map(|transcript| transcript.session_id == id)
            .unwrap_or(false);
        if gone && self.loading.is_none() {
            self.transcript = None;
            self.focus = Focus::Sessions;
        }
    }

    pub(crate) fn current_parent_id(&self) -> Option<String> {
        let id = self.current_session_id()?;
        self.sessions
            .iter()
            .find(|session| session.id == id)
            .and_then(|session| session.parent_id.clone())
    }

    pub fn subagent_breadcrumb(&self) -> Option<String> {
        let parent_id = self.current_parent_id()?;
        let parent = self.session_title(&parent_id);
        let siblings = self.child_session_ids(&parent_id);
        let current = self.current_session_id()?;
        let position = siblings
            .iter()
            .position(|id| id == &current)
            .map(|index| index + 1)
            .unwrap_or(1);
        let parent: String = parent.chars().take(24).collect();
        Some(format!(
            "‹ {parent} · subagent {position}/{} · /parent · /next-subagent · /prev-subagent",
            siblings.len().max(1)
        ))
    }

    pub(crate) fn child_session_ids(&self, parent: &str) -> Vec<String> {
        self.sessions
            .iter()
            .filter(|session| session.parent_id.as_deref() == Some(parent))
            .map(|session| session.id.clone())
            .collect()
    }

    pub(crate) fn go_to_parent(&mut self) -> Option<Effect> {
        match self.current_parent_id() {
            Some(parent) => self.open_session(parent),
            None => {
                self.toast("no parent session");
                None
            }
        }
    }

    pub(crate) fn cycle_sibling(&mut self, forward: bool) -> Option<Effect> {
        let current = self.current_session_id()?;
        let parent = self.current_parent_id()?;
        let siblings = self.child_session_ids(&parent);
        if siblings.len() < 2 {
            return None;
        }
        let index = siblings.iter().position(|id| id == &current)?;
        let next = if forward {
            (index + 1) % siblings.len()
        } else {
            (index + siblings.len() - 1) % siblings.len()
        };
        self.open_session(siblings[next].clone())
    }

    pub(crate) fn last_user_message(&self) -> Option<(String, String)> {
        self.transcript
            .as_ref()?
            .messages
            .iter()
            .rev()
            .find(|entry| entry.is_user())
            .map(|entry| {
                (
                    entry.id().to_string(),
                    entry.first_text().unwrap_or_default().to_string(),
                )
            })
    }

    pub(crate) fn undo(&mut self) -> Option<Effect> {
        let session_id = self.current_session_id()?;
        if self.busy.contains(&session_id) {
            self.busy.remove(&session_id);
            self.toast("interrupting");
            return Some(Effect::AbortSession { session_id });
        }
        let (message_id, text) = self.last_user_message()?;
        let mut composer = new_composer();
        composer.insert_str(text);
        self.composer = composer;
        self.focus = Focus::Composer;
        self.focus_composer_next = true;
        self.loading = Some(session_id.clone());
        self.pending.clear();
        self.toast("reverted last message");
        Some(Effect::RevertSession {
            session_id,
            message_id,
        })
    }

    pub(crate) fn last_user_message_id(&self) -> Option<String> {
        self.transcript
            .as_ref()?
            .messages
            .iter()
            .rev()
            .find(|entry| entry.is_user())
            .map(|entry| entry.id().to_string())
    }
}
