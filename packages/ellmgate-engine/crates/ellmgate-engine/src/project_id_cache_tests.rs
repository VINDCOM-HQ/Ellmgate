use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::fake_git::FakeGit;
use crate::project::resolve_project_id;
use crate::tools::trusted_program::GitProgramScope;

const ROOT: &str = "0123456789abcdef0123456789abcdef01234567";

fn simple(scratch: &ellmgate_safe_remove::ScratchDir) -> PathBuf {
    dunce::simplified(scratch.path()).to_path_buf()
}

fn scratch(label: &str) -> ellmgate_safe_remove::ScratchDir {
    ellmgate_safe_remove::ScratchDir::new(label).unwrap_or_else(|error| panic!("{error}"))
}

fn repository(root: &Path, name: &str) -> PathBuf {
    let repo = root.join(name);
    let git = repo.join(".git");
    std::fs::create_dir_all(&git).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(git.join("config"), "[core]\n").unwrap_or_else(|error| panic!("{error}"));
    repo
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn cached(git_dir: &Path) -> Option<String> {
    std::fs::read_to_string(git_dir.join("ellmgate"))
        .ok()
        .map(|text| text.trim().to_string())
}

#[test]
fn the_root_commit_is_looked_up_once_and_then_read_from_the_git_dir() {
    let scratch = scratch("project-id-once");
    let repo = repository(&simple(&scratch), "repo");
    let git = FakeGit::printing(&simple(&scratch), ROOT);
    let _scope = GitProgramScope::enter(git.program());
    for _ in 0..3 {
        assert_eq!(resolve_project_id(&text(&repo)), ROOT);
    }
    assert_eq!(git.calls(), 1);
    assert_eq!(cached(&repo.join(".git")).as_deref(), Some(ROOT));
    assert_eq!(resolve_project_id(&text(&repo.join("nested"))), ROOT);
    assert_eq!(git.calls(), 1);
}

#[test]
fn a_linked_worktree_shares_the_cache_in_the_common_git_dir() {
    let scratch = scratch("project-id-linked");
    let main = repository(&simple(&scratch), "main");
    let linked_git_dir = main.join(".git").join("worktrees").join("wt");
    std::fs::create_dir_all(&linked_git_dir).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(linked_git_dir.join("commondir"), "../..\n")
        .unwrap_or_else(|error| panic!("{error}"));
    let linked = simple(&scratch).join("wt");
    std::fs::create_dir_all(&linked).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(
        linked.join(".git"),
        format!("gitdir: {}\n", linked_git_dir.display()),
    )
    .unwrap_or_else(|error| panic!("{error}"));
    let git = FakeGit::printing(&simple(&scratch), ROOT);
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(resolve_project_id(&text(&linked)), ROOT);
    assert_eq!(resolve_project_id(&text(&linked)), ROOT);
    assert_eq!(resolve_project_id(&text(&main)), ROOT);
    assert_eq!(git.calls(), 1);
    assert_eq!(cached(&main.join(".git")).as_deref(), Some(ROOT));
}

#[test]
fn an_unwritable_cache_is_remembered_in_memory_until_the_repository_config_changes() {
    let scratch = scratch("project-id-memory");
    let repo = repository(&simple(&scratch), "repo");
    std::fs::create_dir_all(repo.join(".git").join("ellmgate"))
        .unwrap_or_else(|error| panic!("{error}"));
    let git = FakeGit::printing(&simple(&scratch), ROOT);
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(resolve_project_id(&text(&repo)), ROOT);
    assert_eq!(resolve_project_id(&text(&repo)), ROOT);
    assert_eq!(git.calls(), 1);
    assert!(repo.join(".git").join("ellmgate").is_dir());
    let config = std::fs::File::options()
        .write(true)
        .open(repo.join(".git").join("config"))
        .unwrap_or_else(|error| panic!("{error}"));
    config
        .set_modified(SystemTime::now() + Duration::from_secs(60))
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(resolve_project_id(&text(&repo)), ROOT);
    assert_eq!(git.calls(), 2);
}

#[test]
fn a_repository_without_a_root_commit_is_global_and_never_cached() {
    let scratch = scratch("project-id-unborn");
    let repo = repository(&simple(&scratch), "repo");
    let git = FakeGit::printing(&simple(&scratch), "not-a-commit");
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(resolve_project_id(&text(&repo)), "global");
    assert_eq!(resolve_project_id(&text(&repo)), "global");
    assert_eq!(git.calls(), 2);
    assert_eq!(cached(&repo.join(".git")), None);
}

#[test]
fn a_directory_outside_git_never_runs_git() {
    let scratch = scratch("project-id-outside");
    let plain = simple(&scratch).join("plain");
    std::fs::create_dir_all(&plain).unwrap_or_else(|error| panic!("{error}"));
    let git = FakeGit::printing(&simple(&scratch), ROOT);
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(resolve_project_id(&text(&plain)), "global");
    assert_eq!(git.calls(), 0);
}

#[tokio::test(flavor = "current_thread")]
async fn warming_the_project_id_runs_git_off_the_async_runtime() {
    let scratch = scratch("project-id-warm");
    let repo = repository(&simple(&scratch), "repo");
    let git = FakeGit::gated(&simple(&scratch), ROOT);
    let _scope = GitProgramScope::enter(git.program());
    git.released_while_pending(crate::project::warm_project_id(&text(&repo)))
        .await;
    assert_eq!(git.calls(), 1);
    assert_eq!(cached(&repo.join(".git")).as_deref(), Some(ROOT));
    assert_eq!(resolve_project_id(&text(&repo)), ROOT);
    assert_eq!(git.calls(), 1);
}
