use ellmgate_engine_config::{
    AdvisorSettings, ManagedConfigV2, MemorySettings, ModelRef, NetworkProxySettings,
    SecuritySettings, SessionExportsSettings,
};
use serde_json::{Map, Value, json};

pub(super) fn transform_experimental(security: Option<&SecuritySettings>) -> Value {
    let operational_log_export =
        security.is_some_and(|security| security.allow_operational_log_export);
    json!({ "operationalLogExport": operational_log_export })
}

pub(super) fn transform_dlp(security: Option<&SecuritySettings>) -> Value {
    let redact_tool_output_secrets =
        security.is_some_and(|security| security.redact_tool_output_secrets);
    json!({ "redactToolOutputSecrets": redact_tool_output_secrets })
}

const SECURITY_KEY: &str = "security";

pub(super) fn transform_security(
    security: Option<&SecuritySettings>,
    out: &mut Map<String, Value>,
) {
    let Some(security) = security else {
        return;
    };
    match serde_json::to_value(security) {
        Ok(section) => {
            out.insert(SECURITY_KEY.into(), section);
        }
        Err(_) => tracing::warn!(
            event = "managed_security_policy",
            outcome = "not_written",
            "the managed security policy could not be stored with the managed configuration"
        ),
    }
}

fn compaction_model(model: Option<&ModelRef>) -> Option<Value> {
    model
        .filter(|model| model.is_filled())
        .map(|model| json!({ "providerId": model.provider_id, "modelId": model.model_id }))
}

pub(super) fn transform_memory(memory: Option<&MemorySettings>, out: &mut Map<String, Value>) {
    let Some(memory) = memory else {
        out.insert("compaction".into(), json!({ "auto": true, "prune": true }));
        return;
    };
    let mut compaction = Map::new();
    compaction.insert("auto".into(), json!(memory.auto_compaction));
    compaction.insert("prune".into(), json!(memory.output_pruning));
    if let Some(percent) = memory
        .compaction_threshold_percent
        .filter(|percent| *percent > 0)
    {
        compaction.insert("threshold".into(), json!(f64::from(percent) / 100.0));
    }
    if let Some(model) = compaction_model(memory.compaction_model.as_ref()) {
        compaction.insert("model".into(), model);
    }
    out.insert("compaction".into(), Value::Object(compaction));
    if let Some(days) = memory.local_session_retention_days.filter(|days| *days > 0) {
        out.insert("memory".into(), json!({ "session_retention_days": days }));
    }
}

pub(super) fn transform_advisor(advisor: Option<&AdvisorSettings>, out: &mut Map<String, Value>) {
    let Some(advisor) = advisor else {
        return;
    };
    let mut mapped = Map::new();
    mapped.insert("enabled".into(), json!(advisor.enabled));
    mapped.insert("sensitivity".into(), json!(advisor.sensitivity));
    mapped.insert("check_categories".into(), json!(advisor.check_categories));
    mapped.insert(
        "safe_command_categories".into(),
        json!(advisor.safe_command_categories),
    );
    if let Some(model) = advisor.model.as_deref().filter(|model| !model.is_empty()) {
        mapped.insert("model".into(), json!(model));
    }
    mapped.insert("max_tokens".into(), json!(advisor.max_tokens));
    out.insert("advisor".into(), Value::Object(mapped));
}

fn transform_proxy(proxy: Option<&NetworkProxySettings>, out: &mut Map<String, Value>) {
    let Some(proxy) = proxy.and_then(crate::network_proxy::from_settings) else {
        return;
    };
    out.insert(
        crate::network_proxy::CONFIG_KEY.to_string(),
        proxy.to_persisted_value(),
    );
}

pub(super) fn transform_network(config: &ManagedConfigV2, out: &mut Map<String, Value>) {
    if let Some(authorities) = config
        .trusted_ca_certificates
        .as_ref()
        .and_then(|pems| crate::network_trust::canonical_pem_list(&Value::from(pems.clone())).ok())
    {
        out.insert(
            crate::network_trust::CONFIG_KEY.to_string(),
            Value::from(authorities),
        );
    }
    transform_proxy(config.network_proxy.as_ref(), out);
}

pub(super) fn transform_session_exports(settings: Option<&SessionExportsSettings>) -> Value {
    serde_json::to_value(crate::session_export::policy::Policy::from_settings(
        settings,
    ))
    .unwrap_or_else(|_| json!({ "enabled": false }))
}
