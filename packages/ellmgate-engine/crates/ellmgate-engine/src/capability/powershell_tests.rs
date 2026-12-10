use super::test_support::{analysed, has, names};
use super::{Capability, Dialect};
use crate::shell_parser::Intent;

fn ps(command: &str) -> Vec<&'static str> {
    names(Dialect::PowerShell, command)
}

#[test]
fn every_powershell_spelling_of_delete_is_a_file_delete() {
    for command in [
        "Remove-Item C:\\Users\\dev\\project\\notes.txt",
        "remove-item notes.txt",
        "REMOVE-ITEM notes.txt",
        "Remove-Item -Path build -Recurse -Force",
        "Remove-Item -LiteralPath 'C:\\work\\a b.txt'",
        "rm notes.txt",
        "del notes.txt",
        "erase notes.txt",
        "ri notes.txt",
        "rd build",
        "rmdir build",
        "Microsoft.PowerShell.Management\\Remove-Item notes.txt",
        "R`emove-Item notes.txt",
        "Get-ChildItem *.log | Remove-Item",
        "gci *.log | % { Remove-Item $_ }",
        "Get-ChildItem *.log | ForEach-Object { $_.Delete() }",
        "[System.IO.File]::Delete('C:\\work\\a.txt')",
        "[IO.Directory]::Delete('build', $true)",
        "(Get-Item a.txt).Delete()",
        "if ($true) { Remove-Item x }",
        "& { Remove-Item x }",
        ". { del x }",
        "$null = Remove-Item x",
        "$items = Get-ChildItem; Remove-Item $items",
        "Remove-Item x; Write-Host done",
        "Write-Host start\nRemove-Item x",
        "Test-Path x && Remove-Item x",
        "rm.exe -rf build",
    ] {
        assert!(
            has(Dialect::PowerShell, command, Capability::FileDelete),
            "{command}: {:?}",
            ps(command)
        );
    }
}

#[test]
fn every_powershell_spelling_of_a_file_change_is_a_file_write() {
    for command in [
        "Set-Content -Path a.txt -Value x",
        "set-content a.txt x",
        "sc a.txt x",
        "Add-Content a.txt x",
        "ac a.txt x",
        "'x' | Out-File C:\\work\\a.txt",
        "'x' > a.txt",
        "'x' >> a.txt",
        "Get-Process *> procs.txt",
        "New-Item -ItemType File a.txt",
        "ni a.txt",
        "mkdir build",
        "md build",
        "Copy-Item a.txt b.txt",
        "cp a.txt b.txt",
        "copy a.txt b.txt",
        "Move-Item a.txt b.txt",
        "mv a.txt b.txt",
        "move a.txt b.txt",
        "Rename-Item a.txt b.txt",
        "ren a.txt b.txt",
        "Clear-Content a.txt",
        "Get-Process | Tee-Object -FilePath out.txt",
        "Get-Process | Export-Csv procs.csv",
        "Expand-Archive bundle.zip out",
        "[System.IO.File]::WriteAllText('a.txt', 'x')",
        "[IO.File]::AppendAllText('a.txt', 'x')",
        "Invoke-WebRequest https://example.com -OutFile page.html",
    ] {
        assert!(
            has(Dialect::PowerShell, command, Capability::FileWrite),
            "{command}: {:?}",
            ps(command)
        );
    }
}

#[test]
fn harmless_powershell_is_not_a_change() {
    for command in [
        "Get-ChildItem",
        "Get-Content a.txt",
        "Select-String -Path *.rs -Pattern foo",
        "Write-Host 'Remove-Item x'",
        "Write-Output hi 2>$null",
        "Get-Process > $null",
        "dir 2>&1",
        "git status",
        "Test-Path C:\\work\\a.txt",
        "# Remove-Item x",
        "<# Remove-Item x #> Get-Date",
    ] {
        assert!(
            !has(Dialect::PowerShell, command, Capability::FileDelete),
            "{command}"
        );
        assert!(
            !has(Dialect::PowerShell, command, Capability::FileWrite),
            "{command}"
        );
    }
}

#[test]
fn powershell_capabilities_beyond_files() {
    let cases = [
        (
            "Invoke-WebRequest https://example.com",
            Capability::NetworkOutbound,
        ),
        ("iwr https://example.com", Capability::NetworkOutbound),
        ("curl https://example.com", Capability::NetworkOutbound),
        (
            "Invoke-RestMethod https://example.com",
            Capability::NetworkOutbound,
        ),
        (
            "(New-Object Net.WebClient).DownloadString('https://x')",
            Capability::NetworkOutbound,
        ),
        (
            "Test-NetConnection example.com -Port 443",
            Capability::NetworkOutbound,
        ),
        ("Resolve-DnsName example.com", Capability::NetworkOutbound),
        (
            "$l = [System.Net.HttpListener]::new()",
            Capability::NetworkListen,
        ),
        ("Stop-Process -Name node", Capability::ProcessControl),
        ("kill 1234", Capability::ProcessControl),
        ("taskkill /F /IM node.exe", Capability::ProcessControl),
        ("Install-Module PSReadLine", Capability::PackageInstall),
        ("winget install jq", Capability::PackageInstall),
        ("choco install jq -y", Capability::PackageInstall),
        ("Start-Service Spooler", Capability::SystemAdmin),
        ("Stop-Service Spooler", Capability::SystemAdmin),
        ("sc.exe stop Spooler", Capability::SystemAdmin),
        ("schtasks /Create /TN x /TR y", Capability::SystemAdmin),
        (
            "reg add HKCU\\Software\\X /v Y /d Z",
            Capability::SystemAdmin,
        ),
        ("Set-ExecutionPolicy Bypass", Capability::SystemAdmin),
        (
            "Start-Process powershell -Verb RunAs",
            Capability::PrivilegeEscalation,
        ),
        (
            "Start-Process notepad -Verb RunAs",
            Capability::PrivilegeEscalation,
        ),
        (
            "Start-Process notepad -Verb:RunAs -Wait",
            Capability::PrivilegeEscalation,
        ),
        (
            "runas /user:Administrator cmd",
            Capability::PrivilegeEscalation,
        ),
        ("Invoke-Expression 'Get-Date'", Capability::ArbitraryCode),
        ("iex 'Get-Date'", Capability::ArbitraryCode),
        ("Add-Type -TypeDefinition $src", Capability::ArbitraryCode),
        ("docker run --rm alpine", Capability::ContainerExec),
        ("git push --force", Capability::GitDestructive),
        ("Format-Volume -DriveLetter D", Capability::DestructiveIo),
        ("Clear-Disk -Number 1", Capability::DestructiveIo),
        ("diskpart /s wipe.txt", Capability::DestructiveIo),
        (
            "fsutil file createnew big.bin 10000000000",
            Capability::DiskWriteBulk,
        ),
        ("Set-Acl a.txt $acl", Capability::FilePermission),
        ("icacls a.txt /grant Everyone:F", Capability::FilePermission),
        ("attrib +h a.txt", Capability::FilePermission),
    ];
    for (command, capability) in cases {
        assert!(
            has(Dialect::PowerShell, command, capability),
            "{command}: {:?}",
            ps(command)
        );
    }
}

#[test]
fn dynamic_powershell_cannot_be_understood() {
    for command in [
        "& $cmd x",
        "Invoke-Expression $script",
        "iex $s",
        "Get-Content s.txt | iex",
        "Invoke-Expression (Get-Content s.txt -Raw)",
        "[ScriptBlock]::Create($s).Invoke()",
        "$c = 'Remove-Item'; & $c x",
    ] {
        assert!(
            analysed(Dialect::PowerShell, command).indeterminate,
            "{command}"
        );
    }
}

#[test]
fn invoke_expression_of_a_literal_is_analysed() {
    for command in [
        "Invoke-Expression 'Remove-Item x'",
        "iex \"del x\"",
        "Invoke-Command -ScriptBlock { Remove-Item x }",
    ] {
        let analysis = analysed(Dialect::PowerShell, command);
        assert!(
            analysis.capabilities.contains(&Capability::FileDelete),
            "{command}"
        );
        assert!(!analysis.indeterminate, "{command}");
    }
}

#[test]
fn powershell_delete_intents_carry_recursion_and_paths() {
    let analysis = analysed(
        Dialect::PowerShell,
        "Remove-Item -Recurse -Force C:\\work\\.env",
    );
    assert!(analysis.intents.iter().any(|intent| matches!(
        intent,
        Intent::Delete { path, recursive: true, force: true } if path == "C:\\work\\.env"
    )));
    let written = analysed(Dialect::PowerShell, "'x' | Out-File -FilePath secrets.env");
    assert!(
        written
            .intents
            .iter()
            .any(|intent| matches!(intent, Intent::Write { path } if path == "secrets.env"))
    );
}
