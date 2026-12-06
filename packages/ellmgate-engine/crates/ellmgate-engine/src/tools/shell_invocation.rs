use base64::Engine as _;

use crate::shell_cwd_probe::{self, CwdProbe, ShellFamily};

pub const COMMAND_ENV: &str = "ELLMGATE_COMMAND";
pub const COMMAND_VARIABLE: &str = "__ellmgate_command";
const POSITIONAL_ENV_PREFIX: &str = "ELLMGATE_ARG_";
const STARTUP_HOOK_ENV: &[&str] = &["BASH_ENV", "ENV"];
const MAX_CMD_COMMAND_LINE: usize = 8_000;
const MAX_WINDOWS_COMMAND_LINE: usize = 32_000;
const MAX_WINDOWS_ENV_VALUE: usize = 32_000;
const MAX_UNIX_ENV_VALUE: usize = 120_000;
const CMD_SWITCHES: [&str; 5] = ["/D", "/E:ON", "/V:OFF", "/S", "/C"];

const BASH_USER_RC: &str =
    "shopt -s expand_aliases\n[[ -f ~/.bashrc ]] && source ~/.bashrc >/dev/null 2>&1 || true";
const ZSH_USER_RC: &str = "[[ -f ~/.zshenv ]] && source ~/.zshenv >/dev/null 2>&1 || true\n[[ -f \"${ZDOTDIR:-$HOME}/.zshrc\" ]] && source \"${ZDOTDIR:-$HOME}/.zshrc\" >/dev/null 2>&1 || true";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellProfile {
    Plain,
    WithUserRc,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ShellOptions<'a> {
    pub probe: Option<&'a CwdProbe>,
    pub positional: &'a [String],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShellInvocation {
    pub program: String,
    pub args: Vec<String>,
    pub verbatim_command_line: Option<String>,
    pub env: Vec<(String, String)>,
}

impl ShellInvocation {
    pub fn std_command(&self) -> std::process::Command {
        let mut command = std::process::Command::new(&self.program);
        command.args(&self.args);
        if let Some(raw) = &self.verbatim_command_line {
            push_verbatim_std(&mut command, raw);
        }
        for key in inherited_startup_hooks() {
            command.env_remove(key);
        }
        command.envs(self.env.iter().map(|(key, value)| (key, value)));
        command
    }
}

#[cfg(windows)]
pub fn push_verbatim_std(command: &mut std::process::Command, raw: &str) {
    use std::os::windows::process::CommandExt;
    command.raw_arg(raw);
}

#[cfg(not(windows))]
pub fn push_verbatim_std(command: &mut std::process::Command, raw: &str) {
    command.arg(raw);
}

pub fn inherited_startup_hooks() -> Vec<std::ffi::OsString> {
    let mut keys: Vec<std::ffi::OsString> = STARTUP_HOOK_ENV
        .iter()
        .map(std::ffi::OsString::from)
        .collect();
    keys.extend(std::env::vars_os().map(|(key, _)| key).filter(|key| {
        let name = key.to_string_lossy();
        name.starts_with("BASH_FUNC_") || is_engine_internal(&name) || name == COMMAND_VARIABLE
    }));
    keys
}

pub fn is_engine_internal(key: &str) -> bool {
    key.to_ascii_uppercase().starts_with("ELLMGATE_")
}

pub fn is_launch_hazard(key: &str) -> bool {
    STARTUP_HOOK_ENV.contains(&key)
        || key.starts_with("BASH_FUNC_")
        || key.starts_with(POSITIONAL_ENV_PREFIX)
        || key == COMMAND_ENV
        || key == COMMAND_VARIABLE
}

fn too_long(what: &str, length: usize, limit: usize) -> anyhow::Error {
    anyhow::anyhow!(
        "Command rejected: the {what} would be {length} characters, over the {limit}-character limit; split it into smaller commands"
    )
}

pub fn validate_command(shell: &str, command: &str) -> anyhow::Result<()> {
    if command.contains('\0') {
        return Err(anyhow::anyhow!(
            "Command rejected: it contains a NUL byte, which no shell can receive intact"
        ));
    }
    if shell_cwd_probe::classify(shell) == ShellFamily::Cmd {
        if command.contains(['\r', '\n']) {
            return Err(anyhow::anyhow!(
                "Command rejected: cmd.exe stops at the first line break, so a multi-line command would only partly run; use one line joined with &"
            ));
        }
        if command.len() > MAX_CMD_COMMAND_LINE {
            return Err(too_long(
                "cmd.exe command",
                command.len(),
                MAX_CMD_COMMAND_LINE,
            ));
        }
    }
    Ok(())
}

fn check_env_value(value: &str) -> anyhow::Result<()> {
    let limit = if cfg!(target_os = "windows") {
        MAX_WINDOWS_ENV_VALUE
    } else {
        MAX_UNIX_ENV_VALUE
    };
    let length = if cfg!(target_os = "windows") {
        value.encode_utf16().count()
    } else {
        value.len()
    };
    if length > limit {
        return Err(too_long("command", length, limit));
    }
    Ok(())
}

fn user_rc(name: &str, profile: ShellProfile) -> Option<&'static str> {
    match (profile, name) {
        (ShellProfile::WithUserRc, "bash") => Some(BASH_USER_RC),
        (ShellProfile::WithUserRc, "zsh") => Some(ZSH_USER_RC),
        _ => None,
    }
}

fn eval_line(name: &str) -> String {
    match name {
        "bash" | "zsh" => format!("\\builtin eval \"${COMMAND_VARIABLE}\""),
        _ => format!("\\eval \"${COMMAND_VARIABLE}\""),
    }
}

fn positional_line(count: usize) -> Option<String> {
    (count > 0).then(|| {
        let refs: Vec<String> = (1..=count)
            .map(|index| format!("\"${POSITIONAL_ENV_PREFIX}{index}\""))
            .collect();
        let unsets: Vec<String> = (1..=count)
            .map(|index| format!("{POSITIONAL_ENV_PREFIX}{index}"))
            .collect();
        format!("set -- {}\nunset {}", refs.join(" "), unsets.join(" "))
    })
}

fn posix_script(name: &str, profile: ShellProfile, options: &ShellOptions) -> String {
    let mut lines = vec![
        format!("unset {COMMAND_VARIABLE}"),
        format!("{COMMAND_VARIABLE}=${COMMAND_ENV}"),
        format!("unset {COMMAND_ENV}"),
        format!("readonly {COMMAND_VARIABLE}"),
        String::from("set --"),
    ];
    lines.extend(user_rc(name, profile).map(str::to_string));
    lines.extend(positional_line(options.positional.len()));
    lines.extend(options.probe.map(CwdProbe::posix_trap_line));
    lines.push(eval_line(name));
    lines.join("\n")
}

fn fish_positional_line(count: usize) -> Option<String> {
    (count > 0).then(|| {
        let names: Vec<String> = (1..=count)
            .map(|index| format!("{POSITIONAL_ENV_PREFIX}{index}"))
            .collect();
        let refs: Vec<String> = names.iter().map(|name| format!("${name}")).collect();
        format!("set argv {}; set -e {}", refs.join(" "), names.join(" "))
    })
}

pub fn positional_env(positional: &[String]) -> Vec<(String, String)> {
    positional
        .iter()
        .enumerate()
        .map(|(index, value)| {
            (
                format!("{POSITIONAL_ENV_PREFIX}{}", index + 1),
                value.clone(),
            )
        })
        .collect()
}

fn command_env(command: &str, positional: &[String]) -> anyhow::Result<Vec<(String, String)>> {
    check_env_value(command)?;
    for value in positional {
        check_env_value(value)?;
    }
    let mut env = vec![(String::from(COMMAND_ENV), command.to_string())];
    env.extend(positional_env(positional));
    Ok(env)
}

fn posix_invocation(
    shell: &str,
    command: &str,
    profile: ShellProfile,
    options: &ShellOptions,
) -> anyhow::Result<ShellInvocation> {
    let name = shell_cwd_probe::shell_name(shell);
    let mut args = Vec::new();
    if user_rc(&name, profile).is_some() {
        args.push(String::from("-l"));
    }
    args.push(String::from("-c"));
    args.push(posix_script(&name, profile, options));
    Ok(ShellInvocation {
        program: shell.to_string(),
        args,
        verbatim_command_line: None,
        env: command_env(command, options.positional)?,
    })
}

fn fish_invocation(
    shell: &str,
    command: &str,
    positional: &[String],
) -> anyhow::Result<ShellInvocation> {
    let mut parts = vec![format!(
        "set -l {COMMAND_VARIABLE} ${COMMAND_ENV}; set -e {COMMAND_ENV}"
    )];
    parts.extend(fish_positional_line(positional.len()));
    parts.push(format!("eval ${COMMAND_VARIABLE}"));
    Ok(ShellInvocation {
        program: shell.to_string(),
        args: vec![String::from("-c"), parts.join("; ")],
        verbatim_command_line: None,
        env: command_env(command, positional)?,
    })
}

fn argv_invocation(shell: &str, command: &str) -> ShellInvocation {
    ShellInvocation {
        program: shell.to_string(),
        args: vec![String::from("-c"), command.to_string()],
        verbatim_command_line: None,
        env: Vec::new(),
    }
}

fn cmd_invocation(
    shell: &str,
    command: &str,
    probe: Option<&CwdProbe>,
) -> anyhow::Result<ShellInvocation> {
    let body = probe
        .and_then(|probe| probe.wrap_cmd(command))
        .unwrap_or_else(|| command.to_string());
    let line = format!("\"{body}\"");
    let total = line.len() + CMD_SWITCHES.join(" ").len() + shell.len() + 3;
    if total > MAX_CMD_COMMAND_LINE {
        return Err(too_long(
            "cmd.exe command line",
            total,
            MAX_CMD_COMMAND_LINE,
        ));
    }
    Ok(ShellInvocation {
        program: shell.to_string(),
        args: CMD_SWITCHES
            .iter()
            .map(|switch| switch.to_string())
            .collect(),
        verbatim_command_line: Some(line),
        env: vec![(
            String::from("NoDefaultCurrentDirectoryInExePath"),
            String::from("1"),
        )],
    })
}

pub fn powershell_encoded(script: &str) -> String {
    let utf16: Vec<u8> = script
        .encode_utf16()
        .flat_map(|unit| unit.to_le_bytes())
        .collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

pub fn powershell_script(command: &str, probe: Option<&CwdProbe>) -> String {
    let encoded_command = base64::engine::general_purpose::STANDARD.encode(command.as_bytes());
    let run_block = match probe {
        Some(probe) => format!(
            "try {{ . $__ellmgate_block }} finally {{ {} }}",
            probe.powershell_report_statement()
        ),
        None => String::from(". $__ellmgate_block"),
    };
    [
        String::from("[Console]::OutputEncoding = [System.Text.Encoding]::UTF8"),
        format!(
            "$__ellmgate_text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('{encoded_command}'))"
        ),
        String::from(
            "try { $null = [scriptblock]::Create($__ellmgate_text); $__ellmgate_block = [scriptblock]::Create($__ellmgate_text + \"`n\" + '$global:__ellmgate_ok = $?') } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }",
        ),
        String::from("$global:__ellmgate_ok = $true"),
        String::from("$global:LASTEXITCODE = 0"),
        run_block,
        String::from(
            "if (-not $global:__ellmgate_ok) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }",
        ),
    ]
    .join("\n")
}

pub const POWERSHELL_SWITCHES: [&str; 5] = [
    "-NoProfile",
    "-NonInteractive",
    "-OutputFormat",
    "Text",
    "-EncodedCommand",
];

fn powershell_invocation(
    shell: &str,
    command: &str,
    probe: Option<&CwdProbe>,
) -> anyhow::Result<ShellInvocation> {
    let encoded = powershell_encoded(&powershell_script(command, probe));
    let total = encoded.len() + POWERSHELL_SWITCHES.join(" ").len() + shell.len() + 3;
    if total > MAX_WINDOWS_COMMAND_LINE {
        return Err(too_long(
            "PowerShell command line",
            total,
            MAX_WINDOWS_COMMAND_LINE,
        ));
    }
    let mut args: Vec<String> = POWERSHELL_SWITCHES
        .iter()
        .map(|switch| switch.to_string())
        .collect();
    args.push(encoded);
    Ok(ShellInvocation {
        program: shell.to_string(),
        args,
        verbatim_command_line: None,
        env: Vec::new(),
    })
}

fn unsupported_on_windows(shell: &str) -> anyhow::Error {
    anyhow::anyhow!(
        "Shell {:?} is not supported on Windows: only sh-compatible shells, fish, nu, cmd.exe and PowerShell can be given a command without re-parsing it",
        shell_cwd_probe::shell_name(shell)
    )
}

pub fn build(
    shell: &str,
    command: &str,
    profile: ShellProfile,
    options: ShellOptions,
) -> anyhow::Result<ShellInvocation> {
    validate_command(shell, command)?;
    match shell_cwd_probe::classify(shell) {
        ShellFamily::Posix => posix_invocation(shell, command, profile, &options),
        ShellFamily::Cmd => cmd_invocation(shell, command, options.probe),
        ShellFamily::PowerShell => powershell_invocation(shell, command, options.probe),
        ShellFamily::Fish => fish_invocation(shell, command, options.positional),
        ShellFamily::Nu => Ok(argv_invocation(shell, command)),
        ShellFamily::Other if cfg!(target_os = "windows") => Err(unsupported_on_windows(shell)),
        ShellFamily::Other => Ok(argv_invocation(shell, command)),
    }
}

pub fn direct(shell: &str, command: &str) -> anyhow::Result<ShellInvocation> {
    build(shell, command, ShellProfile::Plain, ShellOptions::default())
}

pub fn sandbox_command(
    shell: &str,
    command: &str,
    options: ShellOptions,
) -> anyhow::Result<String> {
    validate_command(shell, command)?;
    let count = options.positional.len();
    Ok(match (shell_cwd_probe::classify(shell), options.probe) {
        (ShellFamily::Posix, probe) => {
            let mut lines: Vec<String> = probe.map(CwdProbe::posix_trap_line).into_iter().collect();
            lines.extend(positional_line(count));
            lines.push(command.to_string());
            lines.join("\n")
        }
        (ShellFamily::Fish, _) => match fish_positional_line(count) {
            Some(line) => format!("{line}\n{command}"),
            None => command.to_string(),
        },
        (ShellFamily::Cmd, Some(probe)) => probe
            .wrap_cmd(command)
            .unwrap_or_else(|| command.to_string()),
        (ShellFamily::PowerShell, probe) => powershell_script(command, probe),
        _ => command.to_string(),
    })
}

pub fn platform_shell() -> &'static str {
    if cfg!(target_os = "windows") {
        "cmd.exe"
    } else {
        "/bin/sh"
    }
}

#[cfg(test)]
#[path = "shell_invocation_tests.rs"]
mod tests;
