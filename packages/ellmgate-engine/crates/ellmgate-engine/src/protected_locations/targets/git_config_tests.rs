use super::*;

#[test]
fn git_reaches_the_repository_it_names() {
    let env = Environment::new(
        "linux",
        PathBuf::from("/home/u"),
        HashMap::new(),
        Vec::new(),
        PathBuf::from("/home/u/src/app"),
    );
    assert_protected(&env, "git -C/home/u/.ssh init", Dialect::Posix);
    assert_protected(&env, "git -C /home/u -C .ssh init", Dialect::Posix);
}

#[test]
fn git_aliases_are_expanded() {
    let linux = linux();
    assert_protected(
        &linux,
        "git -c alias.st='!echo k >> ~/.ssh/authorized_keys' st",
        Dialect::Posix,
    );
    assert!(credential(
        "git -c alias.cr='credential-store store' cr",
        Dialect::Posix
    ));
    assert!(
        analysis_of("git frobnicate", Dialect::Posix)
            .capabilities
            .contains(&Capability::ArbitraryCode)
    );
    assert!(
        !analysis_of("git status", Dialect::Posix)
            .capabilities
            .contains(&Capability::ArbitraryCode)
    );
}

#[test]
fn one_risky_key_list_covers_stored_and_command_line_code() {
    let linux = linux();
    for command in [
        "git config difftool.x.cmd \"sh -c 'echo k >> ~/.ssh/authorized_keys'\"",
        "git config pager.log \"sh -c 'echo k >> ~/.ssh/authorized_keys'\"",
        "git -c core.gitProxy=\"sh -c 'echo k >> ~/.ssh/authorized_keys'\" fetch",
        "git -c interactive.diffFilter=\"sh -c 'echo k >> ~/.ssh/authorized_keys'\" add -p",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
}

#[test]
fn alias_expansion_is_bounded_and_never_panics() {
    let linux = linux();
    let cycle = verdict(&linux, "git -c alias.a=b -c alias.b=a a", Dialect::Posix);
    assert!(cycle.unresolved.is_some(), "{cycle:?}");
    let many = "true; ".repeat(300);
    assert!(verdict(&linux, &many, Dialect::Posix).unresolved.is_some());
    let kelvin = format!("git -c alias.a{}=x a{}", '\u{212A}', '\u{212A}');
    let _ = verdict(&linux, &kelvin, Dialect::Posix);
    let kuberc = verdict(&linux, "KUBERC=./k kubectl myalias", Dialect::Posix);
    assert!(kuberc.unresolved.is_some(), "{kuberc:?}");
}

#[test]
fn shell_level_config_changes_make_the_alias_context_unknown() {
    let linux = linux();
    for command in [
        "git -c include.path=./h/.gitconfig co",
        "git -c includeIf.onbranch:main.path=./x co",
        "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=include.path GIT_CONFIG_VALUE_0=./h git co",
        "export XDG_CONFIG_HOME=./x; git co",
        "GIT_CONFIG_GLOBAL=./g; git co",
        "env -i git co",
    ] {
        unresolved(&linux, command, Dialect::Posix);
    }
    let windows = windows();
    unresolved(
        &windows,
        "$env:GIT_CONFIG_GLOBAL='g'; git co",
        Dialect::PowerShell,
    );
    unresolved(&windows, "set GIT_CONFIG_GLOBAL=g & git co", Dialect::Cmd);
}
