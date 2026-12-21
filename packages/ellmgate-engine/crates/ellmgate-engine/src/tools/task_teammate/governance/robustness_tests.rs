use super::*;

#[tokio::test]
async fn a_bash_call_without_a_command_is_audited() {
    let world = world("review-bash-empty");
    let (root, _) = world.root("build");
    let mut events = crate::event_hub::subscribe();
    let (result, _) = crate::prompt::dispatch_bash_through_the_gate(
        &world.directory,
        &[],
        &json!({}),
        world.ctx(&root),
    )
    .await;
    assert_eq!(
        result.err().map(|error| error.to_string()),
        Some(String::from(crate::prompt::BASH_NEEDS_COMMAND))
    );
    assert!(refusal_audited(&mut events, &root, "bash"));
}

#[tokio::test]
async fn hostile_shell_input_is_refused_or_settled_never_a_panic() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round4-hostile");
    let (root, _) = world.root("build");
    for command in [
        "echo 'unterminated",
        "echo ${",
        "echo $'",
        "cat <<A <<B",
        "rm -rf ~/{{{{{{{{{{{{{{{{{{{{a,b}}}}}}}}}}}}}}}}}}}}*",
        &format!("echo {}", "(".repeat(3000)),
        "git -c alias.a\u{212A}=x a\u{212A}",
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
            matches!(seen, Seen::Allowed | Seen::Asked { .. } | Seen::Denied),
            "{command}: {seen:?}"
        );
    }
}

#[tokio::test]
async fn a_panic_inside_the_analyser_refuses_and_audits() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round5-panic");
    let (root, _) = world.root("build");
    let mut events = crate::event_hub::subscribe();
    let rules = allow_everything();
    let gate = crate::capability::gate::CallGate {
        directory: &world.directory,
        session_id: &root,
        ruleset: &rules.ruleset,
        agent_ruleset: &rules.agent_ruleset,
    };
    let decision = crate::capability::gate::analysed_safely::<()>(&gate, || {
        panic!("injected analyser failure")
    });
    assert!(matches!(decision, Err(Decision::Denied(_))), "{decision:?}");
    assert!(denial_published(
        &mut events,
        &root,
        "shell_analysis_failed"
    ));
}
