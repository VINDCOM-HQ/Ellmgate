use ellmgate_engine_config::ImprovementMode;

use super::*;

fn view(mode: ImprovementMode, ceiling: Option<f64>, targeted: bool) -> View {
    View {
        targeted,
        mode,
        candidates: 2,
        ceiling_usd: ceiling,
        lessons: false,
        max_kept: 0,
        harness_version: 1,
        max_steps: None,
        skills: Vec::new(),
        tool_set: None,
    }
}

#[test]
fn the_loop_is_available_only_when_every_condition_holds() {
    let automatic = view(ImprovementMode::Automatic, Some(2.0), true);
    assert_eq!(available(&automatic, true, false), Ok(2.0));
    assert_eq!(
        available(
            &view(ImprovementMode::Automatic, Some(2.0), false),
            true,
            true
        ),
        Err(Unavailable::NotTargeted)
    );
    assert_eq!(
        available(&view(ImprovementMode::Off, Some(2.0), true), true, true),
        Err(Unavailable::Off)
    );
    assert_eq!(
        available(&view(ImprovementMode::Automatic, None, true), true, true),
        Err(Unavailable::NoCeiling)
    );
    assert_eq!(
        available(
            &view(ImprovementMode::Automatic, Some(0.0), true),
            true,
            true
        ),
        Err(Unavailable::NoCeiling)
    );
    assert_eq!(
        available(&automatic, false, true),
        Err(Unavailable::NotRoot)
    );
}

#[test]
fn offer_mode_runs_only_when_asked() {
    let offer = view(ImprovementMode::Offer, Some(1.0), true);
    assert_eq!(
        available(&offer, true, false),
        Err(Unavailable::NotRequested)
    );
    assert_eq!(available(&offer, true, true), Ok(1.0));
}

#[test]
fn a_model_without_input_and_output_prices_has_an_unknown_cost() {
    use serde_json::json;
    assert!(cost_known(&json!({ "input": 3.0, "output": 15.0 })));
    assert!(cost_known(&json!({ "input": 0.0, "output": 0.0 })));
    assert!(!cost_known(&json!({})));
    assert!(!cost_known(&json!({ "input": 3.0 })));
    assert!(!cost_known(&json!({ "input": "3", "output": 15.0 })));
    assert!(!cost_known(&json!({ "input": -1.0, "output": 15.0 })));
}

#[test]
fn a_persona_offers_the_loop_only_when_targeted_switched_on_and_capped() {
    for mode in [ImprovementMode::Automatic, ImprovementMode::Offer] {
        assert!(offered(&view(mode, Some(0.5), true)), "{mode:?}");
    }
    assert!(!offered(&view(
        ImprovementMode::Automatic,
        Some(0.5),
        false
    )));
    assert!(!offered(&view(ImprovementMode::Off, Some(0.5), true)));
    assert!(!offered(&view(ImprovementMode::Automatic, None, true)));
    assert!(!offered(&view(ImprovementMode::Automatic, Some(0.0), true)));
    assert!(!offered(&view(
        ImprovementMode::Automatic,
        Some(-1.0),
        true
    )));
    assert!(!offered(&view(
        ImprovementMode::Automatic,
        Some(f64::NAN),
        true
    )));
}

#[test]
fn per_session_reasons_do_not_withdraw_the_offer() {
    let offer = view(ImprovementMode::Offer, Some(1.0), true);
    assert!(offered(&offer));
    assert_eq!(available(&offer, false, true), Err(Unavailable::NotRoot));
    assert_eq!(
        available(&offer, true, false),
        Err(Unavailable::NotRequested)
    );
}
