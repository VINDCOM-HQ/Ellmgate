use serde_json::{Value, json};

use super::*;

const LINT: &str = "bun run lint\n";
const LINT_DIGEST: &str = "16cc5c3c5389b84c1fd1569074d2e9343d4c6f33eab38d863a3fd7899f554c4d";

fn full() -> Value {
    json!({
        "version": 3,
        "workingRules": "Read the diff first.",
        "toolSet": ["read", "bash"],
        "toolGuidance": { "bash": "Run the tests only." },
        "delegation": {
            "targets": ["researcher"],
            "maxDepth": 1,
            "maxParallel": 2,
            "mode": "read_only",
            "requireScope": true
        },
        "skills": ["security-review"],
        "checkScripts": [
            { "name": "lint", "interpreter": "pwsh", "digest": LINT_DIGEST, "content": LINT }
        ],
        "triggers": [
            { "event": "file_changed", "action": { "kind": "run_script", "script": "lint" } },
            {
                "event": "subagent_finished",
                "action": { "kind": "delegate_check", "persona": "researcher", "prompt": "Check." }
            },
            { "event": "before_finish", "action": { "kind": "remind", "text": "Run lint." } }
        ],
        "limits": { "maxSteps": 60, "wallTimeMinutes": 30, "maxRetries": 2 },
        "improvement": { "mode": "automatic", "candidates": 3, "spendCeilingUsd": 2.5 },
        "lessons": { "enabled": true, "maxKept": 10 }
    })
}

#[test]
fn a_full_harness_reads_and_writes_without_loss() {
    let parsed: HarnessDefinition = serde_json::from_value(full()).expect("reads");
    assert_eq!(parsed.version, 3);
    let delegation = parsed.delegation.as_ref().expect("delegation");
    assert_eq!(delegation.mode, DelegationMode::ReadOnly);
    assert!(delegation.require_scope);
    assert_eq!(
        parsed
            .check_scripts
            .as_deref()
            .map(|scripts| scripts[0].interpreter),
        Some(CheckInterpreter::Pwsh)
    );
    let triggers = parsed.triggers.as_deref().expect("triggers");
    assert_eq!(triggers[0].event, TriggerEvent::FileChanged);
    assert_eq!(
        triggers[1].action,
        TriggerAction::DelegateCheck {
            persona: String::from("researcher"),
            prompt: String::from("Check."),
        }
    );
    assert_eq!(serde_json::to_value(&parsed).expect("writes"), full());
}

#[test]
fn left_out_defaults_match_the_console() {
    let parsed: HarnessDefinition = serde_json::from_value(json!({
        "version": 1, "delegation": {}, "improvement": {}, "lessons": {}
    }))
    .expect("reads");
    assert_eq!(
        serde_json::to_value(&parsed).expect("writes"),
        json!({
            "version": 1,
            "delegation": { "mode": "write", "requireScope": false },
            "improvement": { "mode": "off", "candidates": 2 },
            "lessons": { "enabled": false, "maxKept": 20 }
        })
    );
}

#[test]
fn unknown_members_are_refused_at_every_level() {
    let pointers = [
        "",
        "/delegation",
        "/checkScripts/0",
        "/triggers/0",
        "/triggers/2/action",
        "/limits",
        "/improvement",
        "/lessons",
    ];
    for pointer in pointers {
        let mut value = full();
        value
            .pointer_mut(pointer)
            .and_then(Value::as_object_mut)
            .expect(pointer)
            .insert(String::from("extra"), json!(1));
        assert!(
            serde_json::from_value::<HarnessDefinition>(value).is_err(),
            "{pointer} took an unknown member"
        );
    }
}

#[test]
fn an_action_member_of_another_kind_is_refused() {
    let mut value = full();
    value["triggers"][2]["action"]["script"] = json!("lint");
    assert!(serde_json::from_value::<HarnessDefinition>(value).is_err());
    let mut unknown = full();
    unknown["triggers"][0]["action"] = json!({ "kind": "run_command", "command": "ls" });
    assert!(serde_json::from_value::<HarnessDefinition>(unknown).is_err());
}

#[test]
fn every_enum_reads_by_its_wire_name() {
    for interpreter in CheckInterpreter::ALL {
        let parsed: CheckInterpreter = serde_json::from_value(json!(interpreter)).expect("reads");
        assert_eq!(
            serde_json::to_value(parsed).expect("writes"),
            json!(interpreter)
        );
    }
    for event in TriggerEvent::ALL {
        let parsed: TriggerEvent = serde_json::from_value(json!(event)).expect("reads");
        assert_eq!(serde_json::to_value(parsed).expect("writes"), json!(event));
    }
    for mode in ImprovementMode::ALL {
        let parsed: ImprovementMode = serde_json::from_value(json!(mode)).expect("reads");
        assert_eq!(serde_json::to_value(parsed).expect("writes"), json!(mode));
    }
    for mode in DelegationMode::ALL {
        let parsed: DelegationMode = serde_json::from_value(json!(mode)).expect("reads");
        assert_eq!(serde_json::to_value(parsed).expect("writes"), json!(mode));
    }
}

#[test]
fn the_content_digest_is_the_sha256_of_the_utf8_content() {
    assert_eq!(
        content_digest(""),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    assert_eq!(
        content_digest("abc"),
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    assert_eq!(
        content_digest("\u{e9}"),
        "4a99557e4033c3539de2eb65472017cad5f9557f7a0625a09f1c3f6e2ba69c4c"
    );
    assert_eq!(content_digest(LINT), LINT_DIGEST);
}

#[test]
fn a_check_script_matches_only_its_own_content() {
    let script = CheckScript {
        name: String::from("lint"),
        interpreter: CheckInterpreter::Sh,
        digest: String::from(LINT_DIGEST),
        content: String::from(LINT),
    };
    assert!(script.digest_matches());
    let tampered = CheckScript {
        content: String::from("rm -rf /\n"),
        ..script.clone()
    };
    assert!(!tampered.digest_matches());
    let upper = CheckScript {
        digest: LINT_DIGEST.to_uppercase(),
        ..script
    };
    assert!(!upper.digest_matches());
}

#[test]
fn the_sub_agent_policy_reads_every_limit_and_refuses_others() {
    let value = json!({
        "maxDepth": 2, "maxRunning": 4, "maxQueued": 16, "maxHeavyShell": 2, "resourceBufferPercent": 25
    });
    let parsed: SubagentPolicy = serde_json::from_value(value.clone()).expect("reads");
    assert_eq!(parsed.max_running, Some(4));
    assert_eq!(serde_json::to_value(parsed).expect("writes"), value);
    assert!(serde_json::from_value::<SubagentPolicy>(json!({ "maxSteps": 1 })).is_err());
}

#[test]
fn the_improvement_policy_names_every_agent_or_a_list() {
    let every: ImprovementPolicy =
        serde_json::from_value(json!({ "agents": "all", "lessons": true })).expect("reads");
    assert!(every.agents.includes("build"));
    assert_eq!(
        serde_json::to_value(&every).expect("writes"),
        json!({ "agents": "all", "lessons": true })
    );
    let named: ImprovementPolicy =
        serde_json::from_value(json!({ "agents": ["reviewer"], "lessons": false })).expect("reads");
    assert!(named.agents.includes("reviewer"));
    assert!(!named.agents.includes("build"));
    for refused in [
        json!({ "agents": "some", "lessons": true }),
        json!({ "agents": "all" }),
        json!({ "agents": "all", "lessons": true, "probes": 2 }),
        json!({ "agents": 3, "lessons": true }),
    ] {
        assert!(
            serde_json::from_value::<ImprovementPolicy>(refused.clone()).is_err(),
            "{refused}"
        );
    }
}

#[test]
fn agent_names_follow_the_persona_name_rules() {
    let longest = "a".repeat(NAME_MAX_LEN);
    for name in ["build", "sec-review", "0x", longest.as_str()] {
        assert!(is_agent_name(name), "{name}");
    }
    let too_long = "a".repeat(NAME_MAX_LEN + 1);
    for name in ["", "-a", "Build", "a b", "a_b", "\u{e9}", too_long.as_str()] {
        assert!(!is_agent_name(name), "{name}");
    }
}
