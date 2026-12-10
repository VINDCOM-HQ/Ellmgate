use std::path::Path;

use crate::api_v1::extract::Workspace as RequestWorkspace;
use crate::fake_git::{FakeGit, native_spelling, posix_spelling};
use crate::tools::trusted_program::GitProgramScope;

#[tokio::test(flavor = "current_thread")]
async fn workspace_paths_resolve_the_worktree_off_the_runtime_and_report_it_natively() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("workspace-paths")
        .unwrap_or_else(|error| panic!("{error}"));
    let root = dunce::simplified(scratch.path()).to_path_buf();
    let repo = root.join("repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap_or_else(|error| panic!("{error}"));
    let git = FakeGit::gated(&root, &posix_spelling(&repo));
    let _scope = GitProgramScope::enter(git.program());
    let directory = repo.to_string_lossy().into_owned();
    let axum::Json(body) = git
        .released_while_pending(super::get_workspace_paths(RequestWorkspace(
            directory.clone(),
        )))
        .await;
    assert_eq!(git.served(), 1);
    assert_eq!(body.data.worktree_path, native_spelling(&repo));
    assert!(Path::new(&body.data.worktree_path).is_dir());
    assert_eq!(body.data.workspace_path, directory);
}
