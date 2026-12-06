use serde_json::{Value, json};

use super::memory_tool::{definitions_for, recall_with, remember_with};
use super::{ToolContext, permission_request};
use crate::storage::Storage;

const AWS_KEY: &str = "AKIA1234567890ABCDEF";

struct Fixture {
    storage: Storage,
    root: std::path::PathBuf,
}

impl Fixture {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "ellmgate-engine-memory-tool-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("project-a")).expect("project a");
        std::fs::create_dir_all(root.join("project-b")).expect("project b");
        let storage = Storage::at(root.join("storage"));
        Self { storage, root }
    }

    fn ctx(&self, project: &str) -> ToolContext {
        let directory = self.root.join(project).to_string_lossy().into_owned();
        ToolContext {
            session_id: String::from("ses_memory"),
            message_id: String::from("msg_memory"),
            worktree: directory.clone(),
            cwd: directory.clone(),
            directory,
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn enabled() -> Value {
    json!({ "memoryPolicy": { "enabled": true } })
}

fn error_text(result: anyhow::Result<super::ToolResult>) -> String {
    match result {
        Ok(value) => panic!("expected an error, got {value:?}"),
        Err(error) => error.to_string(),
    }
}

#[test]
fn remember_then_recall_returns_the_fact_in_the_same_workspace() {
    let fixture = Fixture::new("roundtrip");
    let ctx = fixture.ctx("project-a");
    let saved = remember_with(
        &fixture.storage,
        &enabled(),
        &json!({ "hall": "decisions", "text": "we chose drizzle orm for edge support" }),
        &ctx,
    )
    .expect("remember");
    assert_eq!(saved.metadata_json()["kind"], json!("remember"));
    assert_eq!(saved.metadata_json()["hall"], json!("decisions"));

    let found = recall_with(
        &fixture.storage,
        &enabled(),
        &json!({ "query": "which orm did we choose" }),
        &ctx,
    )
    .expect("recall");
    assert_eq!(found.metadata_json()["count"], json!(1));
    assert!(found.output.contains("drizzle"));
    assert!(found.output.contains("[decisions]"));
}

#[test]
fn recall_never_crosses_workspaces() {
    let fixture = Fixture::new("scoping");
    remember_with(
        &fixture.storage,
        &enabled(),
        &json!({ "hall": "team", "text": "sarah owns the billing service" }),
        &fixture.ctx("project-a"),
    )
    .expect("remember");
    let other = recall_with(
        &fixture.storage,
        &enabled(),
        &json!({ "query": "billing" }),
        &fixture.ctx("project-b"),
    )
    .expect("recall");
    assert_eq!(other.metadata_json()["count"], json!(0));
    assert!(!other.output.contains("sarah"));
}

#[test]
fn recall_hall_filter_is_normalised_like_writes() {
    let fixture = Fixture::new("hall-filter");
    let ctx = fixture.ctx("project-a");
    for (hall, text) in [
        ("tech_stack", "billing runs on postgres"),
        ("team", "billing is owned by sarah"),
    ] {
        remember_with(
            &fixture.storage,
            &enabled(),
            &json!({ "hall": hall, "text": text }),
            &ctx,
        )
        .expect("remember");
    }
    let found = recall_with(
        &fixture.storage,
        &enabled(),
        &json!({ "query": "billing", "halls": ["Tech Stack"] }),
        &ctx,
    )
    .expect("recall");
    assert_eq!(found.metadata_json()["count"], json!(1));
    assert!(found.output.contains("postgres"));
}

#[test]
fn both_tools_fail_closed_when_memory_is_disabled() {
    let fixture = Fixture::new("disabled");
    let ctx = fixture.ctx("project-a");
    let disabled = json!({ "memoryPolicy": { "enabled": false } });
    let write = error_text(remember_with(
        &fixture.storage,
        &disabled,
        &json!({ "hall": "team", "text": "fact" }),
        &ctx,
    ));
    assert!(write.contains("not enabled"));
    let read = error_text(recall_with(
        &fixture.storage,
        &disabled,
        &json!({ "query": "fact" }),
        &ctx,
    ));
    assert!(read.contains("not enabled"));
}

#[test]
fn a_policy_denied_write_is_an_error_and_stores_nothing() {
    let fixture = Fixture::new("denied");
    let ctx = fixture.ctx("project-a");
    let config = json!({ "memoryPolicy": { "enabled": true, "disallowedHalls": ["team"] } });
    let message = error_text(remember_with(
        &fixture.storage,
        &config,
        &json!({ "hall": "team", "text": "sarah owns billing" }),
        &ctx,
    ));
    assert!(message.contains("disallowed"));
    let found = recall_with(
        &fixture.storage,
        &enabled(),
        &json!({ "query": "billing" }),
        &ctx,
    )
    .expect("recall");
    assert_eq!(found.metadata_json()["count"], json!(0));
}

#[test]
fn a_secret_write_is_refused_without_echoing_the_secret() {
    let fixture = Fixture::new("secret");
    let message = error_text(remember_with(
        &fixture.storage,
        &enabled(),
        &json!({ "hall": "team", "text": format!("deploy key {AWS_KEY}") }),
        &fixture.ctx("project-a"),
    ));
    assert!(message.contains("secret"));
    assert!(!message.contains(AWS_KEY));
}

#[test]
fn malformed_arguments_are_rejected() {
    let fixture = Fixture::new("arguments");
    let ctx = fixture.ctx("project-a");
    for args in [
        json!("not an object"),
        json!({ "text": "missing hall" }),
        json!({ "hall": "team" }),
        json!({ "hall": 1, "text": "fact" }),
        json!({ "hall": "team", "text": "fact", "extra": true }),
        json!({ "hall": "team", "text": "a".repeat(2001) }),
    ] {
        assert!(remember_with(&fixture.storage, &enabled(), &args, &ctx).is_err());
    }
    for args in [
        json!({}),
        json!({ "query": "   " }),
        json!({ "query": "q".repeat(501) }),
        json!({ "query": "x", "k": 0 }),
        json!({ "query": "x", "k": 51 }),
        json!({ "query": "x", "k": 2.5 }),
        json!({ "query": "x", "halls": "team" }),
        json!({ "query": "x", "halls": [1] }),
        json!({ "query": "x", "halls": vec!["team"; 17] }),
        json!({ "query": "x", "halls": ["h".repeat(65)] }),
        json!({ "query": "x", "unknown": 1 }),
    ] {
        assert!(
            recall_with(&fixture.storage, &enabled(), &args, &ctx).is_err(),
            "{args}"
        );
    }
}

#[test]
fn recall_honours_k() {
    let fixture = Fixture::new("limit");
    let ctx = fixture.ctx("project-a");
    for index in 0..5 {
        remember_with(
            &fixture.storage,
            &enabled(),
            &json!({ "hall": "notes", "text": format!("billing note {index}") }),
            &ctx,
        )
        .expect("remember");
    }
    let found = recall_with(
        &fixture.storage,
        &enabled(),
        &json!({ "query": "billing", "k": 2 }),
        &ctx,
    )
    .expect("recall");
    assert_eq!(found.metadata_json()["count"], json!(2));
}

#[test]
fn remember_asks_permission_per_normalised_hall_and_recall_asks_too() {
    let fixture = Fixture::new("permission");
    let ctx = fixture.ctx("project-a");
    let remember = permission_request(
        "remember",
        &json!({ "hall": "Tech Stack", "text": "fact" }),
        &ctx,
    );
    assert_eq!(
        remember,
        Some((
            String::from("remember"),
            vec![String::from("tech_stack")],
            vec![String::from("tech_stack")],
        ))
    );
    let without_hall = permission_request("remember", &json!({ "text": "fact" }), &ctx);
    assert_eq!(
        without_hall.map(|request| request.0),
        Some(String::from("remember"))
    );
    let recall = permission_request("recall", &json!({ "query": "x" }), &ctx);
    assert_eq!(
        recall,
        Some((
            String::from("recall"),
            vec![String::from("*")],
            vec![String::from("*")],
        ))
    );
}

#[test]
fn model_definitions_are_offered_only_when_memory_is_enabled() {
    let names = |config: &Value| -> Vec<String> {
        definitions_for(config)
            .iter()
            .filter_map(|definition| definition["function"]["name"].as_str().map(str::to_string))
            .collect()
    };
    assert_eq!(
        names(&enabled()),
        vec![String::from("remember"), String::from("recall")]
    );
    assert!(names(&json!({})).is_empty());
    let definitions = definitions_for(&enabled());
    assert_eq!(
        definitions[0]["function"]["parameters"]["required"],
        json!(["hall", "text"])
    );
    assert_eq!(
        definitions[1]["function"]["parameters"]["required"],
        json!(["query"])
    );
}

#[test]
fn recall_never_returns_facts_from_a_hall_the_policy_now_disallows() {
    let fixture = Fixture::new("recall-disallowed");
    let ctx = fixture.ctx("project-a");
    remember_with(
        &fixture.storage,
        &enabled(),
        &json!({ "hall": "personal", "text": "billing contact lives in sydney" }),
        &ctx,
    )
    .expect("remember");
    let restricted =
        json!({ "memoryPolicy": { "enabled": true, "disallowedHalls": ["personal"] } });
    let found = recall_with(
        &fixture.storage,
        &restricted,
        &json!({ "query": "billing" }),
        &ctx,
    )
    .expect("recall");
    assert_eq!(found.metadata_json()["count"], json!(0));
    assert!(!found.output.contains("sydney"));
}
