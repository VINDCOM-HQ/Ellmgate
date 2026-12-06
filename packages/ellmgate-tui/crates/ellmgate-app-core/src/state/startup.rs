use super::*;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StartupOptions {
    pub session: Option<String>,
    pub continue_last: bool,
    pub fork: bool,
    pub model: Option<(String, String)>,
    pub agent: Option<String>,
    pub prompt: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Phase {
    Unconfigured,
    Pending,
    AwaitingNew,
    AwaitingFork,
    AwaitingSession(String),
    AwaitingTranscript(String),
    ReadyToSubmit(String),
    Complete,
    Failed,
}

pub(crate) struct StartupState {
    options: StartupOptions,
    phase: Phase,
    pub(crate) auth_started: bool,
    pub(crate) sessions_loaded: bool,
    pub(crate) agents_loaded: bool,
}

impl Default for StartupState {
    fn default() -> Self {
        Self {
            options: StartupOptions::default(),
            phase: Phase::Unconfigured,
            auth_started: false,
            sessions_loaded: false,
            agents_loaded: false,
        }
    }
}

impl StartupState {
    pub(crate) fn configure(&mut self, options: StartupOptions) {
        self.options = options;
        self.phase = Phase::Pending;
    }

    pub(crate) fn session_created(&mut self, id: &str) {
        if matches!(self.phase, Phase::AwaitingNew | Phase::AwaitingFork) {
            self.phase = Phase::AwaitingTranscript(id.to_string());
        }
    }

    pub(crate) fn session_lookup_succeeded(&mut self, id: &str) -> bool {
        if !matches!(&self.phase, Phase::AwaitingSession(expected) if expected == id) {
            return false;
        }
        self.phase = Phase::Pending;
        true
    }
}

impl AppState {
    pub(crate) fn try_startup(&mut self) -> Option<Effect> {
        if !matches!(self.startup.phase, Phase::Pending)
            || !self.startup.auth_started
            || !self.auth_state.is_authenticated()
            || self.config_state.blocks_ui()
        {
            return None;
        }

        let options = self.startup.options.clone();
        if options.continue_last && options.session.is_none() && !self.startup.sessions_loaded {
            return None;
        }
        if options.prompt.is_some() && !self.providers_loaded {
            return None;
        }
        if let Some((provider, model)) = &options.model {
            if !self.providers_loaded {
                return None;
            }
            if !self
                .models
                .iter()
                .any(|entry| &entry.provider_id == provider && &entry.model_id == model)
            {
                self.startup.phase = Phase::Failed;
                self.fatal = Some(format!("Startup model not found: {provider}/{model}"));
                return None;
            }
        }
        if let Some(agent) = &options.agent {
            if !self.startup.agents_loaded {
                return None;
            }
            if !self.agents.iter().any(|entry| &entry.name == agent) {
                self.startup.phase = Phase::Failed;
                self.fatal = Some(format!("Startup agent not found: {agent}"));
                return None;
            }
        }

        let target = if let Some(id) = options.session.as_ref() {
            match self.sessions.iter().find(|session| &session.id == id) {
                Some(_) => Some(id.clone()),
                None => {
                    self.startup.phase = Phase::AwaitingSession(id.clone());
                    return Some(Effect::LoadStartupSession(id.clone()));
                }
            }
        } else if options.continue_last {
            self.sessions
                .iter()
                .filter(|session| session.parent_id.is_none())
                .max_by_key(|session| session.updated_at)
                .map(|session| session.id.clone())
        } else {
            None
        };

        if (options.session.is_some() || options.continue_last) && target.is_none() {
            self.startup.phase = Phase::Failed;
            self.fatal = Some(String::from("No root session is available to continue"));
            return None;
        }

        if let Some(session_id) = target {
            if options.fork {
                self.startup.phase = Phase::AwaitingFork;
                return Some(Effect::ForkSession {
                    session_id,
                    message_id: None,
                });
            }
            self.startup.phase = Phase::AwaitingTranscript(session_id.clone());
            return self.open_session(session_id);
        }

        if options.prompt.is_some() {
            self.startup.phase = Phase::AwaitingNew;
            return Some(Effect::CreateSession);
        }

        self.apply_startup_choices();
        self.startup.phase = Phase::Complete;
        None
    }

    fn apply_startup_choices(&mut self) {
        if let Some(model) = self.startup.options.model.clone() {
            self.selected_model = Some(model);
            self.selected_variant = None;
        }
        if let Some(agent) = self.startup.options.agent.clone() {
            self.selected_agent = if agent == "build" { None } else { Some(agent) };
        }
    }

    pub(crate) fn finish_startup_transcript(&mut self, session_id: &str) {
        let Phase::AwaitingTranscript(expected) = &self.startup.phase else {
            return;
        };
        if expected != session_id {
            return;
        }
        self.apply_startup_choices();
        self.startup.phase = if self.startup.options.prompt.is_some() {
            Phase::ReadyToSubmit(session_id.to_string())
        } else {
            Phase::Complete
        };
    }

    pub(crate) fn finish_startup_prompt(&mut self) -> Option<Effect> {
        let Phase::ReadyToSubmit(expected) = &self.startup.phase else {
            return None;
        };
        let expected = expected.clone();
        if !self.auth_state.is_authenticated()
            || self.config_state.blocks_ui()
            || !self.providers_loaded
            || self.loading.is_some()
        {
            return None;
        }
        let prompt = self.startup.options.prompt.clone()?;
        if self
            .transcript
            .as_ref()
            .map(|item| item.session_id.as_str())
            != Some(expected.as_str())
        {
            self.startup.phase = Phase::Failed;
            self.set_composer_text(&prompt);
            self.toast("Startup prompt was not sent because the target session changed");
            return None;
        }
        self.startup.phase = Phase::Complete;
        self.set_composer_text(&prompt);
        self.submit_prompt()
    }

    pub(crate) fn fail_startup_creation(&mut self, message: &str) -> bool {
        if !matches!(self.startup.phase, Phase::AwaitingNew | Phase::AwaitingFork) {
            return false;
        }
        self.startup.phase = Phase::Failed;
        self.fatal = Some(message.to_string());
        true
    }

    pub(crate) fn fail_startup_lookup(&mut self, message: &str) {
        if matches!(self.startup.phase, Phase::AwaitingSession(_)) {
            self.startup.phase = Phase::Failed;
            self.fatal = Some(message.to_string());
        }
    }

    pub(crate) fn fail_startup_transcript(&mut self, session_id: &str) {
        if matches!(&self.startup.phase, Phase::AwaitingTranscript(expected) if expected == session_id)
        {
            self.startup.phase = Phase::Failed;
            self.fatal = Some(format!("Could not load startup session: {session_id}"));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, parent: Option<&str>, updated: u64) -> AgentSession {
        AgentSession {
            parent_id: parent.map(str::to_string),
            title: id.to_string(),
            updated_at: ellmgate_engine_api::Timestamp::from_millis(updated),
            ..crate::test_support::session(id)
        }
    }

    fn ready(app: &mut AppState) {
        app.apply(AppEvent::BootAuth);
        app.auth_state = AuthState::Authenticated;
        app.config_state = ConfigState::Ready;
    }

    fn catalog_ready(app: &mut AppState) {
        app.providers_loaded = true;
        app.models.push(ModelEntry {
            provider_id: "openai".into(),
            model_id: "gpt".into(),
            context_limit: None,
            variants: vec![],
        });
        app.selected_model = Some(("openai".into(), "gpt".into()));
    }

    #[test]
    fn explicit_session_is_selected_and_an_absent_list_entry_is_loaded_directly() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("b".into()),
            ..Default::default()
        });
        ready(&mut app);
        let effect = app.apply(AppEvent::Sessions(vec![
            session("a", None, 1),
            session("b", None, 2),
        ]));
        assert!(matches!(effect, Some(Effect::LoadTranscript(id)) if id == "b"));

        let mut missing = AppState::new();
        missing.configure_startup(StartupOptions {
            session: Some("gone".into()),
            ..Default::default()
        });
        ready(&mut missing);
        assert!(matches!(
            missing.apply(AppEvent::Sessions(vec![session("a", None, 1)])),
            Some(Effect::LoadStartupSession(id)) if id == "gone"
        ));
        assert!(matches!(
            missing.apply(AppEvent::StartupSessionLoaded(session("gone", None, 2))),
            Some(Effect::LoadTranscript(id)) if id == "gone"
        ));
    }

    #[test]
    fn continue_chooses_latest_root_and_forks_only_when_requested() {
        let sessions = vec![
            session("old", None, 1),
            session("child", Some("old"), 9),
            session("latest", None, 3),
        ];
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            continue_last: true,
            ..Default::default()
        });
        ready(&mut app);
        assert!(
            matches!(app.apply(AppEvent::Sessions(sessions.clone())), Some(Effect::LoadTranscript(id)) if id == "latest")
        );

        let mut fork = AppState::new();
        fork.configure_startup(StartupOptions {
            continue_last: true,
            fork: true,
            ..Default::default()
        });
        ready(&mut fork);
        assert!(
            matches!(fork.apply(AppEvent::Sessions(sessions)), Some(Effect::ForkSession { session_id, message_id: None }) if session_id == "latest")
        );
    }

    #[test]
    fn startup_does_not_mutate_or_emit_before_authentication() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("a".into()),
            prompt: Some("go".into()),
            ..Default::default()
        });
        assert!(
            app.apply(AppEvent::Sessions(vec![session("a", None, 1)]))
                .is_none()
        );
        assert!(app.transcript.is_none());
        assert!(app.composer.lines().join("\n").is_empty());
    }

    #[test]
    fn explicit_choices_win_after_transcript_restore_then_startup_is_one_shot() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("a".into()),
            model: Some(("openai".into(), "gpt".into())),
            agent: Some("plan".into()),
            prompt: Some("ship it".into()),
            ..Default::default()
        });
        ready(&mut app);
        catalog_ready(&mut app);
        app.startup.agents_loaded = true;
        app.agents.push(
            serde_json::from_value(serde_json::json!({
                "name": "plan", "mode": "primary", "toolRules": [], "options": {}
            }))
            .unwrap(),
        );
        assert!(matches!(
            app.apply(AppEvent::Sessions(vec![session("a", None, 1)])),
            Some(Effect::LoadTranscript(_))
        ));
        let effect = app.apply(AppEvent::TranscriptLoaded("a".into(), Vec::new()));
        assert_eq!(app.selected_model, Some(("openai".into(), "gpt".into())));
        assert_eq!(app.selected_agent.as_deref(), Some("plan"));
        assert!(effect.is_none());
        let effect = app.apply(AppEvent::Tick);
        assert!(matches!(effect, Some(Effect::SendPrompt { text, .. }) if text == "ship it"));

        app.selected_model = Some(("other".into(), "later".into()));
        app.selected_agent = None;
        app.loading = Some("a".into());
        let reconnect = app.apply(AppEvent::TranscriptLoaded("a".into(), Vec::new()));
        assert!(reconnect.is_none());
        assert_eq!(app.selected_model, Some(("other".into(), "later".into())));
        assert!(app.selected_agent.is_none());
    }

    #[test]
    fn prompt_waits_again_if_auth_changes_during_transcript_load() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("a".into()),
            prompt: Some("go".into()),
            ..Default::default()
        });
        ready(&mut app);
        catalog_ready(&mut app);
        assert!(matches!(
            app.apply(AppEvent::Sessions(vec![session("a", None, 1)])),
            Some(Effect::LoadTranscript(_))
        ));
        app.auth_state = AuthState::InitialAuthRequired;
        assert!(
            app.apply(AppEvent::TranscriptLoaded("a".into(), Vec::new()))
                .is_none()
        );
        assert!(!matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::SendPrompt { .. })
        ));
        assert_eq!(app.composer.lines().join("\n"), "");
        app.auth_state = AuthState::Authenticated;
        assert!(matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::SendPrompt { text, .. }) if text == "go"
        ));
    }

    #[test]
    fn startup_prompt_never_sends_to_a_different_session_after_auth_pause() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("target".into()),
            prompt: Some("review me".into()),
            ..Default::default()
        });
        ready(&mut app);
        app.providers_loaded = true;
        app.apply(AppEvent::Sessions(vec![
            session("target", None, 1),
            session("other", None, 2),
        ]));
        app.auth_state = AuthState::InitialAuthRequired;
        app.apply(AppEvent::TranscriptLoaded("target".into(), Vec::new()));
        app.loading = Some("other".into());
        app.apply(AppEvent::TranscriptLoaded("other".into(), Vec::new()));
        app.auth_state = AuthState::Authenticated;
        assert!(!matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::SendPrompt { .. })
        ));
        assert_eq!(app.composer.lines().join("\n"), "review me");
        assert!(
            app.toast
                .as_ref()
                .is_some_and(|toast| toast.text.contains("target session changed"))
        );
    }

    #[test]
    fn create_and_load_failures_end_startup_visibly() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            prompt: Some("go".into()),
            ..Default::default()
        });
        ready(&mut app);
        app.providers_loaded = true;
        assert!(matches!(
            app.apply(AppEvent::Sessions(Vec::new())),
            Some(Effect::CreateSession)
        ));
        app.apply(AppEvent::SessionCreateFailed(
            "Could not create session".into(),
        ));
        assert_eq!(app.fatal.as_deref(), Some("Could not create session"));

        let mut load = AppState::new();
        load.configure_startup(StartupOptions {
            session: Some("a".into()),
            ..Default::default()
        });
        ready(&mut load);
        load.apply(AppEvent::Sessions(vec![session("a", None, 1)]));
        load.apply(AppEvent::LoadFailed("a".into()));
        assert_eq!(
            load.fatal.as_deref(),
            Some("Could not load startup session: a")
        );
    }

    #[test]
    fn explicit_session_lookup_failure_never_falls_back_or_sends() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("missing".into()),
            prompt: Some("must not send elsewhere".into()),
            ..Default::default()
        });
        ready(&mut app);
        app.providers_loaded = true;
        assert!(matches!(
            app.apply(AppEvent::Sessions(vec![session("other", None, 9)])),
            Some(Effect::LoadStartupSession(id)) if id == "missing"
        ));
        assert!(
            app.apply(AppEvent::StartupSessionFailed(
                "Startup session not found: missing".into()
            ))
            .is_none()
        );
        assert_eq!(
            app.fatal.as_deref(),
            Some("Startup session not found: missing")
        );
        assert!(app.apply(AppEvent::Tick).is_none());
        assert!(app.transcript.is_none());
    }

    #[test]
    fn explicit_session_lookup_does_not_wait_for_session_discovery() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            session: Some("direct".into()),
            ..Default::default()
        });
        ready(&mut app);
        assert!(matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::LoadStartupSession(id)) if id == "direct"
        ));
        assert!(matches!(
            app.apply(AppEvent::StartupSessionLoaded(session("direct", None, 1))),
            Some(Effect::LoadTranscript(id)) if id == "direct"
        ));
    }

    #[test]
    fn new_session_prompt_targets_the_created_session_once() {
        let mut app = AppState::new();
        app.configure_startup(StartupOptions {
            prompt: Some("start here".into()),
            ..Default::default()
        });
        ready(&mut app);
        catalog_ready(&mut app);
        assert!(matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::CreateSession)
        ));
        assert!(matches!(
            app.apply(AppEvent::SessionCreated(session("created", None, 1))),
            Some(Effect::LoadTranscript(id)) if id == "created"
        ));
        assert!(
            app.apply(AppEvent::TranscriptLoaded("created".into(), Vec::new()))
                .is_none()
        );
        assert!(matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::SendPrompt { session_id, text, .. })
                if session_id == "created" && text == "start here"
        ));
        assert!(!matches!(
            app.apply(AppEvent::Tick),
            Some(Effect::SendPrompt { .. })
        ));
    }
}
