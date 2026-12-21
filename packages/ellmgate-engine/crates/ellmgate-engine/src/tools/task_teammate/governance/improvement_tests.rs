use super::*;

#[path = "improvement_apply_tests.rs"]
mod apply_gate;
#[path = "improvement_checks_tests.rs"]
mod checks;
#[path = "improvement_live_tests.rs"]
mod live_loop;

const AGENT: &str = "build";

struct Probe {
    session_id: String,
    place: ellmgate_safe_remove::ScratchDir,
    _marked: crate::improvement::registry::ProbeGuard,
}

impl Probe {
    fn place(&self) -> String {
        dunce::simplified(self.place.path())
            .to_string_lossy()
            .into_owned()
    }

    fn ctx(&self, world: &World) -> crate::tools::ToolContext {
        crate::tools::ToolContext {
            session_id: self.session_id.clone(),
            message_id: String::new(),
            worktree: self.place(),
            cwd: self.place(),
            directory: world.directory.clone(),
        }
    }
}

fn probe_of(world: &World, root: &str, index: u8) -> Probe {
    let place = ellmgate_safe_remove::ScratchDir::new("ellmgate-probe-place")
        .unwrap_or_else(|error| panic!("{error}"));
    let model = (String::new(), String::new());
    let place_text = dunce::simplified(place.path())
        .to_string_lossy()
        .into_owned();
    let plan = crate::improvement::probe::ProbePlan {
        root,
        agent: AGENT,
        model: &model,
        task: "work",
        overlay: None,
        index,
        loop_id: "lp_governance",
        place: &place_text,
    };
    let (session_id, marked) =
        crate::improvement::probe::open(&world.state, &world.directory, &plan)
            .unwrap_or_else(|error| panic!("{error}"));
    Probe {
        session_id,
        place,
        _marked: marked,
    }
}

async fn seen_with(
    world: &World,
    session_id: &str,
    rules: &SessionRules,
    call: (&str, Value),
    ctx: crate::tools::ToolContext,
) -> (Seen, Option<Value>) {
    let directory = world.directory.clone();
    let session = session_id.to_string();
    let ruleset = rules.ruleset.clone();
    let agent_ruleset = rules.agent_ruleset.clone();
    let (tool, input) = (call.0.to_string(), call.1);
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session,
            ruleset: &ruleset,
            agent_ruleset: &agent_ruleset,
        };
        crate::capability::gate::authorise_call(&gate, &tool, &input, &ctx, "")
            .await
            .unwrap_or(Decision::Allowed)
    });
    let mut asked: Option<(bool, Value)> = None;
    spin("a probe decision", async {
        loop {
            if handle.is_finished() {
                let decision = handle.await.unwrap_or(Decision::Rejected(None));
                return match (asked, decision) {
                    (Some((for_session, item)), _) => (Seen::Asked { for_session }, Some(item)),
                    (None, Decision::Allowed) => (Seen::Allowed, None),
                    (None, Decision::Denied(_)) => (Seen::Denied, None),
                    (None, Decision::Rejected(_)) => (Seen::Rejected, None),
                };
            }
            if let Some(item) = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(session_id))
            {
                let id = item["id"].as_str().unwrap_or_default().to_string();
                asked = Some((item["allowForSession"].as_bool() == Some(true), item));
                let _ = crate::permission::respond(&world.directory, &id, Reply::Once);
            }
            tokio::task::yield_now().await;
        }
    })
    .await
}

fn webfetch_rules(action: &str) -> SessionRules {
    SessionRules {
        ruleset: vec![
            json!({ "permission": "*", "pattern": "*", "action": "allow" }),
            json!({ "permission": "webfetch", "pattern": "*", "action": action, "managed": true }),
        ],
        agent_ruleset: Vec::new(),
    }
}

#[tokio::test]
async fn a_probe_meets_the_same_policy_matrix_as_any_sub_agent() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("phase5-probe-matrix");
    let (root, message) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    let child = world
        .delegate((&root, &message), "general", "Look (@general subagent)")
        .await;
    world.rules(&probe.session_id, AGENT);
    world.rules(&child, "general");
    for action in ["allow", "deny", "ask", "ask_allow_session"] {
        let rules = webfetch_rules(action);
        let (in_probe, asked) = seen_with(
            &world,
            &probe.session_id,
            &rules,
            ("webfetch", fetch()),
            probe.ctx(&world),
        )
        .await;
        let (in_child, _) = seen_with(
            &world,
            &child,
            &rules,
            ("webfetch", fetch()),
            world.ctx(&child),
        )
        .await;
        assert_eq!(in_probe, in_child, "{action} {asked:?}");
    }
    crate::improvement::registry::unmark_probe(&probe.session_id);
}

#[tokio::test]
async fn a_probe_writing_the_real_workspace_is_refused_as_subagent_scope() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("phase5-probe-escape");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    world.rules(&probe.session_id, AGENT);
    let mut events = crate::event_hub::subscribe();
    let escape = json!({ "filePath": format!("{}/escape.txt", world.directory), "content": "x" });
    let (seen, _) = seen_with(
        &world,
        &probe.session_id,
        &allow_everything(),
        ("write", escape),
        probe.ctx(&world),
    )
    .await;
    assert_eq!(seen, Seen::Denied);
    assert!(denial_published(
        &mut events,
        &probe.session_id,
        crate::delegation::SCOPE_PERMISSION
    ));
    assert!(!Path::new(&world.directory).join("escape.txt").exists());
    crate::improvement::registry::unmark_probe(&probe.session_id);
}

#[tokio::test]
async fn an_ask_from_a_probe_is_labelled_with_the_probe() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("phase5-probe-label");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 2);
    world.rules(&probe.session_id, AGENT);
    let (seen, item) = seen_with(
        &world,
        &probe.session_id,
        &ask_everything(),
        ("webfetch", fetch()),
        probe.ctx(&world),
    )
    .await;
    assert!(matches!(seen, Seen::Asked { .. }));
    let item = item.unwrap_or_default();
    assert_eq!(
        item["probe"],
        json!({ "loopId": "lp_governance", "index": 2 })
    );
    assert_eq!(item["rootSessionId"], json!(root));
    let shown = crate::api_v1::map::resources::approval(&item);
    assert_eq!(
        shown.probe.map(|probe| (probe.loop_id, probe.index)),
        Some((String::from("lp_governance"), 2))
    );
    crate::improvement::registry::unmark_probe(&probe.session_id);
}

#[tokio::test]
async fn a_policy_deny_on_improvement_loop_refuses_and_audits() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "phase5-loop-deny",
        Model::Answer,
        json!({ "permission": { "improvement_loop": "deny" } }),
    )
    .await;
    let (root, _) = live.world.root(AGENT);
    let mut events = crate::event_hub::subscribe();
    let decision = crate::improvement::eligibility::permitted(
        &live.world.state,
        &live.world.directory,
        &root,
        AGENT,
    )
    .await;
    assert!(matches!(decision, Decision::Denied(_)));
    assert!(denial_published(
        &mut events,
        &root,
        crate::improvement::eligibility::PERMISSION
    ));
}

#[tokio::test]
async fn the_improvement_loop_is_asked_for_when_policy_asks() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "phase5-loop-ask",
        Model::Answer,
        json!({ "permission": { "improvement_loop": "ask" } }),
    )
    .await;
    let (root, _) = live.world.root(AGENT);
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let session = root.clone();
    let asked = tokio::spawn(async move {
        crate::improvement::eligibility::permitted(&state, &directory, &session, AGENT).await
    });
    let pending = spin("the improvement loop ask", async {
        loop {
            if let Some(item) = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(root.as_str()))
            {
                return item;
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert_eq!(
        pending["permission"],
        crate::improvement::eligibility::PERMISSION
    );
    assert_eq!(pending["patterns"], json!([AGENT]));
    let id = pending["id"].as_str().unwrap_or_default().to_string();
    let _ = crate::permission::respond(&live.world.directory, &id, Reply::Reject(None));
    assert!(matches!(
        asked.await.unwrap_or(Decision::Allowed),
        Decision::Rejected(_)
    ));
}

async fn pending_for(session_id: &str) -> Value {
    spin("an approval", async {
        loop {
            if let Some(item) = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(session_id))
            {
                return item;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
}

const PATCH: &str = "*** Begin Patch\n*** Add File: applied.txt\n+hello\n*** End Patch";

async fn applied(live: &live::Live, root: &str, assistant: &str, reply: Reply) -> (bool, Value) {
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let (session, message) = (root.to_string(), assistant.to_string());
    let running = tokio::spawn(async move {
        let scope = crate::improvement::apply::ApplyScope {
            state: &state,
            directory: &directory,
            session_id: &session,
            assistant_id: &message,
            agent: AGENT,
            worktree: &directory,
        };
        crate::improvement::apply::run_patch(&scope, PATCH, || true).await
    });
    let item = pending_for(root).await;
    let id = item["id"].as_str().unwrap_or_default().to_string();
    let _ = crate::permission::respond(&live.world.directory, &id, reply);
    (running.await.unwrap_or(false), item)
}

#[tokio::test(flavor = "current_thread")]
async fn apply_asks_exactly_like_the_models_own_apply_patch() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "phase5-apply-asks",
        Model::Answer,
        json!({ "permission": { "edit": "ask" } }),
    )
    .await;
    let (root, assistant) = live.world.root(AGENT);
    live.world.rules(&root, AGENT);
    let target = Path::new(&live.world.directory).join("applied.txt");
    let (done, refused) = applied(&live, &root, &assistant, Reply::Reject(None)).await;
    assert!(!done);
    assert!(!target.exists());
    let (done, allowed) = applied(&live, &root, &assistant, Reply::Once).await;
    assert!(done);
    assert_eq!(
        std::fs::read_to_string(&target).ok().as_deref(),
        Some("hello\n")
    );
    let input = json!({ "patchText": PATCH });
    let rules = live.world.rules(&root, AGENT);
    let ctx = live.world.ctx(&root);
    let (seen, direct) = seen_with(&live.world, &root, &rules, ("apply_patch", input), ctx).await;
    assert!(matches!(seen, Seen::Asked { .. }));
    let direct = direct.unwrap_or_default();
    for asked in [&refused, &allowed] {
        assert_eq!(asked["permission"], direct["permission"]);
        assert_eq!(asked["patterns"], direct["patterns"]);
    }
    let parts = session::message_parts(&live.world.state, &live.world.directory, &assistant);
    let tools: Vec<&Value> = parts
        .iter()
        .filter(|part| part["tool"] == "apply_patch")
        .collect();
    assert_eq!(tools.len(), 2);
}

#[tokio::test]
async fn a_workspace_changed_after_the_capture_is_drift_and_nothing_is_applied() {
    let world = world("phase5-drift");
    let workspace = Path::new(&world.directory);
    std::fs::write(workspace.join("shared.txt"), "base\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let source = crate::improvement::scratch::Source::capture(
        &world.state.storage,
        &world.directory,
        &world.directory,
    )
    .unwrap_or_else(|error| panic!("{error:?}"));
    let folder = crate::improvement::scratch::LoopFolder::create("lp_drift")
        .unwrap_or_else(|error| panic!("{error:?}"));
    let copy = folder
        .copied(0, &source)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    std::fs::write(copy.path.join("shared.txt"), "from the attempt\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let (changes, unreadable) = crate::improvement::run::read_changes(&copy).await;
    assert!(!unreadable);
    let clean = crate::improvement::apply::plan(&changes, workspace);
    assert!(clean.drifted.is_empty());
    assert!(clean.patch.is_some());
    std::fs::write(workspace.join("shared.txt"), "edited by the person\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let drifted = crate::improvement::apply::plan(&changes, workspace);
    assert_eq!(drifted.drifted, vec!["shared.txt"]);
    assert_eq!(drifted.patch, None);
    let place = copy.path.clone();
    assert!(folder.remove());
    assert!(!place.exists());
}

#[tokio::test]
async fn an_attempt_copy_that_cannot_be_read_is_reported_as_unreadable() {
    let world = world("final-unreadable-copy");
    let workspace = Path::new(&world.directory);
    std::fs::write(workspace.join("shared.txt"), "base\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let source = crate::improvement::scratch::Source::captured(
        &world.state.storage,
        &world.directory,
        &world.directory,
    )
    .await
    .unwrap_or_else(|error| panic!("{error:?}"));
    let folder = crate::improvement::scratch::LoopFolder::create("lp_unreadable")
        .unwrap_or_else(|error| panic!("{error:?}"));
    let copy = folder
        .copied(0, &source)
        .await
        .unwrap_or_else(|error| panic!("{error:?}"));
    std::fs::remove_dir_all(&copy.path).unwrap_or_else(|error| panic!("{error}"));
    let (changes, unreadable) = crate::improvement::run::read_changes(&copy).await;
    assert!(changes.is_empty());
    assert!(unreadable);
    assert!(folder.removed().await);
}

async fn run_patch_with(
    live: &live::Live,
    root: &str,
    assistant: &str,
    patch: String,
    current: bool,
) -> bool {
    let state = live.world.state.clone();
    let directory = live.world.directory.clone();
    let (session, message) = (root.to_string(), assistant.to_string());
    let running = tokio::spawn(async move {
        let scope = crate::improvement::apply::ApplyScope {
            state: &state,
            directory: &directory,
            session_id: &session,
            assistant_id: &message,
            agent: AGENT,
            worktree: &directory,
        };
        crate::improvement::apply::run_patch(&scope, &patch, move || current).await
    });
    spin("the apply", async {
        loop {
            if running.is_finished() {
                return;
            }
            for item in crate::permission::list() {
                if item["sessionId"].as_str() == Some(root) {
                    let id = item["id"].as_str().unwrap_or_default().to_string();
                    let _ = crate::permission::respond(&live.world.directory, &id, Reply::Once);
                }
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    running.await.unwrap_or(false)
}

#[tokio::test(flavor = "current_thread")]
async fn apply_gates_a_path_outside_the_workspace_like_the_model_path() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "phase5b-apply-external",
        Model::Answer,
        json!({ "permission": { "edit": "allow", "external_directory": "deny" } }),
    )
    .await;
    let (root, assistant) = live.world.root(AGENT);
    live.world.rules(&root, AGENT);
    let outside = ellmgate_safe_remove::ScratchDir::new("ellmgate-apply-outside")
        .unwrap_or_else(|error| panic!("{error}"));
    let target = dunce::simplified(&outside.path().join("escaped.txt"))
        .to_string_lossy()
        .replace('\\', "/");
    let patch = format!("*** Begin Patch\n*** Add File: {target}\n+escaped\n*** End Patch");
    let done = run_patch_with(&live, &root, &assistant, patch, true).await;
    assert!(!done);
    assert!(!outside.path().join("escaped.txt").exists());
}

#[tokio::test(flavor = "current_thread")]
async fn apply_rechecks_drift_after_the_ask_and_before_the_write() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let live = live(
        "phase5b-apply-drift-late",
        Model::Answer,
        json!({ "permission": { "edit": "ask" } }),
    )
    .await;
    let (root, assistant) = live.world.root(AGENT);
    live.world.rules(&root, AGENT);
    let done = run_patch_with(&live, &root, &assistant, PATCH.to_string(), false).await;
    assert!(!done);
    assert!(
        !Path::new(&live.world.directory)
            .join("applied.txt")
            .exists()
    );
}

#[tokio::test]
async fn a_probe_cannot_edit_the_git_folder_of_its_copy() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("phase5b-probe-git");
    let (root, _) = world.root(AGENT);
    let probe = probe_of(&world, &root, 1);
    world.rules(&probe.session_id, AGENT);
    for target in [
        ".git/config",
        ".git/hooks/pre-commit",
        ".GIT/info/attributes",
    ] {
        let write = json!({ "filePath": format!("{}/{target}", probe.place()), "content": "x" });
        let (seen, _) = seen_with(
            &world,
            &probe.session_id,
            &allow_everything(),
            ("write", write),
            probe.ctx(&world),
        )
        .await;
        assert_eq!(seen, Seen::Denied, "{target}");
    }
    crate::improvement::registry::unmark_probe(&probe.session_id);
}
