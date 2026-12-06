use ellmgate_client::{DeviceKeyReason, TurnRefusal};
use ratatui::crossterm::event::{KeyEvent, KeyEventState};

use super::*;

fn ready_app() -> AppState {
    let mut app = AppState::new();
    let catalogue =
        ellmgate_client::testing::catalog_named(&[("anthropic", "Anthropic", &["claude-a"])]);
    app.apply(AppEvent::Providers(catalogue));
    app.focus = Focus::Composer;
    app
}

fn press(code: KeyCode) -> AppEvent {
    AppEvent::Input(Event::Key(KeyEvent {
        code,
        modifiers: KeyModifiers::NONE,
        kind: KeyEventKind::Press,
        state: KeyEventState::NONE,
    }))
}

fn refused(reason: DeviceKeyReason) -> AppEvent {
    AppEvent::ModelRefused(TurnRefusal::DeviceKeyUnavailable { reason })
}

#[test]
fn a_rejected_helper_signature_explains_itself_instead_of_saying_pending() {
    let mut app = ready_app();
    let effect = app.apply(refused(DeviceKeyReason::SignatureRejected));
    assert!(matches!(effect, Some(Effect::ReloadCatalog)));
    assert_eq!(
        app.model_availability
            .as_ref()
            .map(|notice| notice.reason.clone()),
        Some(ModelUnavailable::DeviceKeyUnavailable(
            DeviceKeyReason::SignatureRejected
        ))
    );
    let view = app.model_availability_view().expect("the screen is shown");
    assert_eq!(view.tone, AvailabilityTone::Blocked);
    assert_eq!(view.status, "DEVICE KEY UNAVAILABLE");
    assert!(
        view.explanation
            .contains("keychain helper isn't signed by your organisation's release identity"),
        "{}",
        view.explanation
    );
    assert!(
        view.next_step.contains("administrator"),
        "{}",
        view.next_step
    );
    assert!(!view.explanation.contains("not been applied yet"));
}

#[test]
fn every_device_key_reason_has_its_own_explanation() {
    let explanations: std::collections::HashSet<String> = [
        DeviceKeyReason::SignatureRejected,
        DeviceKeyReason::NotFound,
        DeviceKeyReason::Untrusted,
        DeviceKeyReason::Unknown,
    ]
    .into_iter()
    .map(|reason| {
        let mut app = ready_app();
        app.apply(refused(reason));
        app.model_availability_view()
            .map(|view| view.explanation)
            .unwrap_or_default()
    })
    .collect();
    assert_eq!(explanations.len(), 4);
}

#[test]
fn an_unavailable_device_key_blocks_sending_and_keeps_the_draft() {
    let mut app = ready_app();
    app.apply(refused(DeviceKeyReason::NotFound));
    app.apply(press(KeyCode::Esc));
    for character in "draft".chars() {
        app.apply(press(KeyCode::Char(character)));
    }
    assert!(app.apply(press(KeyCode::Enter)).is_none());
    assert_eq!(app.composer.lines().join(""), "draft");
    assert!(app.model_availability_shown());
}
