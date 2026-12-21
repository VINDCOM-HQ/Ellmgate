use super::*;

#[test]
fn links_into_a_protected_place_are_refused() {
    let linux = linux();
    assert_protected(&linux, "ln -sft ~/.ssh /tmp/k", Dialect::Posix);
    assert_protected(
        &linux,
        "ln -s ~/.ssh k && echo x >> k/authorized_keys",
        Dialect::Posix,
    );
    assert_protected(&linux, "ln ~/.ssh/id_rsa copy", Dialect::Posix);
    assert_protected(
        &windows(),
        r"fsutil hardlink create copy C:\Users\u\.ssh\id_rsa",
        Dialect::Cmd,
    );
    let windows = windows();
    assert_protected(&windows, r"mklink /J k C:\Users\u\.ssh", Dialect::Cmd);
    assert_protected(
        &windows,
        r"New-Item -ItemType SymbolicLink -Path k -Target ~\.ssh",
        Dialect::PowerShell,
    );
    assert_clear(&linux, "ln -s ../shared/lib.rs src/lib.rs", Dialect::Posix);
    assert_clear(&linux, "ln -s /usr/bin/python3 bin/python", Dialect::Posix);
    assert_clear(
        &linux,
        "ln -sf /usr/lib/libfoo.so.1 lib/libfoo.so",
        Dialect::Posix,
    );
    assert_clear(
        &macos(),
        "ln -s /Applications/Tool.app tools/Tool.app",
        Dialect::Posix,
    );
    assert_clear(
        &windows,
        r#"mklink /D tools "C:\Program Files\Tool""#,
        Dialect::Cmd,
    );
}

#[test]
fn a_hard_link_to_a_credential_file_is_refused_and_other_hard_links_are_not() {
    let scratch = identity_scratch("links");
    let home = scratch.join("home");
    let work = scratch.join("work");
    let key = home.join(".ssh").join("id_rsa");
    std::fs::write(&key, "x").unwrap_or_else(|error| panic!("{error}"));
    let alias = work.join("alias");
    std::fs::hard_link(&key, &alias).unwrap_or_else(|error| panic!("{error}"));
    let store = work.join("store-file");
    std::fs::write(&store, "x").unwrap_or_else(|error| panic!("{error}"));
    let module = work.join("node_modules").join("index.js");
    std::fs::hard_link(&store, &module).unwrap_or_else(|error| panic!("{error}"));
    let env = Environment::new(
        std::env::consts::OS,
        home,
        HashMap::new(),
        Vec::new(),
        work.clone(),
    );
    let refused = protected(
        &env,
        &format!("echo x >> \"{}\"", alias.display()),
        Dialect::Posix,
    );
    let ordinary = protected(
        &env,
        &format!("echo x >> \"{}\"", module.display()),
        Dialect::Posix,
    );
    assert_eq!(refused, Some(Category::Credentials));
    assert_eq!(ordinary, None);
}

#[test]
fn an_exhausted_identity_budget_makes_multi_link_writes_unresolved() {
    let scratch = identity_scratch("budget");
    let store = scratch.join("home").join(".ssh").join("many");
    std::fs::create_dir_all(&store).unwrap_or_else(|error| panic!("{error}"));
    for index in 0..2100 {
        std::fs::write(store.join(format!("f{index}")), "x")
            .unwrap_or_else(|error| panic!("{error}"));
    }
    let original = scratch.join("work").join("original");
    std::fs::write(&original, "x").unwrap_or_else(|error| panic!("{error}"));
    let alias = scratch.join("work").join("alias");
    std::fs::hard_link(&original, &alias).unwrap_or_else(|error| panic!("{error}"));
    let env = Environment::new(
        std::env::consts::OS,
        scratch.join("home"),
        HashMap::new(),
        Vec::new(),
        scratch.join("work"),
    );
    let screened = verdict(
        &env,
        &format!("echo x >> \"{}\"", alias.display()),
        Dialect::Posix,
    );
    assert!(screened.unresolved.is_some(), "{screened:?}");
}

#[test]
fn writes_after_link_creating_commands_are_unresolved() {
    let linux = linux();
    for command in [
        "tar xf a.tar && echo x > d/f",
        "cp -a src dst && echo x > dst/f",
        "unzip a.zip && touch out/x",
        "patch -p1 < fix.diff && echo x > f",
    ] {
        unresolved(&linux, command, Dialect::Posix);
    }
    quiet(&linux, "git status && echo x > f", Dialect::Posix);
    quiet(&linux, "echo x > f && tar xf a.tar", Dialect::Posix);
}

#[test]
fn nested_writes_after_a_link_zone_are_checked() {
    let linux = linux();
    for command in [
        "(tar xf evil.tar && echo k >> s/authorized_keys)",
        "bash -c 'tar xf evil.tar && echo k >> s/authorized_keys'",
        "tar xf evil.tar; (echo k >> s/authorized_keys)",
        "(unzip evil.zip && echo k >> s/authorized_keys)",
        "sh -c 'unzip evil.zip && echo k >> s/authorized_keys'",
        "unzip evil.zip; (echo k >> s/authorized_keys)",
        "cp -r vendor/pkg out && echo k >> out/s/authorized_keys",
        "mv evil out && echo k >> out/s/x",
        "git clone https://example.com/r.git && echo k >> r/s/x",
    ] {
        unresolved_or_protected(&linux, command, Dialect::Posix);
    }
    let windows = windows();
    unresolved_or_protected(
        &windows,
        "Expand-Archive -destinationpath out a.zip; Set-Content out/x y",
        Dialect::PowerShell,
    );
}

#[test]
fn everyday_sequences_after_link_creators_are_quiet() {
    let linux = linux();
    for command in [
        "git checkout main && git merge feat && echo done > log.txt",
        "git checkout main && rm -rf build",
        "git pull && rm -rf node_modules && bun install",
        "unzip x.zip && rm x.zip",
        "tar -xzf deps.tgz -C vendor && ls vendor",
        "git clone x && cd x && bun install",
        "git clone x && rm -rf x/.github",
        "docker run -v $(pwd):/app node npm test",
    ] {
        quiet(&linux, command, Dialect::Posix);
    }
    assert_protected(
        &windows(),
        r"docker run -v $env:USERPROFILE\.ssh:/k alpine",
        Dialect::PowerShell,
    );
}
