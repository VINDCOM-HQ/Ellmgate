use super::*;

#[test]
fn a_start_command_runs_exactly_as_written_and_reports_its_exit_code() {
    let _guard = crate::shell_cwd_probe::test_support::SandboxFree::new();
    let command = if cfg!(target_os = "windows") {
        "if \"a b\"==\"a b\" exit 4"
    } else {
        "test \"$(printf '%s' '$HOME')\" = '$HOME' && exit 4"
    };
    let directory = std::env::temp_dir().to_string_lossy().into_owned();
    assert_eq!(run_start_command(&directory, command), 4);
}

#[test]
fn a_start_command_with_a_nul_byte_is_not_run() {
    let _guard = crate::shell_cwd_probe::test_support::SandboxFree::new();
    let directory = std::env::temp_dir().to_string_lossy().into_owned();
    assert_eq!(run_start_command(&directory, "exit 0\0"), -1);
}

#[test]
fn a_start_command_is_held_to_the_web_access_policy() {
    let workspace = crate::tools::web_access_wiring_tests::GovernedWorkspace::new(
        "worktree-start",
        crate::tools::web_access_wiring_tests::blocklist(&["blocked.example"]),
    );
    let directory = workspace.directory();
    assert_eq!(
        run_start_command(&directory, "curl https://blocked.example/x"),
        -1
    );
}

#[test]
fn slug_normalizes() {
    assert_eq!(slug("  My Feature!! "), "my-feature");
    assert_eq!(slug("a/b c"), "a-b-c");
    assert_eq!(slug("---x---"), "x");
}

#[test]
fn random_name_uses_the_shared_slug_words() {
    let name = random_name();
    assert!(crate::slug::is_generated(&name), "{name}");
    assert_eq!(slug(&name), name);
}

#[test]
fn parse_porcelain_entries() {
    let stdout = "worktree /srv/a\nHEAD abc\nbranch refs/heads/main\n\nworktree /srv/b\nbranch refs/heads/ellmgate/x\n";
    let entries = parse_worktree_entries(stdout);
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[0].0.as_deref(), Some("/srv/a"));
    assert_eq!(entries[0].1.as_deref(), Some("refs/heads/main"));
    assert_eq!(entries[1].1.as_deref(), Some("refs/heads/ellmgate/x"));
}

#[test]
fn msys_porcelain_worktree_paths_are_read_as_native_paths() {
    let stdout = "worktree /c/work/My Repo\nbranch refs/heads/main\n\nworktree C:/work/wt\n";
    let entries = parse_worktree_entries(stdout);
    let expected = if cfg!(windows) {
        "C:/work/My Repo"
    } else {
        "/c/work/My Repo"
    };
    assert_eq!(entries[0].0.as_deref(), Some(expected));
    assert_eq!(entries[1].0.as_deref(), Some("C:/work/wt"));
}

struct Scratch(PathBuf);

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = ellmgate_safe_remove::remove_dir_all_checked(&self.0);
    }
}

fn scratch(tag: &str) -> Scratch {
    Scratch(crate::test_workspace_guard::isolated_dir(tag))
}

fn git_repo(path: &Path) -> String {
    std::fs::create_dir_all(path).expect("repo dir");
    let status = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(path)
        .status()
        .expect("git init");
    assert!(status.success());
    path.to_string_lossy().into_owned()
}

fn populated_dir(path: &Path) -> PathBuf {
    std::fs::create_dir_all(path).expect("populated dir");
    let marker = path.join("keep.txt");
    std::fs::write(&marker, "keep").expect("marker");
    marker
}

fn removal_of(directory: &Path) -> Value {
    json!({ "directory": directory.to_string_lossy() })
}

fn refused_with(result: Result<Value, WorktreeError>) -> String {
    match result {
        Ok(value) => panic!("expected a refusal, got {value}"),
        Err(error) => {
            assert_eq!(error.name, "WorktreeRemoveFailedError");
            error.message
        }
    }
}

#[test]
fn removing_an_unregistered_directory_outside_the_repo_deletes_nothing() {
    let dir = scratch("worktree-remove-outside");
    let repo = git_repo(&dir.0.join("repo"));
    let victim = dir.0.join("victim");
    let marker = populated_dir(&victim);
    let message = refused_with(remove(&repo, &removal_of(&victim)));
    assert_eq!(message, "Worktree not found");
    assert!(marker.exists());
}

#[test]
fn removing_the_primary_workspace_is_refused() {
    let dir = scratch("worktree-remove-primary");
    let repo_path = dir.0.join("repo");
    let repo = git_repo(&repo_path);
    let marker = populated_dir(&repo_path.join("src"));
    let message = refused_with(remove(&repo, &removal_of(&repo_path)));
    assert_eq!(message, "Cannot remove the primary workspace");
    assert!(marker.exists());
    assert!(repo_path.join(".git").exists());
}

#[test]
fn removing_an_ancestor_of_the_primary_workspace_is_refused() {
    let dir = scratch("worktree-remove-ancestor");
    let outer = dir.0.join("outer");
    let repo_path = outer.join("repo");
    let repo = git_repo(&repo_path);
    let marker = populated_dir(&outer.join("sibling"));
    let message = refused_with(remove(&repo, &removal_of(&outer)));
    assert_eq!(message, "Cannot remove the primary workspace");
    assert!(marker.exists());
    assert!(repo_path.join(".git").exists());
}

#[test]
fn a_missing_or_blank_directory_is_refused() {
    let dir = scratch("worktree-remove-blank");
    let repo = git_repo(&dir.0.join("repo"));
    for input in [
        json!({}),
        json!({ "directory": "" }),
        json!({ "directory": "   " }),
        json!({ "directory": 7 }),
    ] {
        let message = refused_with(remove(&repo, &input));
        assert_eq!(message, "Worktree directory is required");
    }
    assert!(dir.0.join("repo").join(".git").exists());
}

fn link_dir(target: &Path, link: &Path) {
    #[cfg(unix)]
    let created = std::os::unix::fs::symlink(target, link).is_ok();
    #[cfg(windows)]
    let created = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .output()
        .map(|output| output.status.success())
        .unwrap_or(false);
    assert!(created, "create directory link {}", link.display());
}

#[test]
fn an_unregistered_directory_inside_the_repo_is_kept() {
    let dir = scratch("worktree-remove-inside-repo");
    let repo_path = dir.0.join("repo");
    let repo = git_repo(&repo_path);
    let inside = repo_path.join("src");
    let marker = populated_dir(&inside);
    let message = refused_with(remove(&repo, &removal_of(&inside)));
    assert_eq!(message, "Worktree not found");
    assert!(marker.exists());
}

#[test]
fn a_missing_unregistered_directory_is_not_found() {
    let dir = scratch("worktree-remove-missing");
    let repo = git_repo(&dir.0.join("repo"));
    let message = refused_with(remove(&repo, &removal_of(&dir.0.join("gone"))));
    assert_eq!(message, "Worktree not found");
}

#[test]
fn a_link_to_an_outside_directory_is_refused() {
    let dir = scratch("worktree-remove-link-out");
    let repo = git_repo(&dir.0.join("repo"));
    let outside = dir.0.join("outside");
    let marker = populated_dir(&outside);
    let link = dir.0.join("escape");
    link_dir(&outside, &link);
    let message = refused_with(remove(&repo, &removal_of(&link)));
    assert_eq!(message, "Worktree directory cannot be removed");
    assert!(marker.exists());
}

#[test]
fn an_absolute_path_with_parent_segments_is_refused() {
    let dir = scratch("worktree-remove-parent-segment");
    let repo_path = dir.0.join("repo");
    let repo = git_repo(&repo_path);
    let marker = populated_dir(&dir.0.join("victim"));
    let sneaky = format!("{}/../victim", repo_path.to_string_lossy());
    let message = refused_with(remove(&repo, &json!({ "directory": sneaky })));
    assert_eq!(message, "Worktree directory cannot be removed");
    assert!(marker.exists());
}

fn git(path: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args([
            "-c",
            "user.name=ellmgate-test",
            "-c",
            "user.email=test@ellmgate.invalid",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=",
        ])
        .args(args)
        .current_dir(path)
        .status()
        .expect("git");
    assert!(status.success(), "git {args:?}");
}

fn committed_repo(path: &Path) -> String {
    let repo = git_repo(path);
    git(path, &["commit", "-q", "--allow-empty", "-m", "init"]);
    repo
}

fn registered_worktree(repo: &Path, path: &Path, branch: &str) -> PathBuf {
    git(
        repo,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            branch,
            &path.to_string_lossy(),
        ],
    );
    let marker = path.join("keep.txt");
    std::fs::write(&marker, "keep").expect("worktree marker");
    marker
}

fn branch_exists(repo: &Path, branch: &str) -> bool {
    std::process::Command::new("git")
        .args([
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ])
        .current_dir(repo)
        .status()
        .map(|status| status.success())
        .unwrap_or(false)
}

#[test]
fn a_registered_worktree_is_removed_with_its_branch() {
    let dir = scratch("worktree-remove-registered");
    let repo_path = dir.0.join("repo");
    let repo = committed_repo(&repo_path);
    let tree = dir.0.join("tree");
    registered_worktree(&repo_path, &tree, "ellmgate/tree");
    assert_eq!(
        remove(&repo, &removal_of(&tree)).ok(),
        Some(Value::Bool(true))
    );
    assert!(!tree.exists());
    assert!(!branch_exists(&repo_path, "ellmgate/tree"));
    assert!(repo_path.join(".git").exists());
}

#[test]
fn a_link_to_a_registered_worktree_is_refused() {
    let dir = scratch("worktree-remove-registered-link");
    let repo_path = dir.0.join("repo");
    let repo = committed_repo(&repo_path);
    let tree = dir.0.join("tree");
    let marker = registered_worktree(&repo_path, &tree, "ellmgate/linked");
    let link = dir.0.join("alias");
    link_dir(&tree, &link);
    let message = refused_with(remove(&repo, &removal_of(&link)));
    assert_eq!(message, "Worktree directory cannot be removed");
    assert!(marker.exists());
    assert!(branch_exists(&repo_path, "ellmgate/linked"));
}

#[test]
fn a_relative_or_dot_directory_is_refused() {
    let dir = scratch("worktree-remove-relative");
    let repo = git_repo(&dir.0.join("repo"));
    for requested in [".", "..", "repo", "./repo", "repo/../repo"] {
        let message = refused_with(remove(&repo, &json!({ "directory": requested })));
        assert_eq!(
            message, "Worktree directory cannot be removed",
            "{requested}"
        );
    }
    assert!(dir.0.join("repo").join(".git").exists());
}

#[test]
fn an_unregistered_directory_shaped_like_an_engine_worktree_is_kept() {
    let dir = scratch("worktree-remove-unregistered-shape");
    let repo_path = dir.0.join("repo");
    let repo = committed_repo(&repo_path);
    let stale = dir.0.join("worktree").join("project").join("brave-otter");
    let marker = populated_dir(&stale);
    let message = refused_with(remove(&repo, &removal_of(&stale)));
    assert_eq!(message, "Worktree not found");
    assert!(marker.exists());
}

#[test]
fn another_clones_worktree_sharing_the_project_id_is_kept() {
    let dir = scratch("worktree-remove-other-clone");
    let first_path = dir.0.join("first");
    let first = committed_repo(&first_path);
    let second_path = dir.0.join("second");
    git(
        &dir.0,
        &[
            "clone",
            "-q",
            &first_path.to_string_lossy(),
            &second_path.to_string_lossy(),
        ],
    );
    let tree = dir.0.join("second-tree");
    let marker = registered_worktree(&second_path, &tree, "ellmgate/other");
    let message = refused_with(remove(&first, &removal_of(&tree)));
    assert_eq!(message, "Worktree not found");
    assert!(marker.exists());
    assert!(branch_exists(&second_path, "ellmgate/other"));
}

#[test]
fn error_text_joins_stderr_then_stdout() {
    let out = GitOutput {
        code: 1,
        stdout: "  out  ".to_string(),
        stderr: " err ".to_string(),
    };
    assert_eq!(error_text(&out), "err\nout");
}

#[test]
fn a_worktree_refusal_answers_a_fixed_message_and_a_reason_without_git_output() {
    let error = WorktreeError::new(
        "WorktreeCreateFailedError",
        "fatal: could not lock C:/Users/someone/repo/.git/config",
    );
    let api = crate::api_errors::ApiError::from(error);
    assert_eq!(api.code(), crate::api_errors::ErrorCode::WorktreeFailed);
    let body = api.body();
    assert_eq!(
        body["error"]["message"],
        crate::api_errors::ErrorCode::WorktreeFailed.message()
    );
    assert_eq!(
        body["error"]["details"],
        json!({ "reason": "create_failed" })
    );
    assert!(!body.to_string().contains("someone"), "{body}");
}

#[test]
fn every_worktree_refusal_maps_to_a_documented_reason() {
    for (name, reason) in [
        ("WorktreeNameGenerationFailedError", "name_unavailable"),
        ("WorktreeNotGitError", "not_git"),
        ("WorktreeCreateFailedError", "create_failed"),
        ("WorktreeRemoveFailedError", "remove_failed"),
        ("WorktreeResetFailedError", "reset_failed"),
    ] {
        let body = crate::api_errors::ApiError::from(WorktreeError::new(name, "text")).body();
        assert_eq!(body["error"]["details"]["reason"], reason, "{name}");
    }
}
