use super::*;

fn state() -> AppState {
    AppState {
        client: reqwest::Client::new(),
        storage: crate::storage::Storage::at(std::env::temp_dir().join(format!(
            "ellmgate-harness-seam-{}",
            crate::id_mint::scratch_token()
        ))),
    }
}

#[test]
fn the_ending_follows_the_step() {
    assert_eq!(Ending::of_step(false, false), Ending::Continuing);
    assert_eq!(Ending::of_step(false, true), Ending::Continuing);
    assert_eq!(Ending::of_step(true, true), Ending::PolicyOrHalt);
    assert_eq!(Ending::of_step(true, false), Ending::ModelFinished);
}

#[tokio::test]
async fn without_triggers_every_step_proceeds() {
    let state = state();
    let abort = CancellationToken::new();
    let calls = vec![String::from("call_1")];
    let offered = crate::prompt::unoffered_tools::OfferedTools::of(&[]);
    for ending in [
        Ending::Continuing,
        Ending::ModelFinished,
        Ending::PolicyOrHalt,
    ] {
        let scope = StepScope {
            state: &state,
            directory: "/harness-events",
            session_id: "ses_events",
            agent: "build",
            worktree: "/harness-events",
            cwd: "/harness-events",
            assistant_id: "msg_events",
            call_ids: &calls,
            files_changed: true,
            ending,
            abort: &abort,
            offered: &offered,
        };
        assert_eq!(super::super::after_step(&scope).await, StepVerdict::Proceed);
    }
    assert_eq!(crate::harness_triggers::set::for_agent("build"), None);
}
