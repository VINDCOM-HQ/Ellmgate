use serde_json::{Map, Value, json};

use super::*;
use crate::turn_gate::{ModelRef, Refusal};
use crate::turn_gate_fixture::ManagedFixture;

fn model(provider: &str, model: &str) -> ModelRef {
    ModelRef {
        provider_id: provider.to_string(),
        model_id: model.to_string(),
    }
}

#[test]
fn an_agent_model_written_as_provider_slash_model_is_read() {
    let settings = AgentRequestSettings::from_agent(Some(&json!({ "model": "gateway/haiku" })));
    assert_eq!(settings.model, Some(model("gateway", "haiku")));
}

#[test]
fn an_agent_model_written_as_an_object_is_read() {
    let settings = AgentRequestSettings::from_agent(Some(
        &json!({ "model": { "providerId": "gateway", "modelId": "haiku" } }),
    ));
    assert_eq!(settings.model, Some(model("gateway", "haiku")));
}

#[test]
fn a_bare_agent_model_keeps_an_empty_provider() {
    let settings = AgentRequestSettings::from_agent(Some(&json!({ "model": "haiku" })));
    assert_eq!(settings.model, Some(model("", "haiku")));
}

#[test]
fn an_agent_without_settings_changes_nothing() {
    assert_eq!(
        AgentRequestSettings::from_agent(None),
        AgentRequestSettings::default()
    );
    assert_eq!(
        AgentRequestSettings::from_agent(Some(&json!({ "model": "", "prompt": "x" }))),
        AgentRequestSettings::default()
    );
}

#[test]
fn temperature_and_top_p_are_read_within_their_ranges() {
    let settings =
        AgentRequestSettings::from_agent(Some(&json!({ "temperature": 0.2, "topP": 0.9 })));
    assert_eq!(settings.temperature, Some(0.2));
    assert_eq!(settings.top_p, Some(0.9));
}

#[test]
fn out_of_range_or_non_numeric_sampling_values_are_ignored() {
    for agent in [
        json!({ "temperature": -0.1, "topP": 1.5 }),
        json!({ "temperature": 2.5, "topP": -1 }),
        json!({ "temperature": "hot", "topP": true }),
    ] {
        let settings = AgentRequestSettings::from_agent(Some(&agent));
        assert_eq!(settings.temperature, None, "{agent}");
        assert_eq!(settings.top_p, None, "{agent}");
    }
}

#[test]
fn the_agent_model_replaces_the_model_on_the_message() {
    let message_model = json!({ "providerId": "gateway", "modelId": "sonnet" });
    let pinned = AgentRequestSettings::from_agent(Some(&json!({ "model": "gateway/haiku" })));
    assert_eq!(
        pinned.effective_model(message_model.clone()),
        json!({ "providerId": "gateway", "modelId": "haiku" })
    );
    assert_eq!(
        AgentRequestSettings::default().effective_model(message_model.clone()),
        message_model
    );
}

#[test]
fn sampling_settings_are_added_to_the_gateway_request() {
    let settings =
        AgentRequestSettings::from_agent(Some(&json!({ "temperature": 0.3, "topP": 0.8 })));
    let mut base = Map::new();
    base.insert(String::from("model"), json!("haiku"));
    let request = settings.with_sampling(base);
    assert_eq!(request.get("temperature"), Some(&json!(0.3)));
    assert_eq!(request.get("topP"), Some(&json!(0.8)));
    assert_eq!(request.get("model"), Some(&json!("haiku")));
}

#[test]
fn no_sampling_keys_are_sent_when_the_agent_sets_none() {
    let request = AgentRequestSettings::default().with_sampling(Map::new());
    assert!(request.get("temperature").is_none());
    assert!(request.get("topP").is_none());
}

#[test]
fn an_offered_agent_model_passes_the_policy_check() {
    let fixture = ManagedFixture::new("agent-model-offered", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        crate::turn_gate::check_agent_turn(&directory, &model("gateway", "haiku")),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn a_bare_agent_model_is_qualified_with_the_provider_that_offers_it() {
    let fixture = ManagedFixture::new("agent-model-bare", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        crate::turn_gate::check_agent_turn(&directory, &model("", "haiku")),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn an_agent_model_the_policy_does_not_allow_is_refused_with_an_agent_specific_error() {
    let fixture = ManagedFixture::new("agent-model-refused", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let refusal = crate::turn_gate::check_agent_turn(&directory, &model("gateway", "opus"))
        .expect_err("a model outside the policy must never be used");
    assert!(matches!(refusal, Refusal::AgentModelNotAvailable(_)));
    assert_eq!(refusal.code(), crate::turn_gate::MODEL_NOT_AVAILABLE_CODE);
    let error = refusal.session_error();
    assert_eq!(error["name"], "ModelNotAvailableError");
    assert_eq!(error["data"]["code"], "model_not_available");
    assert!(
        error["data"]["message"]
            .as_str()
            .is_some_and(|message| message.contains("agent")),
        "{error}"
    );
}

#[test]
fn a_local_top_p_key_reaches_the_resolved_agent() {
    let fixture = ManagedFixture::new("agent-top-p", false);
    let project = fixture.root.join("project");
    fixture.developer_override(r#"{"agent": {"build": {"temperature": 0.4, "top_p": 0.7}}}"#);
    let directory = project.to_string_lossy().to_string();
    let build = crate::agent::agent_get(&directory, "build").expect("build agent");
    let settings = AgentRequestSettings::from_agent(Some(&build));
    assert_eq!(settings.temperature, Some(0.4));
    assert_eq!(settings.top_p, Some(0.7));
}

async fn session_error_for(
    receiver: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    session_id: &str,
) -> Value {
    loop {
        let event = receiver.recv().await.expect("bus event");
        if event.payload["type"] == "session.turn.failed"
            && event.payload["properties"]["sessionId"] == session_id
        {
            return event.payload["properties"]["error"].clone();
        }
    }
}

#[tokio::test]
async fn a_turn_for_an_agent_pinned_to_a_disallowed_model_is_refused_even_with_an_offered_message_model()
 {
    let fixture = ManagedFixture::new("agent-model-loop", false);
    let project = fixture.root.join("project");
    fixture.developer_override(r#"{"agent": {"build": {"model": "gateway/opus"}}}"#);
    let directory = project.to_string_lossy().to_string();
    let state = fixture.state();
    let session_id = "ses_agent_model_loop";
    crate::store::test_support::seed_message(
        &state.storage,
        &directory,
        &json!({
            "id": "msg_agent_model_loop",
            "role": "user",
            "sessionId": session_id,
            "agent": "build",
            "model": { "providerId": "gateway", "modelId": "sonnet" },
            "time": { "created": 1 }
        }),
    );
    let mut receiver = crate::event_hub::subscribe();
    let error =
        crate::prompt::drive_session(&state, &directory, session_id, &directory, &directory)
            .await
            .expect_err("a disallowed agent model must not run");
    assert!(matches!(
        crate::turn_gate::refusal_of(&error),
        Some(Refusal::AgentModelNotAvailable(_))
    ));
    let published = session_error_for(&mut receiver, session_id).await;
    assert_eq!(published["name"], "ModelNotAvailableError");
}

fn offer_haiku_from_two_providers(fixture: &ManagedFixture) {
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({
            "provider": {
                "gateway": { "models": { "sonnet": {}, "haiku": {} } },
                "bedrock": { "models": { "haiku": {} } }
            }
        })
        .to_string(),
    )
    .expect("managed config");
}

#[test]
fn a_subagent_with_a_bare_model_offered_by_one_provider_runs_on_that_provider() {
    let fixture = ManagedFixture::new("subagent-model-bare", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        subagent_model(
            &directory,
            &json!({ "model": "haiku" }),
            &model("gateway", "sonnet"),
            ""
        ),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn a_subagent_with_an_ambiguous_bare_model_is_refused_with_an_agent_specific_error() {
    let fixture = ManagedFixture::new("subagent-model-ambiguous", false);
    offer_haiku_from_two_providers(&fixture);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let refusal = subagent_model(
        &directory,
        &json!({ "model": "haiku" }),
        &model("gateway", "sonnet"),
        "",
    )
    .expect_err("an ambiguous bare model must never be guessed");
    assert!(matches!(refusal, Refusal::AgentModelNotAvailable(_)));
}

#[test]
fn a_subagent_without_a_model_runs_on_the_parent_model_through_the_turn_gate() {
    let fixture = ManagedFixture::new("subagent-model-fallback", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        subagent_model(&directory, &json!({}), &model("gateway", "sonnet"), ""),
        Ok(model("gateway", "sonnet"))
    );
    assert!(matches!(
        subagent_model(&directory, &json!({}), &model("gateway", "opus"), ""),
        Err(Refusal::ModelNotAvailable(_))
    ));
}

fn routed_subagent(persona_model: &str) -> Value {
    json!({
        "modelStrategy": "routed",
        "model": { "providerId": "gateway", "modelId": persona_model },
        "routingRules": [{
            "conditions": [{ "type": "keyword_match", "operator": "matches", "value": "deploy" }],
            "model": { "providerId": "gateway", "modelId": "haiku" },
            "priority": 0
        }]
    })
}

#[test]
fn a_routed_subagent_runs_on_its_matching_rule_even_when_its_persona_model_is_not_allowed() {
    let fixture = ManagedFixture::new("subagent-routed-rule", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        subagent_model(
            &directory,
            &routed_subagent("opus"),
            &model("gateway", "sonnet"),
            "please deploy the release"
        ),
        Ok(model("gateway", "haiku"))
    );
}

#[test]
fn a_routed_subagent_with_no_matching_rule_falls_back_to_its_persona_model() {
    let fixture = ManagedFixture::new("subagent-routed-persona", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        subagent_model(
            &directory,
            &routed_subagent("sonnet"),
            &model("gateway", "opus"),
            "hello there"
        ),
        Ok(model("gateway", "sonnet"))
    );
}

#[test]
fn a_routed_subagent_whose_rule_and_persona_models_are_not_allowed_uses_the_organisation_default() {
    let fixture = ManagedFixture::new("subagent-routed-default", false);
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({
            "provider": { "gateway": { "defaultModel": "sonnet", "models": { "sonnet": {} } } }
        })
        .to_string(),
    )
    .expect("managed config");
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert_eq!(
        subagent_model(
            &directory,
            &routed_subagent("opus"),
            &model("gateway", "haiku"),
            "please deploy the release"
        ),
        Ok(model("gateway", "sonnet"))
    );
}

#[derive(Clone, Default)]
struct CapturedLog(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);

impl std::io::Write for CapturedLog {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> tracing_subscriber::fmt::MakeWriter<'a> for CapturedLog {
    type Writer = CapturedLog;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

fn settings_with_log(agent: &Value) -> (AgentRequestSettings, String) {
    let captured = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(captured.clone())
        .with_ansi(false)
        .finish();
    let settings = tracing::subscriber::with_default(subscriber, || {
        AgentRequestSettings::from_agent(Some(agent))
    });
    let text = captured
        .0
        .lock()
        .map(|buffer| String::from_utf8_lossy(&buffer).into_owned())
        .unwrap_or_default();
    (settings, text)
}

#[test]
fn an_unusable_agent_model_is_ignored_and_logged_without_its_value() {
    for agent in [
        json!({ "model": "secretprovider/" }),
        json!({ "model": "/" }),
        json!({ "model": 42 }),
        json!({ "model": { "providerId": "secretprovider" } }),
    ] {
        let (settings, log) = settings_with_log(&agent);
        assert_eq!(settings.model, None, "{agent}");
        assert!(log.contains("agent_setting_ignored"), "{agent}: {log}");
        assert!(log.contains("setting=\"model\""), "{agent}: {log}");
        assert!(!log.contains("secretprovider"), "{agent}: {log}");
    }
}

#[test]
fn an_unset_agent_model_is_not_logged() {
    for agent in [json!({}), json!({ "model": "" }), json!({ "model": null })] {
        let (settings, log) = settings_with_log(&agent);
        assert_eq!(settings.model, None, "{agent}");
        assert!(!log.contains("agent_setting_ignored"), "{agent}: {log}");
    }
}

#[test]
fn whitespace_around_the_agent_provider_and_model_is_trimmed() {
    for agent in [
        json!({ "model": " gateway / haiku " }),
        json!({ "model": { "providerId": " gateway ", "modelId": " haiku " } }),
    ] {
        let settings = AgentRequestSettings::from_agent(Some(&agent));
        assert_eq!(settings.model, Some(model("gateway", "haiku")), "{agent}");
    }
}

#[test]
fn an_ambiguous_bare_agent_model_is_refused() {
    let fixture = ManagedFixture::new("agent-model-ambiguous", false);
    offer_haiku_from_two_providers(&fixture);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert!(matches!(
        crate::turn_gate::check_agent_turn(&directory, &model("", "haiku")),
        Err(Refusal::AgentModelNotAvailable(_))
    ));
}

#[test]
fn a_bare_agent_model_id_containing_a_slash_is_qualified_with_the_provider_that_offers_it() {
    let fixture = ManagedFixture::new("agent-model-slash", false);
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({
            "provider": {
                "openrouter": { "models": { "meta-llama/llama-3": {} } }
            }
        })
        .to_string(),
    )
    .expect("managed config");
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    for spec in ["meta-llama/llama-3", "openrouter/meta-llama/llama-3"] {
        let pinned = AgentRequestSettings::from_agent(Some(&json!({ "model": spec })))
            .model
            .expect("a model");
        assert_eq!(
            crate::turn_gate::check_agent_turn(&directory, &pinned),
            Ok(model("openrouter", "meta-llama/llama-3")),
            "{spec}"
        );
    }
    assert!(matches!(
        crate::turn_gate::check_agent_turn(&directory, &model("meta-llama", "unknown")),
        Err(Refusal::AgentModelNotAvailable(_))
    ));
}

fn pin_build_agent(fixture: &ManagedFixture, model_spec: &str) -> String {
    let project = fixture.root.join("project");
    fixture
        .developer_override(&json!({ "agent": { "build": { "model": model_spec } } }).to_string());
    project.to_string_lossy().to_string()
}

fn prompt_with_model(model_id: &str) -> Value {
    json!({
        "agent": "build",
        "model": { "providerId": "gateway", "modelId": model_id },
        "parts": [{ "type": "text", "text": "hi" }]
    })
}

#[tokio::test]
async fn a_prompt_is_not_refused_for_a_message_model_the_pinned_agent_model_replaces() {
    let fixture = ManagedFixture::new("prompt-agent-pinned-offered", false);
    let directory = pin_build_agent(&fixture, "gateway/haiku");
    assert_eq!(
        crate::prompt_gate::prompt_refusal(&directory, &prompt_with_model("opus")).await,
        None
    );
}

#[tokio::test]
async fn a_prompt_for_an_agent_pinned_to_a_disallowed_model_is_refused_up_front() {
    let fixture = ManagedFixture::new("prompt-agent-pinned-refused", false);
    let directory = pin_build_agent(&fixture, "gateway/opus");
    assert!(matches!(
        crate::prompt_gate::prompt_refusal(&directory, &prompt_with_model("sonnet")).await,
        Some(Refusal::AgentModelNotAvailable(_))
    ));
}

#[tokio::test]
async fn a_prompt_for_an_agent_without_a_model_still_checks_the_message_model() {
    let fixture = ManagedFixture::new("prompt-agent-unpinned", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    assert!(matches!(
        crate::prompt_gate::prompt_refusal(&directory, &prompt_with_model("opus")).await,
        Some(Refusal::ModelNotAvailable(_))
    ));
    assert_eq!(
        crate::prompt_gate::prompt_refusal(&directory, &prompt_with_model("sonnet")).await,
        None
    );
}

fn offer_a_model_without_temperature(fixture: &ManagedFixture) -> String {
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({
            "provider": {
                "gateway": {
                    "models": { "sonnet": { "temperature": true }, "haiku": {}, "o3": { "temperature": false } }
                }
            }
        })
        .to_string(),
    )
    .expect("managed config");
    fixture.root.join("project").to_string_lossy().to_string()
}

#[test]
fn sampling_is_dropped_for_a_model_whose_catalogue_entry_does_not_support_temperature() {
    let fixture = ManagedFixture::new("sampling-unsupported", false);
    let directory = offer_a_model_without_temperature(&fixture);
    let settings =
        AgentRequestSettings::from_agent(Some(&json!({ "temperature": 0.3, "topP": 0.8 })));
    let dropped = settings.clone().for_model(&directory, "gateway", "o3");
    assert_eq!(dropped.temperature, None);
    assert_eq!(dropped.top_p, None);
    let request = dropped.with_sampling(Map::new());
    assert!(request.get("temperature").is_none());
    assert!(request.get("topP").is_none());
}

#[test]
fn sampling_is_kept_when_the_catalogue_supports_temperature_or_says_nothing() {
    let fixture = ManagedFixture::new("sampling-supported", false);
    let directory = offer_a_model_without_temperature(&fixture);
    let settings =
        AgentRequestSettings::from_agent(Some(&json!({ "temperature": 0.3, "topP": 0.8 })));
    for model_id in ["sonnet", "haiku", "not-in-catalogue"] {
        let kept = settings.clone().for_model(&directory, "gateway", model_id);
        assert_eq!(kept.temperature, Some(0.3), "{model_id}");
        assert_eq!(kept.top_p, Some(0.8), "{model_id}");
    }
}

#[tokio::test]
async fn gated_settings_qualify_a_pinned_agent_model_for_the_turn() {
    let fixture = ManagedFixture::new("gated-settings-pinned", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let agent = json!({ "model": "haiku", "temperature": 0.4 });
    let settings = gated_settings(
        &directory,
        "ses_gated_pinned",
        Some(&agent),
        &json!({}),
        &no_routing(),
    )
    .await
    .expect("an offered agent model passes");
    assert_eq!(settings.model, Some(model("gateway", "haiku")));
    assert_eq!(settings.temperature, Some(0.4));
}

#[tokio::test]
async fn gated_settings_check_the_message_model_when_the_agent_pins_none() {
    let fixture = ManagedFixture::new("gated-settings-unpinned", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let allowed = json!({ "model": { "providerId": "gateway", "modelId": "sonnet" } });
    let settings = gated_settings(&directory, "ses_gated_ok", None, &allowed, &no_routing())
        .await
        .expect("an offered message model passes");
    assert_eq!(settings.model, None);
    let refused = json!({ "model": { "providerId": "gateway", "modelId": "opus" } });
    let error = gated_settings(
        &directory,
        "ses_gated_refused",
        None,
        &refused,
        &no_routing(),
    )
    .await
    .expect_err("an unoffered message model is refused");
    assert!(matches!(
        crate::turn_gate::refusal_of(&error),
        Some(Refusal::ModelNotAvailable(_))
    ));
}

fn no_routing() -> RoutingRequest {
    RoutingRequest {
        text: String::new(),
        mode: crate::persona_routing::RunMode::Primary,
    }
}

fn routed_build_agent() -> Value {
    json!({
        "name": "build",
        "modelStrategy": "routed",
        "temperature": 0.4,
        "routingRules": [{
            "conditions": [{ "type": "keyword_match", "operator": "matches", "value": "deploy" }],
            "model": { "providerId": "gateway", "modelId": "haiku" },
            "priority": 0
        }]
    })
}

#[tokio::test]
async fn gated_settings_pin_the_routed_model_over_the_message_model() {
    let fixture = ManagedFixture::new("gated-settings-routed", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let agent = routed_build_agent();
    let message = json!({ "model": { "providerId": "gateway", "modelId": "sonnet" } });
    let routing = RoutingRequest {
        text: String::from("please deploy"),
        mode: crate::persona_routing::RunMode::Primary,
    };
    let settings = gated_settings(
        &directory,
        "ses_gated_routed",
        Some(&agent),
        &message,
        &routing,
    )
    .await
    .expect("an allowed routed model passes");
    assert_eq!(settings.model, Some(model("gateway", "haiku")));
    assert_eq!(settings.temperature, Some(0.4));
    assert_eq!(
        settings.effective_model(message["model"].clone()),
        json!({ "providerId": "gateway", "modelId": "haiku" })
    );
}

#[tokio::test]
async fn a_routed_turn_ignores_a_disallowed_message_model() {
    let fixture = ManagedFixture::new("gated-settings-routed-message", false);
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let agent = routed_build_agent();
    let message = json!({ "model": { "providerId": "gateway", "modelId": "opus" } });
    let routing = RoutingRequest {
        text: String::from("please deploy"),
        mode: crate::persona_routing::RunMode::Primary,
    };
    let settings = gated_settings(
        &directory,
        "ses_gated_routed_msg",
        Some(&agent),
        &message,
        &routing,
    )
    .await
    .expect("the message model does not decide a routed turn");
    assert_eq!(settings.model, Some(model("gateway", "haiku")));
}

#[tokio::test]
async fn a_routed_turn_with_no_allowed_model_is_refused_before_the_gateway() {
    let fixture = ManagedFixture::new("routed-turn-loop", false);
    std::fs::write(
        fixture.root.join("managed").join("ellmgate.json"),
        json!({ "provider": { "gateway": { "models": {} } } }).to_string(),
    )
    .expect("managed config");
    fixture.developer_override(
        &json!({
            "agent": {
                "build": {
                    "modelStrategy": "routed",
                    "routingRules": [{
                        "conditions": [{ "type": "keyword_match", "operator": "matches", "value": "deploy" }],
                        "model": { "providerId": "gateway", "modelId": "opus" },
                        "priority": 0
                    }]
                }
            }
        })
        .to_string(),
    );
    let directory = fixture.root.join("project").to_string_lossy().to_string();
    let state = fixture.state();
    let session_id = "ses_routed_turn_loop";
    crate::store::test_support::seed_message(
        &state.storage,
        &directory,
        &json!({
            "id": "msg_routed_turn_loop",
            "role": "user",
            "sessionId": session_id,
            "agent": "build",
            "model": { "providerId": "gateway", "modelId": "sonnet" },
            "time": { "created": 1 }
        }),
    );
    let mut receiver = crate::event_hub::subscribe();
    let error =
        crate::prompt::drive_session(&state, &directory, session_id, &directory, &directory)
            .await
            .expect_err("a routed persona with no allowed model must not run");
    assert!(matches!(
        crate::turn_gate::refusal_of(&error),
        Some(Refusal::AgentModelNotAvailable(_))
    ));
    let published = session_error_for(&mut receiver, session_id).await;
    assert_eq!(published["name"], "ModelNotAvailableError");
}
