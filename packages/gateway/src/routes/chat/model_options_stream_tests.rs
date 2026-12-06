use super::usage_idempotency_stream_tests::harness;
use super::*;
use crate::providers::ChatProvider;
use crate::scripted_provider::{ScriptedProvider, done, usage};

fn answering() -> Arc<ScriptedProvider> {
    Arc::new(ScriptedProvider::with_scripts(vec![vec![
        usage(10, 2),
        done("stop"),
    ]]))
}

#[tokio::test]
async fn every_wire_sends_the_provider_request_through_the_providers_the_turn_hands_on() {
    for wire in [WireMode::Native, WireMode::OpenAi, WireMode::Responses] {
        let shared = answering();
        let handed = answering();
        let h = harness(
            vec![("openai", shared.clone())],
            Arc::new(crate::advisor::NoOpAdvisor),
            false,
            wire,
        );
        let handed_provider: Arc<dyn ChatProvider> = handed.clone();
        let Some(providers) = h.params.providers.replacing("openai", |_| handed_provider) else {
            panic!("{wire:?} harness registers openai");
        };
        let params = StartStreamParams {
            providers: Arc::new(providers),
            max_tokens: Some(32),
            temperature: Some(0.5),
            ..h.params
        };
        let outcome = start_step_stream(params, None, true).await;
        assert!(outcome.is_ok(), "{wire:?} turn finished");
        let sent = handed
            .requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        assert_eq!(sent.len(), 1, "{wire:?} opened one provider stream");
        assert_eq!(sent[0].max_tokens, Some(32), "{wire:?} output limit");
        assert_eq!(sent[0].temperature, Some(0.5), "{wire:?} temperature");
        assert_eq!(shared.calls(), 0, "{wire:?} bypassed the shared providers");
    }
}

#[test]
fn prepare_shapes_the_turn_before_anything_is_stored_and_hands_on_the_tuned_providers() {
    let prepare = include_str!("prepare.rs");
    let body = prepare
        .split("pub(crate) async fn prepare_start_stream_params(")
        .nth(1)
        .expect("prepare body");
    let inputs = body
        .find("super::model_inputs::enforce_model_inputs(")
        .expect("model input check");
    let options = body
        .find("crate::model_options::for_turn(")
        .expect("model options hook");
    let stored = body.find("persist_message(").expect("user message store");
    let compaction = body
        .find("crate::session_compaction::compact_for_turn(")
        .expect("compaction");
    assert!(inputs < options && options < stored && options < compaction);
    for field in [
        "temperature: sampling.temperature,",
        "max_tokens: sampling.max_tokens,",
        "top_p: sampling.top_p,",
        "response_format: sampling.response_format,",
        "stop: sampling.stop,",
        "presence_penalty: sampling.presence_penalty,",
        "frequency_penalty: sampling.frequency_penalty,",
        "seed: sampling.seed,",
    ] {
        assert!(body.contains(field), "prepare hands on {field}");
    }
    assert!(body.contains("let providers = turn_options.providers;"));
    assert!(!body.contains("body.temperature"));
    assert!(!body.contains("body.max_tokens"));
}
