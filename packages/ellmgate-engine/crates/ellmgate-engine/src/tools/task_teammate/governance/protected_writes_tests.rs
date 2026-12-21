use super::*;

#[tokio::test]
async fn protected_locations_cannot_be_changed_by_any_file_tool_even_when_allowed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-protected-tools");
    let (root, _) = world.root("build");
    for (category, path) in protected_cases(&world) {
        let edits = [
            ("write", json!({ "filePath": path, "content": "x" })),
            (
                "edit",
                json!({ "filePath": path, "oldString": "a", "newString": "b" }),
            ),
            (
                "apply_patch",
                json!({ "patchText": format!("*** Begin Patch\n*** Add File: {path}\n+x\n*** End Patch") }),
            ),
        ];
        let office = (category != "credentials" || !path.ends_with("credentials")).then(|| {
            (
                "office_write",
                json!({ "filePath": format!("{path}.docx"), "spec": {} }),
            )
        });
        for (tool, input) in edits.into_iter().chain(office) {
            assert!(
                refused_as_protected(&world, &root, tool, input).await,
                "{tool} into {category} {path}"
            );
        }
    }
}

#[tokio::test]
async fn protected_locations_cannot_be_changed_from_the_shell_even_when_allowed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-protected-shell");
    let (root, _) = world.root("build");
    for (category, path) in protected_cases(&world) {
        for command in [
            format!("echo x > \"{path}\""),
            format!("rm -f \"{path}\""),
            format!("chmod 600 \"{path}\""),
            format!("mv \"{path}\" \"{path}.old\""),
        ] {
            let shell = json!({ "command": command, "description": "Changes a file" });
            assert!(
                refused_as_protected(&world, &root, "bash", shell).await,
                "{command} ({category})"
            );
        }
    }
    let home = crate::config::home();
    let system_root = if cfg!(windows) {
        let system = slashed(&system_folder().to_string_lossy());
        format!("rm -rf \"{}\"", system.get(..3).unwrap_or("C:/"))
    } else {
        String::from("rm -rf /")
    };
    for command in [
        String::from("rm -rf ~"),
        format!("rm -rf \"{home}\""),
        system_root,
    ] {
        let shell = json!({ "command": command, "description": "Removes a root" });
        assert!(
            refused_as_protected(&world, &root, "bash", shell).await,
            "{command}"
        );
    }
}

#[tokio::test]
async fn links_and_dot_dot_paths_cannot_reach_a_protected_location() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-protected-escape");
    let (root, _) = world.root("build");
    let system = system_folder();
    let relative = pathdiff::diff_paths(system.join("escaped.txt"), &world.directory)
        .map(|path| slashed(&path.to_string_lossy()))
        .unwrap_or_default();
    assert!(
        refused_as_protected(
            &world,
            &root,
            "write",
            json!({ "filePath": relative.clone(), "content": "x" })
        )
        .await,
        "{relative}"
    );
    let link = Path::new(&world.directory).join("innocent");
    let made = link_to(&link, &system);
    let _guard = LinkGuard(link.clone());
    assert!(made, "the test link was made");
    let through_link = slashed(&link.join("planted.txt").to_string_lossy());
    let by_tool = refused_as_protected(
        &world,
        &root,
        "write",
        json!({ "filePath": through_link.clone(), "content": "x" }),
    )
    .await;
    let shell =
        json!({ "command": format!("echo x > \"{through_link}\""), "description": "Writes" });
    let by_shell = refused_as_protected(&world, &root, "bash", shell).await;
    assert!(by_tool, "a write through a link");
    assert!(by_shell, "a shell write through a link");
}

#[tokio::test]
async fn the_external_folder_check_refuses_a_protected_location_without_asking() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-protected-external");
    let (root, _) = world.root("build");
    let path = crate::config::user_layout()
        .storage
        .join("planted.txt")
        .to_string_lossy()
        .into_owned();
    let directory = world.directory.clone();
    let session = root.clone();
    let ctx = world.ctx(&root);
    let handle = tokio::spawn(async move {
        let rules = allow_everything();
        let gate = crate::prompt::GateContext {
            directory: &directory,
            session_id: &session,
            ruleset: &rules.ruleset,
            agent_ruleset: &rules.agent_ruleset,
        };
        crate::prompt::authorise_external_directory(
            &gate,
            "write",
            &json!({ "filePath": path, "content": "x" }),
            &ctx,
        )
        .await
        .is_err()
    });
    let mut asked = false;
    let waited = tokio::time::timeout(WAIT, async {
        while !handle.is_finished() {
            if let Some(item) = crate::permission::list()
                .into_iter()
                .find(|item| item["sessionId"].as_str() == Some(root.as_str()))
            {
                asked = true;
                let id = item["id"].as_str().unwrap_or_default().to_string();
                let _ = crate::permission::respond(&world.directory, &id, Reply::Always);
            }
            tokio::task::yield_now().await;
        }
    })
    .await;
    assert!(waited.is_ok());
    assert!(!asked, "a protected location is refused without asking");
    assert!(handle.await.unwrap_or(false));
}

#[tokio::test]
async fn engine_worktrees_and_plan_files_outside_git_stay_writable_and_the_session_store_does_not()
{
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-working-areas");
    let (root, _) = world.root("build");
    let layout = crate::config::user_layout();
    for path in [
        layout
            .root
            .join("worktree")
            .join("proj")
            .join("feature")
            .join("lib.rs"),
        layout.root.join("plans").join("plan.md"),
        layout.root.join("specs").join("spec.md"),
    ] {
        let text = slashed(&path.to_string_lossy());
        let decision = decided(
            &world,
            &root,
            &allow_everything(),
            "write",
            json!({ "filePath": text, "content": "x" }),
        )
        .await;
        assert!(
            matches!(decision, Decision::Allowed),
            "{text}: {decision:?}"
        );
        let shell = shell_decided(
            &world,
            &root,
            &allow_everything(),
            &format!("echo x > \"{text}\""),
            "",
        )
        .await;
        assert!(matches!(shell, Decision::Allowed), "{text}: {shell:?}");
    }
    let store = slashed(&layout.storage.join("planted.db").to_string_lossy());
    assert!(
        refused_as_protected(
            &world,
            &root,
            "write",
            json!({ "filePath": store, "content": "x" })
        )
        .await
    );
}

#[tokio::test]
async fn the_review_bypasses_are_refused_at_the_gate() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-bypasses");
    let (root, _) = world.root("build");
    for command in [
        r#"echo x >> "$HOME/.ssh/authorized_keys""#,
        "cd ~/.ssh && echo x >> authorized_keys",
        "cp evil ~/.ss?/authorized_keys",
        "rm -rf ~/.ss?",
        "cp -t ~/.ssh /tmp/k",
        "ln -sft ~/.ssh /tmp/k",
        "ln -s ~/.ssh k && echo x >> k/authorized_keys",
        "cp -r p/.ssh ~/",
        "rsync -a p/ ~/",
    ] {
        assert!(
            shell_refused_as_protected(&world, &root, command, "").await,
            "{command}"
        );
    }
    let rules = with_admin_deny("root_delete");
    let decision = shell_decided(&world, &root, &rules, "rm -rf ~/*", "").await;
    assert!(matches!(decision, Decision::Denied(_)), "{decision:?}");
}

#[cfg(windows)]
#[tokio::test]
async fn the_windows_review_bypasses_are_refused_at_the_gate() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-windows-bypasses");
    let (root, _) = world.root("build");
    for (command, shell) in [
        (
            r#"Add-Content "$env:USERPROFILE\.ssh\authorized_keys" x"#.to_string(),
            "pwsh",
        ),
        (
            r"echo x >> %USERPROFILE%\.ssh\authorized_keys".to_string(),
            "cmd",
        ),
        (r"Set-Content ~\.aws.\config x".to_string(), "pwsh"),
    ] {
        assert!(
            shell_refused_as_protected(&world, &root, &command, shell).await,
            "{command}"
        );
    }
}

#[tokio::test]
async fn the_review_bypasses_of_round_four_are_denied_at_the_gate() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round5-bypasses");
    let (root, _) = world.root("build");
    for (command, shell) in [
        ("c=rm; $c -rf ~", ""),
        ("echo ~ | xargs rm -rf", ""),
        ("echo x > \"~/.ssh/authorized_keys\"", ""),
        ("rm -rf ~/{{{{{{{{{{{{{{{{{{{{a,b}}}}}}}}}}}}}}}}}}}}*", ""),
        (r"(Set-Location ~\.ssh); ac x k", "pwsh"),
    ] {
        let decision = shell_decided(&world, &root, &allow_everything(), command, shell).await;
        assert!(
            matches!(decision, Decision::Denied(_)),
            "{command}: {decision:?}"
        );
    }
}

#[tokio::test]
async fn an_unresolved_write_is_asked_even_when_everything_is_allowed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round6-forced");
    let (root, _) = world.root("build");
    let command = bash(r#"echo x > "$ELLMGATE_ROUND6_UNSET/out.txt""#);
    for rules in [allow_everything(), only_bash_allowed()] {
        let seen = settle(&world, &root, &rules, "bash", command.clone(), Reply::Once).await;
        assert!(matches!(seen, Seen::Asked { .. }), "{seen:?}");
    }
}

#[tokio::test]
async fn protected_reads_ask_and_listed_reads_do_not() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round9-reads");
    let (root, _) = world.root("build");
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        bash("cp ~/.ssh/id_rsa /tmp/x"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Asked { for_session: false });
    for command in [
        "ssh-keygen -lf ~/.ssh/id_ed25519.pub",
        "cat ~/.ssh/id_ed25519.pub",
    ] {
        let seen = settle(
            &world,
            &root,
            &allow_everything(),
            "bash",
            bash(command),
            Reply::Once,
        )
        .await;
        assert!(
            matches!(seen, Seen::Allowed | Seen::Asked { for_session: true }),
            "{command}: {seen:?}"
        );
    }
}

#[tokio::test]
async fn a_risky_stored_value_naming_a_protected_place_asks() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round10-risky-config");
    let git = std::path::Path::new(&world.directory).join(".git");
    hostile(&git.join("HEAD"), "ref: refs/heads/main\n");
    hostile(&git.join("config"), "[core]\n\tpager = cat ~/.ssh/id_rsa\n");
    let (root, _) = world.root("build");
    let (decision, forced) = outcome(&world, &root, "git log", "").await;
    assert!(forced, "{decision:?}");
}
