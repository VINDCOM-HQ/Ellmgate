use serde_json::{Map, Value, json};

use crate::agents::{
    AgentRole, DefaultAgents, DefaultEffort, EffortLevel, ModelStrategy, RoutingConditionType,
    RoutingOperator,
};
use crate::elevated_execution::{BOUND_SUBJECT_MAX_LEN, ElevatedMode, PrivilegeEscalation};
use crate::managed_config::{ENGINE_CONTRACT, FORMAT_VERSION, LicenseBlockedReason};
use crate::permissions::{
    IntentKind, OnBlock, POLICY_BLOCK_LIMIT_MAX, POLICY_BLOCK_LIMIT_MIN, PermissionAction,
};
use crate::rule_id::RULE_ID_PATTERN;
use crate::sections::McpTransport;

pub const SCHEMA_FILE_NAME: &str = "config.v2.schema.json";

pub(crate) fn text() -> Value {
    json!({ "type": "string" })
}

pub(crate) fn filled() -> Value {
    json!({ "type": "string", "minLength": 1 })
}

pub(crate) fn flag() -> Value {
    json!({ "type": "boolean" })
}

pub(crate) fn count(minimum: u64) -> Value {
    json!({ "type": "integer", "minimum": minimum })
}

pub(crate) fn one_of(values: &[&str]) -> Value {
    json!({ "type": "string", "enum": values })
}

pub(crate) fn list(items: Value) -> Value {
    json!({ "type": "array", "items": items })
}

pub(crate) fn map_of(values: Value) -> Value {
    json!({ "type": "object", "additionalProperties": values })
}

pub(crate) fn reference(name: &str) -> Value {
    json!({ "$ref": format!("#/$defs/{name}") })
}

pub(crate) fn closed(properties: &[(&str, Value)], required: &[&str]) -> Value {
    let props: Map<String, Value> = properties
        .iter()
        .map(|(key, schema)| ((*key).to_string(), schema.clone()))
        .collect();
    json!({
        "type": "object",
        "properties": props,
        "required": required,
        "additionalProperties": false,
    })
}

fn rule_id() -> Value {
    json!({ "type": "string", "pattern": RULE_ID_PATTERN })
}

fn policy_rule() -> Value {
    closed(
        &[
            ("ruleId", rule_id()),
            ("permission", filled()),
            ("pattern", filled()),
            ("intent", one_of(&IntentKind::ALL)),
            ("pathPattern", text()),
            ("recursive", flag()),
            ("force", flag()),
            ("urlPattern", text()),
            ("envPattern", text()),
            ("action", one_of(&PermissionAction::ALL)),
            ("onBlock", one_of(&OnBlock::ALL)),
        ],
        &["permission", "pattern", "action"],
    )
}

fn policy_control() -> Value {
    closed(
        &[
            ("id", filled()),
            ("version", count(1)),
            ("params", json!({ "type": "object" })),
            ("onBlock", one_of(&OnBlock::ALL)),
        ],
        &["id", "version"],
    )
}

fn policy_block() -> Value {
    let limit = json!({
        "type": "integer",
        "minimum": POLICY_BLOCK_LIMIT_MIN,
        "maximum": POLICY_BLOCK_LIMIT_MAX,
    });
    closed(
        &[
            ("default", one_of(&OnBlock::ALL)),
            ("allowPolicyOverride", flag()),
            ("perTurnLimit", limit.clone()),
            ("perSessionLimit", limit),
        ],
        &[
            "default",
            "allowPolicyOverride",
            "perTurnLimit",
            "perSessionLimit",
        ],
    )
}

fn elevated_execution() -> Value {
    let binding = closed(
        &[
            (
                "subject",
                json!({
                    "type": "string",
                    "minLength": 1,
                    "maxLength": BOUND_SUBJECT_MAX_LEN,
                }),
            ),
            (
                "deviceKeyThumbprint",
                json!({
                    "type": ["string", "null"],
                    "pattern": "^[A-Za-z0-9_-]{43}$",
                }),
            ),
        ],
        &["subject", "deviceKeyThumbprint"],
    );
    closed(
        &[
            ("mode", one_of(&ElevatedMode::ALL)),
            ("privilegeEscalation", one_of(&PrivilegeEscalation::ALL)),
            ("boundTo", binding),
        ],
        &["mode", "privilegeEscalation", "boundTo"],
    )
}

fn routing_rule() -> Value {
    let condition = closed(
        &[
            ("type", one_of(&RoutingConditionType::ALL)),
            ("operator", one_of(&RoutingOperator::ALL)),
            ("value", json!({ "type": ["string", "number"] })),
        ],
        &["type", "operator", "value"],
    );
    closed(
        &[
            (
                "conditions",
                json!({ "type": "array", "items": condition, "minItems": 1 }),
            ),
            ("model", reference("ModelRef")),
            ("priority", count(0)),
            ("label", text()),
        ],
        &["conditions", "model", "priority"],
    )
}

fn persona() -> Value {
    closed(
        &[
            ("name", filled()),
            ("description", text()),
            ("specialty", text()),
            ("role", one_of(&AgentRole::ALL)),
            ("prompt", filled()),
            ("color", text()),
            ("hidden", flag()),
            ("modelStrategy", one_of(&ModelStrategy::ALL)),
            ("model", reference("ModelRef")),
            ("routingRules", list(reference("RoutingRule"))),
            ("permissions", list(reference("PolicyRule"))),
            ("harness", reference("HarnessDefinition")),
            ("apps", reference("ClientApps")),
        ],
        &[
            "name",
            "role",
            "prompt",
            "modelStrategy",
            "routingRules",
            "permissions",
        ],
    )
}

fn default_agents() -> Value {
    let props: Vec<(&str, Value)> = DefaultAgents::KEYS
        .iter()
        .map(|key| (*key, filled()))
        .collect();
    closed(&props, &[])
}

fn effort_policy() -> Value {
    closed(
        &[
            ("maxEffort", one_of(&EffortLevel::ALL)),
            ("defaultEffort", one_of(&DefaultEffort::ALL)),
            ("allowAuto", flag()),
        ],
        &["maxEffort", "defaultEffort", "allowAuto"],
    )
}

fn approved_model() -> Value {
    let limit = closed(
        &[
            ("context", count(1)),
            ("output", count(0)),
            ("input", count(1)),
        ],
        &["context", "output"],
    );
    closed(
        &[
            ("providerId", filled()),
            ("modelId", filled()),
            ("reasoning", flag()),
            ("limit", limit),
        ],
        &["providerId", "modelId", "reasoning"],
    )
}

fn command() -> Value {
    closed(
        &[
            ("name", filled()),
            ("prompt", filled()),
            ("description", text()),
            ("agent", text()),
            ("model", text()),
            ("runAsSubagent", flag()),
        ],
        &["name", "prompt"],
    )
}

fn mcp_server() -> Value {
    closed(
        &[
            ("id", filled()),
            ("name", filled()),
            ("transport", one_of(&McpTransport::ALL)),
            ("url", text()),
        ],
        &["id", "name", "transport"],
    )
}

fn skill() -> Value {
    closed(
        &[
            ("name", filled()),
            ("description", text()),
            ("content", text()),
        ],
        &["name", "description", "content"],
    )
}

fn declarative_plugin() -> Value {
    closed(
        &[
            ("manifest", reference("PluginManifest")),
            ("secrets", map_of(text())),
            ("allowedHosts", list(text())),
        ],
        &["manifest", "secrets", "allowedHosts"],
    )
}

fn definitions() -> Value {
    let core = json!({
        "PolicyRule": policy_rule(),
        "PolicyControl": policy_control(),
        "PolicyBlock": policy_block(),
        "ElevatedExecution": elevated_execution(),
        "ModelRef": closed(&[("providerId", filled()), ("modelId", filled())], &["providerId", "modelId"]),
        "RoutingRule": routing_rule(),
        "Persona": persona(),
        "DefaultAgents": default_agents(),
        "EffortPolicy": effort_policy(),
        "ApprovedModel": approved_model(),
        "ProviderDefault": closed(&[("providerId", filled()), ("modelId", filled())], &["providerId", "modelId"]),
        "Command": command(),
        "McpServer": mcp_server(),
        "ManagedSkill": skill(),
        "DeclarativePlugin": declarative_plugin(),
    });
    let mut defs = match core {
        Value::Object(defs) => defs,
        _ => Map::new(),
    };
    defs.extend(crate::schema_sections::definitions());
    defs.extend(crate::schema_harness::definitions());
    Value::Object(defs)
}

fn top_level() -> Vec<(&'static str, Value)> {
    vec![
        ("formatVersion", json!({ "const": FORMAT_VERSION })),
        ("version", filled()),
        (
            "requiredEngineContract",
            json!({ "type": "integer", "minimum": 1, "maximum": ENGINE_CONTRACT }),
        ),
        ("licenseBlockedReason", one_of(&LicenseBlockedReason::ALL)),
        ("toolPermissions", list(reference("PolicyRule"))),
        ("controls", list(reference("PolicyControl"))),
        ("approvedModels", list(reference("ApprovedModel"))),
        ("providerDefaults", list(reference("ProviderDefault"))),
        ("enabledProviders", list(text())),
        (
            "gateway",
            closed(&[("url", text()), ("enabled", flag())], &[]),
        ),
        ("personas", list(reference("Persona"))),
        ("defaultAgents", reference("DefaultAgents")),
        ("disabledNativeAgents", list(filled())),
        ("effortPolicy", reference("EffortPolicy")),
        ("mcpServers", list(reference("McpServer"))),
        ("declarativePlugins", list(reference("DeclarativePlugin"))),
        ("managedSkills", list(reference("ManagedSkill"))),
        ("commands", list(reference("Command"))),
        ("memory", reference("Memory")),
        ("memoryPolicy", reference("MemoryPolicy")),
        ("webSearch", reference("WebSearch")),
        ("usageLimits", list(reference("UsageLimit"))),
        ("modelPricing", map_of(reference("ModelRates"))),
        ("security", reference("Security")),
        ("sandbox", reference("Sandbox")),
        ("advisor", reference("Advisor")),
        ("agentsMd", reference("AgentsMd")),
        ("sessionExports", reference("SessionExports")),
        ("sessionTimeouts", reference("SessionTimeouts")),
        (
            "configTtlHours",
            json!({ "type": "integer", "minimum": 1, "maximum": 8760 }),
        ),
        ("networkProxy", reference("NetworkProxy")),
        ("trustedCaCertificates", list(text())),
        ("policyBlock", reference("PolicyBlock")),
        ("elevatedExecution", reference("ElevatedExecution")),
        ("logging", reference("Logging")),
        ("documents", reference("Documents")),
        ("auditFingerprint", reference("AuditFingerprint")),
        ("auditRecording", reference("AuditRecording")),
        (
            "agentAvailability",
            crate::schema_harness::agent_availability(),
        ),
        ("subagentPolicy", reference("SubagentPolicy")),
        ("improvementPolicy", reference("ImprovementPolicy")),
        ("extensions", reference("Extensions")),
    ]
}

pub const REQUIRED_TOP_LEVEL: [&str; 16] = [
    "formatVersion",
    "version",
    "toolPermissions",
    "approvedModels",
    "providerDefaults",
    "enabledProviders",
    "personas",
    "defaultAgents",
    "disabledNativeAgents",
    "mcpServers",
    "declarativePlugins",
    "managedSkills",
    "commands",
    "usageLimits",
    "modelPricing",
    "extensions",
];

pub fn top_level_keys() -> Vec<&'static str> {
    top_level().into_iter().map(|(key, _)| key).collect()
}

pub fn managed_config_schema() -> Value {
    let fields = match closed(&top_level(), &REQUIRED_TOP_LEVEL) {
        Value::Object(fields) => fields,
        _ => Map::new(),
    };
    let title = (
        "title".to_string(),
        json!("Ellmgate managed config v2 (internal test artefact, never published)"),
    );
    let defs = ("$defs".to_string(), definitions());
    Value::Object(
        std::iter::once(title)
            .chain(fields)
            .chain(std::iter::once(defs))
            .collect(),
    )
}

pub fn managed_config_schema_text() -> Result<String, serde_json::Error> {
    serde_json::to_string_pretty(&managed_config_schema()).map(|text| format!("{text}\n"))
}
