mod bash;
mod cmd;
mod powershell;

use regex::Regex;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shell {
    Bash,
    Zsh,
    Sh,
    Powershell,
    Pwsh,
    Cmd,
    Wsl,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Intent {
    Delete {
        path: String,
        recursive: bool,
        force: bool,
    },
    Write {
        path: String,
    },
    Read {
        path: String,
    },
    Exec {
        binary: String,
        args: Vec<String>,
    },
    Network {
        url: Option<String>,
        method: Option<String>,
    },
    Env {
        name: String,
        write: bool,
    },
    Unknown {
        raw: String,
    },
}

impl Intent {
    pub fn is_policy_intent(&self) -> bool {
        matches!(
            self,
            Intent::Delete { .. }
                | Intent::Write { .. }
                | Intent::Read { .. }
                | Intent::Network { .. }
                | Intent::Env { .. }
        )
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum IntentOrigin {
    #[default]
    Shell,
    ToolCall,
}

#[derive(Debug, Clone, Default)]
pub struct NormalisedCommand {
    pub intents: Vec<Intent>,
    pub scoped: Vec<Intent>,
    pub raw: String,
    pub origin: IntentOrigin,
    pub opaque: bool,
    pub unfiltered: Option<Vec<Intent>>,
}

pub const DEFAULT_SECRET_FILES: &[&str] = &[
    ".env",
    ".env.*",
    ".npmrc",
    "id_rsa*",
    "id_ed25519*",
    "*.pem",
    "*.key",
];

pub const DEFAULT_SECRET_FILE_TEMPLATES: &[&str] = &[
    ".env.example",
    ".env.sample",
    ".env.template",
    ".env.dist",
    ".env.defaults",
];

pub const DEFAULT_PROTECTED_PATHS: &[&str] = &[
    ".git/**",
    ".ellmgate/**",
    ".ssh/**",
    ".aws/**",
    ".gcloud/**",
    ".config/gcloud/**",
    ".pypirc",
    "*.p12",
    "*.pfx",
    "/etc/passwd",
    "/etc/shadow",
    "/etc/sudoers",
];

pub fn detect_shell(shell_binary: &str) -> Shell {
    let last_sep = shell_binary.rfind(['/', '\\']).map(|i| i + 1).unwrap_or(0);
    let base = shell_binary[last_sep..].to_lowercase();
    let base = base.strip_suffix(".exe").unwrap_or(&base);
    match base {
        "powershell" => Shell::Powershell,
        "pwsh" => Shell::Pwsh,
        "cmd" => Shell::Cmd,
        "wsl" => Shell::Wsl,
        "zsh" => Shell::Zsh,
        "sh" | "dash" | "ash" => Shell::Sh,
        "bash" => Shell::Bash,
        _ => Shell::Bash,
    }
}

type WrapperRegexes = (Regex, Regex, Regex);

fn build_wrapper_regexes() -> Result<WrapperRegexes, regex::Error> {
    Ok((
        Regex::new(r"(?i)^\s*(?:cmd(?:\.exe)?\s+/c)\s+(.+)$")?,
        Regex::new(r"(?i)^\s*(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:-c|-Command)\s+(.+)$")?,
        Regex::new(r"(?i)^\s*(?:bash|sh|zsh)\s+(?:-c)\s+(.+)$")?,
    ))
}

fn wrapper_regexes() -> Option<&'static WrapperRegexes> {
    static RES: OnceLock<Result<WrapperRegexes, regex::Error>> = OnceLock::new();
    RES.get_or_init(build_wrapper_regexes).as_ref().ok()
}

fn strip_quotes(s: &str) -> String {
    let trimmed = s.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return trimmed[1..trimmed.len() - 1].to_string();
        }
    }
    trimmed.to_string()
}

fn strip_wsl_prefix(command: &str) -> String {
    static RE: OnceLock<Result<Regex, regex::Error>> = OnceLock::new();
    match RE.get_or_init(|| Regex::new(r"(?i)^\s*wsl(?:\.exe)?\s+")) {
        Ok(re) => re.replace(command, "").into_owned(),
        Err(_) => command.to_string(),
    }
}

fn unwrap_shell_wrapper(command: &str, current_shell: Shell) -> Option<(String, Shell)> {
    let (cmd_re, ps_re, bash_re) = wrapper_regexes()?;
    if let Some(m) = cmd_re.captures(command)
        && current_shell != Shell::Cmd
    {
        return Some((
            strip_quotes(m.get(1).map(|g| g.as_str()).unwrap_or("")),
            Shell::Cmd,
        ));
    }
    if let Some(m) = ps_re.captures(command)
        && current_shell != Shell::Powershell
        && current_shell != Shell::Pwsh
    {
        return Some((
            strip_quotes(m.get(1).map(|g| g.as_str()).unwrap_or("")),
            Shell::Powershell,
        ));
    }
    if let Some(m) = bash_re.captures(command)
        && current_shell != Shell::Bash
        && current_shell != Shell::Sh
        && current_shell != Shell::Zsh
    {
        return Some((
            strip_quotes(m.get(1).map(|g| g.as_str()).unwrap_or("")),
            Shell::Bash,
        ));
    }
    None
}

pub fn normalise_command(command: &str, shell: Shell) -> NormalisedCommand {
    if let Some((unwrapped, unwrapped_shell)) = unwrap_shell_wrapper(command, shell) {
        return normalise_command(&unwrapped, unwrapped_shell);
    }

    match shell {
        Shell::Powershell | Shell::Pwsh => powershell::parse(command),
        Shell::Cmd => cmd::parse(command),
        Shell::Wsl => bash::parse(&strip_wsl_prefix(command)),
        Shell::Bash | Shell::Zsh | Shell::Sh => bash::parse(command),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_shell_recognises_every_dialect_by_basename() {
        assert_eq!(detect_shell("/usr/bin/powershell"), Shell::Powershell);
        assert_eq!(detect_shell("pwsh.exe"), Shell::Pwsh);
        assert_eq!(detect_shell("C:\\Windows\\System32\\cmd.exe"), Shell::Cmd);
        assert_eq!(detect_shell("wsl"), Shell::Wsl);
        assert_eq!(detect_shell("/bin/zsh"), Shell::Zsh);
        assert_eq!(detect_shell("/bin/dash"), Shell::Sh);
        assert_eq!(detect_shell("/bin/ash"), Shell::Sh);
        assert_eq!(detect_shell("/bin/sh"), Shell::Sh);
        assert_eq!(detect_shell("/bin/bash"), Shell::Bash);
    }

    #[test]
    fn detect_shell_falls_back_to_bash_for_unknown_shells() {
        assert_eq!(detect_shell("/usr/bin/fish"), Shell::Bash);
        assert_eq!(detect_shell("nu"), Shell::Bash);
    }

    #[test]
    fn unwraps_cmd_c_wrapper() {
        let unwrapped = unwrap_shell_wrapper(r#"cmd /c "del foo.txt""#, Shell::Bash);
        assert_eq!(unwrapped.map(|(_, shell)| shell), Some(Shell::Cmd));
        let result = normalise_command(r#"cmd /c "del foo.txt""#, Shell::Bash);
        assert!(matches!(&result.intents[0], Intent::Delete { path, .. } if path == "foo.txt"));
    }

    #[test]
    fn unwraps_powershell_command_wrapper() {
        let unwrapped =
            unwrap_shell_wrapper(r#"powershell -Command "Remove-Item foo.txt""#, Shell::Bash);
        assert_eq!(unwrapped.map(|(_, shell)| shell), Some(Shell::Powershell));
        let result = normalise_command(r#"powershell -Command "Remove-Item foo.txt""#, Shell::Bash);
        assert!(matches!(&result.intents[0], Intent::Delete { path, .. } if path == "foo.txt"));
    }

    #[test]
    fn unwraps_bash_c_wrapper_when_the_launching_shell_is_not_already_bash_like() {
        let unwrapped = unwrap_shell_wrapper(r#"bash -c "rm foo.txt""#, Shell::Cmd);
        assert_eq!(unwrapped.map(|(_, shell)| shell), Some(Shell::Bash));
        let result = normalise_command(r#"bash -c "rm foo.txt""#, Shell::Cmd);
        assert!(matches!(&result.intents[0], Intent::Delete { path, .. } if path == "foo.txt"));
    }

    #[test]
    fn does_not_unwrap_when_already_in_the_target_shell() {
        assert!(unwrap_shell_wrapper(r#"cmd /c "del foo.txt""#, Shell::Cmd).is_none());
    }

    #[test]
    fn wsl_strips_prefix_and_delegates_to_bash() {
        let result = normalise_command("wsl rm -rf /tmp/x", Shell::Wsl);
        assert!(
            matches!(&result.intents[0], Intent::Delete { path, recursive: true, force: true } if path == "/tmp/x")
        );
    }
}
