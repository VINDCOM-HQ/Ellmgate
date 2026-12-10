use super::test_support::{analysed, has, names};
use super::{Capability, Dialect};
use crate::shell_parser::Intent;

fn cmd(command: &str) -> Vec<&'static str> {
    names(Dialect::Cmd, command)
}

#[test]
fn every_cmd_spelling_of_delete_is_a_file_delete() {
    for command in [
        "del notes.txt",
        "DEL /F /Q C:\\Users\\dev\\project\\notes.txt",
        "erase notes.txt",
        "rd /s /q build",
        "rmdir build",
        "@del x",
        "d^el x",
        "del \"C:\\work\\a b.txt\"",
        "dir && del x",
        "dir & del x",
        "dir || del x",
        "(del x)",
        "if exist x del x",
        "if /i not \"%A%\"==\"b\" del x",
        "if errorlevel 1 (del x) else (echo ok)",
        "for %f in (*.log) do del %f",
        "for /r %%f in (*.tmp) do @del \"%%f\"",
        "call del x",
        "robocopy src dst /MIR",
        "C:\\Windows\\System32\\cmd.exe /c del x",
    ] {
        assert!(
            has(Dialect::Cmd, command, Capability::FileDelete),
            "{command}: {:?}",
            cmd(command)
        );
    }
}

#[test]
fn every_cmd_spelling_of_a_file_change_is_a_file_write() {
    for command in [
        "echo x > a.txt",
        "echo x>a.txt",
        "echo x >> a.txt",
        "type a.txt > b.txt",
        "dir 1> listing.txt",
        "copy a.txt b.txt",
        "copy /y a.txt C:\\work\\b.txt",
        "xcopy src dst /e",
        "robocopy src dst",
        "move a.txt b.txt",
        "ren a.txt b.txt",
        "rename a.txt b.txt",
        "mkdir build",
        "md build",
        "mklink link target",
        "replace a.txt dst",
        "expand cab.cab out",
    ] {
        assert!(
            has(Dialect::Cmd, command, Capability::FileWrite),
            "{command}: {:?}",
            cmd(command)
        );
    }
}

#[test]
fn harmless_cmd_is_not_a_change() {
    for command in [
        "dir",
        "type a.txt",
        "echo hello",
        "echo del x",
        "dir 2>nul",
        "dir > NUL",
        "dir 2>&1",
        "rem del x",
        ":: del x",
        "where git",
        "git status",
        "echo \"a > b\"",
    ] {
        assert!(
            !has(Dialect::Cmd, command, Capability::FileDelete),
            "{command}"
        );
        assert!(
            !has(Dialect::Cmd, command, Capability::FileWrite),
            "{command}"
        );
    }
}

#[test]
fn cmd_capabilities_beyond_files() {
    let cases = [
        ("curl https://example.com", Capability::NetworkOutbound),
        (
            "bitsadmin /transfer j https://x C:\\a",
            Capability::NetworkOutbound,
        ),
        (
            "certutil -urlcache -f https://x a.exe",
            Capability::NetworkOutbound,
        ),
        ("nslookup example.com", Capability::NetworkOutbound),
        ("taskkill /F /IM node.exe", Capability::ProcessControl),
        ("winget install jq", Capability::PackageInstall),
        ("msiexec /i app.msi /qn", Capability::PackageInstall),
        ("sc stop Spooler", Capability::SystemAdmin),
        ("net stop Spooler", Capability::SystemAdmin),
        ("net user eve P4ss /add", Capability::SystemAdmin),
        ("schtasks /Create /TN x /TR y", Capability::SystemAdmin),
        ("reg delete HKCU\\Software\\X /f", Capability::SystemAdmin),
        ("setx /M PATH C:\\x", Capability::SystemAdmin),
        (
            "runas /user:Administrator cmd",
            Capability::PrivilegeEscalation,
        ),
        ("docker exec web cmd", Capability::ContainerExec),
        ("git reset --hard", Capability::GitDestructive),
        ("format D: /q", Capability::DestructiveIo),
        ("diskpart /s wipe.txt", Capability::DestructiveIo),
        ("cipher /w:C:\\", Capability::DestructiveIo),
        ("vssadmin delete shadows /all", Capability::DestructiveIo),
        (
            "fsutil file createnew big.bin 10000000000",
            Capability::DiskWriteBulk,
        ),
        ("icacls a.txt /grant Everyone:F", Capability::FilePermission),
        ("attrib +h a.txt", Capability::FilePermission),
        ("takeown /f a.txt", Capability::FilePermission),
        ("python -c \"print(1)\"", Capability::ArbitraryCode),
        ("mshta vbscript:Execute(\"x\")", Capability::ArbitraryCode),
    ];
    for (command, capability) in cases {
        assert!(
            has(Dialect::Cmd, command, capability),
            "{command}: {:?}",
            cmd(command)
        );
    }
}

#[test]
fn dynamic_cmd_cannot_be_understood() {
    for command in [
        "%COMSPEC% /c x",
        "%TOOL% x",
        "!TOOL! x",
        "set X=del & call %X% a",
    ] {
        assert!(analysed(Dialect::Cmd, command).indeterminate, "{command}");
    }
}

#[test]
fn cmd_delete_intents_carry_recursion_and_paths() {
    let analysis = analysed(Dialect::Cmd, "rd /s /q C:\\work\\.git");
    assert!(analysis.intents.iter().any(|intent| matches!(
        intent,
        Intent::Delete { path, recursive: true, force: true } if path == "C:\\work\\.git"
    )));
    let written = analysed(Dialect::Cmd, "echo SECRET=1>prod.env");
    assert!(
        written
            .intents
            .iter()
            .any(|intent| matches!(intent, Intent::Write { path } if path == "prod.env"))
    );
}
