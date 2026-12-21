use serde_json::{Value, json};

use super::events::{FinishedChild, MAX_FILES, StepFacts, TriggerEvent, classify};
use crate::harness_triggers::Ending;

const ROOT: &str = "/work/repo";

fn bash(command: &str, exit: i64) -> Value {
    json!({
        "type": "tool",
        "tool": "bash",
        "callId": "c-bash",
        "state": {
            "status": "completed",
            "input": { "command": command },
            "metadata": { "kind": "shell", "exitCode": exit, "cwd": ROOT },
        },
    })
}

fn task(child: &str, status: &str, background: bool) -> Value {
    json!({
        "type": "tool",
        "tool": "task",
        "state": {
            "status": status,
            "input": { "background": background },
            "metadata": { "kind": "task", "sessionId": child },
        },
    })
}

fn teammates(outcomes: &[(&str, &str)]) -> Value {
    let teammates: Vec<Value> = outcomes
        .iter()
        .map(|(child, status)| json!({ "sessionId": child, "status": status }))
        .collect();
    json!({
        "type": "tool",
        "tool": "teammate",
        "state": { "status": "completed", "metadata": { "kind": "teammates", "teammates": teammates } },
    })
}

fn write(path: &str) -> Value {
    json!({
        "type": "tool",
        "tool": "write",
        "state": { "status": "completed", "input": { "filePath": path } },
    })
}

fn heavy(command: &str, _cwd: &str) -> bool {
    command.starts_with("cargo") || command.starts_with("npm")
}

fn facts<'a>(
    parts: &'a [Value],
    patch: &'a [String],
    ending: Ending,
    background: &'a [FinishedChild],
) -> StepFacts<'a> {
    StepFacts {
        tool_parts: parts,
        patch_files: patch,
        worktree: ROOT,
        files_changed: true,
        ending,
        background,
    }
}

#[test]
fn a_quiet_step_raises_nothing() {
    let events = classify(&facts(&[], &[], Ending::Continuing, &[]), &heavy);
    assert!(events.is_empty());
}

#[test]
fn before_finish_fires_only_when_the_model_finishes() {
    let finished = classify(&facts(&[], &[], Ending::ModelFinished, &[]), &heavy);
    assert_eq!(finished, vec![TriggerEvent::BeforeFinish]);
    let halted = classify(&facts(&[], &[], Ending::PolicyOrHalt, &[]), &heavy);
    assert!(halted.is_empty());
}

#[test]
fn changed_files_are_relative_deduplicated_and_capped() {
    let mut patch: Vec<String> = (0..60)
        .map(|index| format!("{ROOT}/src/f{index}.rs"))
        .collect();
    patch.insert(0, format!("{ROOT}/src/f0.rs"));
    patch.insert(1, String::from("/elsewhere/secret.txt"));
    patch.insert(2, format!("{ROOT}/../escape.rs"));
    let events = classify(&facts(&[], &patch, Ending::Continuing, &[]), &heavy);
    let [TriggerEvent::FileChanged { files }] = events.as_slice() else {
        panic!("one file_changed event: {events:?}");
    };
    assert_eq!(files.len(), MAX_FILES);
    assert_eq!(files[0], "src/f0.rs");
    assert_eq!(files[1], "src/f1.rs");
    assert!(
        files
            .iter()
            .all(|file| !file.starts_with('/') && !file.contains(".."))
    );
}

#[test]
fn a_step_that_changed_no_files_raises_no_file_event() {
    let patch = vec![format!("{ROOT}/a.rs")];
    let mut quiet = facts(&[], &patch, Ending::Continuing, &[]);
    quiet.files_changed = false;
    assert!(classify(&quiet, &heavy).is_empty());
}

#[test]
fn without_a_snapshot_the_written_paths_count() {
    let parts = vec![
        write(&format!("{ROOT}/a.rs")),
        write(&format!("{ROOT}/a.rs")),
    ];
    let events = classify(&facts(&parts, &[], Ending::Continuing, &[]), &heavy);
    assert_eq!(
        events,
        vec![TriggerEvent::FileChanged {
            files: vec![String::from("a.rs")]
        }]
    );
}

#[test]
fn only_a_failed_project_command_is_a_failed_check() {
    let quiet = vec![bash("grep -r x .", 1), bash("cargo test", 0)];
    assert!(classify(&facts(&quiet, &[], Ending::Continuing, &[]), &heavy).is_empty());
    let failed = vec![bash("ls", 2), bash("cargo test", 101), bash("npm test", 1)];
    assert_eq!(
        classify(&facts(&failed, &[], Ending::Continuing, &[]), &heavy),
        vec![TriggerEvent::CheckFailed {
            exit: 101,
            depth: 0
        }]
    );
}

#[test]
fn finished_sub_agents_coalesce_into_one_event() {
    let parts = vec![
        task("ses_a", "completed", false),
        task("ses_b", "error", false),
        task("ses_bg", "completed", true),
        teammates(&[("ses_c", "completed"), ("ses_d", "skipped")]),
    ];
    let queued = [FinishedChild {
        session_id: String::from("ses_q"),
        failed: false,
    }];
    let events = classify(&facts(&parts, &[], Ending::Continuing, &queued), &heavy);
    assert_eq!(
        events,
        vec![TriggerEvent::SubagentFinished {
            children: vec![
                String::from("ses_a"),
                String::from("ses_b"),
                String::from("ses_c"),
                String::from("ses_q"),
            ],
            failed: true,
        }]
    );
}

#[test]
fn every_kind_fires_once_in_a_fixed_order() {
    let parts = vec![
        bash("cargo build", 1),
        bash("cargo test", 2),
        task("ses_a", "completed", false),
        task("ses_b", "completed", false),
    ];
    let patch = vec![format!("{ROOT}/a.rs")];
    let events = classify(&facts(&parts, &patch, Ending::ModelFinished, &[]), &heavy);
    let names: Vec<&str> = events.iter().map(TriggerEvent::name).collect();
    assert_eq!(
        names,
        vec![
            "file_changed",
            "subagent_finished",
            "check_failed",
            "before_finish"
        ]
    );
}
