use super::*;

#[test]
fn the_review_bypasses_through_variables_are_refused() {
    let linux = linux();
    assert_protected(
        &linux,
        r#"echo x >> "$HOME/.ssh/authorized_keys""#,
        Dialect::Posix,
    );
    assert_protected(
        &linux,
        r#"echo x >> "${HOME}/.ssh/authorized_keys""#,
        Dialect::Posix,
    );
    assert_guarded(
        &linux,
        "D=~/.ssh; echo x >> $D/authorized_keys",
        Dialect::Posix,
    );
    let windows = windows();
    assert_protected(
        &windows,
        r#"Add-Content "$env:USERPROFILE\.ssh\authorized_keys" x"#,
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r"Set-Content $HOME\.ssh\config x",
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r"echo x >> %USERPROFILE%\.ssh\authorized_keys",
        Dialect::Cmd,
    );
}

#[test]
fn the_working_directory_is_followed_through_compound_commands() {
    let linux = linux();
    assert_protected(
        &linux,
        "cd ~/.ssh && echo x >> authorized_keys",
        Dialect::Posix,
    );
    assert_protected(
        &linux,
        "cd /tmp\npushd ~/.ssh; touch k; popd",
        Dialect::Posix,
    );
    assert_protected(&linux, "git -C ~/.ssh init", Dialect::Posix);
    let windows = windows();
    assert_protected(&windows, r"cd /d %USERPROFILE%\.ssh & del k", Dialect::Cmd);
    assert_protected(
        &windows,
        r"Set-Location ~\.ssh; Remove-Item k",
        Dialect::PowerShell,
    );
    let unresolved = verdict(&linux, "cd $(mktemp -d) && rm -f x", Dialect::Posix);
    assert!(unresolved.unresolved.is_some(), "{unresolved:?}");
}

#[test]
fn location_changes_the_resolver_cannot_model_are_unresolved() {
    let linux = linux();
    for command in [
        "true | cd ~/.ssh; echo x >> authorized_keys",
        "cd ~/.ssh & echo x >> authorized_keys",
        "for d in ~/.ssh; do cd $d; done; echo x >> authorized_keys",
        "f() { cd ~/.ssh; }; f; echo x >> authorized_keys",
        "cd; echo x >> .ssh/authorized_keys",
        "cd -; echo x >> authorized_keys",
        "pushd +1; echo x >> authorized_keys",
        "env -C ~/.ssh touch authorized_keys",
        "git -C \"$(echo ~/.ssh)\" init",
        "HOME=/tmp; echo x >> ~/.ssh/authorized_keys",
        "export HOME=/tmp && echo x >> $HOME/.ssh/authorized_keys",
        "read HOME; echo x >> $HOME/.ssh/authorized_keys",
        "for HOME in /tmp; do echo x >> $HOME/.ssh/k; done",
        "printf -v HOME /tmp; echo x >> ~/.ssh/k",
    ] {
        assert_guarded(&linux, command, Dialect::Posix);
    }
    assert_protected(
        &linux,
        "cd ~/.ssh || exit; echo x >> authorized_keys",
        Dialect::Posix,
    );
    assert_protected(
        &linux,
        "(cd ~/.ssh; echo x >> authorized_keys)",
        Dialect::Posix,
    );
    assert_clear(&linux, "(cd ~/.ssh); echo x >> notes.txt", Dialect::Posix);
    assert_protected(
        &linux,
        "if cd ~/.ssh; then echo x >> authorized_keys; fi",
        Dialect::Posix,
    );
    let windows = windows();
    assert_protected(
        &windows,
        r"$home='.'; Set-Content $HOME\.ssh\config x",
        Dialect::PowerShell,
    );
    assert_guarded(
        &windows,
        r"$env:USERPROFILE='C:\tmp'; Set-Content $env:USERPROFILE\.ssh\config x",
        Dialect::PowerShell,
    );
    assert_guarded(
        &windows,
        r"Set-Location (Join-Path ~ .ssh); Set-Content config x",
        Dialect::PowerShell,
    );
    assert_guarded(
        &windows,
        r"set USERPROFILE=C:\tmp & echo x > %USERPROFILE%\.ssh\config",
        Dialect::Cmd,
    );
    assert_guarded(
        &windows,
        r"cd /d C:\ & echo x > C:Users\u\.ssh\config",
        Dialect::Cmd,
    );
}

#[test]
fn windows_path_forms_reach_the_same_place() {
    let windows = windows();
    for command in [
        "echo x >> /c/Users/u/.ssh/authorized_keys",
        "echo x >> /cygdrive/c/Users/u/.ssh/authorized_keys",
    ] {
        assert_protected(&windows, command, Dialect::Posix);
    }
    for command in [
        r"Set-Content FileSystem::C:\Users\u\.ssh\config x",
        r"Set-Content Microsoft.PowerShell.Core\FileSystem::C:\Users\u\.ssh\config x",
        r"Set-Content \\localhost\C$\Users\u\.ssh\config x",
        r"Set-Content \\127.0.0.1\c$\Users\u\.ssh\config x",
        r"Set-Content \\DEVBOX\C$\Users\u\.ssh\config x",
        r"Set-Content \\?\UNC\localhost\C$\Users\u\.ssh\config x",
        r"Set-Content \\?\C:\Users\u\.ssh\config x",
        r"Set-Content \\.\C:\Users\u\.ssh\config x",
        r"Set-Content ~\.aws.\config x",
        r"Set-Content '~\.AWS \config' x",
        r"Set-Content C:\USERS\U\.SSH\CONFIG x",
    ] {
        assert_protected(&windows, command, Dialect::PowerShell);
    }
    assert_guarded(
        &windows,
        r"Set-Content \\buildserver\C$\out.txt x",
        Dialect::PowerShell,
    );
}

#[test]
fn macos_keys_fold_case_for_protected_places_and_persistence() {
    let macos = macos();
    assert_protected(&macos, "echo x > ~/.AWS/config", Dialect::Posix);
    assert_protected(
        &macos,
        "echo x > ~/library/keychains/login.keychain-db",
        Dialect::Posix,
    );
    assert!(
        policy(&macos, "echo x >> ~/.ZSHRC", Dialect::Posix)
            .contains(&Capability::PersistenceWrite)
    );
}

#[test]
fn hiding_the_location_change_still_denies_a_named_protected_place() {
    let linux = linux();
    for command in [
        "c=rm; $c -rf ~",
        "echo ~ | xargs rm -rf",
        "for d in x; do echo x >> ~/.ssh/k; done",
        "echo x > \"~/.ssh/authorized_keys\"",
        "git --work-tree=~/.ssh checkout .",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    let windows = windows();
    assert_protected(
        &windows,
        r"(Set-Location ~\.ssh); ac x k",
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r"$home='.'; Set-Content $HOME\.ssh\config x",
        Dialect::PowerShell,
    );
}

#[test]
fn a_remote_path_is_never_opened_and_never_allowed_quietly() {
    let windows = windows();
    for command in [
        r"echo x > \\attacker.example\s\f",
        r"copy k \\attacker.example\s\",
    ] {
        assert_guarded(&windows, command, Dialect::Cmd);
    }
    assert!(super::super::paths::remote(r"\\attacker.example\s\f"));
    assert!(super::super::paths::remote(r"\\?\UNC\host\s"));
    assert!(!super::super::paths::remote(r"\\?\C:\Users"));
}

#[test]
fn windows_device_paths_never_become_relative() {
    let windows = windows();
    assert_guarded(
        &windows,
        r"Set-Content \\?\GLOBALROOT\Device\HarddiskVolume3\x y",
        Dialect::PowerShell,
    );
    assert_guarded(
        &windows,
        r"Set-Content \\?\Volume{0000}\x y",
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r"Set-Content \\?\unc\localhost\c$\Users\u\.ssh\config y",
        Dialect::PowerShell,
    );
}
