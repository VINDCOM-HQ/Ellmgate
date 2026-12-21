use ellmgate_engine_config::{HarnessDefinition, ImprovementMode};
use serde_json::json;

use super::*;

fn harness(value: serde_json::Value) -> HarnessDefinition {
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{error}"))
}

fn policy(value: serde_json::Value) -> Option<ImprovementPolicy> {
    policy_of(&json!({ "improvementPolicy": value }))
}

#[test]
fn the_view_reads_the_harness_and_the_policy_together() {
    let definition = harness(json!({
        "version": 4,
        "skills": ["review"],
        "toolSet": ["read", "edit", "question", "invalid"],
        "limits": { "maxSteps": 60 },
        "improvement": { "mode": "automatic", "candidates": 3, "spendCeilingUsd": 2.5 },
        "lessons": { "enabled": true, "maxKept": 7 }
    }));
    let all = policy(json!({ "agents": "all", "lessons": true }));
    let view = view_of(Some(&definition), all.as_ref(), "scoped");
    assert!(view.targeted);
    assert_eq!(view.mode, ImprovementMode::Automatic);
    assert_eq!(view.candidates, 3);
    assert_eq!(view.ceiling_usd, Some(2.5));
    assert!(view.lessons);
    assert_eq!(view.max_kept, 7);
    assert_eq!(view.harness_version, 4);
    assert_eq!(view.max_steps, Some(60));
    assert_eq!(view.skills, vec!["review"]);
}

#[test]
fn targeting_and_switches_narrow_the_view() {
    let definition = harness(json!({
        "version": 1,
        "improvement": { "mode": "offer" },
        "lessons": { "enabled": true }
    }));
    let named = policy(json!({ "agents": ["other"], "lessons": true }));
    let view = view_of(Some(&definition), named.as_ref(), "scoped");
    assert!(!view.targeted);
    assert!(!view.lessons);
    let no_lessons = policy(json!({ "agents": "all", "lessons": false }));
    assert!(!view_of(Some(&definition), no_lessons.as_ref(), "scoped").lessons);
    let none = view_of(Some(&definition), None, "scoped");
    assert!(!none.targeted);
    let bare = view_of(
        None,
        policy(json!({ "agents": "all", "lessons": true })).as_ref(),
        "x",
    );
    assert_eq!(bare.mode, ImprovementMode::Off);
    assert_eq!(bare.ceiling_usd, None);
    assert!(!bare.lessons);
}

#[test]
fn an_unreadable_policy_is_no_policy() {
    assert_eq!(
        policy_of(&json!({ "improvementPolicy": { "agents": 3 } })),
        None
    );
    assert_eq!(policy_of(&json!({})), None);
}
