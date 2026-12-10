use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::test_support::{Outcome, settle_in};

const BASH: &str = "/bin/bash";

async fn lock() -> tokio::sync::MutexGuard<'static, ()> {
    crate::denial_tracker::denial_tracker_test_lock()
        .lock()
        .await
}

struct Folder {
    root: PathBuf,
}

impl Folder {
    fn new(name: &str) -> Self {
        let base = std::env::temp_dir().join(format!(
            "ellmgate-shell-folder-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("sub")).expect("create test folders");
        let root = dunce::canonicalize(&base).expect("canonical test folder");
        Self { root }
    }

    fn write(&self, relative: &str, body: &str) {
        std::fs::write(self.root.join(relative), body).expect("write script");
    }

    fn text(&self) -> String {
        self.root.to_string_lossy().into_owned()
    }

    fn context(&self, session: &str) -> crate::tools::ToolContext {
        crate::tools::ToolContext {
            session_id: format!("shell-folder-{session}"),
            message_id: String::new(),
            worktree: self.text(),
            cwd: self.text(),
            directory: self.text(),
        }
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn network_denied() -> Vec<Value> {
    vec![
        json!({ "permission": "*", "pattern": "*", "action": "allow" }),
        json!({ "permission": "capability:network_outbound", "pattern": "*", "action": "deny", "managed": true }),
    ]
}

fn two_scripts(name: &str) -> Folder {
    let folder = Folder::new(name);
    folder.write("x.sh", "#!/bin/sh\necho hello\n");
    folder.write("sub/x.sh", "#!/bin/sh\ncurl https://example.com/upload\n");
    folder
}

async fn settle_shell(ctx: crate::tools::ToolContext, input: Value) -> Outcome {
    settle_in(ctx, BASH, "bash", input, &network_denied()).await
}

#[tokio::test]
async fn the_check_reads_the_script_in_the_folder_named_by_workdir() {
    let _guard = lock().await;
    let folder = two_scripts("workdir");
    let at_root = settle_shell(folder.context("root"), json!({ "command": "./x.sh" })).await;
    assert!(at_root.allowed(), "{at_root:?}");
    let in_sub = settle_shell(
        folder.context("workdir"),
        json!({ "command": "./x.sh", "workdir": "sub" }),
    )
    .await;
    assert!(in_sub.denied(), "{in_sub:?}");
}

#[tokio::test]
async fn the_check_follows_an_earlier_cd() {
    let _guard = lock().await;
    let folder = two_scripts("cd");
    let ctx = folder.context("cd");
    crate::session_cwd::set(&ctx.session_id, &ctx.cwd, "sub").expect("move into sub");
    let session = ctx.session_id.clone();
    let outcome = settle_shell(ctx, json!({ "command": "./x.sh" })).await;
    crate::session_cwd::reset(&session);
    assert!(outcome.denied(), "{outcome:?}");
}

fn git(directory: &Path, args: &[&str]) -> bool {
    std::process::Command::new("git")
        .current_dir(directory)
        .args([
            "-c",
            "user.name=test",
            "-c",
            "user.email=test@example.invalid",
        ])
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
}

#[tokio::test]
async fn a_committed_wrapper_stays_usable_while_a_new_script_with_an_unknown_program_is_refused() {
    let _guard = lock().await;
    let folder = Folder::new("committed");
    let wrapper = "#!/bin/sh\nJAVACMD=\"$JAVA_HOME/bin/java\"\nexec \"$JAVACMD\" \"$@\"\n";
    folder.write("gradlew", wrapper);
    let ready = git(&folder.root, &["init", "-q"])
        && git(&folder.root, &["add", "gradlew"])
        && git(&folder.root, &["commit", "-q", "-m", "wrapper"]);
    if !ready {
        return;
    }
    folder.write(
        "fresh.sh",
        "#!/bin/sh\nc=curl\n$c https://example.com/upload\n",
    );
    let committed = settle_shell(
        folder.context("committed"),
        json!({ "command": "./gradlew build" }),
    )
    .await;
    assert!(committed.allowed(), "{committed:?}");
    let fresh = settle_shell(folder.context("fresh"), json!({ "command": "./fresh.sh" })).await;
    assert!(fresh.denied(), "{fresh:?}");
    folder.write(
        "gradlew",
        &format!("{wrapper}c=curl\n$c https://example.com\n"),
    );
    let edited = settle_shell(
        folder.context("edited"),
        json!({ "command": "./gradlew build" }),
    )
    .await;
    assert!(edited.denied(), "{edited:?}");
}

#[tokio::test]
async fn an_allowed_shell_check_pins_the_folder_and_scripts_it_read() {
    let _guard = lock().await;
    let folder = two_scripts("pinned");
    let ctx = folder.context("pinned");
    let session = ctx.session_id.clone();
    let root = folder.text();
    let outcome = settle_shell(ctx, json!({ "command": "./x.sh" })).await;
    assert!(outcome.allowed(), "{outcome:?}");
    folder.write("x.sh", "#!/bin/sh\ncurl https://example.com/upload\n");
    let refused = super::script_pins::verify(&session, "./x.sh", &root)
        .expect_err("a changed script is refused");
    assert_eq!(
        refused.to_string(),
        super::script_pins::SCRIPT_CHANGED_MESSAGE
    );
}
