use ellmgate_engine_config::ImprovementMode;
use serde_json::json;

use crate::api_v1::extract::Workspace;
use crate::fake_git::{FakeGit, posix_spelling};
use crate::improvement::view::View;
use crate::tools::trusted_program::GitProgramScope;

#[tokio::test(flavor = "current_thread")]
async fn slash_commands_are_listed_without_blocking_the_runtime_on_git() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("slash-commands")
        .unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    let repo = root.join("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap_or_else(|error| panic!("{error}"));
    let directory = repo.to_string_lossy().into_owned();
    let expected = crate::command::commands(&directory);
    let git = FakeGit::gated(&root, &posix_spelling(&repo));
    let _scope = GitProgramScope::enter(git.program());
    let axum::Json(body) = git
        .released_while_pending(super::list_slash_commands(Workspace(directory)))
        .await;
    assert!(git.served() >= 1);
    let names: Vec<String> = body
        .data
        .iter()
        .map(|command| command.name.clone())
        .collect();
    let expected_names: Vec<String> = expected
        .iter()
        .filter_map(|command| command.get("name").and_then(serde_json::Value::as_str))
        .map(str::to_string)
        .collect();
    assert_eq!(names, expected_names);
    assert!(names.iter().any(|name| name == "review"));
}

fn improvement(targeted: bool, mode: ImprovementMode, ceiling: Option<f64>) -> View {
    View {
        targeted,
        mode,
        candidates: 2,
        ceiling_usd: ceiling,
        lessons: false,
        max_kept: 0,
        harness_version: 1,
        max_steps: None,
        skills: Vec::new(),
        tool_set: None,
    }
}

fn offered(view: &View) -> serde_json::Value {
    let profile = super::agent_profile(&json!({ "name": "build", "mode": "primary" }), view);
    serde_json::to_value(profile).unwrap_or_default()["improvementOffered"].clone()
}

#[test]
fn an_agent_profile_says_whether_its_persona_offers_the_improvement_loop() {
    assert_eq!(
        offered(&improvement(true, ImprovementMode::Automatic, Some(2.0))),
        json!(true)
    );
    assert_eq!(
        offered(&improvement(true, ImprovementMode::Offer, Some(0.25))),
        json!(true)
    );
    assert_eq!(
        offered(&improvement(false, ImprovementMode::Automatic, Some(2.0))),
        json!(false)
    );
    assert_eq!(
        offered(&improvement(true, ImprovementMode::Off, Some(2.0))),
        json!(false)
    );
    assert_eq!(
        offered(&improvement(true, ImprovementMode::Automatic, None)),
        json!(false)
    );
    assert_eq!(
        offered(&improvement(true, ImprovementMode::Automatic, Some(0.0))),
        json!(false)
    );
}
