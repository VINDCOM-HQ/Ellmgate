use serde_json::json;

use super::usage::session_usage;

fn record() -> serde_json::Value {
    json!({
        "id": "sn_root",
        "usage": {
            "own": { "cost": 0.5, "tokens": { "input": 10, "output": 2, "reasoning": 1, "cache": { "read": 3, "write": 4 } } },
            "subtree": { "cost": 0.75, "tokens": { "input": 20, "output": 4, "reasoning": 1, "cache": { "read": 3, "write": 4 } } },
            "byPersona": {
                "explore": { "cost": 0.25, "tokens": { "input": 10, "output": 2 } },
                "build": { "cost": 0.5, "tokens": { "input": 10, "output": 2, "reasoning": 1, "cache": { "read": 3, "write": 4 } } },
                "": { "cost": 0.01, "tokens": { "input": 1 } },
            },
            "children": {
                "sn_child": { "subtree": { "cost": 0.25 }, "byPersona": {} }
            }
        }
    })
}

#[test]
fn the_stored_roll_up_maps_to_own_subtree_and_each_persona() {
    let usage = session_usage(&record()).expect("the usage maps");
    assert!((usage.own.cost_usd - 0.5).abs() < f64::EPSILON);
    assert_eq!(usage.own.tokens.input_tokens, 10);
    assert_eq!(usage.own.tokens.cache_read_tokens, 3);
    assert_eq!(usage.own.tokens.cache_write_tokens, 4);
    assert!((usage.subtree.cost_usd - 0.75).abs() < f64::EPSILON);
    assert_eq!(usage.subtree.tokens.input_tokens, 20);
    let personas: Vec<&str> = usage
        .by_persona
        .iter()
        .map(|persona| persona.persona.as_str())
        .collect();
    assert_eq!(personas, ["build", "explore"]);
    let wire = serde_json::to_value(&usage).expect("serialises");
    assert!(wire.get("children").is_none());
}

#[test]
fn a_session_with_no_recorded_usage_has_none() {
    assert_eq!(session_usage(&json!({ "id": "sn_root" })), None);
    assert_eq!(session_usage(&json!({ "usage": "broken" })), None);
}

#[test]
fn a_negative_stored_cost_is_never_sent() {
    let usage = session_usage(&json!({
        "usage": { "own": { "cost": -3.0 }, "subtree": { "cost": -1.0 }, "byPersona": { "build": { "cost": -2.0 } } }
    }))
    .expect("the usage maps");
    assert!(usage.own.cost_usd.abs() < f64::EPSILON);
    assert!(usage.subtree.cost_usd.abs() < f64::EPSILON);
    assert!(usage.by_persona[0].cost_usd.abs() < f64::EPSILON);
}

#[test]
fn the_session_carries_its_usage() {
    let session = super::session::session(&record());
    assert!(session.usage.is_some());
    let bare = super::session::session(&json!({ "id": "sn_root" }));
    assert_eq!(bare.usage, None);
}
