use super::*;

impl AppState {
    pub fn new() -> Self {
        Self {
            conn: ConnState::Connecting,
            sessions: Vec::new(),
            selected: 0,
            new_session_row: false,
            focus: Focus::Sessions,
            transcript: None,
            composer: new_composer(),
            theme: Theme::dusk(),
            theme_name: String::from("dusk"),
            no_color: false,
            enterprise_auth: Arc::new(NoOpEnterpriseAuth),
            auth_config: None,
            auth_state: AuthState::Authenticated,
            config_state: ConfigState::Ready,
            attach_mode: false,
            session_expiry: None,
            model_availability: None,
            configured_model: None,
            fatal: None,
            reauth_pending: false,
            fresh_sign_in_required: false,
            last_sign_in_was_fresh: false,
            pending_fork: None,
            show_tool_details: true,
            mouse_capture_enabled: true,
            animations_enabled: true,
            accessibility: false,
            terminal_title: true,
            diff_wrap: false,
            conceal_code: false,
            show_thinking: true,
            show_timestamps: false,
            show_scrollbar: false,
            vcs_branch: None,
            vcs_branch_dir: None,
            vcs_branch_frame: 0,
            session_diff: Vec::new(),
            permissions: VecDeque::new(),
            permission_stage: PermissionStage::Ask,
            permission_selected: 0,
            questions: VecDeque::new(),
            question_revision: 0,
            overlay: None,
            models: Vec::new(),
            providers: Vec::new(),
            providers_loaded: false,
            server_commands: Vec::new(),
            agents: Vec::new(),
            mcp: None,
            mcp_watch: None,
            mcp_panel_poll: McpInventoryPoll::default(),
            mcp_background_poll: McpInventoryPoll::background(),
            selected_model: None,
            selected_variant: None,
            selected_agent: None,
            file_query: None,
            file_matches: Vec::new(),
            at_agents: Vec::new(),
            at_resources: Vec::new(),
            at_line_range: None,
            file_frecency: HashMap::new(),
            frecency_counter: 0,
            resources: Vec::new(),
            file_selected: 0,
            slash_query: None,
            slash_matches: Vec::new(),
            slash_selected: 0,
            toast: None,
            usage_block: None,
            auto_compaction_off_by_organisation: false,
            prefs: Prefs::default(),
            shell: None,
            shell_mode: false,
            show_sidebar: false,
            sidebar_initialized: false,
            should_suspend: false,
            editor_request: None,
            editor_file: None,
            vim_enabled: false,
            vim_normal: false,
            vim_visual: false,
            vim_pending: None,
            reverse_search: None,
            pending_prompt: None,
            pending_command: None,
            pending_attachments: Vec::new(),
            busy_since: HashMap::new(),
            last_activity: None,
            was_busy: false,
            busy: HashSet::new(),
            task_stats_epoch: 0,
            spinner_frame: 0,
            last_copy_frame: None,
            last_plan_switch: None,
            pending_child_calls: Vec::new(),
            last_answered_permission: None,
            policy_hold_choice: HoldChoice::Retry,
            policy_hold_hidden: None,
            policy_hold_acknowledging: None,
            policy_hold_refused: None,
            policy_stop_dismissed: None,
            execution: None,
            prompt_history: Vec::new(),
            history_index: None,
            message_queue: Vec::new(),
            steering: false,
            saved_drafts: Vec::new(),
            history_dirty: false,
            drafts_dirty: false,
            sensitive_scope: None,
            paste_expansions: Vec::new(),
            notifications: Vec::new(),
            notified_ids: HashSet::new(),
            retry: None,
            loading: None,
            pending: Vec::new(),
            rewind_armed: false,
            quit_armed: false,
            focus_composer_next: false,
            events_seen: 0,
            last_event: None,
            should_quit: false,
            runtime_started: false,
            session_export_policy: None,
            startup: startup::StartupState::default(),
            harness: harness_state::HarnessState::default(),
        }
    }

    pub fn configure_startup(&mut self, options: StartupOptions) {
        self.startup.configure(options);
    }

    pub fn is_current_busy(&self) -> bool {
        self.transcript
            .as_ref()
            .map(|transcript| self.busy.contains(&transcript.session_id))
            .unwrap_or(false)
    }

    pub fn selected_session_id(&self) -> Option<String> {
        self.sessions
            .get(self.selected)
            .map(|session| session.id.clone())
    }

    pub(super) fn cycle_focus(&mut self) {
        let has_transcript = self.transcript.is_some();
        self.focus = match self.focus {
            Focus::Sessions => Focus::Transcript,
            Focus::Transcript => {
                if has_transcript {
                    Focus::Composer
                } else {
                    Focus::Sessions
                }
            }
            Focus::Composer => {
                if has_transcript {
                    Focus::Transcript
                } else {
                    Focus::Sessions
                }
            }
        };
    }

    pub(super) fn apply_event(&mut self, event: AppEvent) -> Option<Effect> {
        match event {
            AppEvent::Input(Event::FocusGained) => {
                self.note_terminal_focus(true);
                None
            }
            AppEvent::Input(Event::FocusLost) => {
                self.note_terminal_focus(false);
                None
            }
            AppEvent::Input(event) => {
                if matches!(&event, Event::Key(key) if key.kind == KeyEventKind::Press) {
                    self.note_return_from_browser();
                }
                self.on_input(event)
            }
            AppEvent::Tick => {
                self.on_tick();
                if let Some(effect) = self.finish_startup_prompt() {
                    return Some(effect);
                }
                if self.reauth_pending && self.overlay.is_none() && self.auth_state.blocks_ui() {
                    return self.begin_reauth_overlay();
                }
                if self.history_dirty {
                    self.history_dirty = false;
                    return Some(Effect::SaveHistory(crate::prefs::serialize_list(
                        &self.prompt_history,
                    )));
                }
                if self.drafts_dirty {
                    self.drafts_dirty = false;
                    return Some(Effect::SaveDrafts(crate::prefs::serialize_list(
                        &self.saved_drafts,
                    )));
                }
                if !self.pending_child_calls.is_empty()
                    && let Some(session_id) = self.current_session_id()
                {
                    let children = std::mem::take(&mut self.pending_child_calls);
                    return Some(Effect::LoadChildCalls {
                        session_id,
                        children,
                    });
                }
                self.try_startup()
                    .or_else(|| self.due_mcp_refresh())
                    .or_else(|| self.model_availability_tick())
                    .or_else(|| self.due_tree_refresh())
                    .or_else(|| self.due_trigger_history())
            }
            AppEvent::Toast(message) => {
                self.toast(message);
                None
            }
            AppEvent::LocalDataNotice(notices) => {
                self.show_local_data_notice(&notices);
                None
            }
            AppEvent::RequeueMessage(text) => {
                self.steering = false;
                self.message_queue.push(text);
                let refused_by_hold = self.take_hold_refusal();
                if refused_by_hold || self.send_is_held() {
                    return None;
                }
                self.toast("Steer failed, re-queued");
                self.notify("Steer failed — message re-queued");
                None
            }
            AppEvent::SteerDone => {
                self.steering = false;
                None
            }
            AppEvent::PromptSendFailed(session_id, text) => {
                self.busy.remove(&session_id);
                if self.current_session_id().as_deref() == Some(session_id.as_str()) {
                    self.set_composer_text(&text);
                } else {
                    self.message_queue.push(text);
                }
                self.report_unsent(
                    "couldn't reach the engine — check your connection and try again",
                    "Message not sent — connection issue",
                );
                None
            }
            AppEvent::ShellSendFailed(session_id, command) => {
                self.busy.remove(&session_id);
                if self.current_session_id().as_deref() == Some(session_id.as_str()) {
                    self.shell_mode = true;
                    self.set_composer_text(&command);
                }
                self.report_unsent(
                    "couldn't reach the engine — check your connection and try again",
                    "Shell command not sent — connection issue",
                );
                None
            }
            AppEvent::RunCommandFailed(session_id, command, arguments) => {
                self.busy.remove(&session_id);
                if self.current_session_id().as_deref() == Some(session_id.as_str()) {
                    let text = if arguments.is_empty() {
                        format!("/{command}")
                    } else {
                        format!("/{command} {arguments}")
                    };
                    self.set_composer_text(&text);
                }
                self.report_unsent(
                    &format!("couldn't run /{command} — try again"),
                    "Command not sent",
                );
                None
            }
            AppEvent::McpInventory(inventory) => {
                let inventory = *inventory;
                self.announce_mcp_plane_change(&inventory);
                self.settle_mcp_watch(&inventory);
                if let Some(Overlay::Mcp(panel)) = self.overlay.as_mut() {
                    panel.replace(inventory.clone());
                }
                self.mcp = Some(inventory);
                None
            }
            AppEvent::McpAuthorizationLaunched {
                server_name,
                expires_in_ms,
            } => {
                self.mcp_launch_opened(server_name, expires_in_ms);
                None
            }
            AppEvent::McpAuthorizationRefused {
                server_name,
                refusal,
            } => {
                self.mcp_launch_refused(&server_name, refusal);
                None
            }
            AppEvent::McpCredentialRevoked {
                server_name,
                nothing_stored,
            } => self.mcp_credential_revoked(&server_name, nothing_stored),
            AppEvent::McpRevocationRefused {
                server_name,
                refusal,
            } => {
                self.mcp_revocation_refused(&server_name, refusal);
                None
            }
            AppEvent::BootAuth => {
                self.startup.auth_started = true;
                self.auth_state = AuthState::InitialAuthInProgress;
                Some(Effect::ResolveAuth)
            }
            AppEvent::AuthConfigResolved(None) => {
                self.fatal = Some(
                    "Ellmgate could not resolve its configuration from the admin console and will not start unmanaged.".to_string(),
                );
                self.auth_state = AuthState::InitialAuthInProgress;
                None
            }
            AppEvent::ConfigUnavailable(message) => {
                self.transcript = None;
                self.sessions.clear();
                self.prompt_history.clear();
                self.saved_drafts.clear();
                self.sensitive_scope = None;
                self.fatal = Some(message);
                self.auth_state = AuthState::InitialAuthInProgress;
                self.close_login_overlay();
                None
            }
            AppEvent::AuthConfigResolved(Some(config)) => self.auth_config_resolved(*config),
            AppEvent::AuthUrl(url) => {
                self.show_browser_link(url);
                None
            }
            AppEvent::DeviceCodePrompt(prompt) => {
                self.show_device_code(prompt);
                None
            }
            AppEvent::AuthSucceeded(tokens) => {
                self.last_sign_in_was_fresh = self.fresh_sign_in_required;
                self.fresh_sign_in_required = false;
                self.prompt_history.clear();
                self.saved_drafts.clear();
                self.sensitive_scope = self
                    .auth_config
                    .as_ref()
                    .and_then(|config| crate::prefs::SensitiveScope::resolve(config, &tokens).ok());
                if let Some(scope) = self.sensitive_scope.clone() {
                    self.prompt_history = crate::prefs::load_history(&scope).unwrap_or_default();
                    self.saved_drafts = crate::prefs::load_drafts(&scope).unwrap_or_default();
                }
                self.auth_state = AuthState::Authenticated;
                self.close_login_overlay();
                let notice = self.signed_in_notice();
                self.toast(notice);
                self.maybe_provision()
            }
            AppEvent::AuthFailed(message) => {
                if self.auth_state.is_authenticated() {
                    return None;
                }
                match self.overlay.as_mut() {
                    Some(Overlay::Login(state)) => {
                        state.submitting = false;
                        state.device_code = None;
                        state.error = Some(message.clone());
                    }
                    _ => {
                        let mut state = self.fresh_login_state();
                        state.submitting = false;
                        state.error = Some(message.clone());
                        self.overlay = Some(Overlay::Login(state));
                    }
                }
                self.auth_state = AuthState::InitialAuthError {
                    message: message.clone(),
                };
                self.toast(format!("sign-in failed: {message}"));
                None
            }
            AppEvent::LocalSignInRequired(message) => self.local_sign_in_required(message),
            AppEvent::LocalSignInReply(outcome) => self.local_sign_in_reply(outcome),
            AppEvent::RefreshTick => self.refresh_tick(),
            AppEvent::ReauthRequired => {
                self.auth_state = AuthState::ReauthInProgress {
                    reason: "session expired".into(),
                };
                self.begin_reauth_overlay()
            }
            AppEvent::RuntimeSessionExpired(reason) => self.require_runtime_reauth(reason),
            AppEvent::RuntimeReauthenticationRequired => self.require_runtime_reauthentication(),
            AppEvent::ModelRefused(refusal) => self.model_refused(refusal),
            AppEvent::ConfigProvisioned(outcome) => {
                if outcome.needs_sign_in() {
                    self.config_state = ConfigState::Ready;
                    self.auth_state = AuthState::ReauthInProgress {
                        reason: "session expired".into(),
                    };
                    return self.begin_reauth_overlay();
                }
                let became_ready = matches!(
                    outcome,
                    ProvisionOutcome::Ok { .. } | ProvisionOutcome::Cached
                );
                self.config_state = match outcome {
                    ProvisionOutcome::Ok { models, providers } => {
                        self.toast(format!(
                            "config ready · {models} models · {providers} providers"
                        ));
                        ConfigState::Ready
                    }
                    ProvisionOutcome::Cached => {
                        self.toast("using cached configuration (offline)");
                        ConfigState::Ready
                    }
                    ProvisionOutcome::LicenseBlocked { message } => {
                        ConfigState::LicenseBlocked { message }
                    }
                    ProvisionOutcome::NoModels { message } => ConfigState::NoModels { message },
                    ProvisionOutcome::Failed { reason, message } => {
                        ConfigState::Failed { reason, message }
                    }
                    ProvisionOutcome::EngineUpdateRequired => {
                        self.require_engine_update();
                        ConfigState::EngineUpdateRequired
                    }
                };
                if became_ready {
                    Some(Effect::ReloadCatalog)
                } else {
                    None
                }
            }
            AppEvent::ConfigRefreshTick => {
                if !self.attach_mode
                    && self.auth_config.is_some()
                    && self.auth_state.is_authenticated()
                    && !self.config_state.is_in_progress()
                    && self.config_state != ConfigState::EngineUpdateRequired
                {
                    Some(Effect::RefreshConfig)
                } else {
                    None
                }
            }
            AppEvent::ConfigRefreshed(outcome) => {
                let was_blocking = self.config_state.blocks_ui();
                let mut reload = false;
                match outcome {
                    ProvisionOutcome::Ok { .. } => {
                        if was_blocking {
                            self.toast("configuration restored");
                        }
                        self.config_state = ConfigState::Ready;
                        reload = true;
                    }
                    ProvisionOutcome::Cached => {
                        if was_blocking {
                            self.config_state = ConfigState::Ready;
                            reload = true;
                        }
                    }
                    ProvisionOutcome::LicenseBlocked { message } => {
                        self.config_state = ConfigState::LicenseBlocked { message };
                    }
                    ProvisionOutcome::NoModels { message } => {
                        self.config_state = ConfigState::NoModels { message };
                    }
                    ProvisionOutcome::EngineUpdateRequired => self.require_engine_update(),
                    ProvisionOutcome::Failed { .. } => {}
                }
                if reload {
                    Some(Effect::ReloadCatalog)
                } else {
                    None
                }
            }
            AppEvent::CatalogInvalidated => Some(Effect::ReloadCatalog),
            event => self.apply_session_event(event),
        }
    }
}
