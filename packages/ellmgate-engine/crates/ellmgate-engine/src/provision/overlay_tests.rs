use ellmgate_safe_remove::ScratchDir;
use serde_json::json;

use super::*;

fn personas() -> Vec<Value> {
    vec![
        json!({ "name": "helper", "description": "Answers questions", "mode": "primary", "prompt": "You are the helper persona." }),
        json!({ "name": "reviewer", "description": null, "mode": "subagent", "prompt": "Review things." }),
    ]
}

fn skills() -> Vec<Value> {
    vec![
        json!({ "name": "release-notes", "description": "Write release notes", "content": "Use the template." }),
    ]
}

#[test]
fn personas_become_managed_agents_and_the_default_follows_the_console() {
    let scratch = ScratchDir::new("overlay-personas").unwrap_or_else(|error| panic!("{error}"));
    let personas = personas();
    let overlay = overlay_from_parts(
        &OverlayInput {
            personas: &personas,
            default_persona: Some("reviewer"),
            skills: &[],
            memory_policy: &json!({ "enabled": false }),
        },
        scratch.path(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        overlay["agent"]["helper"]["prompt"],
        "You are the helper persona."
    );
    assert_eq!(overlay["agent"]["helper"]["managed"], true);
    assert_eq!(overlay["agent"]["reviewer"]["mode"], "subagent");
    assert_eq!(overlay["default_agents"], json!({ "bots": "reviewer" }));
}

#[test]
fn an_unknown_default_persona_falls_back_to_the_primary_persona() {
    let scratch = ScratchDir::new("overlay-default").unwrap_or_else(|error| panic!("{error}"));
    let personas = personas();
    let overlay = overlay_from_parts(
        &OverlayInput {
            personas: &personas,
            default_persona: Some("deleted"),
            skills: &[],
            memory_policy: &json!({}),
        },
        scratch.path(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(overlay["default_agents"], json!({ "bots": "helper" }));
}

#[test]
fn the_memory_policy_is_sanitised_and_fails_closed() {
    let scratch = ScratchDir::new("overlay-memory").unwrap_or_else(|error| panic!("{error}"));
    let overlay = |policy: Value| {
        overlay_from_parts(
            &OverlayInput {
                personas: &[],
                default_persona: None,
                skills: &[],
                memory_policy: &policy,
            },
            scratch.path(),
        )
        .unwrap_or_else(|error| panic!("{error}"))
    };
    let enabled = overlay(json!({
        "enabled": true,
        "retentionDays": 30,
        "maxFactsPerWorkspace": 100,
        "disallowedHalls": [],
        "digestTokens": 200
    }));
    assert_eq!(enabled["memoryPolicy"]["enabled"], true);
    assert_eq!(enabled["memoryPolicy"]["retentionDays"], 30);
    assert!(crate::memory::is_enabled(&enabled));
    for refused in [
        json!({}),
        json!({ "enabled": true }),
        json!({ "enabled": "yes" }),
        json!(null),
        json!([1]),
    ] {
        let off = overlay(refused.clone());
        assert!(!crate::memory::is_enabled(&off), "{refused}");
    }
    assert!(overlay(json!({})).get("agent").is_none());
}

#[test]
fn managed_skills_are_written_inside_the_partition_and_listed() {
    let scratch = ScratchDir::new("overlay-skills").unwrap_or_else(|error| panic!("{error}"));
    let skills = skills();
    let overlay = overlay_from_parts(
        &OverlayInput {
            personas: &[],
            default_persona: None,
            skills: &skills,
            memory_policy: &json!({ "enabled": false }),
        },
        scratch.path(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let paths = overlay["skills"]["paths"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    assert_eq!(paths.len(), 1);
    let dir = std::path::PathBuf::from(paths[0].as_str().unwrap_or_default());
    assert!(dir.starts_with(scratch.path()));
    let written =
        std::fs::read_to_string(dir.join("release-notes").join("SKILL.md")).unwrap_or_default();
    assert!(written.contains("name: \"release-notes\""));
    assert!(written.ends_with("Use the template."));
    let emptied = overlay_from_parts(
        &OverlayInput {
            personas: &[],
            default_persona: None,
            skills: &[],
            memory_policy: &json!({ "enabled": false }),
        },
        scratch.path(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    assert!(emptied.get("skills").is_none());
    assert!(
        !dir.join("release-notes").exists(),
        "a withdrawn skill is removed"
    );
}

#[test]
fn a_skill_with_an_unsafe_name_is_refused() {
    let scratch = ScratchDir::new("overlay-bad-skill").unwrap_or_else(|error| panic!("{error}"));
    let skills = vec![json!({ "name": "../escape", "description": "x", "content": "y" })];
    assert!(
        overlay_from_parts(
            &OverlayInput {
                personas: &[],
                default_persona: None,
                skills: &skills,
                memory_policy: &json!({}),
            },
            scratch.path(),
        )
        .is_err()
    );
}

#[test]
fn the_overlay_reaches_the_effective_configuration() {
    let scratch = ScratchDir::new("overlay-effective").unwrap_or_else(|error| panic!("{error}"));
    let personas = personas();
    let skills = skills();
    let overlay = overlay_from_parts(
        &OverlayInput {
            personas: &personas,
            default_persona: None,
            skills: &skills,
            memory_policy: &json!({
                "enabled": true,
                "retentionDays": 0,
                "maxFactsPerWorkspace": 0,
                "disallowedHalls": [],
                "digestTokens": 200
            }),
        },
        scratch.path(),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let _guard = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let effective = crate::config_get::config_get_with(&scratch.path().to_string_lossy(), &overlay);
    assert!(crate::memory::is_enabled(&effective));
    assert_eq!(
        effective["agent"]["helper"]["prompt"],
        "You are the helper persona."
    );
    assert_eq!(effective["skills"], overlay["skills"]);
}
