use super::test_support::{analysed, read_only};
use super::{Capability, Dialect};
use crate::shell_parser::Intent;

fn deletes(dialect: Dialect, command: &str) {
    let analysis = analysed(dialect, command);
    assert!(
        analysis.capabilities.contains(&Capability::FileDelete) || analysis.indeterminate,
        "{command} deletes but was {:?}",
        analysis.capabilities
    );
}

fn deletes_path(dialect: Dialect, command: &str, path: &str) {
    let analysis = analysed(dialect, command);
    assert!(
        analysis.intents.iter().any(
            |intent| matches!(intent, Intent::Delete { path: deleted, .. } if deleted == path)
        ),
        "{command} should delete {path}: {:?}",
        analysis.intents
    );
}

fn not_understood(dialect: Dialect, command: &str) {
    let analysis = analysed(dialect, command);
    assert!(analysis.indeterminate, "{command} must not be understood");
    assert!(!read_only(dialect, command), "{command} is not read-only");
}

#[test]
fn posix_expansions_inside_arithmetic_parameters_and_here_documents_are_analysed() {
    for command in [
        "echo $(( $(rm -rf x) + 1 ))",
        "echo $[ `rm -rf x` ]",
        "echo ${HOME:-$(rm -rf x)}",
        "echo \"${HOME/a/`rm -rf x`}\"",
        "cat <<EOF\n$(rm -rf x)\nEOF\n",
        "cat <<-EOF\n\t`rm -rf x`\n\tEOF\n",
        "cat <<EOF\n${HOME:-$(rm -rf x)}\nEOF\n",
    ] {
        deletes(Dialect::Posix, command);
        assert!(!read_only(Dialect::Posix, command), "{command}");
    }
    let quoted = analysed(Dialect::Posix, "cat <<'EOF'\n$(rm -rf x)\nEOF\n");
    assert!(!quoted.capabilities.contains(&Capability::FileDelete));
    assert!(read_only(Dialect::Posix, "cat <<'EOF'\n$(rm -rf x)\nEOF\n"));
    assert!(read_only(
        Dialect::Posix,
        "echo $((1 + 2)) ${#HOME} ${HOME:-x}"
    ));
}

#[test]
fn posix_arithmetic_and_variable_names_that_evaluate_code_are_not_understood() {
    for command in [
        "x='a[$(rm -rf y)]'; echo $((x))",
        "echo $((x + 1))",
        "echo ${a[$i]}",
        "echo ${s:x}",
        "echo ${!ref}",
        "read 'a[$(rm -rf y)]' <<< 1",
        "read -a \"$NAME\" <<< 1",
        "printf -v 'a[$(rm -rf y)]' x",
        "printf -v \"$NAME\" x",
        "[ -v 'a[$(rm -rf y)]' ]",
        "test -v \"$NAME\"",
        "[[ $x -eq 1 ]]",
        "[[ -v a ]]",
        "declare -i n",
        "local -n ref=x",
        "export 'a[$(rm -rf y)]=1'",
        "unset 'a[$(rm -rf y)]'",
        "mapfile -C 'rm -rf y' -c 1 < f",
        "readarray -tC 'rm -rf y' lines < f",
        "getopts ab 'a[$(rm -rf y)]'",
        "wait -p \"$NAME\"",
        "let x=1",
    ] {
        not_understood(Dialect::Posix, command);
    }
    for command in [
        "read -r line <<< 1",
        "printf '%s\\n' \"$HOME\"",
        "[ -f README.md ]",
        "[[ -f README.md ]]",
        "export FOO=bar",
        "echo ${#arr[@]} ${arr[0]}",
    ] {
        assert!(
            !analysed(Dialect::Posix, command).indeterminate,
            "{command} is understood"
        );
    }
}

#[test]
fn quoted_or_unusual_switch_spellings_still_open_the_nested_shell() {
    for command in [
        "bash '-c' 'rm -rf x'",
        "sh \"-c\" 'rm -rf x'",
        "bash -lc 'rm -rf x'",
        "powershell '-Command' 'Remove-Item x'",
        "pwsh \"-c\" 'Remove-Item x'",
        "pwsh \u{2013}Command 'Remove-Item x'",
        "pwsh \u{2014}c 'Remove-Item x'",
        "cmd \"/c\" del x",
        "cmd /q/c del x",
        "cmd /d /s /c \"del x\"",
        "cmd /v:on/c del x",
    ] {
        deletes(Dialect::Posix, command);
    }
}

#[test]
fn powershell_typographic_quotes_and_dashes_are_read_like_powershell() {
    for command in [
        "Write-Output 'x\u{2018} ; Remove-Item y ;\u{2018}'",
        "Write-Output \u{201C}$(Remove-Item y)\u{201D}",
        "Remove-Item \u{2013}Recurse x",
        "Start-Process cmd \u{2013}ArgumentList '/c del x'",
    ] {
        deletes(Dialect::PowerShell, command);
    }
    let recursive = analysed(Dialect::PowerShell, "Remove-Item \u{2013}Recurse src");
    assert!(recursive.intents.iter().any(|intent| matches!(
        intent,
        Intent::Delete { path, recursive: true, .. } if path == "src"
    )));
}

#[test]
fn cmd_reparsed_expansions_and_builtin_delimiters_are_handled() {
    for command in [
        "set X=1^&del y\necho %X%",
        "set \"X=1&del y\" & call echo %%X%%",
        "set /p X=<in.txt\necho %X%",
        "call echo %%PATH%%",
        "set X=del\n%X% y",
    ] {
        not_understood(Dialect::Cmd, command);
    }
    deletes_path(Dialect::Cmd, "del notes.txt,.env", ".env");
    deletes_path(Dialect::Cmd, "del notes.txt;.env", ".env");
    deletes_path(Dialect::Cmd, "rd /s /q build=.git", ".git");
    assert!(!analysed(Dialect::Cmd, "echo %PATH%").indeterminate);
    assert!(!analysed(Dialect::Cmd, "git log --format=%h,%s").indeterminate);
}

#[test]
fn powershell_script_blocks_in_parameters_splatting_and_arrays_are_analysed() {
    for command in [
        "Get-ChildItem | Sort-Object { Remove-Item x }",
        "Get-ChildItem | Select-Object @{n='x';e={Remove-Item y}}",
        "Get-ChildItem | Format-Table -Property { Remove-Item y }",
        "Get-ChildItem | Group-Object { Remove-Item y }",
    ] {
        deletes(Dialect::PowerShell, command);
        assert!(!read_only(Dialect::PowerShell, command), "{command}");
    }
    let splatted = analysed(
        Dialect::PowerShell,
        "$p = @{ Path = '.env' }; Remove-Item @p",
    );
    assert!(
        splatted.indeterminate || splatted.has_unresolved_target(Capability::FileDelete),
        "{:?}",
        splatted.intents
    );
    deletes_path(Dialect::PowerShell, "Remove-Item README.md, .env", ".env");
    deletes_path(Dialect::PowerShell, "Remove-Item README.md,.env", ".env");
}

#[test]
fn read_only_powershell_refuses_common_parameters_that_set_variables() {
    for command in [
        "Get-ChildItem -OutVariable env:PATH",
        "Get-ChildItem -ov files",
        "Get-ChildItem -PipelineV item",
        "Get-Content README.md -ErrorVariable problems",
        "Get-Content README.md \u{2013}OutVar x",
    ] {
        assert!(!read_only(Dialect::PowerShell, command), "{command}");
    }
    assert!(read_only(
        Dialect::PowerShell,
        "Get-ChildItem -ErrorAction SilentlyContinue src"
    ));
}
