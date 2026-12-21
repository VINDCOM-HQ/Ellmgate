use super::*;

const SCOPED: &str = "scoped";

fn apply_scope<'a>(
    live: &'a live::Live,
    session: (&'a str, &'a str),
    agent: &'a str,
) -> crate::improvement::apply::ApplyScope<'a> {
    crate::improvement::apply::ApplyScope {
        state: &live.world.state,
        directory: &live.world.directory,
        session_id: session.0,
        assistant_id: session.1,
        agent,
        worktree: &live.world.directory,
    }
}

fn target(live: &live::Live) -> std::path::PathBuf {
    Path::new(&live.world.directory).join("applied.txt")
}

#[tokio::test(flavor = "current_thread")]
async fn an_elevated_engine_asks_before_apply_writes_even_under_allow_everything() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let _assumed = crate::elevated_execution::test_state::Assumed::assessment(elevated(
        ellmgate_engine_config::ElevatedMode::Approve,
    ));
    let live = live(
        "final-apply-elevated",
        Model::Answer,
        json!({ "permission": { "*": "allow" } }),
    )
    .await;
    let (root, assistant) = live.world.root(AGENT);
    live.world.rules(&root, AGENT);
    let (done, item) = applied(&live, &root, &assistant, Reply::Reject(None)).await;
    assert!(!done, "{item}");
    assert!(!target(&live).exists());
}

#[tokio::test(flavor = "current_thread")]
async fn a_bot_host_refusal_stops_apply_before_any_write() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "final-apply-bot",
        Model::Answer,
        json!({ "permission": { "*": "allow" } }),
    )
    .await;
    let (root, assistant) = live.world.root(AGENT);
    live.world.rules(&root, AGENT);
    let scope = apply_scope(&live, (&root, &assistant), AGENT);
    let done = crate::improvement::apply::run_patch_under(
        &crate::prompt::harness_actions::tests::RefusingBot,
        &scope,
        PATCH,
        || true,
    )
    .await;
    assert!(!done);
    assert!(!target(&live).exists());
}

#[tokio::test(flavor = "current_thread")]
async fn apply_is_refused_when_the_agent_tool_set_leaves_out_apply_patch() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "final-apply-unoffered",
        Model::Answer,
        json!({ "agent": { SCOPED: {
            "managed": true,
            "mode": "primary",
            "prompt": "You read.",
            "permission": { "*": "allow" },
            "harness": { "version": 1, "toolSet": ["invalid", "question", "read"] },
        } } }),
    )
    .await;
    let (root, assistant) = live.world.root(SCOPED);
    live.world.rules(&root, SCOPED);
    let mut events = crate::event_hub::subscribe();
    let scope = apply_scope(&live, (&root, &assistant), SCOPED);
    let done = crate::improvement::apply::run_patch(&scope, PATCH, || true).await;
    assert!(!done);
    assert!(!target(&live).exists());
    assert!(refusal_audited(&mut events, &root, "apply_patch"));
}

#[tokio::test(flavor = "current_thread")]
async fn apply_of_a_probe_created_secret_file_forces_the_ask_under_allow_everything() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "final-apply-secret",
        Model::Answer,
        json!({ "permission": { "*": "allow" } }),
    )
    .await;
    let (root, assistant) = live.world.root(AGENT);
    live.world.rules(&root, AGENT);
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let (session, message) = (root.clone(), assistant.clone());
    let running = tokio::spawn(async move {
        let scope = crate::improvement::apply::ApplyScope {
            state: &state,
            directory: &directory,
            session_id: &session,
            assistant_id: &message,
            agent: AGENT,
            worktree: &directory,
        };
        let patch = "*** Begin Patch\n*** Add File: apps/api/.env\n+TOKEN=x\n*** End Patch";
        crate::improvement::apply::run_patch(&scope, patch, || true).await
    });
    let item = pending_for(&root).await;
    assert_eq!(item["permission"], "secret_file_write", "{item}");
    let id = item["id"].as_str().unwrap_or_default().to_string();
    let _ = crate::permission::respond(&live.world.directory, &id, Reply::Reject(None));
    assert!(!running.await.unwrap_or(true));
    assert!(
        !Path::new(&live.world.directory)
            .join("apps/api/.env")
            .exists()
    );
}
