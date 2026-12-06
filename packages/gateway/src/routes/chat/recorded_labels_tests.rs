use std::sync::Arc;

use super::*;
use crate::providers::ProviderRegistry;
use crate::scripted_provider::ScriptedProvider;

fn registry_with(ids: &[&'static str]) -> ProviderRegistry {
    let mut registry = ProviderRegistry::new();
    for id in ids {
        registry.insert(id, Arc::new(ScriptedProvider::with_scripts(Vec::new())));
    }
    registry
}

#[test]
fn real_model_identifiers_are_recorded_verbatim() {
    for model in [
        "gpt-4o",
        "claude-3-5-sonnet@20240620",
        "anthropic.claude-v2:1",
        "models/gemini-1.5-pro",
        "meta-llama/Llama-3.1-8B_Instruct",
        "o3",
    ] {
        assert_eq!(recorded_model_label(model), model);
    }
}

#[test]
fn characters_outside_the_identifier_set_are_recorded_as_unknown() {
    for model in [
        "",
        "gpt 4o",
        "bad\r\nmodel",
        "line\nbreak",
        "\u{1b}[31mred",
        "gpt\u{2010}4o",
        "a,b",
        "quote\"d",
        "semi;colon",
        "<script>",
        "tab\tchar",
        "nul\0byte",
    ] {
        assert_eq!(recorded_model_label(model), UNRECORDABLE_LABEL, "{model:?}");
    }
}

#[test]
fn spreadsheet_formula_prefixes_are_recorded_as_unknown() {
    for model in ["=HYPERLINK(x)", "+cmd", "-2+3", "@SUM(A1)", "=1"] {
        assert_eq!(recorded_model_label(model), UNRECORDABLE_LABEL, "{model:?}");
        assert_eq!(
            recorded_provider_label(model),
            UNRECORDABLE_LABEL,
            "{model:?}"
        );
    }
}

#[test]
fn length_limits_match_the_console_ingest_caps() {
    let model_at_limit = "m".repeat(MAX_RECORDED_MODEL_CHARS);
    let model_over_limit = "m".repeat(MAX_RECORDED_MODEL_CHARS + 1);
    assert_eq!(recorded_model_label(&model_at_limit), model_at_limit);
    assert_eq!(recorded_model_label(&model_over_limit), UNRECORDABLE_LABEL);
    let provider_at_limit = "p".repeat(MAX_RECORDED_PROVIDER_CHARS);
    let provider_over_limit = "p".repeat(MAX_RECORDED_PROVIDER_CHARS + 1);
    assert_eq!(
        recorded_provider_label(&provider_at_limit),
        provider_at_limit
    );
    assert_eq!(
        recorded_provider_label(&provider_over_limit),
        UNRECORDABLE_LABEL
    );
    assert_eq!(MAX_RECORDED_MODEL_CHARS, 255);
    assert_eq!(MAX_RECORDED_PROVIDER_CHARS, 128);
}

#[test]
fn only_configured_providers_are_recorded() {
    let registry = registry_with(&["openai", "anthropic"]);
    assert_eq!(
        configured_provider_label(Some("openai"), &registry),
        "openai"
    );
    assert_eq!(
        configured_provider_label(Some("hidden-provider"), &registry),
        UNRECORDABLE_LABEL
    );
    assert_eq!(
        configured_provider_label(None, &registry),
        UNRECORDABLE_LABEL
    );
    assert_eq!(
        configured_provider_label(Some("open ai"), &registry),
        UNRECORDABLE_LABEL
    );
}

#[test]
fn the_unknown_placeholder_is_itself_recordable() {
    assert_eq!(recorded_model_label(UNRECORDABLE_LABEL), UNRECORDABLE_LABEL);
    assert_eq!(
        recorded_provider_label(UNRECORDABLE_LABEL),
        UNRECORDABLE_LABEL
    );
}
