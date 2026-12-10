use std::path::{Path, PathBuf};

use crate::fake_git::{FakeGit, native_spelling, posix_spelling};
use crate::tools::trusted_program::GitProgramScope;

fn simple(scratch: &ellmgate_safe_remove::ScratchDir) -> PathBuf {
    dunce::simplified(scratch.path()).to_path_buf()
}

fn scratch(label: &str) -> ellmgate_safe_remove::ScratchDir {
    ellmgate_safe_remove::ScratchDir::new(label).unwrap_or_else(|error| panic!("{error}"))
}

fn repository(root: &Path) -> PathBuf {
    let repo = root.join("My Repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap_or_else(|error| panic!("{error}"));
    std::fs::create_dir_all(repo.join("src")).unwrap_or_else(|error| panic!("{error}"));
    repo
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn an_msys_git_toplevel_is_reported_as_a_usable_native_path() {
    let scratch = scratch("worktree-msys");
    let repo = repository(&simple(&scratch));
    let git = FakeGit::printing(&simple(&scratch), &posix_spelling(&repo));
    let _scope = GitProgramScope::enter(git.program());
    let reported = super::worktree(&text(&repo.join("src")));
    assert_eq!(reported, native_spelling(&repo));
    assert!(Path::new(&reported).is_dir(), "{reported}");
    assert_eq!(git.served(), 1);
}

#[cfg(windows)]
#[test]
fn a_cygwin_git_toplevel_is_reported_as_a_native_path() {
    let scratch = scratch("worktree-cygwin");
    let repo = repository(&simple(&scratch));
    let cygwin = format!("/cygdrive{}", posix_spelling(&repo));
    let git = FakeGit::printing(&simple(&scratch), &cygwin);
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(super::worktree(&text(&repo)), native_spelling(&repo));
}

#[cfg(windows)]
#[test]
fn an_unmappable_posix_toplevel_falls_back_to_the_directory() {
    let scratch = scratch("worktree-unmappable");
    let repo = repository(&simple(&scratch));
    let git = FakeGit::printing(&simple(&scratch), "/home/<user>/repo");
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(super::worktree(&text(&repo)), text(&repo));
}

#[test]
fn a_native_git_toplevel_is_reported_unchanged() {
    let scratch = scratch("worktree-native");
    let repo = repository(&simple(&scratch));
    let printed = native_spelling(&repo);
    let git = FakeGit::printing(&simple(&scratch), &printed);
    let _scope = GitProgramScope::enter(git.program());
    assert_eq!(super::worktree(&text(&repo)), printed);
}

#[tokio::test(flavor = "current_thread")]
async fn the_worktree_is_resolved_off_the_async_runtime() {
    let scratch = scratch("worktree-off-runtime");
    let repo = repository(&simple(&scratch));
    let git = FakeGit::gated(&simple(&scratch), &posix_spelling(&repo));
    let _scope = GitProgramScope::enter(git.program());
    let reported = git
        .released_while_pending(super::worktree_off_runtime(&text(&repo)))
        .await;
    assert_eq!(git.served(), 1);
    assert_eq!(reported, native_spelling(&repo));
}
