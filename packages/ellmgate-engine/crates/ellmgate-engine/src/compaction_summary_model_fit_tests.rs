use super::*;

fn admin() -> Value {
    json!({ "providerId": "openai", "modelId": "mini" })
}

fn user() -> Value {
    json!({ "providerId": "anthropic", "modelId": "opus" })
}

fn limits(model: &Value) -> Value {
    match model["modelId"].as_str() {
        Some("mini") => json!({ "context": 16_000, "output": 4_000 }),
        Some("opus") => json!({ "context": 200_000, "output": 32_000 }),
        _ => json!({}),
    }
}

fn chosen() -> SummaryModels {
    choose_summary_models(Some(admin()), None, user())
}

#[test]
fn an_organisation_model_too_small_for_the_conversation_is_skipped() {
    assert_eq!(
        fit_summary_models(chosen(), 12_001, limits),
        SummaryModels {
            primary: user(),
            fallback: None,
        }
    );
}

#[test]
fn an_organisation_model_that_fits_keeps_its_one_retry() {
    assert_eq!(fit_summary_models(chosen(), 12_000, limits), chosen());
}

#[test]
fn an_unknown_context_limit_keeps_the_organisation_model() {
    let unknown = choose_summary_models(
        Some(json!({ "providerId": "x", "modelId": "unknown" })),
        None,
        user(),
    );
    assert_eq!(
        fit_summary_models(unknown, 1_000_000, limits).fallback,
        Some(user())
    );
}

#[test]
fn without_a_fallback_the_only_model_is_kept() {
    let only = choose_summary_models(None, None, admin());
    assert_eq!(fit_summary_models(only, 1_000_000, limits).primary, admin());
}
