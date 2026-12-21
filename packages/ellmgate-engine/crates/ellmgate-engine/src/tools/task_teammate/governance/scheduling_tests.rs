use super::*;
use crate::resources::overrides::{Adjustable, install, machine};

fn turns_are(live: &live::Live, expected: usize, what: &str) {
    assert_eq!(
        live.gateway.turns.load(Ordering::SeqCst),
        expected,
        "{what}"
    );
}

async fn queued_behind(live: &live::Live, root: &str, expected_turns: usize) {
    let pool = root.to_string();
    wait_until("the sub-agent waits in line", move || {
        crate::delegation::slots::waiting(&pool) == 1
    })
    .await;
    turns_are(
        live,
        expected_turns,
        "a waiting sub-agent has not reached the model",
    );
}

fn reader(label: &str) -> Value {
    json!({ "subagent_type": "explore", "prompt": "look", "description": label, "background": true })
}

async fn all_finished(
    events: &mut tokio::sync::broadcast::Receiver<crate::event_hub::Notice>,
    sessions: &[&str],
) -> bool {
    let mut waiting: Vec<&str> = sessions.to_vec();
    let seen = tokio::time::timeout(WAIT, async {
        while !waiting.is_empty() {
            match events.recv().await {
                Ok(notice)
                    if matches!(
                        notice.kind,
                        Some(
                            crate::event_kind::EventKind::BackgroundTaskFinished
                                | crate::event_kind::EventKind::BackgroundTaskFailed
                        )
                    ) =>
                {
                    let session = notice.payload["properties"]["sessionId"].clone();
                    waiting.retain(|id| session != json!(id));
                }
                Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
            }
        }
    })
    .await;
    seen.is_ok() && waiting.is_empty()
}

async fn started(live: &live::Live, root: &str, message: &str, label: &str) -> String {
    let result = live
        .task((root, message), reader(label))
        .await
        .unwrap_or_else(|error| panic!("{label} is admitted: {error}"));
    task_id_of(&result)
}

#[tokio::test(flavor = "current_thread")]
async fn sub_agents_past_the_machine_capacity_wait_instead_of_being_refused() {
    let live = live("phase2-capacity-waits", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let _probe = install(&root, Adjustable::new(machine(1, 64)));
    let mut events = crate::event_hub::subscribe();
    let first = started(&live, &root, &message, "first").await;
    let turns = live.gateway.turns.clone();
    wait_until("the first sub-agent runs", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    let second = started(&live, &root, &message, "second").await;
    queued_behind(&live, &root, 1).await;
    crate::abort::trigger(&first);
    assert!(finished(&mut events, &first).await);
    wait_until("the second starts once the first ends", || {
        turns.load(Ordering::SeqCst) == 2
    })
    .await;
    crate::abort::trigger(&second);
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn more_room_on_the_machine_starts_a_waiting_sub_agent_while_others_run() {
    let live = live("phase2-capacity-grows", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let probe = Adjustable::new(machine(1, 64));
    let _probe = install(&root, probe.clone());
    started(&live, &root, &message, "first").await;
    let turns = live.gateway.turns.clone();
    wait_until("the first sub-agent runs", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    started(&live, &root, &message, "second").await;
    queued_behind(&live, &root, 1).await;
    probe.set(machine(8, 64));
    wait_until("the recheck starts the waiting sub-agent", || {
        turns.load(Ordering::SeqCst) == 2
    })
    .await;
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn a_stopped_parent_stops_its_queued_children_before_they_start() {
    let live = live("phase2-stop-queued", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let _probe = install(&root, Adjustable::new(machine(1, 64)));
    let _turn = crate::abort::register(&root);
    let mut events = crate::event_hub::subscribe();
    let first = started(&live, &root, &message, "first").await;
    let turns = live.gateway.turns.clone();
    wait_until("the first sub-agent runs", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    let queued = started(&live, &root, &message, "queued").await;
    queued_behind(&live, &root, 1).await;
    crate::abort::trigger(&root);
    crate::abort::clear(&root);
    assert!(all_finished(&mut events, &[&first, &queued]).await);
    turns_are(&live, 1, "the queued sub-agent never reached the model");
}

#[tokio::test(flavor = "current_thread")]
async fn a_queued_child_does_not_start_after_its_parents_turn_was_stopped_and_cleared() {
    let live = live("phase2-stop-cleared", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let _probe = install(&root, Adjustable::new(machine(1, 64)));
    let _turn = crate::abort::register(&root);
    let mut events = crate::event_hub::subscribe();
    let first = started(&live, &root, &message, "first").await;
    let turns = live.gateway.turns.clone();
    wait_until("the first sub-agent runs", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    let queued = started(&live, &root, &message, "queued").await;
    queued_behind(&live, &root, 1).await;
    crate::abort::trigger(&root);
    crate::abort::clear(&root);
    let _again = crate::abort::register(&root);
    assert!(all_finished(&mut events, &[&first, &queued]).await);
    turns_are(&live, 1, "a new turn does not revive the stopped queue");
    crate::abort::clear(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn the_queue_refusal_names_the_live_limit() {
    let live = live("phase2-queue-message", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    for index in 0..QUEUE_CAP {
        started(&live, &root, &message, &format!("job {index}")).await;
    }
    let refused = live
        .task((&root, &message), background("one too many"))
        .await
        .err()
        .map(|error| error.to_string());
    assert_eq!(refused, Some(delegation::queue_message(QUEUE_CAP)));
    assert!(
        refused
            .unwrap_or_default()
            .contains(&format!("at most {QUEUE_CAP} sub-agents"))
    );
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn a_stopped_parent_starts_no_later_team_wave() {
    let live = live("phase2-stop-waves", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("plan", "start");
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let parent = root.clone();
    let team = tokio::spawn(async move {
        execute_teammate(
            &state,
            &directory,
            &parent,
            &directory,
            &directory,
            &message,
            &json!({ "tasks": [
                { "id": "first", "subagent_type": "explore", "prompt": "p", "description": "first wave" },
                { "id": "second", "subagent_type": "explore", "prompt": "p", "description": "second wave", "dependsOn": ["first"] },
            ] }),
        )
        .await
        .map(|result| result.output)
    });
    let turns = live.gateway.turns.clone();
    wait_until("the first wave runs", || turns.load(Ordering::SeqCst) == 1).await;
    crate::abort::trigger(&root);
    let output = tokio::time::timeout(WAIT, team)
        .await
        .unwrap_or_else(|_| panic!("the stopped team returns"))
        .unwrap_or_else(|error| panic!("{error}"))
        .unwrap_or_else(|error| panic!("{error}"));
    turns_are(&live, 1, "the second wave never started");
    assert!(output.contains("second wave"), "{output}");
}
