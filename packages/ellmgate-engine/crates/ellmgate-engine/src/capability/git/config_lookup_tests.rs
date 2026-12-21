use std::path::{Path, PathBuf};

use super::*;

fn scratch(name: &str) -> ellmgate_safe_remove::ScratchDir {
    ellmgate_safe_remove::ScratchDir::new(name).unwrap_or_else(|error| panic!("{error}"))
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap_or(path))
        .unwrap_or_else(|error| panic!("{error}"));
    std::fs::write(path, text).unwrap_or_else(|error| panic!("{error}"));
}

fn repo(root: &Path, config: &str) -> PathBuf {
    write(&root.join(".git").join("HEAD"), "ref: refs/heads/main\n");
    write(&root.join(".git").join("config"), config);
    root.to_path_buf()
}

fn lookup(cwd: &Path, name: &str) -> AliasLookup {
    alias(cwd, &AliasContext::default(), name).alias
}

#[test]
fn a_missing_include_is_ignored_and_comments_are_stripped() {
    let scratch = scratch("lookup-missing");
    let root = repo(
        scratch.path(),
        "[include]\n\tpath = missing.conf\n[alias]\n\tco = !echo hi ; trailing\n",
    );
    assert_eq!(
        lookup(&root, "co"),
        AliasLookup::Found(String::from("!echo hi"))
    );
}

#[test]
fn conditions_that_cannot_hold_do_not_match() {
    let scratch = scratch("lookup-conditions");
    let root = repo(
        scratch.path(),
        "[includeIf \"hasconfig:remote.*.url:https://x/**\"]\n\tpath = a.conf\n[includeIf \"onbranch:main\"]\n\tpath = b.conf\n",
    );
    write(
        &root.join(".git").join("HEAD"),
        "0123456789abcdef0123456789abcdef01234567\n",
    );
    write(&root.join(".git").join("a.conf"), "[alias]\n\tco = !a\n");
    write(&root.join(".git").join("b.conf"), "[alias]\n\tco = !b\n");
    assert_eq!(lookup(&root, "co"), AliasLookup::Missing);
    let bare = scratch.path().join("plain");
    std::fs::create_dir_all(&bare).unwrap_or_else(|error| panic!("{error}"));
    let global = scratch.path().join("global.conf");
    write(&global, "[includeIf \"gitdir:/x/\"]\n\tpath = a.conf\n");
    let context = AliasContext {
        global: Some(global.to_string_lossy().into_owned()),
        ..AliasContext::default()
    };
    assert_eq!(alias(&bare, &context, "co").alias, AliasLookup::Missing);
}

#[test]
fn special_network_and_cyclic_includes_are_unknown() {
    let scratch = scratch("lookup-special");
    for include in ["/dev/zero", "/proc/self/environ", "//server/share/x.conf"] {
        let root = scratch.path().join(include.replace(['/', ':'], "_"));
        repo(&root, &format!("[include]\n\tpath = {include}\n"));
        assert_eq!(lookup(&root, "co"), AliasLookup::Unknown, "{include}");
    }
    let root = repo(
        &scratch.path().join("cycle"),
        "[include]\n\tpath = a.conf\n",
    );
    write(
        &root.join(".git").join("a.conf"),
        "[include]\n\tpath = b.conf\n",
    );
    write(
        &root.join(".git").join("b.conf"),
        "[include]\n\tpath = a.conf\n",
    );
    assert_eq!(lookup(&root, "co"), AliasLookup::Unknown);
}

#[test]
fn a_linked_worktree_reads_the_common_config() {
    let scratch = scratch("lookup-worktree");
    let main = repo(&scratch.path().join("main"), "[alias]\n\tco = !echo main\n");
    let admin = main.join(".git").join("worktrees").join("wt");
    write(&admin.join("HEAD"), "ref: refs/heads/wt\n");
    write(&admin.join("commondir"), "../..\n");
    let tree = scratch.path().join("wt");
    write(
        &tree.join(".git"),
        &format!("gitdir: {}\n", admin.to_string_lossy()),
    );
    assert_eq!(
        lookup(&tree, "co"),
        AliasLookup::Found(String::from("!echo main"))
    );
}

#[test]
fn risky_stored_values_are_reported() {
    let scratch = scratch("lookup-risky");
    let root = repo(scratch.path(), "[core]\n\tpager = cat ~/.ssh/id_rsa\n");
    let found = alias(&root, &AliasContext::default(), "co");
    assert!(
        found.risky.iter().any(|(_, value)| value.contains(".ssh")),
        "{:?}",
        found.risky
    );
}

#[test]
fn a_huge_git_pointer_file_is_refused_quickly() {
    let scratch = scratch("lookup-huge-pointer");
    let root = scratch.path().join("tree");
    std::fs::create_dir_all(&root).unwrap_or_else(|error| panic!("{error}"));
    let pointer = format!("gitdir: {}\n", "x".repeat(8 * 1024 * 1024));
    write(&root.join(".git"), &pointer);
    let started = std::time::Instant::now();
    let found = crate::git_path::git_dir(&root.join(".git"), &root);
    assert!(found.is_none(), "{found:?}");
    assert!(started.elapsed() < std::time::Duration::from_secs(30));
}

#[cfg(unix)]
#[test]
fn a_fifo_commondir_never_blocks() {
    let scratch = scratch("lookup-fifo");
    let git = scratch.path().join("repo").join(".git");
    std::fs::create_dir_all(&git).unwrap_or_else(|error| panic!("{error}"));
    let fifo = git.join("commondir");
    let made = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .is_ok_and(|status| status.success());
    assert!(made);
    let common = crate::git_path::common_dir(&git);
    assert_eq!(common, git);
}
