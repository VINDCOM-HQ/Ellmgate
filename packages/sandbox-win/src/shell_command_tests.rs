use super::*;

fn decode_powershell(encoded: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut bits: u32 = 0;
    let mut count = 0;
    let mut bytes = Vec::new();
    for symbol in encoded.bytes().filter(|byte| *byte != b'=') {
        let value = ALPHABET
            .iter()
            .position(|candidate| *candidate == symbol)
            .unwrap() as u32;
        bits = (bits << 6) | value;
        count += 6;
        if count >= 8 {
            count -= 8;
            bytes.push(((bits >> count) & 0xff) as u8);
        }
    }
    let units: Vec<u16> = bytes
        .chunks(2)
        .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
        .collect();
    String::from_utf16(&units).unwrap()
}

fn scratch(label: &str) -> PathBuf {
    let dir =
        std::env::temp_dir().join(format!("ellmgate-sbx-shell-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn cmd_runs_from_its_absolute_path_with_autorun_and_delayed_expansion_off() {
    let line = command_line(
        Shell::Cmd,
        Path::new(r"C:\Windows\System32\cmd.exe"),
        "echo \"a b\" ^& x",
    )
    .unwrap();
    assert_eq!(
        line,
        "\"C:\\Windows\\System32\\cmd.exe\" /D /E:ON /V:OFF /S /C \"echo \"a b\" ^& x\""
    );
}

#[test]
fn cmd_refuses_line_breaks_and_nul() {
    let exe = Path::new(r"C:\Windows\System32\cmd.exe");
    assert!(command_line(Shell::Cmd, exe, "echo a\necho b").is_err());
    assert!(command_line(Shell::Cmd, exe, "echo a\recho b").is_err());
    assert!(command_line(Shell::Cmd, exe, "echo a\0b").is_err());
}

#[test]
fn powershell_gets_text_output_and_an_encoded_multi_line_script() {
    let script = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\nWrite-Output 'zoë'";
    let exe = Path::new(r"C:\Program Files\PowerShell\7\pwsh.exe");
    let line = command_line(Shell::Pwsh, exe, script).unwrap();
    let prefix = "\"C:\\Program Files\\PowerShell\\7\\pwsh.exe\" -NoProfile -NonInteractive -OutputFormat Text -EncodedCommand ";
    assert!(line.starts_with(prefix), "{line}");
    assert_eq!(decode_powershell(&line[prefix.len()..]), script);
    assert!(command_line(Shell::WinPs, exe, "a\r\nb").is_err());
}

#[test]
fn an_overlong_command_line_is_refused() {
    let exe = Path::new(r"C:\Windows\System32\cmd.exe");
    assert!(command_line(Shell::Cmd, exe, &"x".repeat(9_000)).is_err());
    assert!(command_line(Shell::Pwsh, exe, &"x".repeat(20_000)).is_err());
}

#[test]
fn cmd_and_windows_powershell_resolve_inside_the_system_directory_only() {
    let system = scratch("system");
    std::fs::write(system.join("cmd.exe"), b"").unwrap();
    let ps_dir = system.join("WindowsPowerShell").join("v1.0");
    std::fs::create_dir_all(&ps_dir).unwrap();
    std::fs::write(ps_dir.join("powershell.exe"), b"").unwrap();
    assert_eq!(
        resolve_shell(Shell::Cmd, &system, None, None),
        Some(system.join("cmd.exe"))
    );
    assert_eq!(
        resolve_shell(Shell::WinPs, &system, None, None),
        Some(ps_dir.join("powershell.exe"))
    );
    let empty = scratch("empty-system");
    assert_eq!(resolve_shell(Shell::Cmd, &empty, None, None), None);
    let _ = std::fs::remove_dir_all(system);
    let _ = std::fs::remove_dir_all(empty);
}

#[test]
fn pwsh_ignores_relative_path_entries() {
    let system = scratch("pwsh-system");
    let planted = scratch("pwsh-planted");
    std::fs::write(planted.join("pwsh.exe"), b"").unwrap();
    let relative = std::env::join_paths([PathBuf::from("."), PathBuf::from("planted")]).unwrap();
    assert_eq!(
        resolve_shell(Shell::Pwsh, &system, None, Some(&relative)),
        None
    );
    let absolute = std::env::join_paths([planted.clone()]).unwrap();
    assert_eq!(
        resolve_shell(Shell::Pwsh, &system, None, Some(&absolute)),
        Some(planted.join("pwsh.exe"))
    );
    let _ = std::fs::remove_dir_all(system);
    let _ = std::fs::remove_dir_all(planted);
}

#[test]
fn the_child_cwd_must_stay_inside_the_workspace_or_an_allowed_path() {
    let workspace = Path::new(r"C:\ws");
    let allowed = vec![PathBuf::from(r"D:\cache")];
    assert_eq!(
        child_cwd(workspace, &allowed, None).unwrap(),
        PathBuf::from(r"C:\ws")
    );
    assert_eq!(
        child_cwd(workspace, &allowed, Some(Path::new(r"C:\WS\sub"))).unwrap(),
        PathBuf::from(r"C:\WS\sub")
    );
    assert!(child_cwd(workspace, &allowed, Some(Path::new(r"D:\cache\x"))).is_ok());
    assert!(child_cwd(workspace, &allowed, Some(Path::new(r"C:\Users\me"))).is_err());
    assert!(child_cwd(workspace, &allowed, Some(Path::new(r"C:\ws-other"))).is_err());
}

#[test]
fn a_cwd_with_dot_dot_segments_is_refused_even_when_it_starts_with_the_workspace() {
    let workspace = Path::new(r"C:\ws");
    assert!(child_cwd(workspace, &[], Some(Path::new(r"C:\ws\..\Users"))).is_err());
    assert!(child_cwd(workspace, &[], Some(Path::new(r"C:\ws\.\sub"))).is_err());
}

#[cfg(windows)]
#[test]
fn a_junction_inside_the_workspace_that_points_outside_is_refused() {
    let workspace = scratch("junction-ws");
    let outside = scratch("junction-target");
    let link = workspace.join("escape");
    let status = std::process::Command::new(r"C:\Windows\System32\cmd.exe")
        .args(["/D", "/C", "mklink", "/J"])
        .arg(&link)
        .arg(&outside)
        .output()
        .unwrap();
    assert!(
        status.status.success(),
        "{}",
        String::from_utf8_lossy(&status.stderr)
    );
    assert!(child_cwd(&workspace, &[], Some(&link)).is_err());
    let inner = workspace.join("inner");
    std::fs::create_dir_all(&inner).unwrap();
    assert!(child_cwd(&workspace, &[], Some(&inner)).is_ok());
    let _ = std::fs::remove_dir(&link);
    let _ = std::fs::remove_dir_all(workspace);
    let _ = std::fs::remove_dir_all(outside);
}

#[test]
fn the_child_cwd_returned_is_the_resolved_location_not_the_requested_spelling() {
    let workspace = scratch("resolved-cwd");
    let inner = workspace.join("Inner");
    std::fs::create_dir_all(&inner).unwrap();
    let separator = std::path::MAIN_SEPARATOR;
    let spelled = PathBuf::from(format!(
        "{}{separator}{separator}Inner",
        workspace.to_string_lossy()
    ));
    let returned = child_cwd(&workspace, &[], Some(&spelled)).unwrap();
    assert_ne!(returned.as_os_str(), spelled.as_os_str());
    assert!(
        !returned.to_string_lossy().starts_with(r"\\?\"),
        "{returned:?}"
    );
    assert_eq!(
        returned.as_os_str(),
        without_verbatim_drive_prefix(std::fs::canonicalize(&inner).unwrap()).as_os_str()
    );
    let _ = std::fs::remove_dir_all(workspace);
}

#[cfg(windows)]
#[test]
fn a_case_folded_child_cwd_returns_the_resolved_location_on_a_case_insensitive_volume() {
    let workspace = scratch("resolved-case");
    let inner = workspace.join("Inner");
    std::fs::create_dir_all(&inner).unwrap();
    let spelled = PathBuf::from(inner.to_string_lossy().to_uppercase());
    let returned = child_cwd(&workspace, &[], Some(&spelled)).unwrap();
    assert!(
        !returned.to_string_lossy().starts_with(r"\\?\"),
        "{returned:?}"
    );
    assert_eq!(
        returned,
        without_verbatim_drive_prefix(std::fs::canonicalize(&inner).unwrap())
    );
    let _ = std::fs::remove_dir_all(workspace);
}

#[test]
fn a_powershell_script_starts_in_the_child_cwd_with_quotes_escaped() {
    let script = powershell_script(Path::new(r"C:\work\it's"), "Get-Location\nGet-Date");
    assert_eq!(
        script,
        "Set-Location -LiteralPath 'C:\\work\\it''s'\nGet-Location\nGet-Date"
    );
}
