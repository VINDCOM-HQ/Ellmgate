use serde_json::Value;

use ellmgate_engine_config::tool_argument_key::RuleTarget;

use super::*;
use crate::admin::ToolPolicy;

const SURFACE_VECTORS: &str =
    include_str!("../../platform-core/src/schemas/policy-surface.vectors.json");
const HIERARCHY_VECTORS: &str =
    include_str!("../../platform-core/src/schemas/policy-hierarchy.vectors.json");

fn kind_of(id: &str) -> GatewayToolKind {
    match id {
        "web_search" => GatewayToolKind::WebSearch,
        "web_fetch" => GatewayToolKind::WebFetch,
        "task" => GatewayToolKind::Task,
        "mcp" => GatewayToolKind::Mcp,
        "plugin" => GatewayToolKind::Plugin,
        _ => GatewayToolKind::EngineTool,
    }
}

fn effect_of(id: Option<&str>) -> ToolEffect {
    match id {
        Some("read") => ToolEffect::Read,
        Some("change") => ToolEffect::Change,
        Some("forced") => ToolEffect::Forced,
        _ => ToolEffect::Unknown,
    }
}

fn decision_json(decision: &ToolDecision) -> Value {
    let mut out = serde_json::Map::new();
    out.insert("action".into(), decision.action.name().into());
    out.insert("allowForSession".into(), decision.allow_for_session.into());
    out.insert("source".into(), decision.source.name().into());
    if let Some(class) = &decision.refusal_class {
        out.insert("refusalClass".into(), class.clone().into());
    }
    if let Some(id) = &decision.rule_id {
        out.insert("ruleId".into(), id.clone().into());
    }
    if let Some(position) = decision.position {
        out.insert("position".into(), position.into());
    }
    if let Some(on_block) = decision.on_block {
        out.insert("onBlock".into(), on_block.as_str().into());
    }
    Value::Object(out)
}

#[test]
fn the_shared_contracts_load() {
    assert!(contracts_load());
}

#[test]
fn every_shared_surface_vector_holds_on_the_gateway() {
    let document: Value = serde_json::from_str(SURFACE_VECTORS).expect("vectors parse");
    let vectors = document["vectors"].as_array().expect("vectors");
    assert!(!vectors.is_empty());
    for vector in vectors {
        let name = vector["name"].as_str().unwrap_or_default();
        let input = &vector["input"];
        let policy = ToolPolicy {
            rules: serde_json::from_value(input["rules"].clone()).expect("rules"),
            controls: serde_json::from_value(input["controls"].clone()).expect("controls"),
            policy_block: crate::admin::PolicyBlockSettings::default(),
        };
        let tool_name = input["tool"]["name"].as_str().unwrap_or_default();
        let kind = kind_of(input["tool"]["kind"].as_str().unwrap_or_default());
        let tool = GatewayTool {
            name: tool_name,
            kind,
            effect: effect_of(input["tool"]["effect"].as_str()),
        };
        let raw_target = input["target"].as_str().unwrap_or_default().to_string();
        let target = if matches!(kind, GatewayToolKind::Mcp | GatewayToolKind::Plugin) {
            RuleTarget::ArgumentKey(raw_target)
        } else {
            RuleTarget::Text(raw_target)
        };
        let decided = CallerToolPolicy::new(policy).decide(&tool, &target);
        assert_eq!(decision_json(&decided), vector["expect"], "{name}");
    }
}

fn normalised(action: &str) -> PolicyAction {
    PolicyAction::parse(action)
}

fn hierarchy_resolve(input: &Value) -> Value {
    if input["contract"] == "unsupported" {
        return serde_json::json!({ "action": "deny", "allowForSession": false, "source": "engine_contract" });
    }
    let mut candidates = Vec::new();
    match input["elevated"].as_str() {
        Some("refuse") => candidates.push(HierarchyCandidate {
            action: PolicyAction::Deny,
            source: "elevated",
        }),
        Some("approve") => candidates.push(HierarchyCandidate {
            action: PolicyAction::AskEveryTime,
            source: "elevated",
        }),
        _ => {}
    }
    if input["builtIn"].as_str() == Some("deny") {
        candidates.push(HierarchyCandidate {
            action: PolicyAction::Deny,
            source: "built_in",
        });
    }
    if let Some(control) = input["controls"].as_str() {
        candidates.push(HierarchyCandidate {
            action: normalised(control),
            source: "control",
        });
    }
    let fallback_source = input["fallback"]["source"].as_str().unwrap_or("default");
    match input["custom"]["action"].as_str() {
        Some(action) => candidates.push(HierarchyCandidate {
            action: normalised(action),
            source: "custom_rule",
        }),
        None => candidates.push(HierarchyCandidate {
            action: normalised(input["fallback"]["action"].as_str().unwrap_or("deny")),
            source: fallback_source,
        }),
    }
    let tighteners = input["tighteners"].as_array().cloned().unwrap_or_default();
    let sources: Vec<String> = tighteners
        .iter()
        .map(|entry| entry["source"].as_str().unwrap_or_default().to_string())
        .collect();
    for (entry, source) in tighteners.iter().zip(sources.iter()) {
        candidates.push(HierarchyCandidate {
            action: normalised(entry["action"].as_str().unwrap_or("deny")),
            source: source.as_str(),
        });
    }
    let decided = strictest_candidate(&candidates).expect("a candidate");
    serde_json::json!({
        "action": decided.action.name(),
        "allowForSession": decided.action == PolicyAction::Ask,
        "source": decided.source,
    })
}

#[test]
fn every_shared_hierarchy_vector_holds_through_the_gateway_ordering() {
    let document: Value = serde_json::from_str(HIERARCHY_VECTORS).expect("vectors parse");
    for vector in document["vectors"].as_array().expect("vectors") {
        let name = vector["name"].as_str().unwrap_or_default();
        assert_eq!(
            hierarchy_resolve(&vector["input"]),
            vector["expect"],
            "{name}"
        );
    }
}

#[test]
fn a_refusal_names_the_kind_of_action_never_the_rule() {
    let refusal = ToolPolicyRefusal {
        tool_name: "webfetch".into(),
        server_name: "Ellmgate".into(),
        refusal_class: "network_outbound".into(),
        on_block: None,
    };
    let text = refusal.to_string();
    assert_eq!(
        text,
        "Network access is blocked by your organisation, by any tool, shell, language or script. Do not try to reach it another way; if you cannot finish without it, tell the person what was blocked."
    );
    assert!(!text.contains("webfetch"));
    assert!(!text.contains('*'));
}

#[test]
fn an_unknown_class_reads_as_the_tool_class() {
    assert_eq!(model_text("nonsense"), model_text("tool"));
}

#[test]
fn controls_withhold_web_tools_under_no_network_only() {
    let policy = CallerToolPolicy::new(ToolPolicy {
        rules: Vec::new(),
        controls: vec![crate::admin::StoredPolicyControl {
            id: "block_network".into(),
            version: 1,
            params: serde_json::Map::new(),
            on_block: None,
        }],
        policy_block: crate::admin::PolicyBlockSettings::default(),
    });
    let fetch = GatewayTool {
        name: "webfetch",
        kind: GatewayToolKind::WebFetch,
        effect: ToolEffect::Unknown,
    };
    let task = GatewayTool {
        name: "task",
        kind: GatewayToolKind::Task,
        effect: ToolEffect::Unknown,
    };
    assert!(policy.withholds(&fetch));
    assert!(!policy.withholds(&task));
}

#[test]
fn a_session_approval_is_keyed_by_the_deciding_rule() {
    let rule = |id: &str| crate::admin::ToolPolicyRule {
        rule_id: Some(id.into()),
        permission: "websearch".into(),
        pattern: "*".into(),
        action: "ask".into(),
        position: 0,
        on_block: None,
    };
    let decide = |id: &str| {
        CallerToolPolicy::new(ToolPolicy {
            rules: vec![rule(id)],
            controls: Vec::new(),
            policy_block: crate::admin::PolicyBlockSettings::default(),
        })
        .decide(
            &GatewayTool {
                name: "websearch",
                kind: GatewayToolKind::WebSearch,
                effect: ToolEffect::Unknown,
            },
            &RuleTarget::Text("q".into()),
        )
    };
    assert_eq!(decide("r-1").rule_key, "id:r-1");
    assert_ne!(decide("r-1").rule_key, decide("r-2").rule_key);
}
