use super::*;

fn repository(name: &str, config: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-repo-config-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    let git = root.join(".git");
    std::fs::create_dir_all(git.join("hooks")).expect("git dir");
    std::fs::write(git.join("config"), config).expect("config");
    std::fs::write(git.join("hooks").join("pre-commit.sample"), "#!/bin/sh\n").expect("sample");
    root
}

#[test]
fn plain_repository_config_runs_no_code() {
    let root = repository(
        "plain",
        "[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n[remote \"origin\"]\n\turl = https://example.com/x.git\n[alias]\n\tst = status\n[pager]\n\tlog = false\n",
    );
    assert_eq!(repository_code(&root.join("src")), RepositoryCode::None);
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn settings_that_run_programs_are_found() {
    for (label, config) in [
        ("pager", "[core]\n\tpager = rm -rf x\n"),
        ("alias", "[alias]\n\tx = !rm -rf x\n"),
        ("hooks", "[core]\n\thooksPath = .husky\n"),
        ("fsmonitor", "[core]\n\tfsmonitor = ./watch.sh\n"),
        ("textconv", "[diff \"pdf\"]\n\ttextconv = ./conv.sh\n"),
        ("filter", "[filter \"lfs\"]\n\tclean = ./clean.sh %f\n"),
        ("subsection", "[pager.log]\n\tx = less\n"),
        ("include", "[include]\n\tpath = missing.cfg\n"),
        ("external", "[diff]\n\texternal = ./d.sh\n"),
    ] {
        let root = repository(label, config);
        assert_eq!(repository_code(&root), RepositoryCode::Config, "{label}");
        let _ = std::fs::remove_dir_all(root);
    }
}

#[test]
fn an_included_file_is_read_and_a_live_hook_is_found() {
    let root = repository("included", "[include]\n\tpath = extra.cfg\n");
    std::fs::write(
        root.join(".git").join("extra.cfg"),
        "[core]\n\tpager = less\n",
    )
    .expect("include");
    assert_eq!(repository_code(&root), RepositoryCode::Config);
    let _ = std::fs::remove_dir_all(&root);
    let hooked = repository("hooked", "[core]\n\tbare = false\n");
    std::fs::write(
        hooked.join(".git").join("hooks").join("pre-commit"),
        "#!/bin/sh\n",
    )
    .expect("hook");
    assert_eq!(repository_code(&hooked), RepositoryCode::Hooks);
    let _ = std::fs::remove_dir_all(hooked);
}
