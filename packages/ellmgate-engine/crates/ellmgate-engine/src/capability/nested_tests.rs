use base64::Engine;

use super::test_support::{analysed, analysed_with_scripts, analysed_with_untrusted_scripts, has};
use super::{Capability, Dialect};

fn encoded(script: &str) -> String {
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

#[test]
fn nested_shells_are_analysed_in_their_own_dialect_from_every_shell() {
    let encoded_delete = encoded("Remove-Item -Recurse C:\\work\\build");
    let nested = [
        "bash -c 'rm -rf build'",
        "sh -c \"rm x\"",
        "zsh -c 'rm x'",
        "fish -c 'rm x'",
        "dash -c 'rm x'",
        "bash -lc 'rm x'",
        "/bin/bash -c 'rm x'",
        "env bash -c 'rm x'",
        "sudo sh -c 'rm x'",
        "bash -c \"sh -c 'rm x'\"",
        "powershell -Command \"Remove-Item x\"",
        "powershell.exe -NoProfile -NonInteractive -Command Remove-Item x",
        "pwsh -c 'Remove-Item x'",
        "pwsh -NoLogo -Command { Remove-Item x }",
        "powershell -ExecutionPolicy Bypass -Command \"del x\"",
        "powershell \"Remove-Item x\"",
        "cmd /c del x",
        "cmd.exe /C \"del x\"",
        "cmd /s /c \"del x & echo done\"",
        "cmd /k rd /s /q build",
        "wsl rm -rf /mnt/c/work/build",
        "wsl -e rm x",
        "wsl -- bash -c 'rm x'",
        "busybox rm x",
        "script -qc 'rm x' /dev/null",
        "watch -n 1 'rm x'",
    ];
    for dialect in [Dialect::Posix, Dialect::PowerShell, Dialect::Cmd] {
        for command in nested {
            let command = if dialect == Dialect::Cmd {
                command.replace('\'', "\"")
            } else {
                command.to_string()
            };
            assert!(
                has(dialect, &command, Capability::FileDelete),
                "{dialect:?}: {command}"
            );
        }
        for flag in ["-EncodedCommand", "-enc", "-e", "-ec", "-EncodedC"] {
            let command = format!("powershell {flag} {encoded_delete}");
            assert!(
                has(dialect, &command, Capability::FileDelete),
                "{dialect:?}: {command}"
            );
            let command = format!("pwsh -NoProfile {flag} {encoded_delete}");
            assert!(
                has(dialect, &command, Capability::FileDelete),
                "{dialect:?}: {command}"
            );
        }
    }
}

#[test]
fn an_undecodable_encoded_command_cannot_be_understood() {
    assert!(analysed(Dialect::Posix, "powershell -EncodedCommand !!!notbase64").indeterminate);
    assert!(analysed(Dialect::PowerShell, "pwsh -enc $payload").indeterminate);
}

#[test]
fn start_process_runs_its_target_through_the_matching_dialect() {
    for command in [
        "Start-Process cmd -ArgumentList '/c del x'",
        "Start-Process -FilePath cmd.exe -ArgumentList '/c','del x'",
        "Start-Process powershell -ArgumentList '-Command Remove-Item x'",
        "start cmd '/c del x'",
        "saps pwsh '-c Remove-Item x'",
        "Start-Process -FilePath rm -ArgumentList x",
    ] {
        assert!(
            has(Dialect::PowerShell, command, Capability::FileDelete),
            "{command}"
        );
    }
    assert!(has(
        Dialect::Cmd,
        "start \"\" /b cmd /c del x",
        Capability::FileDelete
    ));
    assert!(has(
        Dialect::Cmd,
        "start /wait powershell -Command Remove-Item x",
        Capability::FileDelete
    ));
    assert!(analysed(Dialect::PowerShell, "Start-Process $exe").indeterminate);
}

#[test]
fn scripts_on_disk_are_read_and_analysed_in_their_dialect() {
    let scripts = [
        ("cleanup.sh", "#!/bin/sh\nrm -rf build\n"),
        ("./cleanup.sh", "#!/bin/sh\nrm -rf build\n"),
        ("tools/run", "#!/usr/bin/env bash\nrm x\n"),
        ("clean.ps1", "Remove-Item -Recurse build\n"),
        ("./clean.ps1", "Remove-Item -Recurse build\n"),
        (".\\clean.ps1", "Remove-Item -Recurse build\n"),
        ("clean.bat", "@echo off\r\ndel /q build\\*\r\n"),
        ("clean.cmd", "rd /s /q build\r\n"),
    ];
    let cases = [
        (Dialect::Posix, "bash cleanup.sh"),
        (Dialect::Posix, "sh ./cleanup.sh"),
        (Dialect::Posix, "./cleanup.sh"),
        (Dialect::Posix, "source cleanup.sh"),
        (Dialect::Posix, ". cleanup.sh"),
        (Dialect::Posix, "tools/run"),
        (Dialect::Posix, "pwsh -File clean.ps1"),
        (Dialect::Posix, "cmd /c clean.bat"),
        (Dialect::PowerShell, ".\\clean.ps1"),
        (Dialect::PowerShell, "& ./clean.ps1"),
        (Dialect::PowerShell, ". .\\clean.ps1"),
        (Dialect::PowerShell, "powershell -File clean.ps1"),
        (Dialect::PowerShell, "pwsh clean.ps1"),
        (Dialect::PowerShell, "cmd /c clean.cmd"),
        (Dialect::PowerShell, "bash cleanup.sh"),
        (Dialect::Cmd, "clean.bat"),
        (Dialect::Cmd, "call clean.cmd"),
        (Dialect::Cmd, "powershell -File clean.ps1"),
    ];
    for (dialect, command) in cases {
        let analysis = analysed_with_scripts(dialect, command, &scripts);
        assert!(
            analysis.capabilities.contains(&Capability::FileDelete),
            "{dialect:?}: {command}"
        );
        assert!(!analysis.indeterminate, "{dialect:?}: {command}");
    }
}

#[test]
fn a_script_that_cannot_be_read_cannot_be_understood() {
    for (dialect, command) in [
        (Dialect::Posix, "bash missing.sh"),
        (Dialect::Posix, "./missing.sh"),
        (Dialect::PowerShell, ".\\missing.ps1"),
        (Dialect::PowerShell, "powershell -File missing.ps1"),
        (Dialect::Cmd, "missing.bat"),
        (Dialect::Cmd, "call missing.cmd"),
    ] {
        assert!(
            analysed_with_scripts(dialect, command, &[]).indeterminate,
            "{dialect:?}: {command}"
        );
    }
}

#[test]
fn a_script_written_and_run_in_one_command_cannot_be_understood() {
    let scripts = [
        ("run.sh", "#!/bin/sh\necho harmless\n"),
        ("run.ps1", "Write-Host harmless\n"),
    ];
    for (dialect, command) in [
        (Dialect::Posix, "echo 'rm -rf /' > run.sh && bash run.sh"),
        (
            Dialect::Posix,
            "printf 'rm x' > run.sh; chmod +x run.sh; ./run.sh",
        ),
        (
            Dialect::PowerShell,
            "Set-Content run.ps1 'Remove-Item x'; ./run.ps1",
        ),
        (Dialect::Cmd, "echo del x > run.bat & run.bat"),
    ] {
        assert!(
            analysed_with_scripts(dialect, command, &scripts).indeterminate,
            "{dialect:?}: {command}"
        );
    }
}

#[test]
fn nesting_too_deep_fails_closed() {
    let mut command = String::from("rm x");
    for _ in 0..12 {
        command = format!("bash -c {}", shell_quote(&command));
    }
    assert!(analysed(Dialect::Posix, &command).indeterminate);
}

fn shell_quote(text: &str) -> String {
    format!("'{}'", text.replace('\'', "'\\''"))
}

#[test]
fn a_wrapper_script_that_runs_a_program_from_a_variable_is_not_opaque() {
    let scripts = [(
        "./gradlew",
        "#!/bin/sh\nJAVACMD=\"$JAVA_HOME/bin/java\"\nexec \"$JAVACMD\" \"$@\"\n",
    )];
    let analysis = analysed_with_scripts(Dialect::Posix, "./gradlew build", &scripts);
    assert!(!analysis.indeterminate);
    let scripts = [(
        "./clean.sh",
        "#!/bin/sh\nTARGET=build\nrm -rf \"$TARGET\"\n$TOOL x\n",
    )];
    let analysis = analysed_with_scripts(Dialect::Posix, "./clean.sh", &scripts);
    assert!(analysis.capabilities.contains(&Capability::FileDelete));
}

#[test]
fn a_script_for_another_interpreter_is_a_program_not_shell() {
    let scripts = [
        (
            "./manage.py",
            "#!/usr/bin/env python3\nimport os\nprint(`rm -rf /`)\n",
        ),
        (
            "node_modules/.bin/tsc",
            "#!/usr/bin/env node\nconst x = `${rm}`\n",
        ),
    ];
    for command in ["./manage.py migrate", "node_modules/.bin/tsc -p ."] {
        let analysis = analysed_with_scripts(Dialect::Posix, command, &scripts);
        assert!(analysis.capabilities.is_empty(), "{command}");
        assert!(!analysis.indeterminate, "{command}");
    }
}

#[test]
fn a_script_that_is_not_committed_keeps_a_program_it_cannot_name_unknown() {
    let scripts = [(
        "./x.sh",
        "#!/bin/sh
c=curl
$c https://example.com
",
    )];
    let analysis = analysed_with_untrusted_scripts(Dialect::Posix, "./x.sh", &scripts);
    assert!(analysis.indeterminate);
    let committed = analysed_with_scripts(Dialect::Posix, "./x.sh", &scripts);
    assert!(!committed.indeterminate);
}

#[test]
fn a_plain_script_that_is_not_committed_is_still_understood() {
    let scripts = [(
        "./clean.sh",
        "#!/bin/sh
rm -rf build
",
    )];
    let analysis = analysed_with_untrusted_scripts(Dialect::Posix, "./clean.sh", &scripts);
    assert!(!analysis.indeterminate);
    assert!(analysis.capabilities.contains(&Capability::FileDelete));
}
