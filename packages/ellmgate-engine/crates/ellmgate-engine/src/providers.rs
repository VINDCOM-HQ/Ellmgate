use serde_json::{Map, Value, json};

use crate::config;
use crate::config_get::config_get_internal;

const WIDELY_SUPPORTED_EFFORTS: [&str; 3] = ["low", "medium", "high"];
const OPENAI_EFFORTS: [&str; 6] = ["none", "minimal", "low", "medium", "high", "xhigh"];

fn as_object(value: &Value) -> Map<String, Value> {
    value.as_object().cloned().unwrap_or_default()
}

fn opt_str<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key).and_then(Value::as_str)
}

fn opt_bool(value: &Value, key: &str) -> Option<bool> {
    value.get(key).and_then(Value::as_bool)
}

fn opt_f64(value: &Value, key: &str) -> Option<f64> {
    value.get(key).and_then(Value::as_f64)
}

fn opt_i64(value: &Value, key: &str) -> Option<i64> {
    value.get(key).and_then(Value::as_i64)
}

fn number(value: f64) -> Value {
    serde_json::Number::from_f64(value)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn modality(model: &Value, direction: &str, kind: &str, default_value: bool) -> bool {
    let list = model
        .get("modalities")
        .and_then(|value| value.get(direction))
        .and_then(Value::as_array);
    match list {
        Some(items) => items.iter().any(|item| item.as_str() == Some(kind)),
        None => default_value,
    }
}

fn effort_map(efforts: &[&str], build: impl Fn(&str) -> Value) -> Value {
    let mut map = Map::new();
    for effort in efforts {
        map.insert((*effort).to_string(), build(effort));
    }
    Value::Object(map)
}

fn variants(model: &Value) -> Value {
    let reasoning = model
        .get("capabilities")
        .and_then(|value| opt_bool(value, "reasoning"))
        .unwrap_or(false);
    if !reasoning {
        return json!({});
    }
    let id = opt_str(model, "id").unwrap_or_default().to_lowercase();
    let api = model.get("api").cloned().unwrap_or_else(|| json!({}));
    let npm = opt_str(&api, "npm").unwrap_or_default();
    let api_id = opt_str(&api, "id").unwrap_or_default();
    let release_date = opt_str(model, "release_date").unwrap_or_default();
    let limit_output = model
        .get("limit")
        .and_then(|value| opt_i64(value, "output"))
        .unwrap_or(0);

    if ["deepseek", "minimax", "glm", "mistral", "kimi", "k2p5"]
        .iter()
        .any(|needle| id.contains(needle))
    {
        return json!({});
    }

    if id.contains("grok") && id.contains("grok-3-mini") {
        if npm == "@openrouter/ai-sdk-provider" {
            return json!({
                "low": { "reasoning": { "effort": "low" } },
                "high": { "reasoning": { "effort": "high" } }
            });
        }
        return json!({
            "low": { "reasoningEffort": "low" },
            "high": { "reasoningEffort": "high" }
        });
    }
    if id.contains("grok") {
        return json!({});
    }

    match npm {
        "@openrouter/ai-sdk-provider" => {
            if !id.contains("gpt") && !id.contains("gemini-3") {
                return json!({});
            }
            effort_map(
                &OPENAI_EFFORTS,
                |effort| json!({ "reasoning": { "effort": effort } }),
            )
        }
        "@ai-sdk/gateway" => effort_map(
            &OPENAI_EFFORTS,
            |effort| json!({ "reasoningEffort": effort }),
        ),
        "@ai-sdk/cerebras"
        | "@ai-sdk/togetherai"
        | "@ai-sdk/xai"
        | "@ai-sdk/deepinfra"
        | "@ai-sdk/openai-compatible" => effort_map(
            &WIDELY_SUPPORTED_EFFORTS,
            |effort| json!({ "reasoningEffort": effort }),
        ),
        "@ai-sdk/azure" => {
            if id == "o1-mini" {
                return json!({});
            }
            let mut efforts: Vec<&str> = vec!["low", "medium", "high"];
            if id.contains("gpt-5-") || id == "gpt-5" {
                efforts.insert(0, "minimal");
            }
            if id.contains("codex") && (id.contains("5.2") || id.contains("5.3")) {
                efforts.push("xhigh");
            }
            effort_map(&efforts, |effort| {
                json!({
                    "reasoningEffort": effort,
                    "reasoningSummary": "auto",
                    "include": ["reasoning.encrypted_content"]
                })
            })
        }
        "@ai-sdk/openai" => {
            if id == "gpt-5-pro" {
                return json!({});
            }
            let mut efforts: Vec<&str> = Vec::new();
            if id.contains("codex") {
                efforts.extend_from_slice(&WIDELY_SUPPORTED_EFFORTS);
                if id.contains("5.2") || id.contains("5.3") {
                    efforts.push("xhigh");
                }
            } else {
                efforts.extend_from_slice(&WIDELY_SUPPORTED_EFFORTS);
                if id.contains("gpt-5-") || id == "gpt-5" {
                    efforts.insert(0, "minimal");
                }
                if release_date >= "2025-11-13" {
                    efforts.insert(0, "none");
                }
                if release_date >= "2025-12-04" {
                    efforts.push("xhigh");
                }
            }
            effort_map(&efforts, |effort| {
                json!({
                    "reasoningEffort": effort,
                    "reasoningSummary": "auto",
                    "include": ["reasoning.encrypted_content"]
                })
            })
        }
        "@ai-sdk/anthropic" | "@ai-sdk/google-vertex/anthropic" => {
            let high_budget = 16_000_i64.min(limit_output / 2 - 1);
            let max_budget = 31_999_i64.min(limit_output - 1);
            json!({
                "high": { "thinking": { "type": "enabled", "budgetTokens": high_budget } },
                "max": { "thinking": { "type": "enabled", "budgetTokens": max_budget } }
            })
        }
        "@ai-sdk/amazon-bedrock" => {
            if api_id.contains("anthropic") {
                return json!({
                    "high": { "reasoningConfig": { "type": "enabled", "budgetTokens": 16000 } },
                    "max": { "reasoningConfig": { "type": "enabled", "budgetTokens": 31999 } }
                });
            }
            effort_map(
                &WIDELY_SUPPORTED_EFFORTS,
                |effort| json!({ "reasoningConfig": { "type": "enabled", "maxReasoningEffort": effort } }),
            )
        }
        "@ai-sdk/google-vertex" | "@ai-sdk/google" => {
            if id.contains("2.5") {
                return json!({
                    "high": { "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 16000 } },
                    "max": { "thinkingConfig": { "includeThoughts": true, "thinkingBudget": 24576 } }
                });
            }
            effort_map(
                &["low", "high"],
                |effort| json!({ "includeThoughts": true, "thinkingLevel": effort }),
            )
        }
        "@ai-sdk/mistral" | "@ai-sdk/cohere" | "@ai-sdk/perplexity" => json!({}),
        "@ai-sdk/groq" => effort_map(
            &["none", "low", "medium", "high"],
            |effort| json!({ "includeThoughts": true, "thinkingLevel": effort }),
        ),
        "@mymediset/sap-ai-provider" | "@jerome-benoit/sap-ai-provider-v2" => {
            if api_id.contains("anthropic") {
                return json!({
                    "high": { "thinking": { "type": "enabled", "budgetTokens": 16000 } },
                    "max": { "thinking": { "type": "enabled", "budgetTokens": 31999 } }
                });
            }
            effort_map(
                &WIDELY_SUPPORTED_EFFORTS,
                |effort| json!({ "reasoningEffort": effort }),
            )
        }
        _ => json!({}),
    }
}

fn parse_model(provider_id: &str, model_id: &str, model: &Value, provider: &Value) -> Value {
    let name = match opt_str(model, "name") {
        Some(value) => value.to_string(),
        None => model_id.to_string(),
    };
    let npm = model
        .get("provider")
        .and_then(|value| opt_str(value, "npm"))
        .or_else(|| opt_str(provider, "npm"))
        .unwrap_or("@ai-sdk/openai-compatible")
        .to_string();
    let api_id = opt_str(model, "id").unwrap_or(model_id).to_string();
    let url = opt_str(provider, "api")
        .map(Value::from)
        .unwrap_or(Value::Null);

    let cost = model.get("cost").cloned().unwrap_or_else(|| json!({}));
    let limit = model.get("limit").cloned().unwrap_or_else(|| json!({}));

    let mut parsed = json!({
        "id": model_id,
        "api": { "id": api_id, "npm": npm, "url": url },
        "status": opt_str(model, "status").unwrap_or("active"),
        "name": name,
        "providerId": provider_id,
        "capabilities": {
            "temperature": opt_bool(model, "temperature").unwrap_or(false),
            "reasoning": opt_bool(model, "reasoning").unwrap_or(false),
            "attachment": opt_bool(model, "attachment").unwrap_or(false),
            "toolcall": opt_bool(model, "tool_call").unwrap_or(true),
            "input": {
                "text": modality(model, "input", "text", true),
                "audio": modality(model, "input", "audio", false),
                "image": modality(model, "input", "image", false),
                "video": modality(model, "input", "video", false),
                "pdf": modality(model, "input", "pdf", false)
            },
            "output": {
                "text": modality(model, "output", "text", true),
                "audio": modality(model, "output", "audio", false),
                "image": modality(model, "output", "image", false),
                "video": modality(model, "output", "video", false),
                "pdf": modality(model, "output", "pdf", false)
            },
            "interleaved": opt_bool(model, "interleaved").unwrap_or(false)
        },
        "cost": {
            "input": number(opt_f64(&cost, "input").unwrap_or(0.0)),
            "output": number(opt_f64(&cost, "output").unwrap_or(0.0)),
            "cache": {
                "read": number(opt_f64(&cost, "cache_read").unwrap_or(0.0)),
                "write": number(opt_f64(&cost, "cache_write").unwrap_or(0.0))
            }
        },
        "options": model.get("options").cloned().unwrap_or_else(|| json!({})),
        "limit": {
            "context": opt_i64(&limit, "context").unwrap_or(0),
            "output": opt_i64(&limit, "output").unwrap_or(0),
            "input": opt_i64(&limit, "input")
        },
        "headers": model.get("headers").cloned().unwrap_or_else(|| json!({})),
        "family": opt_str(model, "family").unwrap_or(""),
        "release_date": opt_str(model, "release_date").unwrap_or(""),
        "variants": {}
    });

    let base_variants = variants(&parsed);
    let overrides = model.get("variants").cloned().unwrap_or_else(|| json!({}));
    let merged = config::merge_deep(base_variants, overrides);
    let mut kept = Map::new();
    if let Value::Object(entries) = merged {
        for (key, mut entry) in entries {
            let disabled = entry
                .get("disabled")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if disabled {
                continue;
            }
            if let Value::Object(map) = &mut entry {
                map.remove("disabled");
            }
            kept.insert(key, entry);
        }
    }
    if let Value::Object(map) = &mut parsed {
        map.insert(String::from("variants"), Value::Object(kept));
    }
    parsed
}

fn provider_info(provider_id: &str, provider: &Value) -> Value {
    let name = opt_str(provider, "name").unwrap_or(provider_id).to_string();
    let env = provider.get("env").cloned().unwrap_or_else(|| json!([]));
    let options = provider
        .get("options")
        .cloned()
        .unwrap_or_else(|| json!({}));
    let mut models = Map::new();
    if let Some(model_map) = provider.get("models").and_then(Value::as_object) {
        for (model_id, model) in model_map {
            models.insert(
                model_id.clone(),
                parse_model(provider_id, model_id, model, provider),
            );
        }
    }
    let default_model = opt_str(provider, "defaultModel")
        .filter(|model_id| models.contains_key(*model_id))
        .unwrap_or("")
        .to_string();
    json!({
        "id": provider_id,
        "name": name,
        "env": env,
        "options": options,
        "source": "config",
        "defaultModel": default_model,
        "models": Value::Object(models)
    })
}

fn list(directory: &str) -> Map<String, Value> {
    list_from(&config_get_internal(directory))
}

fn list_from(config: &Value) -> Map<String, Value> {
    let providers = config.get("provider").and_then(Value::as_object).cloned();
    let mut result = Map::new();
    if let Some(providers) = providers {
        for (provider_id, provider) in providers {
            result.insert(provider_id.clone(), provider_info(&provider_id, &provider));
        }
    }
    result
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct OfferedProvider {
    pub(crate) id: String,
    pub(crate) default_model: String,
    pub(crate) models: Vec<String>,
}

pub(crate) fn offered(config: &Value) -> Vec<OfferedProvider> {
    list_from(config)
        .iter()
        .map(|(provider_id, provider)| OfferedProvider {
            id: provider_id.clone(),
            default_model: default_model_id(provider),
            models: provider
                .get("models")
                .and_then(Value::as_object)
                .map(|models| models.keys().cloned().collect())
                .unwrap_or_default(),
        })
        .collect()
}

pub(crate) fn model_cost(directory: &str, provider_id: &str, model_id: &str) -> Value {
    config_get_internal(directory)
        .get("provider")
        .and_then(|providers| providers.get(provider_id))
        .and_then(|provider| provider.get("models"))
        .and_then(|models| models.get(model_id))
        .and_then(|model| model.get("cost"))
        .cloned()
        .unwrap_or_else(|| json!({}))
}

pub(crate) fn temperature_supported(directory: &str, provider_id: &str, model_id: &str) -> bool {
    config_get_internal(directory)
        .get("provider")
        .and_then(|providers| providers.get(provider_id))
        .and_then(|provider| provider.get("models"))
        .and_then(|models| models.get(model_id))
        .and_then(|model| model.get("temperature"))
        .and_then(Value::as_bool)
        != Some(false)
}

pub(crate) fn model_limit(directory: &str, provider_id: &str, model_id: &str) -> Value {
    config_get_internal(directory)
        .get("provider")
        .and_then(|providers| providers.get(provider_id))
        .and_then(|provider| provider.get("models"))
        .and_then(|models| models.get(model_id))
        .and_then(|model| model.get("limit"))
        .cloned()
        .unwrap_or_else(|| json!({}))
}

fn default_model_id(provider: &Value) -> String {
    opt_str(provider, "defaultModel").unwrap_or("").to_string()
}

fn strip_key_material(provider: &Value) -> Value {
    let mut map = as_object(provider);
    map.remove("key");
    if let Some(options) = map.get("options").and_then(Value::as_object).cloned() {
        let filtered: Map<String, Value> = options
            .into_iter()
            .filter(|(key, _)| key != "apiKey" && key != "encryptedApiKey")
            .collect();
        map.insert(String::from("options"), Value::Object(filtered));
    }
    Value::Object(map)
}

pub(crate) struct ProviderCatalog {
    pub(crate) providers: Vec<Value>,
    pub(crate) defaults: Vec<(String, String)>,
}

pub(crate) fn catalog(directory: &str) -> ProviderCatalog {
    let providers = list(directory);
    ProviderCatalog {
        defaults: providers
            .iter()
            .map(|(provider_id, provider)| (provider_id.clone(), default_model_id(provider)))
            .collect(),
        providers: providers.values().map(strip_key_material).collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_configured_provider_is_listed() {
        let config = json!({ "provider": {
            "anthropic": { "options": {}, "models": { "claude-sonnet-4-5": {} } },
            "openai": { "options": {}, "models": { "gpt-5": {} } }
        }});
        let listed = list_from(&config);
        assert!(listed.get("anthropic").is_some());
        assert!(listed.get("openai").is_some());
    }

    #[test]
    fn non_reasoning_model_has_no_variants() {
        let model = json!({ "id": "gpt-4o", "api": { "npm": "@ai-sdk/openai" }, "capabilities": { "reasoning": false } });
        assert_eq!(variants(&model), json!({}));
    }

    #[test]
    fn openai_gpt5_reasoning_variants() {
        let model = json!({
            "id": "gpt-5",
            "release_date": "2025-08-01",
            "api": { "id": "gpt-5", "npm": "@ai-sdk/openai" },
            "capabilities": { "reasoning": true }
        });
        let variants = variants(&model);
        assert!(variants.get("minimal").is_some());
        assert!(variants.get("high").is_some());
        assert_eq!(variants["high"]["reasoningEffort"], json!("high"));
    }

    #[test]
    fn anthropic_thinking_budget_scales_with_output() {
        let model = json!({
            "id": "claude-sonnet-5",
            "api": { "id": "claude", "npm": "@ai-sdk/anthropic" },
            "capabilities": { "reasoning": true },
            "limit": { "output": 64000 }
        });
        let variants = variants(&model);
        assert_eq!(variants["high"]["thinking"]["budgetTokens"], json!(16000));
        assert_eq!(variants["max"]["thinking"]["budgetTokens"], json!(31999));
    }

    #[test]
    fn parse_model_fills_defaults() {
        let provider = json!({ "npm": "@ai-sdk/openai-compatible" });
        let model = json!({});
        let parsed = parse_model("acme", "acme-1", &model, &provider);
        assert_eq!(parsed["id"], json!("acme-1"));
        assert_eq!(parsed["name"], json!("acme-1"));
        assert_eq!(parsed["capabilities"]["toolcall"], json!(true));
        assert_eq!(parsed["capabilities"]["input"]["text"], json!(true));
        assert_eq!(parsed["cost"]["input"], json!(0.0));
        assert_eq!(parsed["variants"], json!({}));
    }

    #[test]
    fn the_default_model_is_the_one_managed_config_names() {
        let config = json!({ "provider": {
            "alpha": { "defaultModel": "z-first", "models": { "z-first": {}, "gpt-5": {} } }
        }});
        assert_eq!(offered(&config)[0].default_model, "z-first");
    }

    #[test]
    fn a_default_model_outside_the_provider_catalogue_is_ignored() {
        let config = json!({ "provider": {
            "alpha": { "defaultModel": "retired", "models": { "gpt-5": {} } }
        }});
        assert_eq!(offered(&config)[0].default_model, "");
    }

    #[test]
    fn offered_lists_each_provider_with_its_default_and_models_in_catalogue_order() {
        let config = json!({
            "provider": {
                "alpha": { "defaultModel": "gpt-5", "models": { "z-first": {}, "gpt-5": {} } },
                "beta": { "models": {} }
            }
        });
        assert_eq!(
            offered(&config),
            vec![
                OfferedProvider {
                    id: String::from("alpha"),
                    default_model: String::from("gpt-5"),
                    models: vec![String::from("z-first"), String::from("gpt-5")],
                },
                OfferedProvider {
                    id: String::from("beta"),
                    default_model: String::new(),
                    models: Vec::new(),
                },
            ]
        );
        assert!(offered(&json!({})).is_empty());
    }

    #[test]
    fn strip_removes_key_and_secret_options() {
        let provider = json!({
            "id": "x",
            "key": "secret",
            "options": { "apiKey": "sk", "encryptedApiKey": "enc", "baseURL": "u" }
        });
        let stripped = strip_key_material(&provider);
        assert_eq!(stripped.get("key"), None);
        assert_eq!(stripped["options"].get("apiKey"), None);
        assert_eq!(stripped["options"].get("encryptedApiKey"), None);
        assert_eq!(stripped["options"]["baseURL"], json!("u"));
    }
}
