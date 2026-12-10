use ellmgate_client::{ModelSuggestion, TurnRefusal};
use ellmgate_engine_api::catalog::ProviderInfo;
use ellmgate_engine_api::settings::{CompactionSettings, EffectiveSettings};
use ratatui::crossterm::event::{KeyEvent, KeyEventState};

use super::*;

fn two_providers() -> Vec<ProviderInfo> {
    ellmgate_client::testing::catalog_named(&[
        ("anthropic", "Anthropic", &["claude-a", "claude-b"]),
        ("openai", "OpenAI", &["gpt-a"]),
    ])
    .into_iter()
    .map(|provider| ProviderInfo {
        default_model_id: (provider.id == "anthropic").then(|| String::from("claude-a")),
        ..provider
    })
    .collect()
}

fn empty() -> Vec<ProviderInfo> {
    ellmgate_client::testing::catalog(&[], &[])
}

fn press(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(KeyEvent {
        code,
        modifiers: KeyModifiers::NONE,
        kind: KeyEventKind::Press,
        state: KeyEventState::NONE,
    }))
}

fn type_text(app: &mut AppState, text: &str) {
    for character in text.chars() {
        app.apply(press(KeyCode::Char(character)));
    }
}

fn suggestion(provider: &str, model: &str) -> ModelSuggestion {
    ModelSuggestion {
        provider_id: provider.to_string(),
        model_id: model.to_string(),
    }
}

fn not_available(suggestions: Vec<ModelSuggestion>) -> AppEvent {
    AppEvent::ModelRefused(TurnRefusal::ModelNotAvailable { suggestions })
}

fn ready_app() -> AppState {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(two_providers()));
    app.focus = Focus::Composer;
    app
}

fn toast_text(app: &AppState) -> String {
    app.toast
        .as_ref()
        .map(|toast| toast.text.clone())
        .unwrap_or_default()
}

fn reason(app: &AppState) -> Option<ModelUnavailable> {
    app.model_availability
        .as_ref()
        .map(|notice| notice.reason.clone())
}

#[test]
fn an_empty_catalogue_shows_the_no_model_screen_instead_of_an_error() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(empty()));
    assert_eq!(reason(&app), Some(ModelUnavailable::NoneConfigured));
    let view = app.model_availability_view().expect("the screen is shown");
    assert_eq!(view.tone, AvailabilityTone::Blocked);
    assert!(
        view.explanation.contains("no models"),
        "{}",
        view.explanation
    );
    assert!(
        view.next_step.contains("administrator"),
        "{}",
        view.next_step
    );
    assert!(view.suggestions.is_empty());
}

#[test]
fn the_no_model_screen_keeps_the_draft_and_blocks_sending() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(empty()));
    app.focus = Focus::Composer;
    assert!(app.apply(press(KeyCode::Esc)).is_none());
    assert!(
        app.model_availability_view().is_none(),
        "Esc closes the screen"
    );
    type_text(&mut app, "hello");
    assert!(app.apply(press(KeyCode::Enter)).is_none());
    assert_eq!(app.composer.lines().join(""), "hello");
    assert!(
        app.model_availability_view().is_some(),
        "sending without a model brings the screen back"
    );
}

#[test]
fn a_refusal_offers_only_locally_offered_suggestions_and_reloads_the_catalogue() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-b")));
    let effect = app.apply(not_available(vec![
        suggestion("anthropic", "claude-a"),
        suggestion("ghost", "never-offered"),
        suggestion("openai", "gpt-a"),
    ]));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
    assert_eq!(
        reason(&app),
        Some(ModelUnavailable::NotEntitled {
            model: Some((String::from("anthropic"), String::from("claude-b")))
        })
    );
    let view = app.model_availability_view().expect("shown");
    assert_eq!(view.tone, AvailabilityTone::Warning);
    assert!(view.explanation.contains("anthropic/claude-b"));
    assert_eq!(
        view.suggestions,
        vec![
            String::from("anthropic/claude-a"),
            String::from("openai/gpt-a")
        ]
    );
}

#[test]
fn choosing_a_suggestion_selects_it_and_returns_to_the_draft() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-b")));
    app.set_composer_text("keep me");
    app.apply(not_available(vec![suggestion("openai", "gpt-a")]));
    assert!(app.apply(press(KeyCode::Char('1'))).is_none());
    assert_eq!(
        app.selected_model,
        Some((String::from("openai"), String::from("gpt-a")))
    );
    assert!(app.model_availability.is_none());
    assert_eq!(app.focus, Focus::Composer);
    assert_eq!(app.composer.lines().join(""), "keep me");
    assert!(toast_text(&app).contains("openai/gpt-a"));
}

#[test]
fn an_out_of_range_choice_changes_nothing() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-b")));
    app.apply(not_available(vec![suggestion("openai", "gpt-a")]));
    app.apply(press(KeyCode::Char('5')));
    assert!(app.model_availability.is_some());
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-b")))
    );
}

#[test]
fn a_refused_model_whose_provider_left_the_catalogue_reads_as_provider_unavailable() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("mistral"), String::from("large")));
    app.apply(not_available(vec![suggestion("anthropic", "claude-a")]));
    assert_eq!(
        reason(&app),
        Some(ModelUnavailable::ProviderUnavailable {
            provider_id: String::from("mistral")
        })
    );
    let view = app.model_availability_view().expect("shown");
    assert!(view.explanation.contains("mistral"), "{}", view.explanation);
}

#[test]
fn a_refusal_with_nothing_offered_anywhere_reads_as_no_model() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(empty()));
    app.model_availability = None;
    app.apply(not_available(Vec::new()));
    assert_eq!(reason(&app), Some(ModelUnavailable::NoneConfigured));
}

#[test]
fn a_gateway_refusal_for_a_listed_model_waits_for_the_catalogue_to_change() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-a")));
    app.apply(not_available(Vec::new()));
    app.apply(AppEvent::Providers(two_providers()));
    assert!(
        app.model_availability.is_some(),
        "the same catalogue is not a change in availability"
    );
    app.apply(AppEvent::Providers(
        ellmgate_client::testing::catalog_named(&[("openai", "OpenAI", &["gpt-a"])]),
    ));
    assert!(app.model_availability.is_some());
    app.apply(AppEvent::Providers(two_providers()));
    assert!(app.model_availability.is_none(), "the model came back");
}

#[test]
fn a_pending_configuration_blocks_sending_and_checks_again_automatically() {
    let mut app = ready_app();
    let effect = app.apply(AppEvent::ModelRefused(TurnRefusal::ConfigPending));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
    assert_eq!(reason(&app), Some(ModelUnavailable::ConfigPending));
    app.apply(press(KeyCode::Esc));
    type_text(&mut app, "draft");
    assert!(app.apply(press(KeyCode::Enter)).is_none());
    assert_eq!(app.composer.lines().join(""), "draft");
    let reloads = (0..AVAILABILITY_RETRY_TICKS)
        .filter_map(|_| app.apply(AppEvent::Tick))
        .filter(|effect| matches!(effect, Effect::ReloadCatalog))
        .count();
    assert_eq!(reloads, 1);
}

#[test]
fn an_offline_expired_configuration_tells_the_person_to_reconnect_and_lets_them_send_again() {
    let mut app = ready_app();
    let effect = app.apply(AppEvent::ModelRefused(TurnRefusal::ConfigOfflineExpired));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
    assert_eq!(reason(&app), Some(ModelUnavailable::OfflineExpired));
    let view = app.model_availability_view().expect("a notice");
    assert_eq!(view.title, " Reconnect to your organisation ");
    assert!(
        view.next_step
            .starts_with("Reconnect to your organisation's network")
    );
    app.apply(AppEvent::Providers(two_providers()));
    assert_eq!(
        reason(&app),
        Some(ModelUnavailable::OfflineExpired),
        "a catalogue reload cannot tell that the console is reachable again"
    );
    let reloads = (0..AVAILABILITY_RETRY_TICKS)
        .filter_map(|_| app.apply(AppEvent::Tick))
        .filter(|effect| matches!(effect, Effect::ReloadCatalog))
        .count();
    assert_eq!(reloads, 0);
    app.apply(press(KeyCode::Esc));
    type_text(&mut app, "draft");
    assert!(
        app.apply(press(KeyCode::Enter)).is_some(),
        "the person can try again"
    );
    assert!(app.model_availability.is_none());
}

#[test]
fn availability_returning_clears_the_screen_and_says_so() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(empty()));
    app.apply(AppEvent::Providers(two_providers()));
    assert!(app.model_availability.is_none());
    assert_eq!(toast_text(&app), MODELS_AVAILABLE_AGAIN_NOTICE);
}

#[test]
fn a_stale_selection_falls_back_to_the_deployment_default_with_a_notice() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("openai"), String::from("gpt-retired")));
    app.apply(AppEvent::Providers(two_providers()));
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-a")))
    );
    let toast = toast_text(&app);
    assert!(toast.contains("openai/gpt-retired"), "{toast}");
    assert!(toast.contains("anthropic/claude-a"), "{toast}");
}

#[test]
fn the_configured_deployment_model_is_preferred_as_the_fallback() {
    let mut app = ready_app();
    app.apply(AppEvent::EngineConfig(EffectiveSettings {
        default_model: Some(ellmgate_engine_api::ModelRef {
            provider_id: String::from("openai"),
            model_id: String::from("gpt-a"),
        }),
        compaction: CompactionSettings::default(),
        session_exports: None,
        effort_policy: None,
        logging: None,
        execution: ellmgate_engine_api::settings::ExecutionStatus {
            elevated: false,
            kinds: Vec::new(),
            effective: ellmgate_engine_api::settings::ElevatedExecutionMode::Refuse,
        },
    }));
    app.selected_model = Some((String::from("anthropic"), String::from("claude-gone")));
    app.apply(AppEvent::Providers(two_providers()));
    assert_eq!(
        app.selected_model,
        Some((String::from("openai"), String::from("gpt-a")))
    );
}

#[test]
fn a_session_error_refusal_opens_the_screen() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-b")));
    let event = crate::test_support::event(
        "session.turn.failed",
        serde_json::json!({"sessionId":"ses_1","error":{"code":"model_not_available","message":"engine text"}}),
    );
    let effect = app.apply(AppEvent::Server(event));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
    assert!(matches!(
        reason(&app),
        Some(ModelUnavailable::NotEntitled { .. })
    ));
    assert_ne!(toast_text(&app), "engine text");
}

#[test]
fn r_checks_again_and_m_opens_the_model_picker() {
    let mut app = ready_app();
    app.selected_model = Some((String::from("anthropic"), String::from("claude-b")));
    app.apply(not_available(Vec::new()));
    assert!(matches!(
        app.apply(press(KeyCode::Char('r'))),
        Some(Effect::ReloadCatalog)
    ));
    assert!(app.apply(press(KeyCode::Char('m'))).is_none());
    assert!(matches!(app.overlay, Some(Overlay::Models(_))));
    assert!(app.model_availability_view().is_none());
}

#[test]
fn automatic_checks_wait_while_signed_out() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(empty()));
    app.auth_state = AuthState::InitialAuthRequired;
    let reloads = (0..AVAILABILITY_RETRY_TICKS * 2)
        .filter_map(|_| app.apply(AppEvent::Tick))
        .filter(|effect| matches!(effect, Effect::ReloadCatalog))
        .count();
    assert_eq!(reloads, 0);
}

fn catalogue_defaulting_to_second_model() -> Vec<ProviderInfo> {
    ellmgate_client::testing::catalog_named(&[
        ("anthropic", "Anthropic", &["claude-a", "claude-b"]),
        ("openai", "OpenAI", &["gpt-a"]),
    ])
    .into_iter()
    .map(|provider| ProviderInfo {
        default_model_id: (provider.id == "anthropic").then(|| String::from("claude-b")),
        ..provider
    })
    .collect()
}

#[test]
fn with_no_model_chosen_the_provider_default_model_is_selected_not_the_first_listed() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(catalogue_defaulting_to_second_model()));
    assert_eq!(
        app.selected_model,
        Some((String::from("anthropic"), String::from("claude-b")))
    );
}

#[test]
fn with_no_model_chosen_the_configured_deployment_model_is_selected_first() {
    let mut app = AppState::new();
    app.apply(AppEvent::EngineConfig(EffectiveSettings {
        default_model: Some(ellmgate_engine_api::ModelRef {
            provider_id: String::from("openai"),
            model_id: String::from("gpt-a"),
        }),
        compaction: CompactionSettings::default(),
        session_exports: None,
        effort_policy: None,
        logging: None,
        execution: ellmgate_engine_api::settings::ExecutionStatus {
            elevated: false,
            kinds: Vec::new(),
            effective: ellmgate_engine_api::settings::ElevatedExecutionMode::Refuse,
        },
    }));
    app.apply(AppEvent::Providers(catalogue_defaulting_to_second_model()));
    assert_eq!(
        app.selected_model,
        Some((String::from("openai"), String::from("gpt-a")))
    );
}

#[test]
fn the_config_gate_hides_the_no_model_screen_so_only_one_dialog_shows() {
    let mut app = AppState::new();
    app.apply(AppEvent::Providers(empty()));
    assert!(app.model_availability_view().is_some());
    app.config_state = ConfigState::NoModels {
        message: String::from("No AI models are configured for your account."),
    };
    assert!(!app.model_availability_shown());
    assert!(app.model_availability_view().is_none());
    app.config_state = ConfigState::Ready;
    assert!(app.model_availability_shown());
    assert!(app.model_availability_view().is_some());
}
