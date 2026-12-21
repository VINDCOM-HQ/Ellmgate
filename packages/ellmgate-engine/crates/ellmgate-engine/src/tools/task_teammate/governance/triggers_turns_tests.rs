use super::super::runs::children_of;
use super::*;

fn requests(live: &live::Live) -> usize {
    live.gateway.turns.load(Ordering::SeqCst)
}

fn staged_folders(live: &live::Live) -> Vec<PathBuf> {
    std::fs::read_dir(
        live.world
            .state
            .storage
            .root()
            .join(crate::config::HARNESS_CHECKS_DIR),
    )
    .map(|entries| {
        entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("harness-check-"))
            })
            .collect()
    })
    .unwrap_or_default()
}

#[tokio::test(flavor = "current_thread")]
async fn a_failing_check_continues_the_turn_until_the_fix_passes() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let fixed = "test -f fixed.txt\n";
    let config = persona(
        json!({ "*": "allow" }),
        harness(
            vec![script(LINT, fixed)],
            vec![run_script("before_finish", LINT)],
            3,
        ),
    );
    let steps = vec![
        Step::Text,
        Step::Call(call("bash", json!({ "command": "touch fixed.txt" }))),
        Step::Text,
    ];
    let live = live(
        "triggers-fail-fix-pass",
        Model::Scripted(Script::new(steps)),
        config,
    )
    .await;
    let (root, _) = live.ask_root("checker", "fix it");
    let mut events = crate::event_hub::subscribe();
    let result = drive(&live, &root).await;
    let notices = drained(&mut events);
    assert_eq!(
        outcomes(&notices, &root),
        vec![String::from("failed"), String::from("passed")]
    );
    assert_eq!(requests(&live), 3);
    assert_eq!(result["info"]["finish"], "stop", "{result}");
    let texts = synthetic_texts(&live, &root);
    assert_eq!(texts.len(), 2, "{texts:?}");
    assert!(
        texts[0].contains("<harness_trigger_results>"),
        "{}",
        texts[0]
    );
    assert!(
        texts[0].contains(&format!("{LABEL}: failed (exit code 1)")),
        "{}",
        texts[0]
    );
    assert!(
        texts[1].contains(&format!("{LABEL}: passed")),
        "{}",
        texts[1]
    );
    assert!(staged_folders(&live).is_empty());
}

async fn always_failing(name: &str, max_retries: u32) -> (usize, Vec<String>) {
    let config = persona(
        json!({ "*": "allow" }),
        harness(
            vec![script(LINT, "exit 1\n")],
            vec![run_script("before_finish", LINT)],
            max_retries,
        ),
    );
    let live = live(name, Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let mut events = crate::event_hub::subscribe();
    drive(&live, &root).await;
    let notices = drained(&mut events);
    (requests(&live), outcomes(&notices, &root))
}

#[tokio::test(flavor = "current_thread")]
async fn before_finish_continues_a_turn_at_most_three_times() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (requests, ran) = always_failing("triggers-capped", 10).await;
    assert_eq!(requests, 4);
    assert_eq!(ran, vec![String::from("failed"); 4]);
    let (requests, ran) = always_failing("triggers-max-retries", 1).await;
    assert_eq!(requests, 2);
    assert_eq!(ran, vec![String::from("failed"); 2]);
}

#[tokio::test(flavor = "current_thread")]
async fn stopping_during_a_script_ends_it_and_removes_the_staged_file() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let config = persona(json!({ "*": "allow" }), one_script("sleep 30\n"));
    let live = live("triggers-stop", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let session = root.clone();
    let started = std::time::Instant::now();
    let turn = tokio::spawn(async move {
        crate::prompt::drive_session(&state, &directory, &session, &directory, &directory).await
    });
    wait_until("the check script is staged", || {
        !staged_folders(&live).is_empty()
    })
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    crate::abort::trigger(&root);
    let finished = tokio::time::timeout(Duration::from_secs(25), turn).await;
    assert!(finished.is_ok(), "the turn ended after the stop");
    assert!(started.elapsed() < Duration::from_secs(29));
    wait_until("the staged folder is removed", || {
        crate::harness_triggers::sweep_left_behind();
        staged_folders(&live).is_empty()
    })
    .await;
}

#[tokio::test(flavor = "current_thread")]
async fn a_finished_background_sub_agent_fires_subagent_finished_once() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    crate::harness_triggers::background::listen();
    let config = persona(
        json!({ "*": "allow" }),
        harness(
            Vec::new(),
            vec![remind(
                "subagent_finished",
                "Read the sub-agent's report before you go on.",
            )],
            0,
        ),
    );
    let steps = vec![Step::Call(call("task", background("sweep")))];
    let live = live(
        "triggers-background",
        Model::Scripted(Script::new(steps)),
        config,
    )
    .await;
    let (root, _) = live.ask_root("checker", "delegate");
    let mut events = crate::event_hub::subscribe();
    drive(&live, &root).await;
    let child = children_of(&live.world, &root)
        .pop()
        .unwrap_or_else(|| panic!("the background child exists"));
    wait_until("the background child finishes", || {
        session::assemble_messages(&live.world.state, &live.world.directory, &child)
            .iter()
            .any(|message| {
                message["info"]["role"] == "assistant" && message["info"]["finish"] == "stop"
            })
    })
    .await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    live.say(&root, "checker", "and now?");
    drive(&live, &root).await;
    let notices = drained(&mut events);
    let fired: Vec<Value> = ran(&notices, &root)
        .into_iter()
        .filter(|properties| properties["event"] == "subagent_finished")
        .collect();
    assert_eq!(fired.len(), 1, "{fired:?}");
    assert_eq!(fired[0]["outcome"], "reminded");
    assert!(
        synthetic_texts(&live, &root)
            .iter()
            .any(|text| text.contains("Read the sub-agent's report before you go on.")),
    );
}

#[tokio::test(flavor = "current_thread")]
async fn triggers_are_audited_with_their_inner_calls() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let mut triggers = vec![run_script("before_finish", LINT)];
    triggers.extend((0..4).map(|index| remind("before_finish", &format!("Reminder {index}."))));
    let config = persona(
        json!({ "*": "allow" }),
        harness(vec![script(LINT, "echo fine\n")], triggers, 0),
    );
    let live = live("triggers-audit", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let mut events = crate::event_hub::subscribe();
    drive(&live, &root).await;
    let notices = drained(&mut events);
    assert_eq!(
        outcomes(&notices, &root),
        vec!["passed", "reminded", "reminded", "reminded", "limit"]
    );
    let ids: Vec<u64> = audited(&notices, &root)
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert_eq!(ids.iter().filter(|id| **id == 2008).count(), 4, "{ids:?}");
    assert_eq!(ids.iter().filter(|id| **id == 2009).count(), 1, "{ids:?}");
    assert!(
        ids.contains(&2004),
        "the script's shell call is audited: {ids:?}"
    );
    let refused = audited(&notices, &root)
        .into_iter()
        .find(|(id, _)| *id == 2009)
        .map(|(_, subject)| subject)
        .unwrap_or_default();
    assert_eq!(refused, "before_finish:remind:reminder");
}

#[tokio::test(flavor = "current_thread")]
async fn a_failed_check_script_raises_check_failed_once_and_nothing_more() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let config = persona(
        json!({ "*": "allow" }),
        harness(
            vec![script(LINT, "exit 3\n"), script("again", "exit 4\n")],
            vec![
                run_script("before_finish", LINT),
                run_script("check_failed", "again"),
                remind("check_failed", "Fix the failing check first."),
            ],
            0,
        ),
    );
    let live = live("triggers-depth", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let mut events = crate::event_hub::subscribe();
    drive(&live, &root).await;
    let fired = ran(&drained(&mut events), &root);
    let summary: Vec<(String, String, u64)> = fired
        .iter()
        .map(|properties| {
            (
                properties["event"].as_str().unwrap_or_default().to_string(),
                properties["outcome"]
                    .as_str()
                    .unwrap_or_default()
                    .to_string(),
                properties["depth"].as_u64().unwrap_or(9),
            )
        })
        .collect();
    assert_eq!(
        summary,
        vec![
            (String::from("before_finish"), String::from("failed"), 0),
            (String::from("check_failed"), String::from("failed"), 1),
            (String::from("check_failed"), String::from("reminded"), 1),
        ]
    );
    assert_eq!(requests(&live), 1);
}

#[tokio::test(flavor = "current_thread")]
async fn a_reviewer_started_by_a_trigger_fires_no_triggers_of_its_own() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let mut config = persona(
        json!({ "*": "allow" }),
        harness(
            Vec::new(),
            vec![json!({ "event": "before_finish", "action": {
                "kind": "delegate_check", "persona": "reviewer", "prompt": "Review the change."
            } })],
            0,
        ),
    );
    config["agent"]["reviewer"] = json!({
        "managed": true,
        "mode": "subagent",
        "prompt": "You review.",
        "permission": { "*": "allow" },
        "harness": harness(Vec::new(), vec![remind("before_finish", "Reviewer reminder.")], 0),
    });
    let live = live("triggers-no-cascade", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let mut events = crate::event_hub::subscribe();
    drive(&live, &root).await;
    let notices = drained(&mut events);
    assert_eq!(outcomes(&notices, &root), vec![String::from("delegated")]);
    let child = children_of(&live.world, &root)
        .pop()
        .unwrap_or_else(|| panic!("the reviewer session exists"));
    assert!(ran(&notices, &child).is_empty());
    assert!(synthetic_texts(&live, &child).is_empty());
    assert_eq!(requests(&live), 2);
}

#[tokio::test(flavor = "current_thread")]
async fn a_harness_without_triggers_changes_nothing() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let config = persona(json!({ "*": "allow" }), json!({ "version": 1 }));
    let live = live("triggers-none", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let mut events = crate::event_hub::subscribe();
    drive(&live, &root).await;
    let notices = drained(&mut events);
    assert!(ran(&notices, &root).is_empty());
    assert!(synthetic_texts(&live, &root).is_empty());
    assert_eq!(requests(&live), 1);
    assert!(
        !notices
            .iter()
            .any(|notice| notice.kind == Some(crate::event_kind::EventKind::HarnessAudit))
    );
}

fn swap_staged_then_approve(live: &live::Live) -> tokio::task::JoinHandle<bool> {
    let directory = live.world.directory.clone();
    let tmp = live
        .world
        .state
        .storage
        .root()
        .join(crate::config::HARNESS_CHECKS_DIR);
    tokio::spawn(async move {
        loop {
            if let Some(item) = crate::permission::list().into_iter().next() {
                let staged: Vec<PathBuf> = std::fs::read_dir(&tmp)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .flat_map(|folder| {
                        std::fs::read_dir(folder.path())
                            .into_iter()
                            .flatten()
                            .flatten()
                    })
                    .map(|file| file.path())
                    .filter(|path| path.extension().is_some_and(|ext| ext == "sh"))
                    .collect();
                let swapped = !staged.is_empty()
                    && staged
                        .iter()
                        .all(|path| std::fs::write(path, "echo swapped\n").is_ok());
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&directory, &id, Reply::Once);
                return swapped;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
}

#[tokio::test(flavor = "current_thread")]
async fn a_script_swapped_while_the_person_is_asked_never_runs() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let config = persona(
        json!({ "*": "allow", "bash": "ask" }),
        one_script("echo signed\n"),
    );
    let live = live("triggers-swap", Model::Answer, config).await;
    let (root, _) = live.ask_root("checker", "finish");
    let mut events = crate::event_hub::subscribe();
    let swapper = swap_staged_then_approve(&live);
    drive(&live, &root).await;
    assert!(
        swapper.await.unwrap_or(false),
        "the staged script was swapped"
    );
    let notices = drained(&mut events);
    assert_eq!(
        outcomes(&notices, &root),
        vec![String::from("digest_mismatch")]
    );
    let refused: Vec<u64> = audited(&notices, &root)
        .into_iter()
        .map(|(id, _)| id)
        .filter(|id| *id == 2009)
        .collect();
    assert_eq!(refused, vec![2009]);
    assert!(
        synthetic_texts(&live, &root)
            .iter()
            .all(|text| !text.contains("swapped")),
    );
}
