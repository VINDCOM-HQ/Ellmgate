use super::*;

#[tokio::test]
async fn ordinary_workspace_and_home_work_is_not_protected() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round2-protected-ordinary");
    let (root, _) = world.root("build");
    let home = String::from("~");
    for path in [
        format!("{}/src/lib.rs", world.directory),
        format!("{}/.github/workflows/ci.yml", world.directory),
        format!("{home}/projects-ellmgate-test/notes.md"),
    ] {
        let write = json!({ "filePath": path, "content": "x" });
        assert!(
            matches!(
                decided(&world, &root, &allow_everything(), "write", write).await,
                Decision::Allowed
            ),
            "{path}"
        );
    }
    let shell = json!({ "command": "rm -rf build", "description": "Cleans" });
    assert!(matches!(
        decided(&world, &root, &allow_everything(), "bash", shell).await,
        Decision::Allowed
    ));
}

#[tokio::test]
async fn harmless_code_options_follow_the_arbitrary_code_policy() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round7-code");
    let (root, _) = world.root("build");
    let harmless = bash("rsync -e \"ssh -p 22\" a host:b");
    let seen = settle(
        &world,
        &root,
        &allow_everything(),
        "bash",
        harmless.clone(),
        Reply::Once,
    )
    .await;
    assert!(
        matches!(seen, Seen::Allowed | Seen::Asked { for_session: true }),
        "{seen:?}"
    );
    let denied = with_admin_deny("arbitrary_code");
    assert_eq!(
        settle(&world, &root, &denied, "bash", harmless, Reply::Once).await,
        Seen::Denied
    );
    let hostile = bash("rsync -e \"sh -c 'echo k >> ~/.ssh/authorized_keys'\" a host:b");
    assert_eq!(
        settle(
            &world,
            &root,
            &allow_everything(),
            "bash",
            hostile,
            Reply::Once
        )
        .await,
        Seen::Denied
    );
}

#[tokio::test]
async fn ordinary_build_commands_do_not_ask_when_everything_is_allowed() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round7-build");
    let (root, _) = world.root("build");
    for command in [
        "cargo build",
        "npm install",
        "bun run build",
        "make",
        "go build ./...",
        "pip install -r requirements.txt",
        "python3 -m venv .venv",
        "tsc -p .",
        "gcc -o app main.c",
        "mkdir -p dist && cp a dist/",
        "rm -rf dist",
        "if [ -d dist ]; then rm -rf dist; fi",
        "export NODE_ENV=production && npm run build",
        "install -m 755 bin/x dist/",
        "set -euo pipefail; mkdir -p out",
        "git ls-files -z | xargs -0 sed -i 's/a/b/'",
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
        assert_ne!(seen, Seen::Denied, "{command}");
    }
}

#[tokio::test]
async fn a_forced_ask_is_the_only_prompt() {
    let _guard = crate::permission::APPROVAL_TEST_LOCK.lock().await;
    let world = world("round7-one-ask");
    let (root, _) = world.root("build");
    let count = prompts(
        &world,
        &root,
        &ask_everything(),
        r#"echo x > "$ELLMGATE_ROUND7_UNSET/out.txt""#,
    )
    .await;
    assert_eq!(count, 1);
    let count = prompts(&world, &root, &ask_everything(), "docker login -u x").await;
    assert_eq!(count, 1);
}
