use std::collections::BTreeMap;

use ellmgate_engine_config::{ApprovedModel, ModelLimit, ModelRates, ProviderDefault};
use serde_json::{Map, Value, json};

use super::normalize_provider_id;

fn model_entry<'a>(
    provider: &'a mut Map<String, Value>,
    provider_id: &str,
    model_id: &str,
) -> Option<&'a mut Map<String, Value>> {
    provider
        .get_mut(provider_id)
        .and_then(Value::as_object_mut)?
        .entry("models")
        .or_insert_with(|| json!({}))
        .as_object_mut()?
        .entry(model_id.to_string())
        .or_insert_with(|| json!({}))
        .as_object_mut()
}

fn cost_of(rates: &ModelRates) -> Value {
    json!({
        "input": rates.input_per_million,
        "output": rates.output_per_million,
        "cache_read": rates.cache_read_per_million,
        "cache_write": rates.cache_write_per_million,
    })
}

pub(super) fn apply_model_pricing(
    pricing: &BTreeMap<String, ModelRates>,
    provider: &mut Map<String, Value>,
) {
    for (key, rates) in pricing {
        let Some((raw_provider, model_id)) = key.split_once('/') else {
            continue;
        };
        let provider_id = normalize_provider_id(raw_provider);
        if let Some(entry) = model_entry(provider, &provider_id, model_id) {
            entry.insert("cost".into(), cost_of(rates));
        }
    }
}

fn apply_reasoning(models: &[ApprovedModel], provider: &mut Map<String, Value>) {
    for model in models.iter().filter(|model| model.reasoning) {
        let provider_id = normalize_provider_id(&model.provider_id);
        if let Some(entry) = model_entry(provider, &provider_id, &model.model_id) {
            entry.insert("reasoning".into(), json!(true));
        }
    }
}

fn apply_defaults(defaults: &[ProviderDefault], provider: &mut Map<String, Value>) {
    for default in defaults {
        let provider_id = normalize_provider_id(&default.provider_id);
        let Some(entry) = provider
            .get_mut(&provider_id)
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        let approved = entry
            .get("models")
            .and_then(Value::as_object)
            .is_some_and(|models| models.contains_key(&default.model_id));
        if approved {
            entry.insert("defaultModel".into(), json!(default.model_id));
        }
    }
}

pub(super) fn transform_provider(
    models: &[ApprovedModel],
    defaults: &[ProviderDefault],
    pricing: &BTreeMap<String, ModelRates>,
) -> Map<String, Value> {
    let mut provider: Map<String, Value> = Map::new();
    for model in models {
        let provider_id = normalize_provider_id(&model.provider_id);
        let entry = provider
            .entry(provider_id)
            .or_insert_with(|| json!({ "whitelist": [], "models": {}, "options": {} }));
        if let Some(Value::Array(whitelist)) = entry.get_mut("whitelist") {
            whitelist.push(Value::String(model.model_id.clone()));
        }
        if let Some(Value::Object(entries)) = entry.get_mut("models") {
            entries
                .entry(model.model_id.clone())
                .or_insert_with(|| json!({}));
        }
    }
    apply_model_limits(models, &mut provider);
    apply_model_pricing(pricing, &mut provider);
    apply_reasoning(models, &mut provider);
    apply_defaults(defaults, &mut provider);
    provider
}

pub(super) fn delivered_model_limit(limit: Option<&ModelLimit>) -> Option<Value> {
    let limit = limit.filter(|limit| limit.context > 0)?;
    let mut out = Map::new();
    out.insert("context".into(), json!(limit.context));
    out.insert("output".into(), json!(limit.output));
    if let Some(input) = limit.input.filter(|input| *input > 0) {
        out.insert("input".into(), json!(input));
    }
    Some(Value::Object(out))
}

pub(super) fn apply_model_limits(models: &[ApprovedModel], provider: &mut Map<String, Value>) {
    for model in models {
        let Some(limit) = delivered_model_limit(model.limit.as_ref()) else {
            continue;
        };
        let provider_id = normalize_provider_id(&model.provider_id);
        let model_id = model.model_id.as_str();
        let Some(model_entry) = provider
            .get_mut(&provider_id)
            .and_then(Value::as_object_mut)
            .and_then(|entry| entry.get_mut("models"))
            .and_then(Value::as_object_mut)
            .and_then(|models| models.get_mut(model_id))
            .and_then(Value::as_object_mut)
        else {
            continue;
        };
        if !model_entry.contains_key("limit") {
            model_entry.insert("limit".into(), limit);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::provision::test_support::{sample_bootstrap, transform_value, typed};

    fn providers(bootstrap: &Value) -> Map<String, Value> {
        let config = typed(&bootstrap["config"]);
        transform_provider(
            &config.approved_models,
            &config.provider_defaults,
            &config.model_pricing,
        )
    }

    fn bootstrap_with_models(models: Value) -> Value {
        let mut bootstrap = sample_bootstrap();
        bootstrap["config"]["approvedModels"] = models;
        bootstrap
    }

    #[test]
    fn the_delivered_provider_default_is_written_onto_its_provider() {
        let mut bootstrap = bootstrap_with_models(json!([
            { "providerId": "openai", "modelId": "gpt-5", "reasoning": false },
            { "providerId": "openai", "modelId": "gpt-5-mini", "reasoning": false }
        ]));
        bootstrap["config"]["providerDefaults"] =
            json!([{ "providerId": "openai", "modelId": "gpt-5-mini" }]);
        let provider = providers(&bootstrap);
        assert_eq!(provider["openai"]["defaultModel"], json!("gpt-5-mini"));
    }

    #[test]
    fn a_provider_without_a_delivered_default_has_none() {
        let mut bootstrap = bootstrap_with_models(json!([
            { "providerId": "openai", "modelId": "gpt-5", "reasoning": false }
        ]));
        bootstrap["config"]["providerDefaults"] = json!([]);
        let provider = providers(&bootstrap);
        assert!(provider["openai"].get("defaultModel").is_none());
    }

    #[test]
    fn provider_options_are_never_written_because_the_gateway_applies_them() {
        let bootstrap = bootstrap_with_models(json!([
            { "providerId": "openai", "modelId": "gpt-5", "reasoning": false },
            { "providerId": "openai", "modelId": "gpt-5-mini", "reasoning": true }
        ]));
        let provider = providers(&bootstrap);
        let openai = &provider["openai"];
        assert_eq!(openai["whitelist"], json!(["gpt-5", "gpt-5-mini"]));
        assert_eq!(openai["options"], json!({}));
        assert!(openai["models"]["gpt-5"].get("reasoning").is_none());
        assert_eq!(openai["models"]["gpt-5-mini"]["reasoning"], json!(true));
        assert!(openai["models"]["gpt-5-mini"].get("options").is_none());
    }

    fn bootstrap_with_limit(limit: Value) -> Value {
        let mut bootstrap = sample_bootstrap();
        bootstrap["config"]["approvedModels"][0]["limit"] = limit;
        bootstrap
    }

    #[test]
    fn transform_carries_the_delivered_model_limit_into_the_managed_provider() {
        let bootstrap =
            bootstrap_with_limit(json!({ "context": 8192, "output": 2048, "input": 6000 }));
        let config = transform_value(&bootstrap);
        let model = &config["provider"]["amazon-bedrock"]["models"]["claude-3-sonnet"];
        assert_eq!(
            model["limit"],
            json!({ "context": 8192, "output": 2048, "input": 6000 })
        );
        assert_eq!(model["reasoning"], json!(true));
        assert!(model.get("options").is_none());
        assert_eq!(model["cost"]["input"], json!(3.0));
    }

    #[test]
    fn transform_without_a_delivered_limit_leaves_the_model_limitless() {
        let config = transform_value(&sample_bootstrap());
        let model = &config["provider"]["amazon-bedrock"]["models"]["claude-3-sonnet"];
        assert!(model.get("limit").is_none());
    }

    #[test]
    fn transform_ignores_a_malformed_delivered_limit() {
        for limit in [json!({ "context": 0, "output": 2048 }), json!(null)] {
            let config = transform_value(&bootstrap_with_limit(limit));
            let model = &config["provider"]["amazon-bedrock"]["models"]["claude-3-sonnet"];
            assert!(model.get("limit").is_none());
        }
    }

    fn with_provisioned_config<T>(bootstrap: &Value, name: &str, run: impl FnOnce(&str) -> T) -> T {
        let _guard = crate::config_get::managed_config_test_lock()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let root = std::env::temp_dir().join(format!(
            "ellmgate-provision-limit-{name}-{}",
            std::process::id()
        ));
        let managed = root.join("managed");
        let project = root.join("project");
        std::fs::create_dir_all(&managed).expect("create managed dir");
        std::fs::create_dir_all(&project).expect("create project dir");
        let config = transform_value(bootstrap);
        std::fs::write(managed.join("ellmgate.json"), config.to_string())
            .expect("write managed config");
        let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&managed);
        let result = run(project.to_str().unwrap_or_default());
        drop(managed_scope);
        let _ = std::fs::remove_dir_all(&root);
        result
    }

    #[test]
    fn a_delivered_small_limit_triggers_compaction_at_the_configured_threshold() {
        let mut bootstrap = bootstrap_with_limit(json!({ "context": 8192, "output": 2048 }));
        bootstrap["config"]["memory"] = json!({
            "autoCompaction": true,
            "outputPruning": true,
            "compactionThresholdPercent": 80,
            "compactionModel": null,
            "localSessionRetentionDays": null
        });
        let (limit, threshold, below, above, estimate_below, estimate_above) =
            with_provisioned_config(&bootstrap, "small", |directory| {
                let limit =
                    crate::providers::model_limit(directory, "amazon-bedrock", "claude-3-sonnet");
                (
                    limit.clone(),
                    crate::compaction::compaction_threshold(directory),
                    crate::compaction::context_exhausted(
                        directory,
                        &json!({ "input": 4915 }),
                        &limit,
                    ),
                    crate::compaction::context_exhausted(
                        directory,
                        &json!({ "input": 4916 }),
                        &limit,
                    ),
                    crate::compaction::estimate_exceeds_limit(directory, 4915, &limit),
                    crate::compaction::estimate_exceeds_limit(directory, 4916, &limit),
                )
            });
        assert_eq!(limit, json!({ "context": 8192, "output": 2048 }));
        assert_eq!(threshold, Some(0.8));
        assert!(!below);
        assert!(above);
        assert!(!estimate_below);
        assert!(estimate_above);
    }

    #[test]
    fn a_model_without_a_delivered_limit_keeps_the_fallback_context() {
        let mut bootstrap = sample_bootstrap();
        bootstrap["config"]["memory"] = json!({
            "autoCompaction": true,
            "outputPruning": true,
            "compactionThresholdPercent": 80,
            "compactionModel": null,
            "localSessionRetentionDays": null
        });
        let (limit, real, estimate_below, estimate_above) =
            with_provisioned_config(&bootstrap, "unlimited", |directory| {
                let limit =
                    crate::providers::model_limit(directory, "amazon-bedrock", "claude-3-sonnet");
                (
                    limit.clone(),
                    crate::compaction::context_exhausted(
                        directory,
                        &json!({ "input": 150_000 }),
                        &limit,
                    ),
                    crate::compaction::estimate_exceeds_limit(directory, 76_700, &limit),
                    crate::compaction::estimate_exceeds_limit(directory, 76_900, &limit),
                )
            });
        assert_eq!(limit, json!({}));
        assert!(!real);
        assert!(!estimate_below);
        assert!(estimate_above);
    }
}
