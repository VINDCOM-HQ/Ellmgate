use super::*;

const PERSONA: &str = "learner";
const FENCE: &str = "<harness_lessons>";

fn learner_policy() -> Value {
    json!({
        "agent": { "learner": {
            "managed": true,
            "mode": "primary",
            "prompt": "You finish the task.",
            "permission": { "*": "allow" },
            "harness": {
                "version": 1,
                "improvement": { "mode": "offer", "candidates": 2, "spendCeilingUsd": 1.0 },
                "lessons": { "enabled": true, "maxKept": 5 }
            }
        }},
        "improvementPolicy": { "agents": "all", "lessons": true }
    })
}

fn keep_lesson(live: &live::Live) {
    let now = clock::now_ms();
    let workspace = crate::memory::workspace_key(&live.world.directory);
    let lesson = crate::lessons::record::Lesson {
        status: crate::lessons::record::LessonStatus::Kept,
        kept_at: Some(now),
        ..crate::lessons::record::pending_sample("ls_integ2_once", &workspace, PERSONA, now)
    };
    crate::lessons::store::write(&live.world.state.storage, &lesson)
        .unwrap_or_else(|rejection| panic!("{rejection:?}"));
}

fn system_texts(requests: &live::Requests) -> Vec<String> {
    requests
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .iter()
        .filter_map(|head| head.split_once("\r\n\r\n"))
        .filter_map(|(_, body)| serde_json::from_str::<Value>(body).ok())
        .map(|body| {
            body["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|message| message["role"] == "system")
                .filter_map(|message| message["content"].as_str())
                .collect::<String>()
        })
        .collect()
}

#[tokio::test(flavor = "current_thread")]
async fn a_kept_lesson_reaches_the_system_prompt_of_a_turn_exactly_once() {
    let live = live(
        "integ2-lessons-once",
        Model::Scripted(Script::new(vec![Step::Text])),
        learner_policy(),
    )
    .await;
    keep_lesson(&live);
    let (root, _) = live.ask_root(PERSONA, "add a regression test for the tests that fail");
    tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &root,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await
    .unwrap_or_else(|_| panic!("the turn finishes"))
    .unwrap_or_else(|error| panic!("{error}"));
    let systems = system_texts(&live.gateway.requests);
    assert_eq!(systems.len(), 1, "one step in the turn");
    assert_eq!(systems[0].matches(FENCE).count(), 1, "{}", systems[0]);
}
