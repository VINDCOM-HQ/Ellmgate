use super::*;

#[test]
fn classifies_known_posix_shells() {
    for shell in [
        "/bin/sh",
        "/bin/bash",
        "/usr/bin/zsh",
        "/bin/dash",
        "/bin/ksh",
    ] {
        assert!(matches!(classify(shell), ShellFamily::Posix), "{shell}");
    }
}

#[test]
fn classifies_cmd_and_powershell() {
    assert!(matches!(classify("cmd.exe"), ShellFamily::Cmd));
    assert!(matches!(
        classify(r"C:\Windows\System32\cmd.exe"),
        ShellFamily::Cmd
    ));
    assert!(matches!(
        classify("powershell.exe"),
        ShellFamily::PowerShell
    ));
    assert!(matches!(classify("pwsh"), ShellFamily::PowerShell));
}

#[test]
fn translates_an_msys_drive_path_to_a_native_windows_path() {
    assert_eq!(windows_path_from_shell("/d/tmp"), r"D:\tmp");
    assert_eq!(
        windows_path_from_shell("/c/Users/dev/My Project"),
        r"C:\Users\dev\My Project"
    );
}

#[test]
fn translates_a_bare_msys_drive_root() {
    assert_eq!(windows_path_from_shell("/c"), r"C:\");
    assert_eq!(windows_path_from_shell("/c/"), r"C:\");
}

#[test]
fn translates_a_cygwin_cygdrive_path() {
    assert_eq!(
        windows_path_from_shell("/cygdrive/e/work/repo"),
        r"E:\work\repo"
    );
    assert_eq!(windows_path_from_shell("/cygdrive/c"), r"C:\");
}

#[test]
fn translates_a_posix_style_unc_share() {
    assert_eq!(
        windows_path_from_shell("//server/share/team"),
        r"\\server\share\team"
    );
    assert_eq!(windows_path_from_shell("//localhost/c$"), r"\\localhost\c$");
}

#[test]
fn normalises_a_forward_slash_windows_path_reported_by_pwd_w() {
    assert_eq!(
        windows_path_from_shell("C:/Users/dev/AppData/Local/Temp"),
        r"C:\Users\dev\AppData\Local\Temp"
    );
    assert_eq!(windows_path_from_shell("d:"), r"D:\");
    assert_eq!(windows_path_from_shell("d:/"), r"D:\");
}

#[test]
fn leaves_native_windows_paths_unchanged() {
    assert_eq!(windows_path_from_shell(r"C:\Users\dev"), r"C:\Users\dev");
    assert_eq!(
        windows_path_from_shell(r"\\server\share\dir"),
        r"\\server\share\dir"
    );
    assert_eq!(
        windows_path_from_shell(r"\\?\C:\Users\dev"),
        r"\\?\C:\Users\dev"
    );
}

#[test]
fn leaves_paths_it_cannot_map_to_a_drive_unchanged() {
    assert_eq!(windows_path_from_shell("/usr/bin"), "/usr/bin");
    assert_eq!(windows_path_from_shell("/tmp"), "/tmp");
    assert_eq!(windows_path_from_shell("/cygdrive"), "/cygdrive");
    assert_eq!(windows_path_from_shell("/cygdrive/cc/x"), "/cygdrive/cc/x");
    assert_eq!(windows_path_from_shell("/1/foo"), "/1/foo");
    assert_eq!(windows_path_from_shell("/"), "/");
    assert_eq!(windows_path_from_shell("//"), "//");
    assert_eq!(windows_path_from_shell("relative/dir"), "relative/dir");
    assert_eq!(windows_path_from_shell("1:/x"), "1:/x");
    assert_eq!(windows_path_from_shell(""), "");
}

#[test]
fn translates_non_ascii_path_segments_intact() {
    assert_eq!(
        windows_path_from_shell("/c/Users/zoë/项目"),
        r"C:\Users\zoë\项目"
    );
    assert_eq!(windows_path_from_shell("/é/x"), "/é/x");
}

#[test]
fn native_path_from_shell_translates_only_on_windows() {
    let expected = if cfg!(target_os = "windows") {
        r"D:\tmp"
    } else {
        "/d/tmp"
    };
    assert_eq!(native_path_from_shell("/d/tmp"), expected);
    assert_eq!(native_path_from_shell("/usr/local/bin"), "/usr/local/bin");
}

#[test]
fn classifies_fish_nu_and_unknown_shells_separately() {
    assert_eq!(classify("/usr/bin/fish"), ShellFamily::Fish);
    assert_eq!(classify("nu"), ShellFamily::Nu);
    assert_eq!(classify("/bin/tcsh"), ShellFamily::Other);
    assert_eq!(
        classify(r"C:\Program Files\Git\bin\BASH.EXE"),
        ShellFamily::Posix
    );
}

fn probe() -> CwdProbe {
    CwdProbe::new().unwrap()
}

#[test]
fn every_probe_gets_a_fresh_unpredictable_nonce() {
    let first = probe();
    let second = probe();
    assert_ne!(first, second);
    assert_eq!(first.nonce.len(), 32);
    assert!(first.nonce.bytes().all(|byte| byte.is_ascii_hexdigit()));
}

#[test]
fn the_posix_wrapper_prefixes_a_trap_carrying_the_nonce() {
    let probe = probe();
    let wrapped = probe.wrap_posix("echo hi");
    assert!(wrapped.starts_with("trap '"), "{wrapped}");
    assert!(wrapped.contains(&probe.nonce), "{wrapped}");
    assert!(wrapped.ends_with("\necho hi"), "{wrapped}");
}

#[test]
fn the_posix_trap_asks_for_the_native_directory_only_on_windows() {
    let trap = probe().posix_trap_line();
    assert!(trap.ends_with("' EXIT"), "{trap}");
    assert_eq!(
        trap.contains("pwd -W"),
        cfg!(target_os = "windows"),
        "{trap}"
    );
    assert_eq!(
        trap.contains("\"$PWD\""),
        !cfg!(target_os = "windows"),
        "{trap}"
    );
}

#[test]
fn extraction_removes_only_the_probe_segment_and_keeps_later_output() {
    let probe = probe();
    let mut stdout = format!(
        "before\n{}/some/dir{}after\n",
        probe.open_marker(),
        probe.close_marker()
    );
    let expected = native_path_from_shell("/some/dir");
    assert_eq!(probe.extract(&mut stdout), Some(expected));
    assert_eq!(stdout, "before\nafter\n");
}

#[test]
fn a_marker_with_a_different_nonce_is_ignored_and_left_in_the_output() {
    let real = probe();
    let forged = probe();
    let original = format!("{}/forged{}", forged.open_marker(), forged.close_marker());
    let mut stdout = original.clone();
    assert_eq!(real.extract(&mut stdout), None);
    assert_eq!(stdout, original);
}

#[test]
fn the_last_genuine_probe_wins_over_earlier_lookalikes() {
    let probe = probe();
    let mut stdout = format!(
        "{o}/first{c}middle{o}/second{c}",
        o = probe.open_marker(),
        c = probe.close_marker()
    );
    assert_eq!(
        probe.extract(&mut stdout),
        Some(native_path_from_shell("/second"))
    );
    assert_eq!(
        stdout,
        format!(
            "{}/first{}middle",
            probe.open_marker(),
            probe.close_marker()
        )
    );
}

#[test]
fn extraction_handles_a_cmd_style_path_with_a_trailing_newline() {
    let probe = probe();
    let mut stdout = format!(
        "hello\r\n{}C:\\Users\\dev\r\n{}",
        probe.open_marker(),
        probe.close_marker()
    );
    assert_eq!(
        probe.extract(&mut stdout).as_deref(),
        Some("C:\\Users\\dev")
    );
    assert_eq!(stdout, "hello\r\n");
}

#[test]
fn extraction_returns_none_without_a_marker_or_for_an_empty_directory() {
    let probe = probe();
    let mut plain = String::from("plain output");
    assert_eq!(probe.extract(&mut plain), None);
    assert_eq!(plain, "plain output");
    let mut empty = format!("x{}{}", probe.open_marker(), probe.close_marker());
    assert_eq!(probe.extract(&mut empty), None);
}

#[test]
fn an_unterminated_marker_is_not_treated_as_a_probe() {
    let probe = probe();
    let mut stdout = format!("x{}/dir", probe.open_marker());
    let before = stdout.clone();
    assert_eq!(probe.extract(&mut stdout), None);
    assert_eq!(stdout, before);
}

#[test]
fn the_cmd_probe_reads_the_directory_at_run_time_and_restores_the_exit_code() {
    let wrapped = probe().wrap_cmd("cd sub").unwrap_or_default();
    assert!(wrapped.starts_with("cd sub& call set "), "{wrapped}");
    assert!(!wrapped.contains("%CD%"), "{wrapped}");
    assert!(
        wrapped.contains(&format!("call set {CMD_EXIT_CODE_VARIABLE}=%^errorlevel%")),
        "{wrapped}"
    );
    assert!(wrapped.contains("& cd&"), "{wrapped}");
    assert!(
        wrapped.ends_with(&format!("call exit %^{CMD_EXIT_CODE_VARIABLE}%")),
        "{wrapped}"
    );
}

#[test]
fn the_cmd_probe_is_omitted_when_an_unbalanced_quote_or_caret_would_swallow_it() {
    let probe = probe();
    assert_eq!(probe.wrap_cmd("echo \"unterminated"), None);
    assert_eq!(probe.wrap_cmd("echo continued ^"), None);
    assert!(probe.wrap_cmd("echo \"balanced\"").is_some());
}

#[test]
fn the_powershell_report_uses_the_file_system_provider_path_and_the_nonce() {
    let probe = probe();
    let statement = probe.powershell_report_statement();
    assert!(statement.contains("$PWD.ProviderPath"), "{statement}");
    assert!(statement.contains(&probe.nonce), "{statement}");
}
