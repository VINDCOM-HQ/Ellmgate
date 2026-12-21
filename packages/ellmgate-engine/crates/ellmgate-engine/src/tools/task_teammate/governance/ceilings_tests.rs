use super::*;

#[tokio::test]
async fn sub_agents_cannot_nest_past_the_depth_ceiling() {
    let world = world("governance-depth");
    let cast = cast(&world).await;
    let nested = cast
        .sessions
        .iter()
        .find(|(caller, _, _)| *caller == Caller::Nested)
        .map(|(_, id, _)| id.clone())
        .unwrap_or_default();
    assert_eq!(
        delegation::depth(&world.state, &world.directory, &nested),
        delegation::MAX_SUBAGENT_DEPTH
    );
    let message = world.speak(&nested, "general");
    let mut events = crate::event_hub::subscribe();
    let before = world.session_count();
    let task = execute_task(
        &world.state,
        &world.directory,
        &nested,
        &world.directory,
        &world.directory,
        &message,
        &json!({ "subagent_type": "explore", "prompt": "p", "description": "d" }),
    )
    .await
    .map(|_| ());
    let team = execute_teammate(
        &world.state,
        &world.directory,
        &nested,
        &world.directory,
        &world.directory,
        &message,
        &json!({ "tasks": [
            { "subagent_type": "explore", "prompt": "p", "description": "a" },
            { "subagent_type": "explore", "prompt": "p", "description": "b" },
        ] }),
    )
    .await
    .map(|_| ());
    for outcome in [task, team] {
        let error = outcome.err().map(|error| error.to_string());
        assert_eq!(
            error,
            Some(delegation::depth_message(delegation::MAX_SUBAGENT_DEPTH))
        );
    }
    assert_eq!(
        world.session_count(),
        before,
        "no session opens past the ceiling"
    );
    assert!(denial_published(
        &mut events,
        &nested,
        delegation::DEPTH_PERMISSION
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn a_turn_stops_after_the_step_ceiling() {
    let live = live("review-steps", Model::Loop, json!({})).await;
    let (root, _) = live.ask_root("build", "keep going");
    let mut events = crate::event_hub::subscribe();
    let limits = crate::delegation::TurnLimits {
        max_steps: 3,
        ..crate::delegation::TurnLimits::default()
    };
    let driven = tokio::time::timeout(
        Duration::from_secs(60),
        crate::prompt::drive_session_with_limits(
            &live.world.state,
            &live.world.directory,
            &root,
            &live.world.directory,
            &live.world.directory,
            limits,
        ),
    )
    .await;
    let Ok(driven) = driven else {
        let messages = session::assemble_messages(&live.world.state, &live.world.directory, &root);
        let tail: Vec<String> = messages
            .iter()
            .flat_map(|message| message["parts"].as_array().cloned().unwrap_or_default())
            .map(|part| part.to_string().chars().take(300).collect())
            .collect();
        panic!(
            "turn hung after {} model calls; pending approvals {:?} questions {:?}; parts {:?}",
            live.gateway.turns.load(Ordering::SeqCst),
            crate::permission::list(),
            crate::question::list(),
            tail.iter().rev().take(6).collect::<Vec<_>>()
        );
    };
    let result = driven.unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(result["info"]["finish"], "length");
    let steps = usize::try_from(limits.max_steps).unwrap_or_default();
    assert_eq!(live.gateway.turns.load(Ordering::SeqCst), steps);
    assert_eq!(
        crate::delegation::TurnLimits::default().max_steps,
        crate::delegation::MAX_AGENT_STEPS
    );
    let last_text = result["parts"]
        .as_array()
        .and_then(|parts| parts.iter().rev().find(|part| part["type"] == "text"))
        .and_then(|part| part["text"].as_str())
        .unwrap_or_default()
        .to_string();
    assert_eq!(
        last_text,
        crate::delegation::steps_message(limits.max_steps)
    );
    assert!(refusal_audited(
        &mut events,
        &root,
        crate::delegation::STEPS_PERMISSION
    ));
}

#[tokio::test(flavor = "current_thread")]
async fn stopping_the_parent_stops_a_running_background_sub_agent() {
    let live = live("review-abort", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let mut events = crate::event_hub::subscribe();
    let started = live
        .task((&root, &message), background("watch"))
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let child = task_id_of(&started);
    let turns = live.gateway.turns.clone();
    wait_until("the background sub-agent reaches the model", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    crate::abort::trigger(&root);
    let ended = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            match events.recv().await {
                Ok(notice)
                    if matches!(
                        notice.kind,
                        Some(
                            crate::event_kind::EventKind::BackgroundTaskFinished
                                | crate::event_kind::EventKind::BackgroundTaskFailed
                        )
                    ) && notice.payload["properties"]["sessionId"] == json!(child) =>
                {
                    return;
                }
                Ok(_) | Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {}
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
            }
        }
    })
    .await;
    assert!(
        ended.is_ok(),
        "the stop reaches the running background sub-agent"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn a_running_sub_agent_cannot_be_resumed_twice() {
    let live = live("review-busy", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let started = live
        .task((&root, &message), background("first"))
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let child = task_id_of(&started);
    let turns = live.gateway.turns.clone();
    wait_until("the sub-agent is running", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    let mut events = crate::event_hub::subscribe();
    let mut again = background("again");
    again["task_id"] = json!(child);
    let second = live.task((&root, &message), again).await;
    assert_eq!(
        second.err().map(|error| error.to_string()),
        Some(crate::delegation::busy_message()),
        "a running sub-agent is not started a second time"
    );
    assert!(refusal_audited(&mut events, &root, "task"));
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(live.gateway.turns.load(Ordering::SeqCst), 1);
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn background_sub_agents_past_the_queue_cap_are_refused() {
    let live = live("review-queue", Model::Hang, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    for index in 0..QUEUE_CAP {
        let started = live
            .task((&root, &message), background(&format!("job {index}")))
            .await;
        assert!(started.is_ok(), "job {index} is admitted");
    }
    let mut events = crate::event_hub::subscribe();
    let refused = live
        .task((&root, &message), background("one too many"))
        .await;
    assert!(refused.is_err(), "the queue is capped");
    assert!(refusal_audited(
        &mut events,
        &root,
        crate::delegation::QUEUE_PERMISSION
    ));
    crate::abort::trigger(&root);
}

#[tokio::test(flavor = "current_thread")]
async fn a_sub_agent_run_through_execute_task_holds_and_returns_its_place() {
    let live = live("review-slots", Model::Answer, json!({})).await;
    let (root, message) = live.ask_root("build", "start");
    let result = live
        .task(
            (&root, &message),
            json!({ "subagent_type": "general", "prompt": "work", "description": "sync" }),
        )
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    assert!(
        result
            .output
            .contains("<task_result>\ndone\n</task_result>")
    );
    assert_eq!(crate::delegation::slots::running(&root), 0);
    assert!(
        !crate::delegation::slots::tracked(&root),
        "the finished tree leaves no pool"
    );
    let child = task_id_of(&result);
    assert_eq!(
        crate::delegation::approval_session(&child),
        child,
        "a finished sub-agent turn leaves no delegation scope behind"
    );
}

#[tokio::test]
async fn a_resumed_sub_agent_takes_the_current_delegators_limits() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-resume-mode");
    let (root, build_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &build_message),
            "general",
            "Work (@general subagent)",
        )
        .await;
    let target = json!({ "filePath": format!("{}/notes.txt", world.directory), "content": "x" });
    let rules = world.rules(&child, "general");
    assert_eq!(
        settle(
            &world,
            &child,
            &rules,
            "write",
            target.clone(),
            Reply::Always
        )
        .await,
        Seen::Asked { for_session: true }
    );
    let plan_message = world.speak(&root, "plan");
    let delegator = delegator(&world.state, &world.directory, &root, &plan_message)
        .unwrap_or_else(|error| panic!("{error}"));
    let general = agent::agent_get(&world.directory, "general").unwrap_or_default();
    let resumed = open_child(
        &world.state,
        &world.directory,
        &ChildRequest {
            parent_session_id: &root,
            delegator: &delegator,
            agent_value: &general,
            title: String::from("Work"),
            task_id: Some(&child),
        },
    )
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(resumed, child);
    let rules = world.rules(&child, "general");
    assert_eq!(
        settle(&world, &child, &rules, "write", target, Reply::Once).await,
        Seen::Denied
    );
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn a_stopped_parent_does_not_wait_for_its_place_back() {
    let root = "review-stop-root";
    let parent = "review-stop-parent";
    let mut held = vec![crate::delegation::slots::occupy(root, parent).await];
    for index in 1..crate::delegation::MAX_RUNNING_SUBAGENTS {
        held.push(crate::delegation::slots::occupy(root, &format!("review-stop-{index}")).await);
    }
    let _token = crate::abort::register(parent);
    let paused = crate::delegation::slots::pause(root, parent);
    held.push(crate::delegation::slots::occupy(root, "review-stop-nested").await);
    crate::abort::trigger(parent);
    let resumed = tokio::time::timeout(
        Duration::from_secs(5),
        crate::delegation::slots::resume(paused),
    )
    .await;
    crate::abort::clear(parent);
    assert!(
        resumed.is_ok(),
        "a stopped parent does not queue for a place"
    );
}

#[tokio::test]
async fn a_sub_agent_waiting_on_a_question_gives_up_its_place() {
    let world = world("review-question-slot");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate((&root, &root_message), "general", "Ask (@general subagent)")
        .await;
    let _rules = world.rules(&child, "general");
    let slot = crate::delegation::slots::occupy(&root, &child).await;
    assert_eq!(crate::delegation::slots::running(&root), 1);
    let directory = world.directory.clone();
    let asking = child.clone();
    let question = tokio::spawn(async move {
        crate::question::ask(
            &directory,
            &asking,
            json!([{ "question": "Which?", "header": "Which", "options": [] }]),
            None,
        )
        .await
    });
    let pending = spin("the question", async {
        loop {
            if let Some(found) = crate::question::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(child.as_str()))
            {
                break found;
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert_eq!(
        crate::delegation::slots::running(&root),
        0,
        "the place is free while the person answers"
    );
    let id = pending["id"].as_str().unwrap_or_default().to_string();
    assert!(crate::question::reply_registry(&id, json!([["A"]])));
    let _ = question.await;
    assert_eq!(crate::delegation::slots::running(&root), 1);
    drop(slot);
}

#[tokio::test]
async fn a_paused_sub_agent_takes_its_place_back_from_its_own_pool() {
    let pool = "round2-pool-own";
    let other = "round2-pool-other";
    let session = "round2-pool-session";
    let slot = crate::delegation::slots::occupy(pool, session).await;
    let paused = crate::delegation::slots::pause(other, session);
    assert_eq!(crate::delegation::slots::running(pool), 0);
    tokio::time::timeout(WAIT, crate::delegation::slots::resume(paused))
        .await
        .unwrap_or_else(|_| panic!("the place comes back"));
    assert_eq!(crate::delegation::slots::running(pool), 1);
    assert_eq!(crate::delegation::slots::running(other), 0);
    drop(slot);
}
