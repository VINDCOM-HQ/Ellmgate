use serde_json::{Map, Value, json};

use crate::agents::ClientApp;
use crate::harness::{
    AGENT_NAME_PATTERN, CANDIDATES_MAX, CHECK_SCRIPT_CONTENT_MAX_LEN, CHECK_SCRIPT_NAME_PATTERN,
    CHECK_SCRIPTS_MAX, CheckInterpreter, DELEGATE_PROMPT_MAX_LEN, DELEGATION_DEPTH_MAX,
    DELEGATION_PARALLEL_MAX, DELEGATION_TARGETS_MAX, DIGEST_PATTERN, DelegationMode,
    HARNESS_VERSION_MAX, HEAVY_SHELL_MAX, IMPROVEMENT_AGENTS_MAX, ImprovementMode,
    LESSONS_KEPT_MAX, MAX_RETRIES_MAX, MAX_STEPS_MAX, NAME_MAX_LEN, REMINDER_MAX_LEN,
    RESOURCE_BUFFER_PERCENT_MAX, SKILLS_MAX, SPEND_CEILING_USD_MAX, SUBAGENT_DEPTH_MAX,
    SUBAGENT_QUEUED_MAX, SUBAGENT_RUNNING_MAX, TOOL_GUIDANCE_MAX, TOOL_GUIDANCE_MAX_LEN,
    TOOL_NAME_PATTERN, TOOL_SET_ENTRY_PATTERN, TOOL_SET_MAX, TRIGGERS_MAX, TriggerEvent,
    WALL_TIME_MINUTES_MAX, WORKING_RULES_MAX_LEN,
};
use crate::schema::{closed, flag, list, one_of, reference};

fn longest(max: usize) -> Value {
    json!({ "type": "string", "maxLength": max })
}

fn name_of(min: usize, max: usize) -> Value {
    json!({ "type": "string", "minLength": min, "maxLength": max })
}

fn matching(pattern: &str) -> Value {
    json!({ "type": "string", "pattern": pattern })
}

fn at_most(items: Value, max: usize) -> Value {
    json!({ "type": "array", "items": items, "maxItems": max })
}

fn between(minimum: u64, maximum: u64) -> Value {
    json!({ "type": "integer", "minimum": minimum, "maximum": maximum })
}

fn delegation() -> Value {
    closed(
        &[
            (
                "targets",
                at_most(name_of(1, NAME_MAX_LEN), DELEGATION_TARGETS_MAX),
            ),
            ("maxDepth", between(0, u64::from(DELEGATION_DEPTH_MAX))),
            (
                "maxParallel",
                between(1, u64::from(DELEGATION_PARALLEL_MAX)),
            ),
            ("mode", one_of(&DelegationMode::ALL)),
            ("requireScope", flag()),
        ],
        &[],
    )
}

fn check_script() -> Value {
    closed(
        &[
            ("name", matching(CHECK_SCRIPT_NAME_PATTERN)),
            ("interpreter", one_of(&CheckInterpreter::ALL)),
            ("digest", matching(DIGEST_PATTERN)),
            ("content", longest(CHECK_SCRIPT_CONTENT_MAX_LEN)),
        ],
        &["name", "interpreter", "digest", "content"],
    )
}

fn action(kind: &str, members: &[(&str, Value)]) -> Value {
    let kind_member = ("kind", json!({ "const": kind }));
    let properties: Vec<(&str, Value)> = std::iter::once(kind_member)
        .chain(members.iter().cloned())
        .collect();
    let required: Vec<&str> = properties.iter().map(|(name, _)| *name).collect();
    closed(&properties, &required)
}

fn trigger() -> Value {
    let actions = json!({
        "oneOf": [
            action("run_script", &[("script", matching(CHECK_SCRIPT_NAME_PATTERN))]),
            action(
                "delegate_check",
                &[
                    ("persona", matching(AGENT_NAME_PATTERN)),
                    ("prompt", longest(DELEGATE_PROMPT_MAX_LEN)),
                ],
            ),
            action("remind", &[("text", longest(REMINDER_MAX_LEN))]),
        ]
    });
    closed(
        &[("event", one_of(&TriggerEvent::ALL)), ("action", actions)],
        &["event", "action"],
    )
}

fn limits() -> Value {
    closed(
        &[
            ("maxSteps", between(1, u64::from(MAX_STEPS_MAX))),
            (
                "wallTimeMinutes",
                between(1, u64::from(WALL_TIME_MINUTES_MAX)),
            ),
            ("maxRetries", between(0, u64::from(MAX_RETRIES_MAX))),
        ],
        &[],
    )
}

fn improvement() -> Value {
    closed(
        &[
            ("mode", one_of(&ImprovementMode::ALL)),
            ("candidates", between(1, u64::from(CANDIDATES_MAX))),
            (
                "spendCeilingUsd",
                json!({ "type": "number", "exclusiveMinimum": 0, "maximum": SPEND_CEILING_USD_MAX }),
            ),
        ],
        &[],
    )
}

fn lessons() -> Value {
    closed(
        &[
            ("enabled", flag()),
            ("maxKept", between(0, u64::from(LESSONS_KEPT_MAX))),
        ],
        &[],
    )
}

fn tool_guidance() -> Value {
    json!({
        "type": "object",
        "maxProperties": TOOL_GUIDANCE_MAX,
        "propertyNames": { "pattern": TOOL_NAME_PATTERN },
        "additionalProperties": longest(TOOL_GUIDANCE_MAX_LEN),
    })
}

fn harness_definition() -> Value {
    closed(
        &[
            ("version", between(1, HARNESS_VERSION_MAX)),
            ("workingRules", longest(WORKING_RULES_MAX_LEN)),
            (
                "toolSet",
                at_most(matching(TOOL_SET_ENTRY_PATTERN), TOOL_SET_MAX),
            ),
            ("toolGuidance", tool_guidance()),
            ("delegation", delegation()),
            ("skills", at_most(longest(NAME_MAX_LEN), SKILLS_MAX)),
            ("checkScripts", at_most(check_script(), CHECK_SCRIPTS_MAX)),
            ("triggers", at_most(trigger(), TRIGGERS_MAX)),
            ("limits", limits()),
            ("improvement", improvement()),
            ("lessons", lessons()),
        ],
        &["version"],
    )
}

fn subagent_policy() -> Value {
    closed(
        &[
            ("maxDepth", between(0, u64::from(SUBAGENT_DEPTH_MAX))),
            ("maxRunning", between(1, u64::from(SUBAGENT_RUNNING_MAX))),
            ("maxQueued", between(0, u64::from(SUBAGENT_QUEUED_MAX))),
            ("maxHeavyShell", between(1, u64::from(HEAVY_SHELL_MAX))),
            (
                "resourceBufferPercent",
                between(0, u64::from(RESOURCE_BUFFER_PERCENT_MAX)),
            ),
        ],
        &[],
    )
}

fn improvement_policy() -> Value {
    let agents = json!({
        "oneOf": [
            { "const": "all" },
            at_most(matching(AGENT_NAME_PATTERN), IMPROVEMENT_AGENTS_MAX),
        ]
    });
    closed(
        &[("agents", agents), ("lessons", flag())],
        &["agents", "lessons"],
    )
}

fn client_apps() -> Value {
    list(one_of(&ClientApp::ALL))
}

pub(crate) fn agent_availability() -> Value {
    json!({
        "type": "object",
        "propertyNames": { "pattern": AGENT_NAME_PATTERN },
        "additionalProperties": reference("ClientApps"),
    })
}

pub(crate) fn definitions() -> Map<String, Value> {
    [
        ("HarnessDefinition", harness_definition()),
        ("ClientApps", client_apps()),
        ("SubagentPolicy", subagent_policy()),
        ("ImprovementPolicy", improvement_policy()),
    ]
    .into_iter()
    .map(|(name, schema)| (name.to_string(), schema))
    .collect()
}
