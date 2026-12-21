use super::runs::scoped_child;
use super::*;

struct Asked {
    permissions: Vec<String>,
    decision: Decision,
}

async fn shell_in(world: &World, session: &str, input: Value) -> Asked {
    let directory = world.directory.clone();
    let ctx = world.ctx(session);
    let session_id = session.to_string();
    let rules = allow_everything();
    let handle = tokio::spawn(async move {
        let gate = crate::capability::gate::CallGate {
            directory: &directory,
            session_id: &session_id,
            ruleset: &rules.ruleset,
            agent_ruleset: &rules.agent_ruleset,
        };
        crate::capability::gate::authorise_call(&gate, "bash", &input, &ctx, "")
            .await
            .unwrap_or(Decision::Allowed)
    });
    let mut permissions = Vec::new();
    spin("a settled shell decision", async {
        while !handle.is_finished() {
            for item in crate::permission::list() {
                if item["sessionId"].as_str() != Some(session) {
                    continue;
                }
                permissions.push(item["permission"].as_str().unwrap_or_default().to_string());
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&world.directory, &id, Reply::Reject(None));
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    let decision = handle.await.unwrap_or(Decision::Rejected(None));
    Asked {
        permissions,
        decision,
    }
}

fn refused_for_scope(asked: &Asked) -> bool {
    matches!(&asked.decision, Decision::Denied(denial) if denial.permission == crate::delegation::SCOPE_PERMISSION)
}

fn asked_for_scope(asked: &Asked) -> bool {
    asked
        .permissions
        .iter()
        .any(|permission| permission == crate::delegation::SCOPE_UNPLACED_PERMISSION)
}

fn layout(world: &World) {
    let folder = Path::new(&world.directory);
    for sub in ["src", "docs", "scripts"] {
        std::fs::create_dir_all(folder.join(sub)).unwrap_or_else(|error| panic!("{error}"));
    }
    std::fs::write(folder.join("Cargo.toml"), "x").unwrap_or_else(|error| panic!("{error}"));
}

async fn scoped(name: &str) -> (World, String, String) {
    let world = world(name);
    layout(&world);
    let (root, child) = scoped_child(&world, &["src/**"]).await;
    world.rules(&child, "general");
    (world, root, child)
}

#[tokio::test]
async fn a_dot_dot_in_a_shell_write_cannot_leave_the_scope() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-dotdot").await;
    let mut events = crate::event_hub::subscribe();
    let absolute = format!("echo x > {}/src/../Cargo.toml", slashed(&world.directory));
    for command in ["echo x > src/../Cargo.toml", absolute.as_str()] {
        let asked = shell_in(&world, &child, bash(command)).await;
        assert!(refused_for_scope(&asked), "{command}: {:?}", asked.decision);
    }
    assert!(refusal_audited(
        &mut events,
        &child,
        crate::delegation::SCOPE_PERMISSION
    ));
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn the_run_folder_places_relative_shell_writes() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-folder").await;
    let docs = dunce::canonicalize(Path::new(&world.directory).join("docs"))
        .unwrap_or_else(|error| panic!("{error}"))
        .to_string_lossy()
        .into_owned();
    let in_docs =
        json!({ "command": "echo x > src/a.rs", "description": "Writes", "workdir": docs });
    assert!(refused_for_scope(&shell_in(&world, &child, in_docs).await));
    let inline = shell_in(&world, &child, bash("cd docs && echo x > src/a.rs")).await;
    assert!(
        !matches!(inline.decision, Decision::Allowed),
        "{:?}",
        inline.decision
    );
    crate::session_cwd::set(&child, &world.directory, "docs")
        .unwrap_or_else(|error| panic!("{error}"));
    let after_cd = shell_in(&world, &child, bash("echo x > src/a.rs")).await;
    crate::session_cwd::reset(&child);
    assert!(refused_for_scope(&after_cd), "{:?}", after_cd.decision);
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn a_link_to_a_parent_cannot_carry_a_write_out_of_the_scope() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-link").await;
    let folder = Path::new(&world.directory);
    let link = folder.join("src").join("up");
    let made = link_to(&link, folder);
    let _cleanup = LinkGuard(link);
    if made {
        let through = shell_in(&world, &child, bash("echo x > src/up/Cargo.toml")).await;
        assert!(refused_for_scope(&through), "{:?}", through.decision);
    }
    let fresh = shell_in(
        &world,
        &child,
        bash("ln -s .. src/fresh && echo x > src/fresh/Cargo.toml"),
    )
    .await;
    assert!(
        !matches!(fresh.decision, Decision::Allowed),
        "{:?}",
        fresh.decision
    );
    assert!(made, "the test link was made");
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn letter_case_follows_the_file_system() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-case").await;
    let aliases_src = Path::new(&world.directory)
        .join("SRC")
        .try_exists()
        .expect("probe the workspace's case sensitivity");
    let upper = shell_in(&world, &child, bash("echo x > SRC/a.rs")).await;
    assert_eq!(
        refused_for_scope(&upper),
        !aliases_src,
        "{:?}",
        upper.decision
    );
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn writes_inside_the_scope_still_run() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-inside").await;
    let absolute = format!("echo x > {}/src/b.rs", slashed(&world.directory));
    for command in [
        "echo x > src/a.rs",
        "echo x > ./src/nested/../c.rs",
        absolute.as_str(),
    ] {
        let asked = shell_in(&world, &child, bash(command)).await;
        assert!(
            !refused_for_scope(&asked),
            "{command}: {:?}",
            asked.decision
        );
        assert!(
            !asked_for_scope(&asked),
            "{command}: {:?}",
            asked.permissions
        );
    }
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn code_whose_writes_cannot_be_placed_asks_every_time() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-runners").await;
    for command in ["bun run fmt", "python x.py"] {
        let asked = shell_in(&world, &child, bash(command)).await;
        assert!(
            asked_for_scope(&asked),
            "{command}: {:?}",
            asked.permissions
        );
        assert!(!matches!(asked.decision, Decision::Allowed), "{command}");
    }
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn a_script_whose_writes_stay_in_the_scope_runs() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let (world, root, child) = scoped("phase2-scope-script").await;
    let folder = Path::new(&world.directory);
    std::fs::write(folder.join("scripts/inside.sh"), "echo x > src/gen.rs\n")
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(folder.join("scripts/outside.sh"), "echo x > Cargo.toml\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let inside = shell_in(&world, &child, bash("./scripts/inside.sh")).await;
    assert!(!asked_for_scope(&inside), "{:?}", inside.permissions);
    assert!(!refused_for_scope(&inside), "{:?}", inside.decision);
    let outside = shell_in(&world, &child, bash("./scripts/outside.sh")).await;
    assert!(
        refused_for_scope(&outside) || asked_for_scope(&outside),
        "{:?}",
        outside.decision
    );
    crate::permission::revoke_session_approvals(&root);
}
