use super::*;

#[tokio::test]
async fn a_denied_mode_switch_is_refused_and_audited() {
    let world = world("governance-mode-switch");
    let (root, root_message) = world.root("build");
    let child = world
        .delegate(
            (&root, &root_message),
            "general",
            "Plan (@general subagent)",
        )
        .await;
    let rules = world.rules(&child, "general");
    let gate = crate::prompt::GateContext {
        directory: &world.directory,
        session_id: &child,
        ruleset: &rules.ruleset,
        agent_ruleset: &rules.agent_ruleset,
    };
    let mut events = crate::event_hub::subscribe();
    assert!(
        crate::prompt::interaction_refusal(&gate, "plan_enter")
            .await
            .is_some()
    );
    assert!(denial_published(&mut events, &child, "plan_enter"));
}

#[tokio::test]
async fn a_mode_switch_the_policy_asks_about_is_put_to_the_person() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("review-mode-ask");
    let (root, _) = world.root("build");
    let ruleset =
        vec![json!({ "permission": "plan_enter", "pattern": "*", "action": "ask_every_time" })];
    for (reply, refused) in [(Reply::Once, false), (Reply::Reject(None), true)] {
        let directory = world.directory.clone();
        let session = root.clone();
        let rules = ruleset.clone();
        let handle = tokio::spawn(async move {
            let gate = crate::prompt::GateContext {
                directory: &directory,
                session_id: &session,
                ruleset: &rules,
                agent_ruleset: &rules,
            };
            crate::prompt::interaction_refusal(&gate, "plan_enter")
                .await
                .is_some()
        });
        let mut asked = false;
        spin("the mode switch decision", async {
            while !handle.is_finished() {
                if let Some(item) = crate::permission::list()
                    .into_iter()
                    .find(|item| item["sessionId"].as_str() == Some(root.as_str()))
                {
                    asked = true;
                    let id = item["id"].as_str().unwrap_or_default().to_string();
                    let _ = crate::permission::respond(&world.directory, &id, reply.clone());
                }
                tokio::task::yield_now().await;
            }
        })
        .await;
        assert!(asked, "the person is asked");
        assert_eq!(handle.await.unwrap_or(!refused), refused);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_mode_switch_in_the_root_reaches_a_running_background_child() {
    let target = "after-switch.txt";
    let live_dir = std::cell::RefCell::new(String::new());
    let script = Script::new(vec![
        Step::Gated(call(
            "invalid",
            json!({ "tool": "probe", "error": "first step" }),
        )),
        Step::Text,
        Step::Call(call("write", json!({ "filePath": target, "content": "x" }))),
        Step::Text,
    ]);
    let live = live(
        "round2-mode-reach",
        Model::Scripted(script.clone()),
        json!({}),
    )
    .await;
    live_dir.replace(live.world.directory.clone());
    let (root, message) = live.ask_root("build", "start");
    let mut events = crate::event_hub::subscribe();
    let started = live
        .task((&root, &message), background("work"))
        .await
        .unwrap_or_else(|error| panic!("{error}"));
    let child = task_id_of(&started);
    let turns = live.gateway.turns.clone();
    wait_until("the sub-agent is mid-step", || {
        turns.load(Ordering::SeqCst) == 1
    })
    .await;
    live.say(&root, "plan", "now plan");
    let root_turn = tokio::time::timeout(
        WAIT,
        crate::prompt::drive_session(
            &live.world.state,
            &live.world.directory,
            &root,
            &live.world.directory,
            &live.world.directory,
        ),
    )
    .await;
    assert!(root_turn.is_ok(), "the root turn in plan finishes");
    let responder = approve_everything(live.world.directory.clone(), child.clone());
    script.open();
    let ended = finished(&mut events, &child).await;
    responder.abort();
    assert!(ended);
    assert!(
        !Path::new(&live_dir.borrow().clone()).join(target).exists(),
        "the child's next step is read-only"
    );
    let refusal = write_refusal(&live.world, &child);
    assert!(
        refusal.contains(READ_ONLY_EDIT_REFUSAL),
        "the write is refused as read-only: {refusal}"
    );
}

#[tokio::test]
async fn a_sub_agent_that_cannot_take_the_new_mode_stops_read_only() {
    let world = world("round3-refresh-fails");
    let (root, child) = child_of_build(&world).await;
    world.rules(&child, "general");
    crate::delegation::note_root_turn(&root, "build");
    let mut watch = crate::delegation::TreeWatch::start();
    crate::delegation::note_root_turn(&root, "plan");
    let token = crate::abort::register(&child);
    let mut events = crate::event_hub::subscribe();
    block_updates(&world, &child);
    let refreshed = crate::delegation::refresh(
        &world.state,
        &world.directory,
        &child,
        "general",
        &mut watch,
    );
    allow_updates(&world);
    assert!(refreshed);
    assert!(crate::delegation::is_read_only(&child));
    assert!(token.is_cancelled(), "the sub-agent's turn is stopped");
    assert!(denial_published(
        &mut events,
        &child,
        crate::delegation::REFRESH_PERMISSION
    ));
}

#[tokio::test]
async fn a_mode_change_while_the_step_is_governed_is_not_missed() {
    let world = world("round3-watch-order");
    let (root, child) = child_of_build(&world).await;
    crate::delegation::note_root_turn(&root, "build");
    let mut watch = crate::delegation::TreeWatch::start();
    crate::delegation::note_root_turn(&root, "plan");
    world.rules(&child, "general");
    assert!(crate::delegation::refresh(
        &world.state,
        &world.directory,
        &child,
        "general",
        &mut watch
    ));
    assert!(crate::delegation::is_read_only(&child));
}
