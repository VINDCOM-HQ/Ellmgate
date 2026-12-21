use serde_json::{Value, json};

use super::super::routing::for_edition;
use super::super::{MachineInfo, map_bus_event};
use crate::device_api::audit_batch::DeviceAuditEvent;
use crate::harness_audit::{ACTIONS, CandidateUsage, HarnessAction, payload};

fn machine() -> MachineInfo {
    MachineInfo {
        os_version: String::from("testos x86_64"),
        agent_version: String::from("0.0.0-test"),
    }
}

fn bus(action: HarnessAction, usage: Option<CandidateUsage>) -> Value {
    json!({
        "type": "harness.audit",
        "properties": payload("ses_h", action, "check-tests", "digest_mismatch", Some(2), usage),
    })
}

fn mapped(action: HarnessAction, usage: Option<CandidateUsage>) -> DeviceAuditEvent {
    let event = map_bus_event(&bus(action, usage), &machine(), "tui")
        .unwrap_or_else(|| panic!("{} maps", action.name()));
    DeviceAuditEvent::ToolCall(event)
}

fn as_value(event: &DeviceAuditEvent) -> Value {
    serde_json::to_value(event).unwrap_or_default()
}

#[test]
fn each_harness_action_maps_to_its_event_id_and_name() {
    for action in ACTIONS {
        let value = as_value(&mapped(action, None));
        assert_eq!(value["eventId"], json!(action.event_id()));
        assert_eq!(value["action"], json!(action.name()));
        assert_eq!(value["category"], json!("tool_call"));
        assert_eq!(value["details"]["sessionId"], json!("ses_h"));
        assert_eq!(value["details"]["toolName"], json!("check-tests"));
        assert_eq!(value["details"]["class"], json!("digest_mismatch"));
        assert_eq!(value["details"]["index"], json!(2));
        assert_eq!(value["details"]["ruleSource"], json!("default"));
        assert!(value["details"].get("costMicroUsd").is_none());
    }
}

#[test]
fn a_candidate_carries_its_cost_in_micro_dollars_and_its_tokens() {
    let usage = CandidateUsage {
        cost_usd: 0.0125,
        tokens: 900,
    };
    let value = as_value(&mapped(HarnessAction::LoopCandidate, Some(usage)));
    assert_eq!(value["details"]["costMicroUsd"], json!(12_500));
    assert_eq!(value["details"]["tokens"], json!(900));
}

#[test]
fn an_unknown_harness_action_maps_to_nothing() {
    let payload = json!({
        "type": "harness.audit",
        "properties": { "sessionId": "ses_h", "action": "approve_everything" },
    });
    assert!(map_bus_event(&payload, &machine(), "tui").is_none());
}

#[test]
fn community_keeps_the_decisions_and_drops_the_enterprise_actions() {
    let usage = CandidateUsage {
        cost_usd: 1.0,
        tokens: 10,
    };
    for action in ACTIONS {
        let reduced = for_edition(mapped(action, Some(usage)), false);
        if action.needs_full_detail() {
            assert!(reduced.is_none(), "{} is Enterprise only", action.name());
            continue;
        }
        let value = as_value(&reduced.unwrap_or_else(|| panic!("{} kept", action.name())));
        assert_eq!(value["eventId"], json!(action.event_id()));
        assert!(value["details"].get("costMicroUsd").is_none());
        assert!(value["details"].get("tokens").is_none());
        assert_eq!(value["machine"]["osVersion"], json!(""));
    }
}

#[test]
fn the_audit_trail_keeps_every_action_with_cost_and_tokens() {
    let usage = CandidateUsage {
        cost_usd: 1.0,
        tokens: 10,
    };
    for action in ACTIONS {
        let kept = for_edition(mapped(action, Some(usage)), true)
            .unwrap_or_else(|| panic!("{} kept", action.name()));
        let value = as_value(&kept);
        assert_eq!(value["details"]["costMicroUsd"], json!(1_000_000));
        assert_eq!(value["details"]["tokens"], json!(10));
    }
}
