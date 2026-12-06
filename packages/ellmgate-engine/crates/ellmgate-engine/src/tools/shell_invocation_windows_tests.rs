use super::*;

fn cmd() -> String {
    crate::tools::trusted_program::shell_program("cmd.exe").unwrap()
}

fn powershell() -> String {
    crate::tools::trusted_program::shell_program("powershell.exe").unwrap()
}

#[test]
fn the_shell_programs_resolve_to_absolute_system_paths() {
    for program in [cmd(), powershell()] {
        assert!(std::path::Path::new(&program).is_absolute(), "{program}");
        assert!(program.to_lowercase().contains("system32"), "{program}");
    }
}

#[test]
fn cmd_runs_quotes_and_carets_as_cmd_itself_would() {
    let ran = run(&cmd(), "echo \"a b\" ^& \"c&d\"", ShellProfile::Plain);
    assert_eq!(ran.stdout.trim_end(), "\"a b\" & \"c&d\"");
    assert_eq!(ran.code, Some(0));
}

#[test]
fn cmd_ignores_an_autorun_registry_hook_and_delayed_expansion() {
    let ran = run(&cmd(), "set X=1& echo !X!", ShellProfile::Plain);
    assert_eq!(ran.stdout.trim_end(), "!X!");
}

#[test]
fn cmd_reports_the_post_cd_directory_even_when_it_contains_operators() {
    let dir = scratch_dir("cmd a&b ^dir");
    let ran = run(
        &cmd(),
        &format!("cd /d \"{}\"", dir.display()),
        ShellProfile::Plain,
    );
    assert_eq!(ran.probed.map(std::path::PathBuf::from), Some(dir.clone()));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn cmd_keeps_the_exit_code_of_the_command() {
    let ran = run(&cmd(), "cmd /c exit 6", ShellProfile::Plain);
    assert_eq!(ran.code, Some(6));
    assert!(ran.probed.is_some());
}

#[test]
fn cmd_output_after_a_forged_marker_is_kept_and_the_forgery_ignored() {
    let ran = run(
        &cmd(),
        "echo \u{1e}0123456789abcdef0123456789abcdef\u{1e}C:\\forged\u{1e}/0123456789abcdef0123456789abcdef\u{1e}",
        ShellProfile::Plain,
    );
    assert!(ran.stdout.contains("C:\\forged"), "{}", ran.stdout);
    assert_ne!(ran.probed.as_deref(), Some("C:\\forged"));
}

#[test]
fn cmd_with_an_unbalanced_quote_runs_without_the_probe_instead_of_swallowing_it() {
    let ran = run(
        &cmd(),
        "echo \"unterminated & echo second",
        ShellProfile::Plain,
    );
    assert_eq!(ran.probed, None);
    assert!(
        ran.stdout.contains("unterminated & echo second"),
        "{}",
        ran.stdout
    );
}

#[test]
fn powershell_runs_dollar_signs_quotes_and_unicode_literally() {
    let ran = run(
        &powershell(),
        "Write-Output 'a $HOME \"q\" `n zoë'",
        ShellProfile::Plain,
    );
    assert_eq!(ran.stdout.trim_end(), "a $HOME \"q\" `n zoë");
    assert_eq!(ran.code, Some(0));
}

#[test]
fn powershell_reports_the_post_cd_directory_and_keeps_a_native_exit_code() {
    let dir = scratch_dir("ps a&b ^dir");
    let ran = run(
        &powershell(),
        &format!(
            "Set-Location -LiteralPath '{}'\ncmd /c exit 4",
            dir.display()
        ),
        ShellProfile::Plain,
    );
    assert_eq!(ran.code, Some(4));
    assert_eq!(ran.probed.map(std::path::PathBuf::from), Some(dir.clone()));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn powershell_reports_a_failed_cmdlet_as_exit_code_one() {
    let ran = run(
        &powershell(),
        "Get-Item -LiteralPath 'C:\\definitely-not-here-ellmgate'",
        ShellProfile::Plain,
    );
    assert_eq!(ran.code, Some(1));
}

#[test]
fn powershell_exit_inside_the_command_keeps_its_code_and_still_reports_the_directory() {
    let ran = run(&powershell(), "exit 9", ShellProfile::Plain);
    assert_eq!(ran.code, Some(9));
    assert!(ran.probed.is_some());
}

#[test]
fn a_powershell_trailing_backtick_or_open_here_string_cannot_swallow_the_probe() {
    for command in ["Write-Output x `", "@'\nnever closed"] {
        let ran = run(&powershell(), command, ShellProfile::Plain);
        assert_eq!(ran.code, Some(1), "{command:?}");
        assert_eq!(ran.probed, None, "{command:?}");
    }
}

#[test]
fn a_powershell_command_cannot_forge_the_probe_with_its_own_output() {
    let ran = run(
        &powershell(),
        "[Console]::Out.Write([char]30 + '0123456789abcdef0123456789abcdef' + [char]30 + 'C:\\forged' + [char]30 + '/0123456789abcdef0123456789abcdef' + [char]30)",
        ShellProfile::Plain,
    );
    assert_ne!(ran.probed.as_deref(), Some("C:\\forged"));
}

#[test]
fn a_direct_cmd_invocation_runs_the_command_as_cmd_itself_would() {
    let output = direct(&cmd(), "echo \"a b\" ^& \"c&d\" & exit 5")
        .unwrap()
        .std_command()
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim_end(),
        "\"a b\" & \"c&d\""
    );
    assert_eq!(output.status.code(), Some(5));
}

#[test]
fn git_bash_does_not_expand_a_response_file_glob_braces_or_tilde_in_the_command() {
    let dir = scratch_dir("msys-reparse");
    std::fs::write(dir.join("resp2"), "printf INJECTED").unwrap();
    std::fs::write(dir.join("file.txt"), "").unwrap();
    let shell = bash_shell();
    for command in [
        "@resp2",
        "printf$IFS'[%s]'$IFS'*'",
        "printf$IFS'[%s]'$IFS'{x,y}'",
        "printf$IFS'[%s]'$IFS'~'",
        "printf$IFS'[%s]'$IFS'a\"b'",
    ] {
        let ran = run_in(&shell, command, ShellProfile::Plain, &dir);
        assert!(
            !ran.stdout.contains("INJECTED"),
            "{command}: {}",
            ran.stdout
        );
        match command {
            "@resp2" => assert_eq!(ran.code, Some(127), "{command}"),
            "printf$IFS'[%s]'$IFS'*'" => assert_eq!(ran.stdout, "[*]"),
            "printf$IFS'[%s]'$IFS'{x,y}'" => assert_eq!(ran.stdout, "[{x,y}]"),
            "printf$IFS'[%s]'$IFS'~'" => assert_eq!(ran.stdout, "[~]"),
            _ => assert_eq!(ran.stdout, "[a\"b]"),
        }
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn cmd_does_not_run_a_program_planted_in_the_cwd_even_when_the_parent_never_set_the_guard() {
    let dir = scratch_dir("cmd-planted-program");
    std::fs::write(dir.join("ellmgateprobe.bat"), "@echo PLANTED-RAN\r\n").unwrap();
    let invocation = direct(&cmd(), "ellmgateprobe").unwrap();
    let mut command = invocation.std_command();
    command.env_clear();
    for key in ["SystemRoot", "PATH", "PATHEXT", "ComSpec"] {
        if let Some(value) = std::env::var_os(key) {
            command.env(key, value);
        }
    }
    command.envs(invocation.env.iter().map(|(key, value)| (key, value)));
    let output = command.current_dir(&dir).output().unwrap();
    assert!(
        !String::from_utf8_lossy(&output.stdout).contains("PLANTED-RAN"),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    assert_ne!(output.status.code(), Some(0));
    let _ = std::fs::remove_dir_all(dir);
}
