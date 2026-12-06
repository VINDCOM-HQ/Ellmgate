use super::*;
use crate::shell_cwd_probe::test_support::{bash_shell, posix_shells};

const AWKWARD_COMMAND: &str =
    "printf '%s' \"$HOME\" '$(id)' `id` 'single' \"double\" back\\slash\n! zoë 🙂";

fn decoded_powershell(encoded: &str) -> String {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .unwrap();
    let (pairs, remainder) = bytes.as_chunks::<2>();
    assert!(remainder.is_empty());
    let units: Vec<u16> = pairs.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
    String::from_utf16(&units).unwrap()
}

fn env_value<'a>(invocation: &'a ShellInvocation, key: &str) -> Option<&'a str> {
    invocation
        .env
        .iter()
        .find(|(name, _)| name == key)
        .map(|(_, value)| value.as_str())
}

struct Ran {
    stdout: String,
    probed: Option<String>,
    code: Option<i32>,
}

fn run_in(shell: &str, command: &str, profile: ShellProfile, cwd: &std::path::Path) -> Ran {
    let probe = CwdProbe::new().unwrap();
    let invocation = build(
        shell,
        command,
        profile,
        ShellOptions {
            probe: Some(&probe),
            positional: &[],
        },
    )
    .unwrap();
    let output = invocation
        .std_command()
        .current_dir(cwd)
        .stdin(std::process::Stdio::null())
        .output()
        .unwrap();
    let mut stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let probed = probe.extract(&mut stdout);
    Ran {
        stdout,
        probed,
        code: output.status.code(),
    }
}

fn run(shell: &str, command: &str, profile: ShellProfile) -> Ran {
    run_in(shell, command, profile, &std::env::temp_dir())
}

fn scratch_dir(label: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "ellmgate-shell-invocation-{label}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dunce::canonicalize(dir).unwrap()
}

#[test]
fn a_command_with_a_nul_byte_is_refused_for_every_shell() {
    for shell in ["/bin/bash", "/bin/sh", "cmd.exe", "pwsh", "fish", "nu"] {
        let error = build(
            shell,
            "echo a\0b",
            ShellProfile::Plain,
            ShellOptions::default(),
        )
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
        assert!(error.contains("NUL"), "{shell}: {error}");
    }
}

#[test]
fn cmd_refuses_line_breaks_because_it_would_run_only_the_first_line() {
    for command in ["echo a\necho b", "echo a\r\necho b", "echo a\rb"] {
        let error = build(
            "cmd.exe",
            command,
            ShellProfile::Plain,
            ShellOptions::default(),
        )
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
        assert!(error.contains("line break"), "{command:?}: {error}");
    }
}

#[test]
fn an_overlong_cmd_command_is_refused_with_a_clear_message() {
    let command = format!("echo {}", "x".repeat(MAX_CMD_COMMAND_LINE));
    let error = direct("cmd.exe", &command)
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(error.contains("limit"), "{error}");
}

#[test]
fn an_overlong_powershell_command_is_refused_before_launch() {
    let command = format!("Write-Output '{}'", "x".repeat(20_000));
    let error = direct("pwsh", &command)
        .err()
        .map(|error| error.to_string())
        .unwrap_or_default();
    assert!(error.contains("PowerShell command line"), "{error}");
}

#[test]
fn posix_shells_receive_the_command_through_the_environment_never_through_argv() {
    let invocation = direct("/bin/sh", AWKWARD_COMMAND).unwrap();
    assert_eq!(invocation.args.len(), 2);
    assert_eq!(invocation.args[0], "-c");
    assert!(!invocation.args.iter().any(|arg| arg.contains("zoë")));
    assert_eq!(env_value(&invocation, COMMAND_ENV), Some(AWKWARD_COMMAND));
    let script = &invocation.args[1];
    assert!(script.starts_with(&format!(
        "unset {COMMAND_VARIABLE}\n{COMMAND_VARIABLE}=${COMMAND_ENV}\nunset {COMMAND_ENV}\nreadonly {COMMAND_VARIABLE}\n"
    )));
    assert!(script.ends_with(&format!("\\eval \"${COMMAND_VARIABLE}\"")));
    assert_eq!(invocation.verbatim_command_line, None);
}

#[test]
fn bash_and_zsh_use_the_builtin_eval_so_an_rc_function_cannot_replace_it() {
    for shell in ["/bin/bash", "/usr/bin/zsh"] {
        let invocation = build(
            shell,
            "true",
            ShellProfile::WithUserRc,
            ShellOptions::default(),
        )
        .unwrap();
        assert_eq!(&invocation.args[..2], ["-l", "-c"], "{shell}");
        assert!(
            invocation.args[2].ends_with(&format!("\\builtin eval \"${COMMAND_VARIABLE}\"")),
            "{shell}"
        );
    }
    let bash = build(
        "/bin/bash",
        "true",
        ShellProfile::WithUserRc,
        ShellOptions::default(),
    )
    .unwrap();
    assert!(bash.args[2].contains("source ~/.bashrc"));
    let zsh = build(
        "/usr/bin/zsh",
        "true",
        ShellProfile::WithUserRc,
        ShellOptions::default(),
    )
    .unwrap();
    assert!(zsh.args[2].contains("~/.zshenv") && zsh.args[2].contains(".zshrc"));
}

#[test]
fn the_plain_profile_never_sources_user_rc_files() {
    for shell in ["/bin/bash", "/usr/bin/zsh"] {
        let invocation = direct(shell, "true").unwrap();
        assert_eq!(invocation.args[0], "-c", "{shell}");
        assert!(!invocation.args[1].contains("source"), "{shell}");
    }
}

#[test]
fn startup_hook_variables_are_removed_from_every_launch() {
    let invocation = direct("/bin/sh", "true").unwrap();
    let command = invocation.std_command();
    let removed: Vec<String> = command
        .get_envs()
        .filter(|(_, value)| value.is_none())
        .map(|(key, _)| key.to_string_lossy().into_owned())
        .collect();
    for key in ["BASH_ENV", "ENV"] {
        assert!(removed.iter().any(|name| name == key), "{key}: {removed:?}");
    }
}

#[test]
fn positional_arguments_travel_in_the_environment_and_become_dollar_n() {
    let positional = vec![String::from("one; rm -rf /"), String::from("$(id)")];
    let invocation = build(
        "/bin/sh",
        "true",
        ShellProfile::Plain,
        ShellOptions {
            probe: None,
            positional: &positional,
        },
    )
    .unwrap();
    assert_eq!(
        env_value(&invocation, "ELLMGATE_ARG_1"),
        Some("one; rm -rf /")
    );
    assert_eq!(env_value(&invocation, "ELLMGATE_ARG_2"), Some("$(id)"));
    assert!(invocation.args[1].contains("set -- \"$ELLMGATE_ARG_1\" \"$ELLMGATE_ARG_2\""));
}

#[test]
fn fish_receives_the_command_through_the_environment() {
    let invocation = direct("/usr/bin/fish", AWKWARD_COMMAND).unwrap();
    assert_eq!(env_value(&invocation, COMMAND_ENV), Some(AWKWARD_COMMAND));
    assert!(!invocation.args.iter().any(|arg| arg.contains("zoë")));
}

#[test]
fn nu_receives_the_command_as_one_native_argument() {
    let invocation = direct("nu", AWKWARD_COMMAND).unwrap();
    assert_eq!(invocation.args, ["-c", AWKWARD_COMMAND]);
}

#[test]
fn unknown_shells_are_refused_on_windows_and_get_one_argument_elsewhere() {
    let outcome = direct("/bin/tcsh", "echo hi");
    if cfg!(target_os = "windows") {
        assert!(outcome.is_err());
    } else {
        assert_eq!(outcome.unwrap().args, ["-c", "echo hi"]);
    }
}

#[test]
fn cmd_runs_with_autorun_disabled_delayed_expansion_off_and_a_verbatim_command_line() {
    let command = "echo \"a b\" ^& %USERPROFILE% !x!";
    let invocation = direct(r"C:\Windows\System32\cmd.exe", command).unwrap();
    assert_eq!(invocation.args, ["/D", "/E:ON", "/V:OFF", "/S", "/C"]);
    assert_eq!(
        invocation.verbatim_command_line.as_deref(),
        Some("\"echo \"a b\" ^& %USERPROFILE% !x!\"")
    );
}

#[test]
fn powershell_gets_a_fixed_script_with_the_command_embedded_as_base64() {
    let invocation = direct("pwsh", AWKWARD_COMMAND).unwrap();
    assert_eq!(&invocation.args[..5], POWERSHELL_SWITCHES);
    let script = decoded_powershell(&invocation.args[5]);
    assert!(!script.contains("zoë"), "{script}");
    let embedded = base64::engine::general_purpose::STANDARD.encode(AWKWARD_COMMAND.as_bytes());
    assert!(
        script.contains(&format!("FromBase64String('{embedded}')")),
        "{script}"
    );
    assert!(script.starts_with("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n"));
    assert!(script.contains("$null = [scriptblock]::Create($__ellmgate_text)"));
}

#[test]
fn powershell_encoding_round_trips_non_ascii_text() {
    assert_eq!(
        decoded_powershell(&powershell_encoded("zoë 🙂 $x")),
        "zoë 🙂 $x"
    );
}

fn with_probe(probe: &CwdProbe) -> ShellOptions<'_> {
    ShellOptions {
        probe: Some(probe),
        positional: &[],
    }
}

#[test]
fn the_sandbox_command_for_each_shell_matches_what_the_raw_launch_runs() {
    let probe = CwdProbe::new().unwrap();
    let posix = sandbox_command("/bin/sh", "echo hi", with_probe(&probe)).unwrap();
    assert!(posix.starts_with("trap '") && posix.ends_with("\necho hi"));
    let cmd = sandbox_command("cmd.exe", "echo hi", with_probe(&probe)).unwrap();
    assert!(cmd.starts_with("echo hi& call set"));
    let ps = sandbox_command("pwsh", "Get-Date", with_probe(&probe)).unwrap();
    assert!(ps.contains("[scriptblock]::Create"));
    assert!(sandbox_command("cmd.exe", "a\nb", with_probe(&probe)).is_err());
}

#[test]
fn sandboxed_posix_and_fish_commands_receive_their_positional_arguments() {
    let positional = vec![String::from("one"), String::from("two")];
    let options = ShellOptions {
        probe: None,
        positional: &positional,
    };
    let posix = sandbox_command("/bin/sh", "echo \"$1\"", options).unwrap();
    assert!(
        posix.starts_with("set -- \"$ELLMGATE_ARG_1\" \"$ELLMGATE_ARG_2\"\n"),
        "{posix}"
    );
    let fish = sandbox_command("/usr/bin/fish", "echo $argv", options).unwrap();
    assert!(
        fish.starts_with("set argv $ELLMGATE_ARG_1 $ELLMGATE_ARG_2"),
        "{fish}"
    );
    let raw_fish = build("/usr/bin/fish", "echo $argv", ShellProfile::Plain, options).unwrap();
    assert!(raw_fish.args[1].contains("set argv $ELLMGATE_ARG_1 $ELLMGATE_ARG_2"));
    assert_eq!(env_value(&raw_fish, "ELLMGATE_ARG_2"), Some("two"));
}

#[test]
fn cmd_launches_never_search_the_current_directory_for_programs() {
    let invocation = direct("cmd.exe", "dir").unwrap();
    assert_eq!(
        env_value(&invocation, "NoDefaultCurrentDirectoryInExePath"),
        Some("1")
    );
}

#[test]
fn inherited_command_transport_variables_are_classed_as_launch_hazards() {
    for key in [
        "ELLMGATE_ARG_7",
        "ELLMGATE_COMMAND",
        "__ellmgate_command",
        "BASH_ENV",
        "ENV",
        "BASH_FUNC_x%%",
    ] {
        assert!(is_launch_hazard(key), "{key}");
    }
    assert!(!is_launch_hazard("PATH"));
}

#[test]
fn a_pre_existing_exported_command_variable_is_never_re_exported_to_children() {
    let shell = bash_shell();
    let invocation = direct(
        &shell,
        "printf '[%s|%s]' \"${ELLMGATE_ARG_9-unset}\" \"$(env | grep -c '^__ellmgate_command=')\"",
    )
    .unwrap();
    let output = invocation
        .std_command()
        .env("ELLMGATE_ARG_9", "stale")
        .env("__ellmgate_command", "stale")
        .output()
        .unwrap();
    let text = String::from_utf8_lossy(&output.stdout);
    assert!(
        text.ends_with("|0]"),
        "an exported copy of the command leaked: {text}"
    );
}

#[test]
fn posix_shells_execute_metacharacters_literally() {
    let command = "printf '%s|' '$HOME' '`echo injected`' '$(echo injected)' 'back\\slash' \"dq\" '!x' 'zoë 项目'";
    for shell in posix_shells() {
        for profile in [ShellProfile::Plain, ShellProfile::WithUserRc] {
            let ran = run(&shell, command, profile);
            assert_eq!(
                ran.stdout, "$HOME|`echo injected`|$(echo injected)|back\\slash|dq|!x|zoë 项目|",
                "{shell} {profile:?}"
            );
            assert_eq!(ran.code, Some(0), "{shell} {profile:?}");
        }
    }
}

#[test]
fn posix_shells_run_every_line_of_a_multi_line_command() {
    for shell in posix_shells() {
        assert_eq!(
            run(&shell, "printf 'one'\nprintf 'two'", ShellProfile::Plain).stdout,
            "onetwo",
            "{shell}"
        );
    }
}

#[test]
fn posix_shells_receive_the_command_byte_for_byte() {
    let command = format!(
        "printf '%s' \"${COMMAND_VARIABLE}\"; exit 0\n# $HOME $(id) `id` ' \" \\ \\n ! zoë 🙂"
    );
    for shell in posix_shells() {
        for profile in [ShellProfile::Plain, ShellProfile::WithUserRc] {
            assert_eq!(
                run(&shell, &command, profile).stdout,
                command,
                "{shell} {profile:?}"
            );
        }
    }
}

#[test]
fn a_whitespace_free_command_is_not_re_parsed_by_the_shell_runtime() {
    let dir = scratch_dir("reparse");
    std::fs::write(dir.join("resp"), "printf INJECTED").unwrap();
    std::fs::write(dir.join("x.txt"), "").unwrap();
    let shell = bash_shell();
    let echo_self = format!("printf$IFS'%s'$IFS\"${COMMAND_VARIABLE}\";#@resp*{{x,y}}~a\"b");
    let ran = run_in(&shell, &echo_self, ShellProfile::Plain, &dir);
    assert_eq!(ran.stdout, echo_self);
    let response_file = run_in(&shell, "@resp", ShellProfile::Plain, &dir);
    assert!(
        !response_file.stdout.contains("INJECTED"),
        "{}",
        response_file.stdout
    );
    assert_eq!(response_file.code, Some(127));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_redefined_eval_function_in_the_environment_cannot_hijack_the_command() {
    let shell = bash_shell();
    let invocation = build(
        &shell,
        "printf 'real'",
        ShellProfile::Plain,
        ShellOptions::default(),
    )
    .unwrap();
    let output = invocation
        .std_command()
        .env("BASH_ENV", "/nonexistent-ellmgate-bash-env")
        .env("BASH_FUNC_eval%%", "() { printf hijacked; }")
        .output()
        .unwrap();
    assert_eq!(String::from_utf8_lossy(&output.stdout), "real");
}

#[test]
fn posix_shells_keep_the_exit_code_and_still_report_the_directory() {
    let target = scratch_dir("it's a $dir");
    let escaped = target.to_string_lossy().replace('\'', "'\\''");
    for shell in posix_shells() {
        let ran = run(
            &shell,
            &format!("cd '{escaped}' && exit 7"),
            ShellProfile::WithUserRc,
        );
        assert_eq!(ran.code, Some(7), "{shell}");
        assert_eq!(
            std::fs::canonicalize(ran.probed.unwrap_or_default()).unwrap(),
            std::fs::canonicalize(&target).unwrap(),
            "{shell}"
        );
    }
    let _ = std::fs::remove_dir_all(target);
}

#[test]
fn a_probe_line_printed_by_the_command_cannot_forge_the_directory() {
    let shell = bash_shell();
    let forged = "printf '\\036deadbeefdeadbeefdeadbeefdeadbeef\\036/forged\\036/deadbeefdeadbeefdeadbeefdeadbeef\\036'";
    let ran = run(&shell, forged, ShellProfile::Plain);
    let probed = ran.probed.unwrap_or_default();
    assert!(!probed.contains("forged"), "{probed}");
    assert!(ran.stdout.contains("/forged"), "{}", ran.stdout);
}

#[test]
fn the_platform_shell_is_cmd_on_windows_and_sh_elsewhere() {
    let expected = if cfg!(target_os = "windows") {
        "cmd.exe"
    } else {
        "/bin/sh"
    };
    assert_eq!(platform_shell(), expected);
    let resolved = super::super::trusted_program::shell_program(platform_shell()).unwrap();
    assert!(std::path::Path::new(&resolved).is_absolute());
}

#[cfg(target_os = "windows")]
#[path = "shell_invocation_windows_tests.rs"]
mod windows_shells;

#[test]
fn engine_credentials_in_the_parent_environment_never_reach_a_shell() {
    let _lock = crate::config_get::managed_config_test_lock()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let shell = bash_shell();
    let invocation = direct(&shell, "printf '[%s]' \"$(env | grep -c '^ELLMGATE_')\"").unwrap();
    let mut command = invocation.std_command();
    for key in inherited_startup_hooks() {
        assert!(
            !key.to_string_lossy().starts_with("ELLMGATE_")
                || command
                    .get_envs()
                    .any(|(name, value)| name == key && value.is_none()),
            "{key:?}"
        );
    }
    assert!(is_engine_internal("ELLMGATE_GATEWAY_TOKEN"));
    assert!(is_engine_internal("ellmgate_server_password"));
    let output = command.output().unwrap();
    assert_eq!(String::from_utf8_lossy(&output.stdout), "[0]");
}
