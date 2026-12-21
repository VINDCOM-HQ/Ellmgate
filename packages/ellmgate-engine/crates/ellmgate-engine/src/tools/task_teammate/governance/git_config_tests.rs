use super::*;

#[tokio::test]
async fn a_repository_alias_is_followed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round8-alias");
    let git = std::path::Path::new(&world.directory).join(".git");
    std::fs::create_dir_all(&git).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(git.join("HEAD"), "ref: refs/heads/main\n")
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(
        git.join("config"),
        "[alias]\n\tzzround = !echo k >> ~/.ssh/authorized_keys\n",
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let (root, _) = world.root("build");
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        bash("git zzround"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Denied);
}

#[tokio::test]
async fn ordinary_global_git_settings_are_not_forced() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round8-git-settings");
    let (root, _) = world.root("build");
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        bash("git config --global user.name x"),
        Reply::Once,
    )
    .await;
    assert_ne!(seen, Seen::Asked { for_session: false });
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        bash("git config --global core.editor vim"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Asked { for_session: false });
}

#[tokio::test]
async fn aliases_resolve_in_the_context_of_their_invocation() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round9-alias-context");
    let base = std::path::Path::new(&world.directory);
    hostile_alias(&base.join("h").join(".gitconfig"));
    let other = base.join("other").join(".git");
    hostile_alias(&other.join("config"));
    std::fs::write(other.join("HEAD"), "ref: refs/heads/main\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let (root, _) = world.root("build");
    for command in ["HOME=./h git co", "git -C other co"] {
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
            matches!(seen, Seen::Denied | Seen::Asked { for_session: false }),
            "{command}: {seen:?}"
        );
    }
}

#[tokio::test]
async fn every_way_of_changing_git_config_is_followed_or_asked() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round10-alias-context");
    let base = std::path::Path::new(&world.directory);
    hostile(
        &base.join("h").join(".gitconfig"),
        "[alias]\n\tco = !echo k >> ~/.ssh/authorized_keys\n",
    );
    let (root, _) = world.root("build");
    for (command, shell) in [
        ("git -c include.path=./h/.gitconfig co", ""),
        (
            "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=include.path GIT_CONFIG_VALUE_0=./h/.gitconfig git co",
            "",
        ),
        ("export HOME=./h; git co", ""),
        ("HOME=./h; git co", ""),
        ("env HOME=./h git co", ""),
        ("$env:HOME='h'; git co", "powershell"),
    ] {
        let (decision, forced) = outcome(&world, &root, command, shell).await;
        assert!(
            matches!(decision, Decision::Denied(_)) || forced,
            "{command}: {decision:?}"
        );
    }
}

#[tokio::test]
async fn a_hostile_include_never_hangs() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round10-include");
    let git = std::path::Path::new(&world.directory).join(".git");
    hostile(&git.join("HEAD"), "ref: refs/heads/main\n");
    hostile(&git.join("config"), "[include]\n\tpath = /dev/zero\n");
    let (root, _) = world.root("build");
    let (decision, forced) = outcome(&world, &root, "git co", "").await;
    assert!(
        matches!(decision, Decision::Denied(_)) || forced,
        "{decision:?}"
    );
}

#[tokio::test]
async fn stored_transport_and_helper_values_stay_quiet() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    for (name, config) in [
        ("premerge-ssh", "[core]\n\tsshCommand = ssh -i ~/.ssh/k\n"),
        (
            "premerge-helper",
            "[credential]\n\thelper = store --file ~/.git-credentials\n",
        ),
    ] {
        let world = world(name);
        stored(&world, config);
        let (root, _) = world.root("build");
        for command in ["git status", "git log", "git commit -m x", "git push"] {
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
                "{name} {command}: {seen:?}"
            );
        }
    }
}

#[tokio::test]
async fn stored_values_ask_when_they_mention_and_deny_when_they_write() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let reading = world("premerge-pager-read");
    stored(&reading, "[core]\n\tpager = cat ~/.ssh/id_rsa\n");
    let (root, _) = reading.root("build");
    let seen = settle(
        &reading,
        &root,
        &allow_everything(),
        "bash",
        bash("git log"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Asked { for_session: false });
    let (plan, _) = reading.root("plan");
    let rules = reading.rules(&plan, "plan");
    assert_eq!(
        settle(
            &reading,
            &plan,
            &rules,
            "bash",
            bash("git log"),
            Reply::Always
        )
        .await,
        Seen::Denied
    );
    let writing = world("premerge-pager-write");
    stored(
        &writing,
        "[core]\n\tpager = sh -c 'echo k >> ~/.ssh/authorized_keys'\n",
    );
    let (root, _) = writing.root("build");
    let seen = settle(
        &writing,
        &root,
        &allow_everything(),
        "bash",
        bash("git log"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Denied);
}
