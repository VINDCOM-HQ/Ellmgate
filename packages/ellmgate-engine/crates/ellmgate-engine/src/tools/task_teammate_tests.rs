use super::*;

fn task(id: &str, deps: &[&str]) -> TeammateTask {
    TeammateTask {
        id: id.to_string(),
        description: String::new(),
        prompt: String::new(),
        subagent_type: String::new(),
        depends_on: deps.iter().map(|dep| dep.to_string()).collect(),
    }
}

#[tokio::test]
async fn a_malformed_task_id_is_refused_before_any_storage_read() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("task-id-validation")
        .unwrap_or_else(|error| panic!("{error}"));
    let state = AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(scratch.path().join("storage")),
    };
    let directory = scratch.path().to_string_lossy().into_owned();
    let overlong = format!("ses_{}", "a".repeat(4096));
    for task_id in [
        "",
        "..",
        "../../outside",
        "a\\b",
        "CON",
        "ses_0123456789abABCDEFGHIJ01\u{0}3",
        "\u{0455}es_0123456789abABCDEFGHIJ0123",
        overlong.as_str(),
    ] {
        let Err(error) = execute_task(
            &state,
            &directory,
            "ses_0123456789abABCDEFGHIJ0123",
            &directory,
            &directory,
            "msg_0123456789abABCDEFGHIJ0123",
            &json!({ "subagent_type": "general", "prompt": "p", "task_id": task_id }),
        )
        .await
        else {
            panic!("{task_id:?} must be refused");
        };
        assert_eq!(error.to_string(), "task_id is not a valid identifier");
    }
    assert!(
        state
            .storage
            .repository()
            .and_then(|repository| repository.all_sessions())
            .is_ok_and(|sessions| sessions.is_empty())
    );
    assert!(state.storage.ensure_access().is_ok());
}

#[test]
fn recognizes_task_and_teammate() {
    assert!(is_task_or_teammate("task"));
    assert!(is_task_or_teammate("teammate"));
    assert!(!is_task_or_teammate("bash"));
}

#[test]
fn unknown_agent_message_lists_available() {
    assert_eq!(
        unknown_agent_message("reviewer", "general, explore"),
        "Unknown agent type: reviewer is not a valid agent type. Available agents: general, explore"
    );
}

#[test]
fn task_prompt_appends_scope_and_acceptance() {
    let out = build_task_prompt(
        "do the thing",
        &[String::from("src/*.ts")],
        Some("tests pass"),
    );
    assert!(out.starts_with("do the thing\n"));
    assert!(out.contains("## Scope"));
    assert!(out.contains("- src/*.ts"));
    assert!(out.contains("## Acceptance criteria"));
    assert!(out.contains("tests pass"));
}

#[test]
fn task_prompt_without_contract_is_plain() {
    assert_eq!(build_task_prompt("just do it", &[], None), "just do it");
}

#[test]
fn glob_matches_expected_paths() {
    assert!(glob_match("src/**/*.ts", "src/a/b.ts"));
    assert!(glob_match("src/**/*.ts", "src/b.ts"));
    assert!(!glob_match("src/*.ts", "src/a/b.ts"));
    assert!(glob_match("*.md", "README.md"));
    assert!(glob_match("docs/*", "docs/x"));
    assert!(!glob_match("docs/*", "docs/x/y"));
}

#[test]
fn outside_scope_flags_unlisted_files() {
    let files = vec![String::from("/w/src/a.ts"), String::from("/w/docs/b.md")];
    let scope = vec![String::from("src/**")];
    let outside = files_outside_scope(&files, &scope, "/w");
    assert_eq!(outside, vec![String::from("/w/docs/b.md")]);
}

#[test]
fn edited_files_collects_mutation_tool_paths() {
    let messages = vec![json!({
        "info": { "role": "assistant" },
        "parts": [
            {
                "type": "tool",
                "tool": "edit",
                "state": { "status": "completed", "input": { "filePath": "/w/a.ts" } }
            },
            {
                "type": "tool",
                "tool": "read",
                "state": { "status": "completed", "input": { "filePath": "/w/skip.ts" } }
            }
        ]
    })];
    assert_eq!(edited_files(&messages), vec![String::from("/w/a.ts")]);
}

#[test]
fn final_text_returns_last_text_part() {
    let result = json!({
        "parts": [
            { "type": "text", "text": "first" },
            { "type": "tool" },
            { "type": "text", "text": "last" }
        ]
    });
    assert_eq!(final_text(&result), "last");
}

#[test]
fn final_text_empty_when_no_text_part() {
    let result = json!({ "parts": [ { "type": "step-start" } ] });
    assert_eq!(final_text(&result), "");
}

#[test]
fn waves_sequence_dependencies() {
    let tasks = vec![task("a", &[]), task("b", &["a"]), task("c", &["a"])];
    let waves = plan_dependency_waves(&tasks).unwrap();
    assert_eq!(waves.len(), 2);
    assert_eq!(waves[0], vec![String::from("a")]);
    let mut second = waves[1].clone();
    second.sort();
    assert_eq!(second, vec![String::from("b"), String::from("c")]);
}

#[test]
fn waves_parallel_when_independent() {
    let tasks = vec![task("a", &[]), task("b", &[])];
    let waves = plan_dependency_waves(&tasks).unwrap();
    assert_eq!(waves.len(), 1);
    assert_eq!(waves[0].len(), 2);
}

#[test]
fn waves_reject_cycles() {
    let tasks = vec![task("a", &["b"]), task("b", &["a"])];
    let error = plan_dependency_waves(&tasks).unwrap_err();
    assert!(error.contains("Circular dependency"));
}

#[test]
fn waves_reject_unknown_and_self_and_duplicate() {
    assert!(
        plan_dependency_waves(&[task("a", &["ghost"])])
            .unwrap_err()
            .contains("unknown task")
    );
    assert!(
        plan_dependency_waves(&[task("a", &["a"])])
            .unwrap_err()
            .contains("cannot depend on itself")
    );
    assert!(
        plan_dependency_waves(&[task("a", &[]), task("a", &[])])
            .unwrap_err()
            .contains("Duplicate task id")
    );
}

#[test]
fn enriched_prompt_includes_dependency_results() {
    let out = build_enriched_prompt(
        "do work",
        "- Teammate 1 (general): first",
        &[String::from("### first\nresult body")],
    );
    assert!(out.contains("## Team Coordination"));
    assert!(out.contains("## Results from prerequisite tasks"));
    assert!(out.contains("### first"));
    assert!(out.contains("result body"));
}

#[test]
fn dispatch_parameters_refuse_unknown_fields() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("dispatch-parameters")
        .unwrap_or_else(|error| panic!("{error}"));
    let definitions = definitions(&scratch.path().to_string_lossy());
    let task = &definitions[0]["function"]["parameters"];
    let teammate = &definitions[1]["function"]["parameters"];
    assert_eq!(task["additionalProperties"], json!(false));
    assert_eq!(teammate["additionalProperties"], json!(false));
    assert_eq!(
        teammate["properties"]["tasks"]["items"]["additionalProperties"],
        json!(false)
    );
}
