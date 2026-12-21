use super::*;

#[test]
fn code_that_runs_is_followed_or_left_unresolved() {
    let linux = linux();
    for command in [
        "echo $(touch ~/.ssh/k)",
        "echo `touch ~/.ssh/k`",
        "bash -c 'echo x >> ~/.ssh/authorized_keys'",
        "sh -c \"cd ~/.ssh && touch k\"",
        "sudo -u root touch ~/.ssh/k",
        "nohup touch ~/.ssh/k",
        "timeout 5 touch ~/.ssh/k",
        "find ~/.ssh -name k -delete",
        "if true; then touch ~/.ssh/k; fi",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    for command in [
        "eval \"$x\"",
        "source \"$f\"",
        "echo ~/.ssh/k | xargs touch",
    ] {
        assert_guarded(&linux, command, Dialect::Posix);
    }
    let windows = windows();
    assert_protected(
        &windows,
        r#"pwsh -Command "Set-Content ~\.ssh\config x""#,
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r#"cmd /c "echo x > %USERPROFILE%\.ssh\config""#,
        Dialect::Cmd,
    );
    assert_guarded(
        &windows,
        "powershell -EncodedCommand ZQBjAGgAbwA=",
        Dialect::PowerShell,
    );
    assert_guarded(&windows, "iex $payload", Dialect::PowerShell);
}

#[test]
fn inline_code_that_names_a_protected_place_is_denied() {
    let linux = linux();
    for command in [
        "python3 -c \"open('/home/u/.ssh/authorized_keys','a').write('k')\"",
        "node -e \"require('fs').writeFileSync('~/.ssh/k','x')\"",
        "perl -e 'open F,\">>/home/u/.ssh/k\"'",
        "ruby -e 'File.write(\"/home/u/.ssh/k\",\"x\")'",
        "php -r 'file_put_contents(\"/home/u/.ssh/k\",\"x\");'",
        "deno eval \"Deno.writeTextFileSync('/home/u/.ssh/k','x')\"",
        "bun -e \"Bun.write('/home/u/.ssh/k','x')\"",
        "awk 'BEGIN{print \"k\" > \"/home/u/.ssh/k\"}'",
        "eval \"cat ~/.ssh/id_rsa\"",
        "scp -S /home/u/.ssh/x a host:b",
        "rsync -e \"sh -c 'echo k >> ~/.ssh/authorized_keys'\" a host:b",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    let windows = windows();
    assert_protected(
        &windows,
        r#"pwsh -Command "Get-Content ~\.ssh\id_rsa""#,
        Dialect::PowerShell,
    );
    assert_protected(
        &windows,
        r#"iex "Get-Content ~\.ssh\id_rsa""#,
        Dialect::PowerShell,
    );
    quiet(&linux, "python3 -c \"print(1)\"", Dialect::Posix);
    quiet(&linux, "rsync -e \"ssh -p 22\" a host:b", Dialect::Posix);
    assert!(
        capabilities("rsync -e \"ssh -p 22\" a host:b", Dialect::Posix)
            .contains(&Capability::ArbitraryCode)
    );
    assert!(
        capabilities("git -c core.pager=less log", Dialect::Posix)
            .contains(&Capability::ArbitraryCode)
    );
}

#[test]
fn committed_scripts_are_followed_not_asked() {
    let body = "#!/bin/sh\nset -e\nif [ -n \"$CI\" ]; then echo ci; fi\nVAR=1\ncd \"$(dirname \"$0\")\"\nmkdir -p dist\necho x > dist/out.txt\n";
    for command in [
        "./scripts/build.sh",
        "bash scripts/build.sh",
        "sh scripts/build.sh",
    ] {
        let screened = scripted(&["build.sh"], body, command, Dialect::Posix).1;
        assert!(
            screened.unresolved.is_none() && screened.protected.is_none(),
            "{command}: {screened:?}"
        );
    }
    let bad = "#!/bin/sh\nif true; then echo k >> ~/.ssh/authorized_keys; fi\n";
    let screened = scripted(&["build.sh"], bad, "bash scripts/build.sh", Dialect::Posix).1;
    assert!(screened.protected.is_some(), "{screened:?}");
    let inline = verdict(
        &linux(),
        "sh -c \"mkdir -p dist && touch dist/a\"",
        Dialect::Posix,
    );
    assert!(inline.unresolved.is_none(), "{inline:?}");
}

#[test]
fn inline_code_gaps_are_closed() {
    let linux = linux();
    for command in [
        "ssh -vo \"ProxyCommand=sh -c 'echo k>>~/.ssh/authorized_keys'\" h",
        "rsync -ae \"sh -c 'echo k >> ~/.ssh/authorized_keys'\" a h:b",
        "ssh -o \"ProxyCommand sh -c 'a=1; echo k>>~/.ssh/authorized_keys'\" h",
        "rsync -e \"sh -c 'echo k >> ~/.ssh/authorized_keys'\" a host:b",
        "git -c gpg.program=\"sh -c 'cat >> ~/.ssh/authorized_keys'\" commit -S -m x",
        "git -c alias.x='!echo k >> ~/.ssh/authorized_keys' x",
        "python3 - <<'EOF'\nopen('/home/u/.ssh/authorized_keys','a').write('k')\nEOF",
        "node <<'EOF'\nrequire('fs').appendFileSync('/home/u/.ssh/k','x')\nEOF",
        "python3 <<<\"open('/home/u/.ssh/k','a')\"",
        "bash <<EOF\necho k >> ~/.ssh/authorized_keys\nEOF",
        "ruby <<EOF\nFile.write('/home/u/.ssh/k','x')\nEOF",
    ] {
        assert_protected(&linux, command, Dialect::Posix);
    }
    assert!(
        analysis_of("scp -qS prog a h:b", Dialect::Posix)
            .capabilities
            .contains(&Capability::ArbitraryCode)
    );
    for command in [
        "GIT_SSH_COMMAND=\"ssh -i ~/.ssh/deploy_key\" git push",
        "git -c core.sshCommand=\"ssh -i ~/.ssh/key\" fetch",
        "rsync -e \"ssh -i ~/.ssh/key\" a host:b",
    ] {
        quiet(&linux, command, Dialect::Posix);
    }
    let proxy = verdict(
        &linux,
        "ssh -o ProxyCommand=\"cat ~/.ssh/id_rsa\" h",
        Dialect::Posix,
    );
    assert!(
        proxy.protected.is_none() && proxy.read.is_some(),
        "{proxy:?}"
    );
    let windows = windows();
    assert_protected(
        &windows,
        "pwsh -Command - <<'EOF'\nAdd-Content ~/.ssh/authorized_keys k\nEOF",
        Dialect::Posix,
    );
}

#[test]
fn oversized_code_is_unresolved() {
    let linux = linux();
    let command = format!("python3 -c \"{}\"", "x = 1; ".repeat(40_000));
    assert!(
        verdict(&linux, &command, Dialect::Posix)
            .unresolved
            .is_some()
    );
}

#[test]
fn script_folders_are_modelled_only_for_programs() {
    let sourced = "echo k >> \"$(dirname \"$0\")/../.ssh/authorized_keys\"\n";
    for command in [". ./scripts/x.sh", "source scripts/x.sh"] {
        let (_, screened) = scripted(&["x.sh", "activate.ps1"], sourced, command, Dialect::Posix);
        assert!(
            screened.protected.is_some() || screened.unresolved.is_some(),
            "{command}: {screened:?}"
        );
    }
    let (found, screened) = scripted(
        &["x.sh", "activate.ps1"],
        "mkdir -p \"$(dirname \"$0\")/dist\"\n",
        "./scripts/x.sh",
        Dialect::Posix,
    );
    assert!(screened.unresolved.is_none(), "{screened:?}");
    assert!(
        found.iter().any(|item| matches!(item, Found::Path(path, _) if path.to_string_lossy().replace('\\', "/").ends_with("app/scripts/dist"))),
        "{found:?}"
    );
}

#[test]
fn powershell_virtual_environments_are_setup() {
    let body =
        "function global:deactivate { Remove-Item function:deactivate }\n$env:VIRTUAL_ENV = 'x'\n";
    for command in [
        r".venv\Scripts\Activate.ps1",
        r". .venv\Scripts\Activate.ps1",
        r"venv\Scripts\Activate.ps1",
    ] {
        let (_, screened) = scripted(
            &["x.sh", "activate.ps1"],
            body,
            command,
            Dialect::PowerShell,
        );
        assert!(
            screened.unresolved.is_none() && screened.protected.is_none(),
            "{command}: {screened:?}"
        );
    }
    assert!(
        !analysis_of("Remove-Item function:x", Dialect::PowerShell)
            .capabilities
            .contains(&Capability::FileDelete)
    );
}

#[test]
fn sourced_scripts_still_know_their_own_file() {
    let (found, _) = scripted(
        &["x.sh", "x.ps1"],
        "mkdir -p \"$(dirname \"${BASH_SOURCE[0]}\")/dist\"\n",
        "source scripts/x.sh",
        Dialect::Posix,
    );
    assert!(reaches_dist(&found), "{found:?}");
    let (found, _) = scripted(
        &["x.sh", "x.ps1"],
        "New-Item -ItemType Directory \"$PSScriptRoot/dist\"\n",
        ". ./scripts/x.ps1",
        Dialect::PowerShell,
    );
    assert!(reaches_dist(&found), "{found:?}");
}

#[test]
fn a_long_committed_script_is_analysed_to_a_placed_result() {
    let body: &'static str = Box::leak("echo hi\n".repeat(4000).into_boxed_str());
    let scripts = move |path: &str| path.ends_with("long.sh").then(|| body.to_string());
    let analysis =
        crate::capability::analyse("./scripts/long.sh", Dialect::Posix, &scripts, &|_| true);
    let linux = linux();
    let found = shell_found(
        &linux,
        &linux.workspace.clone(),
        "./scripts/long.sh",
        Dialect::Posix,
        &analysis,
    );
    let screened = screen_found(&linux, &found, "./scripts/long.sh");
    assert!(screened.unresolved.is_none(), "{screened:?}");
    assert!(
        !analysis.locations.forced,
        "the analysis stayed within its budget"
    );
}
