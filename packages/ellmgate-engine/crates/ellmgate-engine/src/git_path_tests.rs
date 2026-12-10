use super::*;

#[test]
fn an_msys_drive_path_becomes_a_windows_drive_path() {
    assert_eq!(
        native_for("/g/work/project", true).as_deref(),
        Some("G:/work/project")
    );
    assert_eq!(native_for("/c", true).as_deref(), Some("C:/"));
    assert_eq!(native_for("/c/", true).as_deref(), Some("C:/"));
    assert_eq!(native_for("/D/work/", true).as_deref(), Some("D:/work/"));
}

#[test]
fn a_cygwin_drive_path_becomes_a_windows_drive_path() {
    assert_eq!(
        native_for("/cygdrive/c/Users/<user>/repo", true).as_deref(),
        Some("C:/Users/<user>/repo")
    );
    assert_eq!(native_for("/cygdrive/e", true).as_deref(), Some("E:/"));
}

#[test]
fn spaces_and_unicode_in_the_path_are_kept() {
    assert_eq!(
        native_for("/c/Program Files/My Repo/caf\u{e9}", true).as_deref(),
        Some("C:/Program Files/My Repo/caf\u{e9}")
    );
    assert_eq!(
        native_for("/cygdrive/d/a b/c d", true).as_deref(),
        Some("D:/a b/c d")
    );
}

#[test]
fn unc_paths_are_left_as_git_for_windows_prints_them() {
    assert_eq!(
        native_for("//server/share/repo", true).as_deref(),
        Some("//server/share/repo")
    );
    assert_eq!(
        native_for("\\\\server\\share\\repo", true).as_deref(),
        Some("\\\\server\\share\\repo")
    );
}

#[test]
fn native_windows_paths_are_unchanged() {
    for path in [
        "C:/Users/<user>/repo",
        "c:\\Users\\<user>\\repo",
        "G:/work/My Repo",
        "relative/path",
    ] {
        assert_eq!(native_for(path, true).as_deref(), Some(path), "{path}");
    }
}

#[test]
fn a_posix_path_that_names_no_drive_cannot_be_mapped_on_windows() {
    for path in [
        "/home/<user>/repo",
        "/tmp",
        "/cygdrive",
        "/cygdrive/cc/x",
        "/",
    ] {
        assert_eq!(native_for(path, true), None, "{path}");
    }
}

#[test]
fn every_path_is_unchanged_off_windows() {
    for path in [
        "/g/work/project",
        "/cygdrive/c/x",
        "/home/<user>/repo",
        "//server/share",
        "/",
    ] {
        assert_eq!(native_for(path, false).as_deref(), Some(path), "{path}");
    }
}

#[test]
fn the_platform_default_matches_the_target() {
    assert_eq!(
        native("/c/x").as_deref(),
        native_for("/c/x", cfg!(windows)).as_deref()
    );
}

#[test]
fn a_relative_commondir_resolves_against_the_git_dir() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("git-path-commondir")
        .unwrap_or_else(|error| panic!("{error}"));
    let git_dir = scratch
        .path()
        .join("main")
        .join(".git")
        .join("worktrees")
        .join("wt");
    std::fs::create_dir_all(&git_dir).unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(git_dir.join("commondir"), "../..\n").unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(common_dir(&git_dir), git_dir.join("../.."));
    let plain = scratch.path().join("plain");
    assert_eq!(common_dir(&plain), plain);
}

#[test]
fn a_git_file_points_at_its_git_dir() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("git-path-pointer")
        .unwrap_or_else(|error| panic!("{error}"));
    let worktree = scratch.path().join("wt");
    std::fs::create_dir_all(&worktree).unwrap_or_else(|error| panic!("{error}"));
    let marker = worktree.join(".git");
    std::fs::write(&marker, "gitdir: ../main/.git/worktrees/wt\n")
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        git_dir(&marker, &worktree),
        Some(worktree.join("../main/.git/worktrees/wt"))
    );
    std::fs::write(&marker, "not a pointer\n").unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(git_dir(&marker, &worktree), None);
    assert_eq!(git_dir(&worktree.join("missing"), &worktree), None);
}

#[cfg(windows)]
#[test]
fn an_msys_gitdir_pointer_resolves_to_the_windows_path() {
    let scratch = ellmgate_safe_remove::ScratchDir::new("git-path-msys-pointer")
        .unwrap_or_else(|error| panic!("{error}"));
    let worktree = scratch.path().join("wt");
    std::fs::create_dir_all(&worktree).unwrap_or_else(|error| panic!("{error}"));
    let marker = worktree.join(".git");
    std::fs::write(&marker, "gitdir: /c/repos/main/.git/worktrees/wt\n")
        .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(
        pointed_dir(&marker, &worktree),
        Some(PathBuf::from("C:/repos/main/.git/worktrees/wt"))
    );
}
