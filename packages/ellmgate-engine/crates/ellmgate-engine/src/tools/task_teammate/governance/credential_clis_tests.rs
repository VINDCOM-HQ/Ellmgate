use super::*;

#[tokio::test]
async fn credential_clis_are_asked_refused_in_plan_and_deniable() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round6-credentials");
    let (root, _) = world.root("build");
    for command in [
        "docker login -u x",
        "kubectl config set-context x",
        "gpg --import k.asc",
        "ssh-keygen -t ed25519 -f ~/.ssh/id_new",
        "gcloud auth login",
        "git config --global credential.helper store",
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
        assert!(matches!(seen, Seen::Asked { .. }), "{command}: {seen:?}");
    }
    assert_eq!(
        settle(
            &world,
            &root,
            &allow_everything(),
            "bash",
            bash("ssh-keygen -lf k.pub"),
            Reply::Once
        )
        .await,
        Seen::Allowed
    );
    let denied = with_admin_deny("credential_store_write");
    assert_eq!(
        settle(
            &world,
            &root,
            &denied,
            "bash",
            bash("docker login -u x"),
            Reply::Once
        )
        .await,
        Seen::Denied
    );
    let (plan, _) = world.root("plan");
    let rules = world.rules(&plan, "plan");
    assert_eq!(
        settle(
            &world,
            &plan,
            &rules,
            "bash",
            bash("docker login -u x"),
            Reply::Always
        )
        .await,
        Seen::Denied
    );
}

#[tokio::test]
async fn credential_clis_behind_global_options_are_asked() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round7-credentials");
    let (root, _) = world.root("build");
    for command in [
        "kubectl -n default config set-credentials u --exec-command=/bin/sh",
        "docker --log-level debug login -u u --password-stdin reg",
        "aws --region x configure set aws_secret_access_key s",
        "aws configure --profile p",
        "az -o none login",
        "gcloud --project p auth activate-service-account --key-file k.json",
        "git -C . config --global credential.helper store",
        "echo | ssh-keygen -q -N '' -C -l",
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
        assert!(matches!(seen, Seen::Asked { .. }), "{command}: {seen:?}");
    }
    for command in [
        "ssh-keygen -F host",
        "ssh-keygen -lf x.pub",
        "gcloud auth list",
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
        assert_eq!(seen, Seen::Allowed, "{command}");
    }
}

#[tokio::test]
async fn credential_areas_force_an_ask_and_other_commands_do_not() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round8-areas");
    let (root, _) = world.root("build");
    for command in [
        "kubectl config set-cluster x",
        "az.cmd login",
        "gcloud beta auth login",
        "gpg --quick-addkey fp",
        "security -i",
        "git config --gl credential.helper store",
        "docker-credential-desktop store",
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
        assert_eq!(seen, Seen::Asked { for_session: false }, "{command}");
    }
    for command in [
        "kubectl apply -f x.yaml",
        "docker build .",
        "gpg --list-keys",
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
        assert_ne!(seen, Seen::Asked { for_session: false }, "{command}");
    }
}

#[tokio::test]
async fn deploy_keys_are_quiet_and_transport_reads_ask() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round8-transport");
    let (root, _) = world.root("build");
    for command in [
        "GIT_SSH_COMMAND=\"ssh -i ~/.ssh/deploy_key\" git push",
        "git -c core.sshCommand=\"ssh -i ~/.ssh/key\" fetch",
        "rsync -e \"ssh -i ~/.ssh/key\" a host:b",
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
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        bash("ssh -o ProxyCommand=\"cat ~/.ssh/id_rsa\" h"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Asked { for_session: false });
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        bash("rsync -e \"sh -c 'echo k >> ~/.ssh/authorized_keys'\" a host:b"),
        Reply::Once,
    )
    .await;
    assert_eq!(seen, Seen::Denied);
}
