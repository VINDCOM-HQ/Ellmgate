use super::*;

fn fixture(label: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-trusted-program-{label}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dunce::canonicalize(dir).unwrap()
}

fn planted(dir: &Path, name: &str) -> PathBuf {
    let file = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    std::fs::write(&file, b"planted").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    file
}

#[test]
fn relative_path_entries_are_never_searched() {
    let dir = fixture("relative");
    planted(&dir, "ellmgate-planted-tool");
    let relative = std::env::join_paths([PathBuf::from("."), PathBuf::from("bin")]).unwrap();
    assert_eq!(find_in("ellmgate-planted-tool", &relative), None);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_absolute_path_entry_is_searched_and_returns_an_absolute_path() {
    let dir = fixture("absolute");
    let expected = planted(&dir, "ellmgate-trusted-tool");
    let search = std::env::join_paths([PathBuf::from("."), dir.clone()]).unwrap();
    let found = find_in("ellmgate-trusted-tool", &search).unwrap();
    assert!(found.is_absolute());
    assert_eq!(
        dunce::canonicalize(found).unwrap(),
        dunce::canonicalize(expected).unwrap()
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_relative_program_path_is_refused() {
    let search = std::env::var_os("PATH").unwrap_or_default();
    assert_eq!(find_in("./tool", &search), None);
    assert_eq!(find_in("sub/tool", &search), None);
}

#[test]
fn shells_resolve_to_absolute_programs() {
    let shell = crate::shell_cwd_probe::test_support::bash_shell();
    let resolved = shell_program(&shell).unwrap();
    assert!(Path::new(&resolved).is_absolute(), "{resolved}");
    assert!(shell_program("ellmgate-no-such-shell").is_err());
}

#[test]
fn a_missing_program_is_a_not_found_error_rather_than_a_bare_name_lookup() {
    let error = command("ellmgate-no-such-program")
        .err()
        .map(|error| error.kind());
    assert_eq!(error, Some(std::io::ErrorKind::NotFound));
}

#[cfg(target_os = "windows")]
#[test]
fn windows_cmd_and_powershell_come_from_system32_even_if_planted_in_the_cwd() {
    for name in ["cmd.exe", "powershell.exe", "cmd", "powershell"] {
        let resolved = shell_program(name).unwrap();
        assert!(
            resolved.to_lowercase().contains("system32"),
            "{name}: {resolved}"
        );
    }
}

#[test]
fn git_runs_with_fsmonitor_and_hooks_disabled_and_without_engine_variables() {
    let Ok(git) = git_command() else {
        return;
    };
    let args: Vec<String> = git
        .get_args()
        .map(|arg| arg.to_string_lossy().into_owned())
        .collect();
    assert!(
        args.windows(2)
            .any(|pair| pair == ["-c", "core.fsmonitor=false"])
    );
    assert!(args.iter().any(|arg| arg.starts_with("core.hooksPath=")));
    assert!(
        args.windows(2)
            .any(|pair| pair == ["-c", "protocol.file.allow=user"])
    );
}

#[test]
fn a_repository_post_checkout_hook_never_runs_for_engine_git_calls() {
    let Ok(_) = git_command() else {
        return;
    };
    let repo = fixture("git-hook");
    let run = |args: &[&str]| {
        git_command()
            .unwrap()
            .args(args)
            .current_dir(&repo)
            .output()
            .unwrap()
    };
    run(&["init", "-q"]);
    run(&[
        "-c",
        "user.email=t@e.st",
        "-c",
        "user.name=t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x",
    ]);
    let hooks = repo.join(".git").join("hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let marker = repo.join("hook-ran");
    std::fs::write(
        hooks.join("post-checkout"),
        format!(
            "#!/bin/sh\necho ran > '{}'\n",
            marker.to_string_lossy().replace('\\', "/")
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(
            hooks.join("post-checkout"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
    }
    run(&["checkout", "-q", "-b", "other"]);
    assert!(
        !marker.exists(),
        "a repository hook ran during an engine git call"
    );
    let _ = std::fs::remove_dir_all(repo);
}

fn marked_posix(dir: &Path, library: &str) {
    std::fs::write(dir.join(library), b"runtime").unwrap();
}

#[test]
fn off_windows_git_is_the_first_absolute_path_entry() {
    let first = fixture("git-off-windows-first");
    let second = fixture("git-off-windows-second");
    let expected = planted(&first, "git");
    planted(&second, "git");
    marked_posix(&first, "msys-2.0.dll");
    let search = std::env::join_paths([first.clone(), second.clone()]).unwrap();
    assert_eq!(
        git_program_in(&search, false).map(|found| dunce::canonicalize(found).unwrap()),
        Some(dunce::canonicalize(expected).unwrap())
    );
    let _ = std::fs::remove_dir_all(first);
    let _ = std::fs::remove_dir_all(second);
}

#[test]
fn on_windows_a_native_git_later_on_path_is_preferred_over_an_msys_or_cygwin_git() {
    for library in ["msys-2.0.dll", "msys-1.0.dll", "cygwin1.dll"] {
        let posix = fixture("git-posix");
        let relative = fixture("git-relative");
        let native = fixture("git-native");
        planted(&posix, "git");
        marked_posix(&posix, library);
        planted(&relative, "git");
        let expected = planted(&native, "git");
        let search =
            std::env::join_paths([posix.clone(), PathBuf::from("relative-bin"), native.clone()])
                .unwrap();
        assert_eq!(
            git_program_in(&search, true).map(|found| dunce::canonicalize(found).unwrap()),
            Some(dunce::canonicalize(&expected).unwrap()),
            "{library}"
        );
        for dir in [posix, relative, native] {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

#[test]
fn on_windows_an_msys_git_is_still_used_when_it_is_the_only_git() {
    let posix = fixture("git-only-posix");
    let expected = planted(&posix, "git");
    marked_posix(&posix, "msys-2.0.dll");
    let search = std::env::join_paths([PathBuf::from("."), posix.clone()]).unwrap();
    assert_eq!(
        git_program_in(&search, true).map(|found| dunce::canonicalize(found).unwrap()),
        Some(dunce::canonicalize(expected).unwrap())
    );
    let _ = std::fs::remove_dir_all(posix);
}

#[test]
fn git_is_never_found_through_relative_path_entries() {
    let relative = std::env::join_paths([PathBuf::from("."), PathBuf::from("bin")]).unwrap();
    assert_eq!(git_program_in(&relative, true), None);
    assert_eq!(git_program_in(&relative, false), None);
}

#[test]
fn a_scoped_git_program_is_used_and_carried_into_blocking_work() {
    let dir = fixture("git-scope");
    let fake = planted(&dir, "ellmgate-scoped-git");
    let _scope = GitProgramScope::enter(&fake);
    let program = |git: std::process::Command| PathBuf::from(git.get_program());
    assert_eq!(git_command().map(program).ok(), Some(fake.clone()));
    let carried = std::thread::spawn(carried(move || git_command().map(program).ok()))
        .join()
        .unwrap();
    assert_eq!(carried, Some(fake));
    let _ = std::fs::remove_dir_all(dir);
}
