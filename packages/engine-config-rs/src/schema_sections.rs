use serde_json::{Map, Value, json};

use crate::logging_section::{DebugUntil, LogLevel, LoggingComponent};
use crate::policy_sections::{
    AdvisorCheck, AdvisorSensitivity, AgentsMdVersion, SafeCommandCategory, UsageLimitPeriod,
    UsageLimitType, WebEnforcement, WebSearchMode,
};
use crate::runtime_sections::{
    AdminContentAccess, EXTENSION_KEY_PATTERN, ExportPurpose, ExportSecretHandling,
    ExportToolOutput, SandboxMode, SandboxScope,
};
use crate::schema::{closed, count, filled, flag, list, map_of, one_of, reference, text};
use crate::security_section::{
    DataAction, DetectionSensitivity, InjectionAction, PatternSeverity, ShadowAiSources,
};

fn nullable(schema: Value) -> Value {
    match schema {
        Value::Object(mut fields) => {
            let kind = fields.get("type").cloned().unwrap_or(Value::Null);
            fields.insert("type".into(), json!([kind, "null"]));
            Value::Object(fields)
        }
        other => other,
    }
}

fn number() -> Value {
    json!({ "type": "number" })
}

fn model_ref() -> Value {
    closed(
        &[("providerId", filled()), ("modelId", filled())],
        &["providerId", "modelId"],
    )
}

fn memory() -> Value {
    closed(
        &[
            ("autoCompaction", flag()),
            ("outputPruning", flag()),
            ("compactionThresholdPercent", nullable(count(0))),
            ("compactionModel", nullable(model_ref())),
            ("localSessionRetentionDays", nullable(count(0))),
        ],
        &[
            "autoCompaction",
            "outputPruning",
            "compactionThresholdPercent",
            "compactionModel",
            "localSessionRetentionDays",
        ],
    )
}

fn memory_policy() -> Value {
    closed(
        &[
            ("enabled", flag()),
            ("retentionDays", count(0)),
            ("maxFactsPerWorkspace", count(0)),
            ("disallowedHalls", list(text())),
            ("digestTokens", count(0)),
        ],
        &[
            "enabled",
            "retentionDays",
            "maxFactsPerWorkspace",
            "disallowedHalls",
            "digestTokens",
        ],
    )
}

fn documents() -> Value {
    closed(&[("pagePreviewsToModel", flag())], &["pagePreviewsToModel"])
}

fn audit_recording() -> Value {
    closed(
        &[
            ("detail", one_of(&["decisions", "full"])),
            ("destination", one_of(&["both", "os_log", "console"])),
        ],
        &["detail"],
    )
}

fn audit_fingerprint() -> Value {
    closed(
        &[
            (
                "scheme",
                json!({ "const": crate::AUDIT_FINGERPRINT_SCHEME }),
            ),
            (
                "version",
                json!({ "type": "integer", "minimum": 1, "maximum": 1_000_000 }),
            ),
            (
                "key",
                json!({ "type": "string", "pattern": "^[A-Za-z0-9_-]{43}$" }),
            ),
        ],
        &["scheme", "version", "key"],
    )
}

fn web_search() -> Value {
    let category_pack = closed(
        &[("version", text()), ("sha256", text())],
        &["version", "sha256"],
    );
    let threat_feed_pack = closed(
        &[
            ("sha256", text()),
            ("entryCount", count(0)),
            ("updatedAt", text()),
        ],
        &["sha256", "entryCount", "updatedAt"],
    );
    closed(
        &[
            ("mode", one_of(&WebSearchMode::ALL)),
            ("blockedDomains", list(text())),
            ("allowedDomains", list(text())),
            ("blockedCategories", list(text())),
            ("categoryPack", nullable(category_pack)),
            ("threatFeedPack", nullable(threat_feed_pack)),
            ("enabled", flag()),
            ("enforcement", one_of(&WebEnforcement::ALL)),
            ("recordSearchTerms", flag()),
            ("allowLocalServices", flag()),
        ],
        &[
            "mode",
            "blockedDomains",
            "allowedDomains",
            "blockedCategories",
            "categoryPack",
            "threatFeedPack",
            "enabled",
            "enforcement",
            "recordSearchTerms",
            "allowLocalServices",
        ],
    )
}

fn usage_limit() -> Value {
    closed(
        &[
            ("name", text()),
            ("limitType", one_of(&UsageLimitType::ALL)),
            ("period", one_of(&UsageLimitPeriod::ALL)),
            ("maxTokens", count(0)),
            ("maxCostMicroCents", count(0)),
            ("currentTokens", count(0)),
            ("currentCostMicroCents", count(0)),
            ("periodStartsAt", text()),
            ("periodEndsAt", text()),
        ],
        &[
            "limitType",
            "period",
            "currentTokens",
            "currentCostMicroCents",
            "periodStartsAt",
        ],
    )
}

fn model_rates() -> Value {
    let keys = [
        "inputPerMillion",
        "outputPerMillion",
        "cacheReadPerMillion",
        "cacheWritePerMillion",
    ];
    let props: Vec<(&str, Value)> = keys.iter().map(|key| (*key, number())).collect();
    closed(&props, &keys)
}

fn toggle(extra: &[(&str, Value)]) -> Value {
    let props: Vec<(&str, Value)> = std::iter::once(("enabled", flag()))
        .chain(extra.iter().cloned())
        .collect();
    let required: Vec<&str> = props.iter().map(|(key, _)| *key).collect();
    closed(&props, &required)
}

const WORK_EMAIL_DOMAINS_MAX: usize = 32;
const WORK_EMAIL_DOMAIN_PATTERN: &str =
    r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$";

fn shadow_ai_discovery() -> Value {
    let sources: Vec<(&str, Value)> = ShadowAiSources::KEYS
        .iter()
        .chain(ShadowAiSources::OPTIONAL_KEYS.iter())
        .map(|key| (*key, flag()))
        .collect();
    closed(
        &[
            ("enabled", flag()),
            ("scanIntervalMinutes", count(0)),
            ("sources", closed(&sources, &ShadowAiSources::KEYS)),
            ("sdkPackagePaths", list(filled())),
            (
                "workEmailDomains",
                json!({
                    "type": "array",
                    "maxItems": WORK_EMAIL_DOMAINS_MAX,
                    "items": {
                        "type": "string",
                        "maxLength": 253,
                        "pattern": WORK_EMAIL_DOMAIN_PATTERN
                    }
                }),
            ),
        ],
        &["enabled", "scanIntervalMinutes"],
    )
}

fn security() -> Value {
    let pattern = closed(
        &[
            ("name", text()),
            ("regex", text()),
            ("severity", one_of(&PatternSeverity::ALL)),
            ("action", one_of(&DataAction::ALL)),
        ],
        &["name", "regex", "severity", "action"],
    );
    let term = closed(
        &[
            ("term", text()),
            ("replacement", text()),
            ("caseSensitive", flag()),
        ],
        &["term", "replacement", "caseSensitive"],
    );
    let props = [
        ("enabled", flag()),
        (
            "secretScanning",
            toggle(&[("action", one_of(&DataAction::ALL))]),
        ),
        (
            "injectionDetection",
            toggle(&[
                ("action", one_of(&InjectionAction::ALL)),
                ("sensitivity", one_of(&DetectionSensitivity::ALL)),
            ]),
        ),
        ("canaryTokens", toggle(&[])),
        ("allowlist", list(text())),
        ("customPatterns", list(pattern)),
        ("termMasking", toggle(&[("terms", list(term))])),
        (
            "pciProtection",
            toggle(&[
                ("action", one_of(&DataAction::ALL)),
                ("validateLuhn", flag()),
            ]),
        ),
        (
            "piiProtection",
            toggle(&[("action", one_of(&DataAction::ALL))]),
        ),
        ("shadowAiDiscovery", shadow_ai_discovery()),
        ("allowOpenTelemetryExport", flag()),
        ("allowOperationalLogExport", flag()),
        ("allowObservabilityContentAccess", flag()),
        ("redactToolOutputSecrets", flag()),
    ];
    let required: Vec<&str> = props.iter().map(|(key, _)| *key).collect();
    closed(&props, &required)
}

fn sandbox() -> Value {
    let spec = closed(
        &[
            ("mode", one_of(&SandboxMode::ALL)),
            ("allowNetwork", flag()),
            ("allowHosts", list(text())),
            ("allowPaths", list(text())),
        ],
        &["mode", "allowNetwork", "allowHosts", "allowPaths"],
    );
    let entry = closed(
        &[
            ("scope", one_of(&SandboxScope::ALL)),
            ("scopeId", filled()),
            ("spec", spec),
        ],
        &["scope", "scopeId", "spec"],
    );
    closed(&[("entries", list(entry))], &["entries"])
}

fn advisor() -> Value {
    closed(
        &[
            ("enabled", flag()),
            ("sensitivity", one_of(&AdvisorSensitivity::ALL)),
            ("checkCategories", list(one_of(&AdvisorCheck::ALL))),
            (
                "safeCommandCategories",
                list(one_of(&SafeCommandCategory::ALL)),
            ),
            ("model", nullable(text())),
            ("maxTokens", count(0)),
            ("highRiskTools", list(text())),
        ],
        &[
            "enabled",
            "sensitivity",
            "checkCategories",
            "safeCommandCategories",
            "model",
            "maxTokens",
            "highRiskTools",
        ],
    )
}

fn agents_md() -> Value {
    closed(
        &[
            ("version", json!({ "const": AgentsMdVersion::VALUE })),
            ("name", filled()),
            ("sha256", text()),
            ("content", filled()),
        ],
        &["version", "name", "sha256", "content"],
    )
}

fn session_exports() -> Value {
    let audience = closed(
        &[
            ("users", flag()),
            ("roles", flag()),
            ("departments", flag()),
            ("includeSubDepartments", flag()),
        ],
        &["users", "roles", "departments", "includeSubDepartments"],
    );
    let props = [
        ("enabled", flag()),
        ("maxBundleBytes", count(0)),
        ("defaultTtlDays", count(0)),
        ("maxTtlDays", count(0)),
        ("allowedPurposes", list(one_of(&ExportPurpose::ALL))),
        ("audience", audience),
        ("supportRoleIds", list(text())),
        ("includeReasoning", flag()),
        ("toolOutput", one_of(&ExportToolOutput::ALL)),
        ("secretHandling", one_of(&ExportSecretHandling::ALL)),
        ("ownerCanDelete", flag()),
        ("adminContentAccess", one_of(&AdminContentAccess::ALL)),
    ];
    let required: Vec<&str> = props.iter().map(|(key, _)| *key).collect();
    closed(&props, &required)
}

fn session_timeouts() -> Value {
    closed(
        &[
            ("agentIdleTimeoutMinutes", count(1)),
            ("agentAbsoluteTimeoutHours", count(1)),
        ],
        &["agentIdleTimeoutMinutes", "agentAbsoluteTimeoutHours"],
    )
}

fn logging() -> Value {
    let level = || one_of(&LogLevel::ALL);
    let components: Vec<(&str, Value)> = LoggingComponent::ALL
        .iter()
        .map(|component| (*component, level()))
        .collect();
    closed(
        &[
            ("level", level()),
            ("components", closed(&components, &[])),
            (
                "debugUntil",
                json!({ "type": "string", "pattern": DebugUntil::PATTERN }),
            ),
        ],
        &["level"],
    )
}

fn network_proxy() -> Value {
    let credentials = closed(
        &[("username", text()), ("password", text())],
        &["username", "password"],
    );
    closed(
        &[
            ("url", filled()),
            ("bypass", list(text())),
            ("credentials", credentials),
            ("shareCredentialsWithTools", flag()),
            ("proxyResolvesNames", flag()),
        ],
        &["url", "bypass"],
    )
}

fn extensions() -> Value {
    json!({
        "type": "object",
        "properties": { "shadowAiCatalogue": { "type": "object" } },
        "required": [],
        "propertyNames": { "pattern": EXTENSION_KEY_PATTERN },
        "additionalProperties": { "type": "object" },
    })
}

fn plugin_auth() -> Value {
    closed(
        &[
            ("scheme", one_of(&["bearer", "basic", "api_key"])),
            ("token", text()),
            ("username", text()),
            ("password", text()),
            ("name", text()),
            ("value", text()),
            ("in", one_of(&["header", "query"])),
        ],
        &["scheme"],
    )
}

fn plugin_request() -> Value {
    let retry = closed(
        &[
            ("attempts", count(1)),
            ("backoffMs", count(0)),
            ("idempotencyHeader", text()),
        ],
        &["attempts"],
    );
    closed(
        &[
            ("method", one_of(&["GET", "POST", "PUT", "PATCH", "DELETE"])),
            ("url", text()),
            ("headers", map_of(text())),
            ("query", map_of(text())),
            ("body", json!({})),
            ("auth", reference("PluginAuth")),
            ("timeoutMs", count(1)),
            ("retry", retry),
        ],
        &["method", "url"],
    )
}

fn plugin_tool() -> Value {
    let input = closed(
        &[
            ("type", one_of(&["string", "number", "integer", "boolean"])),
            ("description", text()),
            ("required", flag()),
            ("enum", list(text())),
            (
                "default",
                json!({ "type": ["string", "number", "boolean"] }),
            ),
        ],
        &["type"],
    );
    let step = closed(
        &[("id", filled()), ("request", reference("PluginRequest"))],
        &["id", "request"],
    );
    closed(
        &[
            ("name", filled()),
            ("description", filled()),
            ("input", map_of(input)),
            ("auth", reference("PluginAuth")),
            (
                "response",
                closed(&[("whenOk", text()), ("whenError", text())], &[]),
            ),
            ("request", reference("PluginRequest")),
            ("steps", list(step)),
            ("transform", closed(&[("output", text())], &["output"])),
        ],
        &["name", "description"],
    )
}

fn plugin_manifest() -> Value {
    closed(
        &[
            ("apiVersion", json!({ "const": "ellmgate.plugin/v1" })),
            ("name", filled()),
            ("description", filled()),
            ("version", text()),
            (
                "config",
                map_of(json!({ "type": ["string", "number", "boolean"] })),
            ),
            ("allowedHosts", list(filled())),
            ("auth", reference("PluginAuth")),
            ("tools", list(reference("PluginTool"))),
        ],
        &["apiVersion", "name", "description", "tools"],
    )
}

pub(crate) fn definitions() -> Map<String, Value> {
    [
        ("Memory", memory()),
        ("MemoryPolicy", memory_policy()),
        ("WebSearch", web_search()),
        ("UsageLimit", usage_limit()),
        ("ModelRates", model_rates()),
        ("Security", security()),
        ("Sandbox", sandbox()),
        ("Advisor", advisor()),
        ("AgentsMd", agents_md()),
        ("SessionExports", session_exports()),
        ("SessionTimeouts", session_timeouts()),
        ("Logging", logging()),
        ("Documents", documents()),
        ("AuditFingerprint", audit_fingerprint()),
        ("AuditRecording", audit_recording()),
        ("NetworkProxy", network_proxy()),
        ("Extensions", extensions()),
        ("PluginAuth", plugin_auth()),
        ("PluginRequest", plugin_request()),
        ("PluginTool", plugin_tool()),
        ("PluginManifest", plugin_manifest()),
    ]
    .into_iter()
    .map(|(name, schema)| (name.to_string(), schema))
    .collect()
}
