use super::*;
use ellmgate_client::CatalogSelection;

impl AppState {
    pub(super) fn apply_session_event(&mut self, event: AppEvent) -> Option<Effect> {
        match event {
            AppEvent::UsageBlocked(block) => {
                if self.usage_block.as_ref() != Some(&block) {
                    let message = block.message();
                    self.toast(message.clone());
                    self.notify(message);
                }
                self.usage_block = Some(block);
                None
            }
            AppEvent::UsageUnblocked => {
                if self.usage_block.take().is_some() {
                    self.toast("Usage limit lifted. You can continue.");
                }
                None
            }
            AppEvent::Shutdown => {
                self.should_quit = true;
                None
            }
            AppEvent::OpenEditorFile(path) => {
                self.editor_file = Some(path);
                None
            }
            AppEvent::SessionDiff(session_id, diff) => {
                if self.current_session_id().as_deref() == Some(session_id.as_str()) {
                    self.session_diff = diff;
                }
                None
            }
            AppEvent::LiveBusyChecked(session_id, engine_reports_busy) => {
                if engine_reports_busy || !self.busy.remove(&session_id) {
                    return None;
                }
                self.retry = None;
                self.drain_queue(Some(&session_id))
            }
            AppEvent::SessionExport(event) => self.session_export_event(event),
            AppEvent::Harness(event) => self.apply_harness_event(event),
            event @ (AppEvent::SessionApprovalRefused(..)
            | AppEvent::PolicyHoldRefused(..)
            | AppEvent::SessionRefreshed(..)
            | AppEvent::PolicyHoldAcknowledged { .. }
            | AppEvent::PolicyHoldAcknowledgeFailed(..)
            | AppEvent::EngineUpdateRequired
            | AppEvent::BackgroundProcesses { .. }
            | AppEvent::BackgroundProcessesFailed(..)
            | AppEvent::BackgroundProcessStopped { .. }
            | AppEvent::BackgroundProcessStopFailed { .. }) => self.apply_policy_event(event),
            AppEvent::ShellOpened(pty_id, sender) => {
                self.shell = Some(ShellState::new(pty_id, sender));
                self.toast("shell ready (Esc exits · ^c interrupts)");
                None
            }
            AppEvent::ShellOutput(data) => {
                if let Some(shell) = &mut self.shell {
                    shell.push_output(&data);
                }
                None
            }
            AppEvent::ShellClosed => {
                self.shell = None;
                None
            }
            AppEvent::Commands(commands) => {
                self.server_commands = commands;
                self.slash_query = None;
                self.refresh_slash_query();
                None
            }
            AppEvent::Agents(agents) => {
                self.agents = agents;
                self.startup.agents_loaded = true;
                self.try_startup()
            }
            AppEvent::Resources(resources) => {
                self.resources = resources;
                None
            }
            AppEvent::EngineConfig(settings) => {
                self.auto_compaction_off_by_organisation =
                    settings.compaction.auto_disabled_by_organisation;
                self.configured_model = settings
                    .default_model
                    .map(|model| format!("{}/{}", model.provider_id, model.model_id));
                self.session_export_policy = settings.session_exports;
                self.execution = Some(settings.execution);
                None
            }
            AppEvent::ListLoaded(kind, items) => {
                if !matches!(self.overlay, None | Some(Overlay::List { .. })) {
                    return None;
                }
                let title = match kind {
                    ListKind::Agents => "agents",
                    ListKind::Skills => "skills · Enter inserts",
                    ListKind::Memory => "memory · ^d forget",
                    ListKind::Status => "status",
                    ListKind::Recovery => "resume a session",
                    ListKind::KillAgents => "kill subagent",
                    ListKind::Drafts => DRAFTS_TITLE,
                    ListKind::StatusConfig => "status line · Enter toggles",
                    ListKind::BackgroundProcesses => return None,
                    ListKind::Lessons => LESSONS_TITLE,
                };
                let items = if kind == ListKind::Status {
                    self.status_rows(items)
                } else {
                    items
                };
                if items.is_empty() {
                    self.toast("nothing to show");
                    return None;
                }
                let picker_items = items
                    .into_iter()
                    .map(|row| {
                        let accent = self.persona_accent(row.accent.as_deref());
                        PickerItem::new(row.id, row.label, row.detail).with_accent(accent)
                    })
                    .collect();
                self.overlay = Some(Overlay::List {
                    kind,
                    picker: PickerState::new(title, picker_items),
                });
                None
            }
            AppEvent::ChildCalls(parent, calls) => {
                if self.current_session_id().as_deref() != Some(parent.as_str()) {
                    return None;
                }
                if let Some(transcript) = &mut self.transcript {
                    for (child, summary) in calls {
                        transcript.set_child_summary(&child, summary);
                    }
                }
                None
            }
            AppEvent::TaskStats(parent, epoch, stats) => {
                if epoch != self.task_stats_epoch
                    || self.current_session_id().as_deref() != Some(parent.as_str())
                {
                    return None;
                }
                let (selected, query) = match self.overlay.as_ref() {
                    Some(Overlay::Tasks(picker)) => (picker.selected_id(), picker.query.clone()),
                    _ => return None,
                };
                let items: Vec<PickerItem> = stats
                    .iter()
                    .map(|stat| {
                        let summary = format!(
                            "{} msg · {} tok · ${:.4}",
                            stat.messages,
                            human_tokens(stat.tokens),
                            stat.cost
                        );
                        PickerItem::new(
                            stat.id.clone(),
                            self.session_title(&stat.id),
                            self.task_detail(&stat.id, &summary),
                        )
                    })
                    .collect();
                let mut picker = PickerState::new("subagents", items);
                match selected {
                    Some(id) => picker.restore(query, &id),
                    None if !query.is_empty() => {
                        for ch in query.chars() {
                            picker.push_char(ch);
                        }
                    }
                    None => {}
                }
                self.overlay = Some(Overlay::Tasks(picker));
                None
            }
            AppEvent::QuestionsLoaded {
                session_id,
                revision,
                prompts,
            } => self.questions_loaded(session_id, revision, prompts),
            AppEvent::QuestionDelivered {
                request_id,
                accepted,
            } => self.question_delivered(&request_id, accepted),
            AppEvent::TranscriptLoaded(session_id, messages) => {
                if self.loading.as_deref() != Some(session_id.as_str()) {
                    return None;
                }
                self.loading = None;
                self.session_diff.clear();
                let focus_composer = std::mem::take(&mut self.focus_composer_next);
                let mut transcript = Transcript::new(session_id.clone(), messages);
                if let Some(previous) = self.transcript.as_ref() {
                    transcript.carry_live_triggers(previous);
                }
                self.pending_child_calls = transcript.task_child_sessions();
                let still_streaming = transcript.messages.last().is_some_and(|entry| {
                    entry.is_assistant()
                        && entry.completed_at().is_none()
                        && entry.error().is_none()
                });
                if still_streaming {
                    self.busy.insert(transcript.session_id.clone());
                } else {
                    self.busy.remove(&transcript.session_id);
                    self.retry = None;
                }
                if let Some(entry) = transcript
                    .messages
                    .iter()
                    .rev()
                    .find(|entry| entry.is_assistant())
                {
                    if let (Some(provider), Some(model)) = (entry.provider_id(), entry.model_id()) {
                        self.selected_model = Some((provider.to_string(), model.to_string()));
                        self.selected_variant = None;
                    }
                    if let Some(agent) = entry.agent() {
                        self.selected_agent =
                            (!self.is_default_agent(agent)).then(|| agent.to_string());
                    }
                }
                tracing::info!(
                    session_id = %transcript.session_id,
                    message_count = transcript.messages.len(),
                    last_message_id = transcript.messages.last().map(|m| m.id()),
                    last_message_role = transcript.messages.last().map(|m| m.role()),
                    context_used_source = ?transcript.context_used_source(),
                    "tui: transcript bulk-loaded"
                );
                self.transcript = Some(transcript);
                self.tree_opened(&session_id);
                self.harness.trigger_history_due = Some(session_id.clone());
                self.finish_startup_transcript(&session_id);
                self.focus = if focus_composer {
                    Focus::Composer
                } else {
                    Focus::Transcript
                };
                let pending = std::mem::take(&mut self.pending);
                for event in &pending {
                    self.apply_server_event(event);
                }
                if let Some(text) = self.pending_prompt.take() {
                    let session_id = self.transcript.as_ref()?.session_id.clone();
                    if let Some(transcript) = &mut self.transcript {
                        transcript.scroll_to_bottom();
                    }
                    self.busy.insert(session_id.clone());
                    let mentions =
                        combine_mentions(std::mem::take(&mut self.pending_attachments), &text);
                    return Some(Effect::SendPrompt {
                        session_id,
                        text,
                        model: self.selected_model.clone(),
                        agent: self.selected_agent.clone(),
                        variant: self.send_variant(),
                        mentions,
                    });
                }
                if let Some((command, arguments, mentions)) = self.pending_command.take() {
                    let session_id = self.transcript.as_ref()?.session_id.clone();
                    if let Some(transcript) = &mut self.transcript {
                        transcript.scroll_to_bottom();
                    }
                    return Some(Effect::RunCommand {
                        session_id,
                        command,
                        arguments,
                        mentions,
                    });
                }
                None
            }
            AppEvent::SessionCreated(session) => {
                let id = session.id.clone();
                self.startup.session_created(&id);
                self.sessions.insert(0, session);
                self.selected = 0;
                self.new_session_row = false;
                self.loading = Some(id.clone());
                self.pending.clear();
                self.focus_composer_next = true;
                Some(Effect::LoadTranscript(id))
            }
            AppEvent::SessionCreateFailed(message) => {
                if !self.fail_startup_creation(&message) {
                    self.toast(message);
                }
                None
            }
            AppEvent::StartupSessionLoaded(session) => {
                let id = session.id.clone();
                if !self.startup.session_lookup_succeeded(&id) {
                    return None;
                }
                if let Some(index) = self.sessions.iter().position(|item| item.id == id) {
                    self.sessions[index] = session;
                } else {
                    self.sessions.push(session);
                }
                self.try_startup()
            }
            AppEvent::StartupSessionFailed(message) => {
                self.fail_startup_lookup(&message);
                None
            }
            AppEvent::LoadFailed(session_id) => {
                if self.loading.as_deref() == Some(session_id.as_str()) {
                    self.loading = None;
                    self.pending.clear();
                    self.pending_prompt = None;
                    self.pending_command = None;
                    self.last_event = Some(String::from("transcript load failed"));
                    self.fail_startup_transcript(&session_id);
                }
                None
            }
            AppEvent::Server(EngineEvent::StreamResyncRequired(_)) => {
                self.events_seen += 1;
                self.last_event = Some(String::from("stream.resync_required"));
                self.resync_open_transcript()
            }
            AppEvent::Server(event) => {
                self.events_seen += 1;
                self.last_event = Some(event.name().to_string());
                let bufferable = !server_events::is_interaction(&event);
                if self.loading.is_some() && self.pending.len() < 4096 && bufferable {
                    self.pending.push(event.clone());
                }
                self.apply_server_event(&event);
                if let Some(refusal) = server_events::turn_refusal(&event) {
                    return self.model_refused(refusal);
                }
                if server_events::drains_queue(&event) {
                    let event_session = server_events::event_session_id(&event).map(str::to_string);
                    return self.drain_queue(event_session.as_deref());
                }
                None
            }
            AppEvent::Conn(state) => {
                let reconnected =
                    state == ConnState::Connected && self.conn == ConnState::Disconnected;
                self.conn = state;
                if reconnected {
                    return self.resync_open_transcript();
                }
                None
            }
            AppEvent::Sessions(sessions) => {
                self.sessions = sessions;
                self.startup.sessions_loaded = true;
                let gone = self
                    .transcript
                    .as_ref()
                    .map(|t| !self.sessions.iter().any(|s| s.id == t.session_id))
                    .unwrap_or(false);
                if gone && self.loading.is_none() {
                    self.transcript = None;
                    self.focus = Focus::Sessions;
                }
                if self.selected >= self.sessions.len() {
                    self.selected = self.sessions.len().saturating_sub(1);
                }
                if let Some(target) = self.pending_fork.take() {
                    let session_id =
                        target.or_else(|| self.sessions.first().map(|session| session.id.clone()));
                    if let Some(session_id) = session_id {
                        self.toast("forking session…");
                        return Some(Effect::ForkSession {
                            session_id,
                            message_id: None,
                        });
                    }
                }
                self.try_startup()
            }
            AppEvent::FileMatches(query, mut matches) => {
                let expected = self.file_query.as_deref().map(|q| split_line_range(q).0);
                if expected.as_deref() == Some(query.as_str()) {
                    self.rank_file_matches(&query, &mut matches);
                    self.file_matches = matches;
                    if self.file_selected >= self.at_items().len() {
                        self.file_selected = 0;
                    }
                }
                None
            }
            AppEvent::Checkpoints(session_id, checkpoints) => {
                if self.current_session_id().as_deref() != Some(session_id.as_str()) {
                    return None;
                }
                if checkpoints.is_empty() {
                    self.toast("no checkpoints");
                    return None;
                }
                let items = checkpoints
                    .into_iter()
                    .map(|checkpoint| {
                        PickerItem::new(checkpoint.id, checkpoint.name, String::new())
                    })
                    .collect();
                self.overlay = Some(Overlay::Checkpoints(PickerState::new(
                    "checkpoints · enter restore · ^d delete",
                    items,
                )));
                None
            }
            AppEvent::Providers(list) => {
                self.providers_loaded = true;
                self.providers = list
                    .iter()
                    .map(|provider| (provider.id.clone(), provider.name.clone()))
                    .collect();
                self.models = list
                    .iter()
                    .flat_map(|provider| {
                        let mut models: Vec<ModelEntry> = provider
                            .models
                            .iter()
                            .map(|model| ModelEntry {
                                provider_id: provider.id.clone(),
                                model_id: model.id.clone(),
                                context_limit: Some(model.limits.context_tokens)
                                    .filter(|limit| *limit > 0),
                                variants: model.variants.clone(),
                            })
                            .collect();
                        models.sort_by(|left, right| left.model_id.cmp(&right.model_id));
                        models
                    })
                    .collect();
                if self.selected_model.is_none() {
                    self.selected_model = list.deployment_default(self.configured_model.as_deref());
                }
                self.note_catalogue(&list);
                self.try_startup()
            }
            AppEvent::Input(..)
            | AppEvent::Tick
            | AppEvent::Toast(..)
            | AppEvent::LocalDataNotice(..)
            | AppEvent::RequeueMessage(..)
            | AppEvent::SteerDone
            | AppEvent::PromptSendFailed(..)
            | AppEvent::ShellSendFailed(..)
            | AppEvent::RunCommandFailed(..)
            | AppEvent::McpInventory(..)
            | AppEvent::McpAuthorizationLaunched { .. }
            | AppEvent::McpAuthorizationRefused { .. }
            | AppEvent::McpCredentialRevoked { .. }
            | AppEvent::McpRevocationRefused { .. }
            | AppEvent::BootAuth
            | AppEvent::AuthConfigResolved(..)
            | AppEvent::ConfigUnavailable(..)
            | AppEvent::AuthUrl(..)
            | AppEvent::DeviceCodePrompt(..)
            | AppEvent::AuthSucceeded(..)
            | AppEvent::AuthFailed(..)
            | AppEvent::LocalSignInRequired(..)
            | AppEvent::LocalSignInReply(..)
            | AppEvent::RefreshTick
            | AppEvent::ReauthRequired
            | AppEvent::RuntimeSessionExpired(..)
            | AppEvent::RuntimeReauthenticationRequired
            | AppEvent::ModelRefused(..)
            | AppEvent::ConfigProvisioned(..)
            | AppEvent::ConfigRefreshTick
            | AppEvent::ConfigRefreshed(..)
            | AppEvent::CatalogInvalidated => None,
        }
    }

    fn resync_open_transcript(&mut self) -> Option<Effect> {
        let id = self.transcript.as_ref().map(|t| t.session_id.clone())?;
        self.loading = Some(id.clone());
        self.pending.clear();
        Some(Effect::LoadTranscript(id))
    }
}
