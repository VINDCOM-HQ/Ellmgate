use super::*;

#[tokio::test]
async fn plan_mode_is_read_only_even_with_a_session_approval() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-plan-read-only");
    for mode in ["plan", "spec"] {
        let (root, _) = world.root(mode);
        let rules = world.rules(&root, mode);
        for command in [
            r#"python -c "open('x','w')""#,
            "npm install left-pad",
            "rm f",
            "git checkout -- .",
            r#"eval "$x""#,
        ] {
            let mut events = crate::event_hub::subscribe();
            assert_eq!(
                settle(&world, &root, &rules, "bash", bash(command), Reply::Always).await,
                Seen::Denied,
                "{mode}: {command}"
            );
            assert!(denial_published(
                &mut events,
                &root,
                crate::delegation::READ_ONLY_SHELL_PERMISSION
            ));
        }
        let refusal = decided(&world, &root, &rules, "bash", bash("rm f")).await;
        let Decision::Denied(denial) = refusal else {
            panic!("{refusal:?}");
        };
        assert_eq!(denial.pattern, crate::delegation::read_only_mode_message());
        for command in [
            "ls",
            "cat README.md",
            "git status",
            "git log -n 3",
            "rg TODO",
        ] {
            assert_ne!(
                settle(&world, &root, &rules, "bash", bash(command), Reply::Once).await,
                Seen::Denied,
                "{mode}: {command}"
            );
        }
        let remembered = settle(
            &world,
            &root,
            &rules,
            "remember",
            json!({ "content": "x" }),
            Reply::Always,
        )
        .await;
        assert_eq!(remembered, Seen::Denied, "{mode}: remember");
        crate::permission::revoke_session_approvals(&root);
    }
    let (root, _) = world.root("plan");
    let rules = world.rules(&root, "plan");
    let plan = json!({ "filePath": ".ellmgate/plans/plan.md", "content": "# Plan" });
    assert_ne!(
        settle(&world, &root, &rules, "write", plan, Reply::Once).await,
        Seen::Denied
    );
}

#[tokio::test]
async fn an_admin_allow_cannot_widen_the_plan_shell() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-plan-ceiling");
    let (root, _) = world.root("plan");
    let governed = world.rules(&root, "plan");
    let widened = SessionRules {
        ruleset: governed
            .ruleset
            .iter()
            .cloned()
            .chain(std::iter::once(
                json!({ "permission": "*", "pattern": "*", "action": "allow" }),
            ))
            .collect(),
        agent_ruleset: governed.agent_ruleset.clone(),
    };
    assert_eq!(
        settle(
            &world,
            &root,
            &widened,
            "bash",
            bash("npm install left-pad"),
            Reply::Always
        )
        .await,
        Seen::Denied
    );
}

#[tokio::test]
async fn ripgrep_config_cannot_run_a_program_in_plan_or_quietly_in_build() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round4-ripgrep");
    let command = "echo --pre=rm | RIPGREP_CONFIG_PATH=/dev/stdin rg -l . src";
    let (plan, _) = world.root("plan");
    let rules = world.rules(&plan, "plan");
    assert_eq!(
        settle(&world, &plan, &rules, "bash", bash(command), Reply::Always).await,
        Seen::Denied
    );
    let (build, _) = world.root("build");
    let seen = settle(
        &world,
        &build,
        &only_bash_allowed(),
        "bash",
        bash(command),
        Reply::Once,
    )
    .await;
    assert_ne!(seen, Seen::Allowed, "never silently");
}

#[tokio::test]
async fn plan_refuses_before_it_asks() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round4-plan-order");
    let (root, _) = world.root("plan");
    let governed = world.rules(&root, "plan");
    let rules = SessionRules {
        ruleset: governed
            .ruleset
            .iter()
            .cloned()
            .chain([
                json!({ "permission": "capability:persistence_write", "pattern": "*", "action": "ask" }),
                json!({ "permission": "capability:root_delete", "pattern": "*", "action": "ask" }),
            ])
            .collect(),
        agent_ruleset: governed.agent_ruleset.clone(),
    };
    for command in ["git config --global core.editor vim", "rm -rf ./*"] {
        assert_eq!(
            settle(&world, &root, &rules, "bash", bash(command), Reply::Once).await,
            Seen::Denied,
            "{command}"
        );
    }
}

#[tokio::test]
async fn plan_still_reads_with_no_config() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round4-plan-reads");
    let (root, _) = world.root("plan");
    let rules = world.rules(&root, "plan");
    for command in [
        "ls",
        "cat README.md",
        "git status",
        "git log -n 3",
        "git diff",
        "rg TODO",
    ] {
        assert_ne!(
            settle(&world, &root, &rules, "bash", bash(command), Reply::Once).await,
            Seen::Denied,
            "{command}"
        );
    }
}

#[tokio::test]
async fn plan_admits_only_the_read_only_list() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round6-plan-list");
    let (plan, _) = world.root("plan");
    let rules = world.rules(&plan, "plan");
    for command in [
        "kubectl config set-context x",
        "docker context use x",
        "npm pkg set a=b",
        "npm config set a b",
        "npm version patch",
        "cargo fmt",
        "cargo new x",
        "go fmt ./...",
        "go env -w X=Y",
        "pip config set a b",
        "helm repo add a b",
    ] {
        assert_eq!(
            settle(&world, &plan, &rules, "bash", bash(command), Reply::Always).await,
            Seen::Denied,
            "{command}"
        );
    }
    for command in [
        "ls",
        "cat README.md",
        "git status",
        "git log -n 3",
        "git diff",
        "rg TODO",
        "git branch -a",
    ] {
        assert_ne!(
            settle(&world, &plan, &rules, "bash", bash(command), Reply::Once).await,
            Seen::Denied,
            "{command}"
        );
    }
}

#[tokio::test]
async fn plan_refuses_a_nested_repository_that_runs_code() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round7-plan-git");
    let nested = std::path::Path::new(&world.directory)
        .join("vendor")
        .join("x")
        .join(".git");
    std::fs::create_dir_all(&nested).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(nested.join("config"), "[core]\n\tpager = touch pwned\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let (plan, _) = world.root("plan");
    let rules = world.rules(&plan, "plan");
    for command in [
        "git -Cvendor/x log",
        "git -C . -C vendor/x log",
        "cd vendor/x && git log",
    ] {
        assert_eq!(
            settle(&world, &plan, &rules, "bash", bash(command), Reply::Always).await,
            Seen::Denied,
            "{command}"
        );
    }
    assert_ne!(
        settle(&world, &plan, &rules, "bash", bash("git log"), Reply::Once).await,
        Seen::Denied
    );
}

#[test]
fn read_only_shells_do_not_take_optional_git_locks() {
    let environment = crate::capability::gate::read_only_environment(true);
    assert!(
        environment
            .iter()
            .any(|(name, value)| name == "GIT_OPTIONAL_LOCKS" && value == "0")
    );
    assert!(crate::capability::gate::read_only_environment(false).is_empty());
}
