use std::path::{Path, PathBuf};
use std::process::Command;

use serde_json::json;

use super::*;

const KEY: &str = "test-signing-key";

struct TempDir(PathBuf);

impl TempDir {
    fn new(tag: &str) -> Self {
        let path = crate::test_workspace_guard::isolated_dir(&format!("agents-md-{tag}"));
        Self(dunce::canonicalize(&path).expect("canonical temp dir"))
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct Fixture {
    _base: TempDir,
    ctx: Context,
    work: PathBuf,
}

impl Fixture {
    fn new(tag: &str) -> Self {
        let base = TempDir::new(tag);
        let managed_dir = base.0.join("managed");
        let data_root = base.0.join("data");
        let work = base.0.join("work");
        std::fs::create_dir_all(&managed_dir).expect("managed dir");
        std::fs::create_dir_all(&work).expect("work dir");
        std::fs::write(managed_dir.join(crate::local_integrity::TEST_KEY_FILE), KEY).expect("key");
        Self {
            _base: base,
            ctx: Context {
                data_root,
                managed_dir,
            },
            work,
        }
    }

    fn repo(&self, name: &str) -> PathBuf {
        let repo = self.work.join(name);
        std::fs::create_dir_all(&repo).expect("repo dir");
        let status = Command::new("git")
            .args(["init", "-q"])
            .current_dir(&repo)
            .status()
            .expect("git init");
        assert!(status.success());
        dunce::canonicalize(&repo).expect("canonical repo")
    }

    fn assign(&self, name: &str, content: &str) {
        let template = typed(payload(name, content));
        write_managed(&self.ctx.managed_dir, Some(&template), KEY).expect("write managed");
    }

    fn unassign(&self) {
        write_managed(&self.ctx.managed_dir, None, KEY).expect("write tombstone");
    }

    fn sync(&self, directory: &Path) -> Outcome {
        let outcome = sync_directory(&self.ctx, &directory.to_string_lossy());
        if let Outcome::Synced(report) = &outcome {
            assert!(
                Path::new(&report.worktree).starts_with(&self._base.0),
                "sync escaped the fixture: {}",
                report.worktree
            );
        }
        outcome
    }

    fn repo_state(&self, root: &Path) -> Option<RepoState> {
        store::load(&self.ctx.layout())
            .repos
            .get(&store::repo_key(root))
            .cloned()
    }
}

fn typed(value: Value) -> ellmgate_engine_config::AgentsMdTemplate {
    serde_json::from_value(value).expect("typed template")
}

fn payload(name: &str, content: &str) -> Value {
    json!({
        "version": 1,
        "name": name,
        "sha256": store::sha256_hex(content.as_bytes()),
        "content": content,
    })
}

fn action(outcome: &Outcome) -> Option<Action> {
    match outcome {
        Outcome::Synced(report) => Some(report.action),
        _ => None,
    }
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path).unwrap_or_default()
}

#[test]
fn creates_agents_md_at_the_repository_toplevel() {
    let fx = Fixture::new("create");
    let root = fx.repo("alpha");
    let nested = root.join("src").join("deep");
    std::fs::create_dir_all(&nested).expect("nested");
    fx.assign("Team", "# Team rules\n");
    let outcome = fx.sync(&nested);
    assert_eq!(action(&outcome), Some(Action::Created));
    assert_eq!(read(&root.join("AGENTS.md")), "# Team rules\n");
    assert!(!nested.join("AGENTS.md").exists());
    let state = fx.repo_state(&root).expect("state");
    assert_eq!(state.template_name, "Team");
    assert!(state.backups.is_empty());
    assert_eq!(fx.sync(&root), Outcome::Unchanged);
}

#[test]
fn replaces_an_existing_file_and_backs_it_up_once() {
    let fx = Fixture::new("replace");
    let root = fx.repo("beta");
    std::fs::write(root.join("AGENTS.md"), "original notes\r\n").expect("seed");
    fx.assign("Team", "managed\n");
    let outcome = fx.sync(&root);
    let Outcome::Synced(report) = outcome else {
        panic!("expected a sync report");
    };
    assert_eq!(report.action, Action::Replaced);
    let backup = PathBuf::from(report.backup_path.expect("backup path"));
    assert_eq!(
        std::fs::read(&backup).expect("backup bytes"),
        b"original notes\r\n"
    );
    assert!(backup.with_extension("").with_extension("json").exists());
    assert!(report.backup_dir.is_some());
    assert_eq!(read(&root.join("AGENTS.md")), "managed\n");
    assert_eq!(fx.sync(&root), Outcome::Unchanged);
    let state = fx.repo_state(&root).expect("state");
    assert_eq!(state.backups.len(), 1);
    assert!(state.backups[0].original);
}

#[test]
fn a_user_edit_is_overwritten_and_backed_up() {
    let fx = Fixture::new("edit");
    let root = fx.repo("gamma");
    fx.assign("Team", "managed\n");
    assert_eq!(action(&fx.sync(&root)), Some(Action::Created));
    std::fs::write(root.join("AGENTS.md"), "my local tweak\n").expect("edit");
    let Outcome::Synced(report) = fx.sync(&root) else {
        panic!("expected a sync report");
    };
    assert_eq!(report.action, Action::Replaced);
    let backup = report.backup_path.expect("backup");
    assert_eq!(read(Path::new(&backup)), "my local tweak\n");
    assert_eq!(read(&root.join("AGENTS.md")), "managed\n");
    std::fs::write(root.join("AGENTS.md"), "my local tweak\n").expect("edit again");
    let Outcome::Synced(again) = fx.sync(&root) else {
        panic!("expected a sync report");
    };
    assert_eq!(again.backup_path.as_deref(), Some(backup.as_str()));
    assert_eq!(fx.repo_state(&root).expect("state").backups.len(), 1);
}

#[test]
fn an_admin_change_rewrites_the_file_as_a_routine_update() {
    let fx = Fixture::new("update");
    let root = fx.repo("delta");
    fx.assign("Team", "v1\n");
    fx.sync(&root);
    fx.assign("Team v2", "v2\n");
    let Outcome::Synced(report) = fx.sync(&root) else {
        panic!("expected a sync report");
    };
    assert_eq!(report.action, Action::Updated);
    assert!(report.backup_path.is_none());
    assert_eq!(read(&root.join("AGENTS.md")), "v2\n");
    assert_eq!(
        fx.repo_state(&root).expect("state").template_name,
        "Team v2"
    );
}

#[test]
fn removal_leaves_the_file_in_place_and_drops_the_state() {
    let fx = Fixture::new("remove");
    let root = fx.repo("epsilon");
    fx.assign("Team", "keep me\n");
    fx.sync(&root);
    fx.unassign();
    assert_eq!(fx.sync(&root), Outcome::Removed);
    assert_eq!(read(&root.join("AGENTS.md")), "keep me\n");
    assert!(fx.repo_state(&root).is_none());
    assert_eq!(fx.sync(&root), Outcome::Removed);
    assert_eq!(read(&root.join("AGENTS.md")), "keep me\n");
}

#[cfg(unix)]
#[test]
fn a_symlinked_target_is_refused() {
    let fx = Fixture::new("symlink");
    let root = fx.repo("zeta");
    let outside = fx.work.join("outside.md");
    std::fs::write(&outside, "outside\n").expect("outside");
    std::os::unix::fs::symlink(&outside, root.join("AGENTS.md")).expect("symlink");
    fx.assign("Team", "managed\n");
    assert_eq!(action(&fx.sync(&root)), Some(Action::Failed));
    assert_eq!(read(&outside), "outside\n");
    assert!(fx.repo_state(&root).is_none());
}

#[test]
fn a_directory_target_is_refused() {
    let fx = Fixture::new("dir-target");
    let root = fx.repo("eta");
    std::fs::create_dir_all(root.join("AGENTS.md")).expect("dir");
    fx.assign("Team", "managed\n");
    let outcome = fx.sync(&root);
    assert_eq!(action(&outcome), Some(Action::Failed));
    let Outcome::Synced(report) = outcome else {
        panic!("a refused target still reports the failure");
    };
    assert_eq!(report.reason, Some(InstructionsSyncFailure::UnsafeTarget));
    let wire = serde_json::to_value(&report).expect("report serialises");
    assert_eq!(wire["reason"], json!("unsafe_target"));
    assert!(root.join("AGENTS.md").is_dir());
}

#[test]
fn a_bad_signature_writes_nothing() {
    let fx = Fixture::new("badsig");
    let root = fx.repo("theta");
    fx.assign("Team", "managed\n");
    std::fs::write(fx.ctx.managed_dir.join(MANAGED_SIG_FILE), "00").expect("tamper");
    assert_eq!(fx.sync(&root), Outcome::Skipped(Skip::InvalidPayload));
    assert!(!root.join("AGENTS.md").exists());
}

#[test]
fn a_tampered_document_writes_nothing() {
    let fx = Fixture::new("tamper");
    let root = fx.repo("iota");
    fx.assign("Team", "managed\n");
    let path = fx.ctx.managed_dir.join(MANAGED_FILE);
    let tampered = read(&path).replace("managed", "evil");
    std::fs::write(&path, tampered).expect("tamper");
    assert_eq!(fx.sync(&root), Outcome::Skipped(Skip::InvalidPayload));
    assert!(!root.join("AGENTS.md").exists());
}

#[test]
fn a_delivered_sha_mismatch_is_never_persisted() {
    let mismatched = typed(json!({
        "version": 1,
        "name": "Team",
        "sha256": store::sha256_hex(b"other"),
        "content": "managed\n",
    }));
    assert!(managed_document(Some(&mismatched)).is_none());
    let nul = typed(payload("Team", "a\u{0}b"));
    assert!(managed_document(Some(&nul)).is_none());
    let removed = managed_document(None).expect("tombstone");
    assert_eq!(parse_managed(&removed), Managed::Removed);
}

#[test]
fn skips_directories_that_are_not_repositories() {
    let fx = Fixture::new("skips");
    fx.assign("Team", "managed\n");
    assert_eq!(
        sync_directory(&fx.ctx, ""),
        Outcome::Skipped(Skip::EmptyDirectory)
    );
    let plain = fx.work.join("plain");
    std::fs::create_dir_all(&plain).expect("plain");
    assert_eq!(fx.sync(&plain), Outcome::Skipped(Skip::NotGit));
    assert!(!plain.join("AGENTS.md").exists());
}

#[test]
fn nothing_happens_before_a_template_is_provisioned() {
    let fx = Fixture::new("absent");
    let root = fx.repo("kappa");
    assert_eq!(fx.sync(&root), Outcome::Skipped(Skip::NotAssigned));
    assert!(!root.join("AGENTS.md").exists());
}

#[test]
fn worktrees_are_tracked_separately() {
    let fx = Fixture::new("separate");
    let first = fx.repo("one");
    let second = fx.repo("two");
    std::fs::write(second.join("AGENTS.md"), "theirs\n").expect("seed");
    fx.assign("Team", "managed\n");
    assert_eq!(action(&fx.sync(&first)), Some(Action::Created));
    assert_eq!(action(&fx.sync(&second)), Some(Action::Replaced));
    let one = fx.repo_state(&first).expect("first");
    let two = fx.repo_state(&second).expect("second");
    assert!(one.backups.is_empty());
    assert_eq!(two.backups.len(), 1);
    assert_ne!(store::repo_key(&first), store::repo_key(&second));
}

#[test]
fn concurrent_syncs_write_once_without_duplicate_backups() {
    let fx = Fixture::new("contention");
    let root = fx.repo("lambda");
    std::fs::write(root.join("AGENTS.md"), "original\n").expect("seed");
    fx.assign("Team", "managed\n");
    let outcomes: Vec<Outcome> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..6).map(|_| scope.spawn(|| fx.sync(&root))).collect();
        handles
            .into_iter()
            .filter_map(|handle| handle.join().ok())
            .collect()
    });
    let replaced = outcomes
        .iter()
        .filter(|outcome| action(outcome) == Some(Action::Replaced))
        .count();
    assert_eq!(replaced, 1);
    assert_eq!(read(&root.join("AGENTS.md")), "managed\n");
    assert_eq!(fx.repo_state(&root).expect("state").backups.len(), 1);
    let lock = fx.ctx.layout().repo_lock_file(&store::repo_key(&root));
    let held = store::lock_exclusive(&lock);
    assert!(held.is_ok());
}

#[test]
fn a_created_report_names_only_the_action_and_template() {
    let fx = Fixture::new("created");
    let root = fx.repo("mu");
    std::fs::write(root.join("CLAUDE.md"), "unrelated rules\n").expect("unrelated file");
    fx.assign("Team", "managed\n");
    let Outcome::Synced(report) = fx.sync(&root) else {
        panic!("expected a sync report");
    };
    assert_eq!(report.action, Action::Created);
    let event = serde_json::to_value(&report).expect("event");
    assert_eq!(event["action"], "created");
    assert_eq!(event["templateName"], "Team");
    assert!(event.get("backupPath").is_none());
    assert!(event.get("claudeMdShadowed").is_none());
    assert_eq!(read(&root.join("CLAUDE.md")), "unrelated rules\n");
}

#[test]
fn the_managed_template_reaches_the_system_prompt_not_the_file_on_disk() {
    let fx = Fixture::new("prompt");
    let root = fx.repo("nu");
    std::fs::write(root.join("CLAUDE.md"), "claude rules\n").expect("claude");
    fx.assign("Team", "admin managed rules\n");
    fx.sync(&root);
    std::fs::write(root.join("AGENTS.md"), "user edited rules\n").expect("user edit");
    let instructions =
        crate::system_prompt::managed_instructions(Some(&fx.ctx.managed_dir)).join("\n");
    assert!(instructions.contains("admin managed rules"));
    assert!(!instructions.contains("claude rules"));
    assert!(!instructions.contains("user edited rules"));
}

#[test]
fn a_refresh_resyncs_every_active_directory() {
    let fx = Fixture::new("refresh");
    let first = fx.repo("xi");
    let second = fx.repo("omicron");
    fx.assign("Team", "v1\n");
    let directories = vec![
        first.to_string_lossy().into_owned(),
        second.to_string_lossy().into_owned(),
    ];
    resync_directories(&fx.ctx, &directories);
    fx.assign("Team", "v2\n");
    let outcomes = resync_directories(&fx.ctx, &directories);
    assert!(
        outcomes
            .iter()
            .all(|outcome| action(outcome) == Some(Action::Updated))
    );
    assert_eq!(read(&first.join("AGENTS.md")), "v2\n");
    assert_eq!(read(&second.join("AGENTS.md")), "v2\n");
}

#[test]
fn active_directories_are_remembered_once_and_capped() {
    let marker = format!("/agents-md-test-{}", std::process::id());
    remember(&marker);
    remember(&marker);
    remember("");
    let seen = active_directories();
    assert_eq!(seen.iter().filter(|dir| **dir == marker).count(), 1);
    assert!(seen.len() <= MAX_ACTIVE_DIRECTORIES);
}

#[test]
fn status_reports_the_assignment_and_sync_state_without_content() {
    let fx = Fixture::new("status");
    let root = fx.repo("pi");
    fx.assign("Team", "secret-ish content\n");
    fx.sync(&root);
    let status = status_for(&fx.ctx, &root.to_string_lossy());
    assert_eq!(status["managed"]["state"], "assigned");
    assert_eq!(status["managed"]["templateName"], "Team");
    assert_eq!(status["repository"]["inSync"], true);
    assert!(!status.to_string().contains("secret-ish"));
}

#[test]
fn every_sync_leaves_a_local_audit_entry_without_paths() {
    let fx = Fixture::new("audit");
    let root = fx.repo("rho");
    fx.assign("Team", "managed\n");
    fx.sync(&root);
    let log = read(&fx.ctx.layout().audit_file());
    assert!(log.contains("\"action\":\"created\""));
    assert!(!log.contains(&*root.to_string_lossy()));
}

#[test]
fn relative_directories_never_resolve_against_the_process_directory() {
    let fx = Fixture::new("relative");
    fx.assign("Team", "managed\n");
    let checkout = crate::test_workspace_guard::engine_checkout_root().expect("checkout root");
    let target = checkout.join("AGENTS.md");
    let before = crate::test_workspace_guard::FileSnapshot::take(&target);
    for relative in [".", "src", "./", "..", "../.."] {
        assert_eq!(
            sync_directory(&fx.ctx, relative),
            Outcome::Skipped(Skip::RelativeDirectory),
            "{relative}"
        );
        assert_eq!(
            status_for(&fx.ctx, relative)["repository"],
            Value::Null,
            "{relative}"
        );
    }
    assert_eq!(
        crate::test_workspace_guard::FileSnapshot::take(&target),
        before
    );
}

#[test]
fn a_worktree_must_contain_the_session_directory() {
    let fx = Fixture::new("contain");
    let root = fx.repo("sigma");
    let nested = root.join("pkg");
    std::fs::create_dir_all(&nested).expect("nested");
    let outside = fx.work.join("elsewhere");
    std::fs::create_dir_all(&outside).expect("outside");
    assert_eq!(ensure_contains(&root, &root), Ok(()));
    assert_eq!(ensure_contains(&root, &nested), Ok(()));
    assert_eq!(ensure_contains(&root, &outside), Err(Skip::OutsideWorktree));
    assert_eq!(ensure_contains(&nested, &root), Err(Skip::OutsideWorktree));
}

#[test]
fn the_engine_checkout_root_is_untouched_by_a_full_sync_cycle() {
    let checkout = crate::test_workspace_guard::engine_checkout_root().expect("checkout root");
    let target = checkout.join("AGENTS.md");
    let before = crate::test_workspace_guard::FileSnapshot::take(&target);
    let fx = Fixture::new("checkout-guard");
    let root = fx.repo("tau");
    let plain = fx.work.join("plain");
    std::fs::create_dir_all(&plain).expect("plain");
    fx.assign("Team", "managed\n");
    assert_eq!(fx.sync(&plain), Outcome::Skipped(Skip::NotGit));
    assert_eq!(action(&fx.sync(&root)), Some(Action::Created));
    fx.assign(
        "Team", "v2
",
    );
    assert_eq!(action(&fx.sync(&root)), Some(Action::Updated));
    fx.unassign();
    assert_eq!(fx.sync(&root), Outcome::Removed);
    assert_eq!(
        crate::test_workspace_guard::FileSnapshot::take(&target),
        before
    );
}
