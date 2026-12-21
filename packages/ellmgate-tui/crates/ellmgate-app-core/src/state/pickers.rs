use super::composer::new_composer;
use super::*;

fn model_tier(name: &str) -> &'static str {
    let lower = name.to_lowercase();
    if ["haiku", "mini", "flash", "nano"]
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        "Fast"
    } else if ["opus", "o1", "o3"]
        .iter()
        .any(|keyword| lower.contains(keyword))
    {
        "Powerful"
    } else {
        "Balanced"
    }
}

fn command_item(id: &str, label: &str, detail: &str) -> PickerItem {
    PickerItem::new(id.to_string(), label.to_string(), detail.to_string())
}

pub(crate) fn picker_nav_code(key: &ratatui::crossterm::event::KeyEvent) -> KeyCode {
    if key.modifiers.contains(KeyModifiers::CONTROL) {
        match key.code {
            KeyCode::Char('p') => return KeyCode::Up,
            KeyCode::Char('n') => return KeyCode::Down,
            _ => {}
        }
    }
    key.code
}

impl AppState {
    pub(crate) fn select_next(&mut self) {
        if self.new_session_row {
            if !self.sessions.is_empty() {
                self.new_session_row = false;
                self.selected = 0;
            }
            return;
        }
        if !self.sessions.is_empty() {
            self.selected = (self.selected + 1).min(self.sessions.len() - 1);
        }
    }

    pub(crate) fn select_prev(&mut self) {
        if self.new_session_row {
            return;
        }
        if self.selected == 0 {
            self.new_session_row = true;
        } else {
            self.selected -= 1;
        }
    }

    pub(crate) fn open_session_switcher(&mut self) {
        let items = self
            .sessions
            .iter()
            .map(|session| {
                PickerItem::new(
                    session.id.clone(),
                    session.title.clone(),
                    session.workspace_path.clone(),
                )
            })
            .collect();
        self.overlay = Some(Overlay::Sessions(PickerState::new(
            "sessions · F2 rename · Ctrl+D delete",
            items,
        )));
    }

    pub(crate) fn model_row(&self, provider_id: &str, model_id: &str) -> PickerItem {
        let mut detail = format!("[{}]", model_tier(model_id));
        if self.prefs.is_favorite(provider_id, model_id) {
            detail.push_str(" ★");
        }
        PickerItem::new(
            format!("{provider_id}\u{1f}{model_id}"),
            model_id.to_string(),
            detail,
        )
    }

    pub(crate) fn model_exists(&self, provider_id: &str, model_id: &str) -> bool {
        self.models
            .iter()
            .any(|model| model.provider_id == provider_id && model.model_id == model_id)
    }

    pub(crate) fn open_model_picker(&mut self) {
        let mut items: Vec<PickerItem> = Vec::new();

        let favorites: Vec<(String, String)> = self
            .prefs
            .favorite_models
            .iter()
            .filter(|(p, m)| self.model_exists(p, m))
            .cloned()
            .collect();
        if !favorites.is_empty() {
            items.push(PickerItem::header("Favourites"));
            for (provider, model) in &favorites {
                items.push(self.model_row(provider, model));
            }
        }

        let recents: Vec<(String, String)> = self
            .prefs
            .recent_models
            .iter()
            .filter(|(p, m)| self.model_exists(p, m) && !self.prefs.is_favorite(p, m))
            .cloned()
            .collect();
        if !recents.is_empty() {
            items.push(PickerItem::header("Recent"));
            for (provider, model) in &recents {
                items.push(self.model_row(provider, model));
            }
        }

        let mut last_provider: Option<String> = None;
        for model in &self.models {
            if last_provider.as_deref() != Some(model.provider_id.as_str()) {
                let provider_name = self
                    .providers
                    .iter()
                    .find(|(id, _)| id == &model.provider_id)
                    .map(|(_, name)| name.clone())
                    .unwrap_or_else(|| model.provider_id.clone());
                items.push(PickerItem::header(provider_name));
                last_provider = Some(model.provider_id.clone());
            }
            items.push(self.model_row(&model.provider_id, &model.model_id));
        }

        self.overlay = Some(Overlay::Models(PickerState::new(
            "select model · ^f favourite",
            items,
        )));
    }

    pub(crate) fn open_theme_picker(&mut self) {
        let items = crate::theme::THEME_NAMES
            .iter()
            .map(|name| PickerItem::new(name.to_string(), name.to_string(), String::new()))
            .collect();
        let mut picker = PickerState::new("theme · live preview · esc reverts", items);
        picker.restore(String::new(), &self.theme_name);
        self.overlay = Some(Overlay::Themes {
            picker,
            original_name: self.theme_name.clone(),
        });
    }

    pub(crate) fn preview_theme(&mut self, name: &str) {
        if let Some(theme) = Theme::named(name) {
            self.theme = theme;
            self.theme_name = name.to_string();
            if let Some(transcript) = &mut self.transcript {
                transcript.clear_cache();
            }
        }
    }

    pub(crate) fn open_command_palette(&mut self) {
        let items: Vec<PickerItem> = crate::commands::COMMANDS
            .iter()
            .filter(|spec| spec.palette && self.command_visible(spec.slash))
            .map(|spec| {
                let detail = spec
                    .key
                    .map(|chord| chord.label())
                    .unwrap_or_else(|| format!("/{}", spec.slash));
                command_item(spec.slash, spec.title, &detail)
            })
            .collect();
        self.overlay = Some(Overlay::Commands(PickerState::new("commands", items)));
    }

    pub(crate) fn cycle_agent(&mut self, direction: i32) {
        let agents = self.mode_agents();
        if agents.is_empty() {
            return;
        }
        let index = self
            .current_agent()
            .or_else(|| self.default_agent())
            .and_then(|name| agents.iter().position(|agent| agent.as_str() == name))
            .unwrap_or(0);
        let len = agents.len() as i32;
        let next = (index as i32 + direction).rem_euclid(len) as usize;
        let name = agents[next].clone();
        self.toast(format!("Agent: {name}"));
        self.selected_agent = Some(name);
    }

    pub(crate) fn cycle_model(&mut self, direction: i32) -> Option<Effect> {
        let (provider, model) = self.selected_model.clone()?;
        let index = self
            .prefs
            .recent_models
            .iter()
            .position(|(p, m)| *p == provider && *m == model)?;
        let len = self.prefs.recent_models.len() as i32;
        if len == 0 {
            return None;
        }
        let next = (index as i32 + direction).rem_euclid(len) as usize;
        let (provider, model) = self.prefs.recent_models[next].clone();
        self.toast(format!("Model: {model}"));
        self.selected_model = Some((provider, model));
        self.selected_variant = None;
        None
    }

    pub(crate) fn set_model(&mut self, id: &str) -> Option<Effect> {
        let (provider, model) = id.split_once('\u{1f}')?;
        self.selected_model = Some((provider.to_string(), model.to_string()));
        self.selected_variant = None;
        self.last_event = Some(format!("model: {model}"));
        self.prefs.push_recent(provider, model);
        Some(Effect::SavePrefs {
            contents: crate::prefs::serialize(&self.prefs),
        })
    }

    pub(crate) fn variant_options(&self) -> Vec<String> {
        let Some((provider, model)) = self.selected_model.as_ref() else {
            return Vec::new();
        };
        let variants = self
            .models
            .iter()
            .find(|entry| &entry.provider_id == provider && &entry.model_id == model)
            .map(|entry| entry.variants.clone())
            .unwrap_or_default();
        if variants.is_empty() {
            return Vec::new();
        }
        let mut options = vec![String::from("auto")];
        options.extend(variants);
        options
    }

    pub(crate) fn variant_cycle(&mut self) {
        let options = self.variant_options();
        if options.is_empty() {
            self.toast("no reasoning-effort variants for this model");
            return;
        }
        let index = self
            .selected_variant
            .as_ref()
            .and_then(|current| options.iter().position(|option| option == current));
        let next = match index {
            Some(current) if current + 1 < options.len() => current + 1,
            _ => 0,
        };
        let chosen = options[next].clone();
        self.toast(format!("Effort: {chosen}"));
        self.selected_variant = Some(chosen);
    }

    pub(crate) fn send_variant(&self) -> Option<String> {
        match self.selected_variant.as_deref() {
            None | Some("auto") => None,
            Some(variant) => Some(variant.to_string()),
        }
    }

    pub(crate) fn task_detail(&self, id: &str, summary: &str) -> String {
        let status = if self.busy.contains(id) {
            "running · "
        } else {
            ""
        };
        format!("{status}{summary}")
    }

    pub(crate) fn open_branch_tree(&mut self) {
        let mut lines: Vec<String> = Vec::new();
        let roots: Vec<&AgentSession> = self
            .sessions
            .iter()
            .filter(|session| session.parent_id.is_none())
            .collect();
        for root in roots {
            self.append_branch(&root.id, 0, &mut lines);
        }
        if lines.is_empty() {
            self.toast("no sessions");
            return;
        }
        self.overlay = Some(Overlay::Info {
            title: String::from("branch tree"),
            lines,
        });
    }

    pub(crate) fn append_branch(&self, id: &str, depth: usize, lines: &mut Vec<String>) {
        let Some(session) = self.sessions.iter().find(|s| s.id == id) else {
            return;
        };
        let marker = if depth == 0 { "●" } else { "└─" };
        let indent = "  ".repeat(depth);
        let current = if self.current_session_id().as_deref() == Some(id) {
            " ‹current›"
        } else {
            ""
        };
        lines.push(format!("{indent}{marker} {}{current}", session.title));
        for child in self
            .sessions
            .iter()
            .filter(|s| s.parent_id.as_deref() == Some(id))
        {
            self.append_branch(&child.id, depth + 1, lines);
        }
    }

    pub(crate) fn open_context_preview(&mut self) {
        let Some(transcript) = &self.transcript else {
            self.toast("open a session first");
            return;
        };
        let messages = transcript.messages.len();
        let tokens = transcript.total_output_tokens();
        let cost = transcript.total_cost();
        let mut lines = vec![
            format!("session   {}", transcript.session_id),
            format!("messages  {messages}"),
            format!("output    {tokens} tokens"),
            format!("spend     ${cost:.4}"),
        ];
        if let Some(percent) = self.context_percent() {
            match (transcript.context_used(), self.context_limit()) {
                (Some(used), Some(limit)) => lines.push(format!(
                    "context   {used}/{limit} tokens ({percent}% of the window)"
                )),
                _ => lines.push(format!("context   {percent}% of the window")),
            }
        }
        if let Some((_, model)) = &self.selected_model {
            lines.push(format!("model     {model}"));
        }
        if let Some(agent) = self.current_agent() {
            lines.push(format!("agent     {agent}"));
        }
        self.overlay = Some(Overlay::Info {
            title: String::from("session context"),
            lines,
        });
    }

    pub(crate) fn open_debug(&mut self) {
        let base =
            std::env::var("ELLMGATE_URL").unwrap_or_else(|_| String::from("http://127.0.0.1:4096"));
        let conn = match self.conn {
            ConnState::Connected => "connected",
            ConnState::Connecting => "connecting",
            ConnState::Disconnected => "disconnected",
        };
        let user_root = ellmgate_local_storage::layout::UserLayout::resolve()
            .map(|layout| layout.root.display().to_string())
            .unwrap_or_else(|_| String::from("(unknown)"));
        let mut lines = vec![
            format!("server     {base}"),
            format!("connection {conn}"),
            format!("events     {}", self.events_seen),
            format!("sessions   {}", self.sessions.len()),
            format!("models     {}", self.models.len()),
            format!("providers  {}", self.providers.len()),
            format!("mcp        {}", self.mcp_summary()),
            format!("theme      {}", self.theme_name),
            format!("data       {user_root}"),
        ];
        if let Some((provider, model)) = &self.selected_model {
            lines.push(format!("model      {provider}/{model}"));
        }
        if let Some(agent) = self.current_agent() {
            lines.push(format!("agent      {agent}"));
        }
        self.overlay = Some(Overlay::Info {
            title: String::from("debug"),
            lines,
        });
    }

    pub(crate) fn save_draft(&mut self, text: &str) {
        let from_args = text.trim();
        let draft = if from_args.is_empty() {
            self.composer.lines().join("\n").trim().to_string()
        } else {
            from_args.to_string()
        };
        if draft.is_empty() {
            self.toast("Nothing to save as a draft");
            return;
        }
        self.push_draft(draft);
        if from_args.is_empty() {
            self.composer = new_composer();
            self.pending_attachments.clear();
        }
        let count = self.saved_drafts.len();
        self.toast(format!("Draft saved ({count} saved)"));
    }

    fn push_draft(&mut self, draft: String) {
        self.saved_drafts.push(draft);
        if self.saved_drafts.len() > DRAFTS_CAP {
            let overflow = self.saved_drafts.len() - DRAFTS_CAP;
            self.saved_drafts.drain(0..overflow);
        }
        self.drafts_dirty = true;
    }

    pub(crate) fn restore_draft(&mut self, index: usize) {
        if index >= self.saved_drafts.len() {
            return;
        }
        let draft = self.saved_drafts.remove(index);
        let current = self.composer.lines().join("\n").trim().to_string();
        if !current.is_empty() {
            self.push_draft(current);
        }
        self.drafts_dirty = true;
        self.set_composer_text(&draft);
        self.focus = Focus::Composer;
        self.toast("Draft restored");
    }

    pub fn status_visible(&self, key: &str) -> bool {
        !self.prefs.status_hidden.iter().any(|item| item == key)
    }

    pub(crate) fn open_status_config(&mut self) {
        let items = STATUS_ITEMS
            .iter()
            .map(|(key, label)| {
                let mark = if self.status_visible(key) {
                    "[x]"
                } else {
                    "[ ]"
                };
                PickerItem::new(key.to_string(), format!("{mark} {label}"), String::new())
            })
            .collect();
        self.overlay = Some(Overlay::List {
            kind: ListKind::StatusConfig,
            picker: PickerState::new("status line · Enter toggles", items),
        });
    }

    pub(crate) fn open_drafts(&mut self) {
        if self.saved_drafts.is_empty() {
            self.toast("No saved drafts");
            return;
        }
        let items = self
            .saved_drafts
            .iter()
            .enumerate()
            .rev()
            .map(|(index, draft)| {
                PickerItem::new(index.to_string(), draft.replace('\n', " "), String::new())
            })
            .collect();
        self.overlay = Some(Overlay::List {
            kind: ListKind::Drafts,
            picker: PickerState::new(DRAFTS_TITLE, items),
        });
    }

    pub(crate) fn open_kill_agents_picker(&mut self) {
        let Some(parent) = self.current_session_id() else {
            return;
        };
        let running: Vec<String> = self
            .child_session_ids(&parent)
            .into_iter()
            .filter(|child| self.busy.contains(child))
            .collect();
        if running.is_empty() {
            self.toast("no running subagents");
            return;
        }
        let items = running
            .iter()
            .map(|id| PickerItem::new(id.clone(), self.session_title(id), String::from("running")))
            .collect();
        self.overlay = Some(Overlay::List {
            kind: ListKind::KillAgents,
            picker: PickerState::new("kill subagent · Enter aborts", items),
        });
    }

    pub(crate) fn open_tasks_picker(&mut self) -> Option<Effect> {
        if let Some(effect) = self.open_tree_picker() {
            return effect;
        }
        let parent = self.current_session_id()?;
        let children = self.child_session_ids(&parent);
        if children.is_empty() {
            self.toast("no subagents");
            return None;
        }
        let items: Vec<PickerItem> = children
            .iter()
            .map(|id| {
                PickerItem::new(
                    id.clone(),
                    self.session_title(id),
                    self.task_detail(id, "loading…"),
                )
            })
            .collect();
        self.overlay = Some(Overlay::Tasks(PickerState::new("subagents", items)));
        self.task_stats_epoch += 1;
        Some(Effect::LoadTaskStats {
            session_id: parent,
            children,
            epoch: self.task_stats_epoch,
        })
    }

    pub(crate) fn open_notifications(&mut self) {
        if self.notifications.is_empty() {
            self.toast("no notifications");
            return;
        }
        let lines: Vec<String> = self
            .notifications
            .iter()
            .rev()
            .map(|notification| {
                let marker = if notification.read { "·" } else { "•" };
                format!("{marker} {}", notification.text)
            })
            .collect();
        for notification in &mut self.notifications {
            notification.read = true;
        }
        self.overlay = Some(Overlay::Info {
            title: String::from("notifications"),
            lines,
        });
    }

    pub(crate) fn open_revert_picker(&mut self) {
        let items = self.user_message_items();
        if items.is_empty() {
            self.last_event = Some(String::from("nothing to revert"));
            return;
        }
        self.overlay = Some(Overlay::Revert(PickerState::new(
            "revert to message",
            items,
        )));
    }

    pub(crate) fn open_fork_picker(&mut self) {
        let items = self.user_message_items();
        if items.is_empty() {
            self.toast("nothing to fork");
            return;
        }
        self.overlay = Some(Overlay::Fork(PickerState::new("fork from message", items)));
    }

    pub(crate) fn open_timeline_picker(&mut self) {
        let items = self.user_message_items();
        if items.is_empty() {
            self.toast("no messages to jump to");
            return;
        }
        self.overlay = Some(Overlay::Timeline(PickerState::new(
            "jump to message",
            items,
        )));
    }

    pub(crate) fn open_todos_picker(&mut self) {
        let todos = self
            .transcript
            .as_ref()
            .map(Transcript::latest_todos)
            .unwrap_or_default();
        if todos.is_empty() {
            self.toast("No to-dos in this chat");
            return;
        }
        let complete = todos
            .iter()
            .filter(|(_, status)| status == "completed")
            .count();
        let total = todos.len();
        let items = todos
            .into_iter()
            .enumerate()
            .map(|(index, (content, status))| {
                let detail = match status.as_str() {
                    "completed" => "Done",
                    "in_progress" => "In progress",
                    "cancelled" => "Cancelled",
                    _ => "Pending",
                };
                PickerItem::new(
                    index.to_string(),
                    crate::untrusted_text::plain_text(&content, 1000).unwrap_or_default(),
                    detail,
                )
            })
            .collect();
        self.overlay = Some(Overlay::Todos(PickerState::new(
            format!("To-do list · {complete}/{total} done"),
            items,
        )));
    }

    pub(crate) fn user_message_items(&self) -> Vec<PickerItem> {
        let Some(transcript) = &self.transcript else {
            return Vec::new();
        };
        transcript
            .messages
            .iter()
            .filter(|entry| entry.is_user())
            .filter_map(|entry| {
                let text = entry.first_text()?;
                let label: String = text.lines().next().unwrap_or("").chars().take(60).collect();
                Some(PickerItem::new(
                    entry.id().to_string(),
                    label,
                    String::new(),
                ))
            })
            .collect()
    }

    pub(crate) fn list_choose(&mut self, kind: ListKind, id: String) -> Option<Effect> {
        match kind {
            ListKind::Agents => {
                self.selected_agent = (!self.is_default_agent(&id)).then(|| id.clone());
                self.toast(format!("agent: {id}"));
                None
            }
            ListKind::Skills => {
                self.set_composer_text(&format!("/{id} "));
                self.focus = Focus::Composer;
                None
            }
            ListKind::Recovery => self.open_session(id),
            ListKind::KillAgents => {
                self.busy.remove(&id);
                self.toast("subagent aborted");
                Some(Effect::AbortSession { session_id: id })
            }
            ListKind::Drafts => {
                if let Ok(index) = id.parse::<usize>() {
                    self.restore_draft(index);
                }
                None
            }
            ListKind::StatusConfig => {
                if self.status_visible(&id) {
                    self.prefs.status_hidden.push(id.clone());
                } else {
                    self.prefs.status_hidden.retain(|item| item != &id);
                }
                let effect = Effect::SavePrefs {
                    contents: crate::prefs::serialize(&self.prefs),
                };
                self.open_status_config();
                if let Some(Overlay::List { picker, .. }) = self.overlay.as_mut() {
                    picker.restore(String::new(), &id);
                }
                Some(effect)
            }
            ListKind::BackgroundProcesses => self.confirm_stop_background_process(id, None),
            ListKind::Memory | ListKind::Status | ListKind::Lessons => None,
        }
    }
}
