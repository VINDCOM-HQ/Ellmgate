use std::path::Path;

use super::rd_command_line;

#[test]
fn a_verbatim_drive_path_is_passed_to_rd_quoted_and_without_the_prefix() {
    assert_eq!(
        rd_command_line(Path::new(r"\\?\C:\ProgramData\ellmgate\logs")),
        Ok(String::from(
            r#"/d /c rd /s /q "C:\ProgramData\ellmgate\logs""#
        ))
    );
    assert_eq!(
        rd_command_line(Path::new(r"C:\Program Files\ellmgate\logs")),
        Ok(String::from(
            r#"/d /c rd /s /q "C:\Program Files\ellmgate\logs""#
        ))
    );
}

#[test]
fn cmd_metacharacters_are_refused() {
    for path in [
        r"C:\a&b",
        r"C:\a|b",
        r"C:\a^b",
        r"C:\a<b",
        r"C:\a>b",
        r"C:\a%PATH%b",
        r#"C:\a"b"#,
        r"C:\a!b",
        "C:\\a\nb",
        "C:\\a\rb",
    ] {
        let error = rd_command_line(Path::new(path)).expect_err(path);
        assert!(error.contains("Refusing"), "{path}: {error}");
    }
}

#[test]
fn unc_device_and_relative_paths_are_refused() {
    for path in [
        r"\\?\UNC\server\share\logs",
        r"\\server\share\logs",
        r"\\.\pipe\logs",
        r"logs",
        r"",
    ] {
        assert!(rd_command_line(Path::new(path)).is_err(), "{path}");
    }
}
