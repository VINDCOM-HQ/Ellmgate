use super::*;

#[test]
fn only_absolute_segments_make_a_usable_search_path() {
    assert_eq!(
        validated_unix_search_path("/opt/homebrew/bin:/usr/bin:/bin").as_deref(),
        Some("/opt/homebrew/bin:/usr/bin:/bin")
    );
    for refused in [
        "",
        "/usr/bin::/bin",
        ":/usr/bin",
        "/usr/bin:",
        "/usr/bin:relative/bin",
        "/usr/bin:.",
        "/usr/bin:~/bin",
        "/usr/bin\n/bin",
    ] {
        assert_eq!(validated_unix_search_path(refused), None, "{refused:?}");
    }
    assert_eq!(
        validated_unix_search_path(&format!("/{}", "a".repeat(40_000))),
        None
    );
}

#[test]
fn the_marked_line_is_found_among_profile_noise() {
    let output = format!(
        "Welcome to the shell\nPATH=/tmp/decoy\n\n{SEARCH_PATH_MARKER}/opt/homebrew/bin:/usr/bin\n"
    );
    assert_eq!(
        search_path_from_output(output.as_bytes()).as_deref(),
        Some("/opt/homebrew/bin:/usr/bin")
    );
    let unusable = format!("{SEARCH_PATH_MARKER}/usr/bin::relative\n");
    assert_eq!(search_path_from_output(unusable.as_bytes()), None);
    assert_eq!(search_path_from_output(b"no marker here\n"), None);
}

#[test]
fn reading_stops_once_the_marked_line_is_complete() {
    assert!(!has_complete_marker_line(b"noise\n"));
    let partial = format!("noise\n{SEARCH_PATH_MARKER}/usr/bin");
    assert!(!has_complete_marker_line(partial.as_bytes()));
    let complete = format!("noise\n{SEARCH_PATH_MARKER}/usr/bin\n");
    assert!(has_complete_marker_line(complete.as_bytes()));
}

#[test]
fn the_printed_command_reports_only_path() {
    let command = print_search_path_command();
    assert!(command.starts_with("printf "), "{command}");
    assert!(command.contains(SEARCH_PATH_MARKER), "{command}");
    assert!(command.ends_with("\"$PATH\""), "{command}");
}

#[test]
fn a_failed_read_falls_back_to_the_system_search_path() {
    assert_eq!(
        fallback_search_path(Some("/usr/local/bin:/usr/bin")),
        "/usr/local/bin:/usr/bin"
    );
    assert_eq!(
        fallback_search_path(Some("relative:/usr/bin")),
        SYSTEM_SEARCH_PATH
    );
    assert_eq!(fallback_search_path(None), SYSTEM_SEARCH_PATH);
}

#[cfg(unix)]
mod unix {
    use std::path::PathBuf;
    use std::time::Duration;

    use super::*;

    fn fake_shell(label: &str, body: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-login-shell-{label}-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("dir");
        let shell = dir.join("shell");
        crate::test_executable::install_executable_out_of_process(
            &shell,
            &format!("#!/bin/sh\n{body}\n"),
        );
        shell
    }

    #[test]
    fn the_login_shell_path_is_read_from_the_marked_line() {
        let shell = fake_shell(
            "ok",
            &format!("echo noise\nprintf '\\n{SEARCH_PATH_MARKER}/opt/tools/bin:%s\\n' \"$PATH\""),
        );
        let path = run_login_shell(&shell, &[], Duration::from_secs(5)).expect("path");
        assert_eq!(path, format!("/opt/tools/bin:{SYSTEM_SEARCH_PATH}"));
    }

    #[test]
    fn a_shell_that_hangs_times_out() {
        let shell = fake_shell("hang", "sleep 30");
        let error = run_login_shell(&shell, &[], Duration::from_millis(300)).expect_err("timeout");
        assert!(error.to_string().contains("did not finish"), "{error}");
    }

    #[test]
    fn a_background_job_holding_stdout_open_does_not_cost_the_timeout() {
        let shell = fake_shell(
            "background",
            &format!("sleep 30 &\nprintf '\\n{SEARCH_PATH_MARKER}/opt/tools/bin\\n'"),
        );
        let started = std::time::Instant::now();
        let path = run_login_shell(&shell, &[], Duration::from_secs(20)).expect("path");
        assert_eq!(path, "/opt/tools/bin");
        assert!(started.elapsed() < Duration::from_secs(10));
    }

    #[test]
    fn a_shell_that_prints_no_usable_path_fails() {
        let shell = fake_shell("bad", &format!("printf '{SEARCH_PATH_MARKER}relative\\n'"));
        assert!(run_login_shell(&shell, &[], Duration::from_secs(5)).is_err());
    }
}
