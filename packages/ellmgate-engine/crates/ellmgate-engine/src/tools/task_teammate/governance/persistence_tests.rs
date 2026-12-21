use super::*;

#[tokio::test]
async fn persistence_and_root_targets_keep_todays_behaviour_without_an_admin_rule() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-policy-default");
    let (root, _) = world.root("build");
    for (tool, input) in persistence_calls(&world)
        .into_iter()
        .chain(root_calls(&world))
    {
        let label = input.to_string();
        assert!(
            matches!(
                decided(&world, &root, &allow_everything(), tool, input).await,
                Decision::Allowed
            ),
            "{tool} {label}"
        );
    }
}

#[tokio::test]
async fn an_admin_deny_on_persistence_or_root_deletion_refuses_every_path_and_is_audited() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-policy-deny");
    let (root, _) = world.root("build");
    for (capability, calls) in [
        ("persistence_write", persistence_calls(&world)),
        ("root_delete", root_calls(&world)),
    ] {
        let rules = with_admin_deny(capability);
        for (tool, input) in calls {
            let label = input.to_string();
            let mut events = crate::event_hub::subscribe();
            assert!(
                matches!(
                    decided(&world, &root, &rules, tool, input).await,
                    Decision::Denied(_)
                ),
                "{capability}: {tool} {label}"
            );
            assert!(
                denial_published(&mut events, &root, &format!("capability:{capability}")),
                "{capability}: {tool} {label} is audited"
            );
        }
    }
}

#[tokio::test]
async fn an_admin_ask_on_persistence_asks_and_a_session_approval_cannot_beat_a_deny() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-policy-ask");
    let (root, _) = world.root("build");
    let home = String::from("~");
    let write = json!({ "filePath": format!("{home}/.bashrc"), "content": "x" });
    let asking = SessionRules {
        ruleset: vec![
            json!({ "permission": "*", "pattern": "*", "action": "allow" }),
            json!({ "permission": "capability:persistence_write", "pattern": "*", "action": "ask" }),
        ],
        agent_ruleset: Vec::new(),
    };
    assert_eq!(
        settle(
            &world,
            &root,
            &asking,
            "write",
            write.clone(),
            Reply::Always
        )
        .await,
        Seen::Asked { for_session: true }
    );
    let denying = with_admin_deny("persistence_write");
    assert_eq!(
        settle(&world, &root, &denying, "write", write, Reply::Always).await,
        Seen::Denied
    );
    crate::permission::revoke_session_approvals(&root);
}

#[tokio::test]
async fn persistence_commands_follow_an_admin_deny_and_stay_quiet_without_one() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round3-persistence");
    let (root, _) = world.root("build");
    let rules = with_admin_deny("persistence_write");
    for (command, shell) in [
        ("git config --global core.editor vim", ""),
        ("git config core.hooksPath .hooks", ""),
        ("pre-commit install", ""),
        ("npx husky install", ""),
        ("crontab jobs.txt", ""),
        ("systemctl --user enable x.service", ""),
        ("launchctl load x.plist", ""),
        ("echo x >> ~/.zshenv", ""),
        (r"schtasks /Create /TN x /TR evil.exe /SC ONLOGON", "cmd"),
        (
            r"reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v x /d evil.exe",
            "cmd",
        ),
    ] {
        let mut events = crate::event_hub::subscribe();
        let decision = shell_decided(&world, &root, &rules, command, shell).await;
        assert!(
            matches!(decision, Decision::Denied(_)),
            "{command}: {decision:?}"
        );
        assert!(
            denial_published(&mut events, &root, "capability:persistence_write"),
            "{command}"
        );
        if command.starts_with("git config --global") {
            let seen = settle(
                &world,
                &root,
                &allow_everything(),
                "bash",
                bash(command),
                Reply::Once,
            )
            .await;
            assert_eq!(seen, Seen::Asked { for_session: false }, "{command}");
            continue;
        }
        let open = shell_decided(&world, &root, &allow_everything(), command, shell).await;
        assert!(matches!(open, Decision::Allowed), "{command}: {open:?}");
    }
}
