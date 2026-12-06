const RS: char = '\u{1e}';
const CMD_EXIT_CODE_VARIABLE: &str = "ELLMGATE_PROBE_RC";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellFamily {
    Posix,
    Cmd,
    PowerShell,
    Fish,
    Nu,
    Other,
}

pub fn shell_name(shell_path: &str) -> String {
    shell_path
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(shell_path)
        .trim_end_matches(".exe")
        .trim_end_matches(".EXE")
        .to_lowercase()
}

pub fn classify(shell_path: &str) -> ShellFamily {
    match shell_name(shell_path).as_str() {
        "sh" | "bash" | "zsh" | "dash" | "ksh" => ShellFamily::Posix,
        "cmd" => ShellFamily::Cmd,
        "powershell" | "pwsh" => ShellFamily::PowerShell,
        "fish" => ShellFamily::Fish,
        "nu" => ShellFamily::Nu,
        _ => ShellFamily::Other,
    }
}

pub fn cmd_quotes_are_balanced(command: &str) -> bool {
    command.matches('"').count().is_multiple_of(2)
}

fn cmd_accepts_a_trailer(command: &str) -> bool {
    cmd_quotes_are_balanced(command) && !command.trim_end().ends_with('^')
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CwdProbe {
    nonce: String,
}

impl CwdProbe {
    pub fn new() -> anyhow::Result<Self> {
        let mut bytes = [0u8; 16];
        getrandom::getrandom(&mut bytes)
            .map_err(|error| anyhow::anyhow!("could not create a cwd probe nonce: {error}"))?;
        Ok(Self {
            nonce: hex::encode(bytes),
        })
    }

    fn open_marker(&self) -> String {
        format!("{RS}{}{RS}", self.nonce)
    }

    fn close_marker(&self) -> String {
        format!("{RS}/{}{RS}", self.nonce)
    }

    fn posix_cwd_expression() -> &'static str {
        if cfg!(target_os = "windows") {
            "\"$(pwd -W 2>/dev/null || pwd)\""
        } else {
            "\"$PWD\""
        }
    }

    pub fn posix_trap_line(&self) -> String {
        format!(
            "trap 'printf \"%s%s%s\" \"{}\" {} \"{}\"' EXIT",
            self.open_marker(),
            Self::posix_cwd_expression(),
            self.close_marker()
        )
    }

    fn cmd_trailer(&self) -> String {
        format!(
            "& call set {CMD_EXIT_CODE_VARIABLE}=%^errorlevel%& <nul set /p \"={}\"& cd& <nul set /p \"={}\"& call exit %^{CMD_EXIT_CODE_VARIABLE}%",
            self.open_marker(),
            self.close_marker()
        )
    }

    pub fn powershell_report_statement(&self) -> String {
        format!(
            "[Console]::Out.Write('{}' + $PWD.ProviderPath + '{}')",
            self.open_marker(),
            self.close_marker()
        )
    }

    pub fn wrap_cmd(&self, command: &str) -> Option<String> {
        cmd_accepts_a_trailer(command).then(|| format!("{command}{}", self.cmd_trailer()))
    }

    pub fn wrap_posix(&self, command: &str) -> String {
        format!("{}\n{command}", self.posix_trap_line())
    }

    pub fn extract(&self, stdout: &mut String) -> Option<String> {
        let open = self.open_marker();
        let close = self.close_marker();
        let start = stdout.rfind(&open)?;
        let value_start = start + open.len();
        let value_end = value_start + stdout[value_start..].find(&close)?;
        let cwd = stdout[value_start..value_end].trim().to_string();
        let remainder = stdout[value_end + close.len()..].to_string();
        stdout.truncate(start);
        stdout.push_str(&remainder);
        if cwd.is_empty() {
            None
        } else {
            Some(native_path_from_shell(&cwd))
        }
    }
}

pub fn native_path_from_shell(raw: &str) -> String {
    if cfg!(target_os = "windows") {
        windows_path_from_shell(raw)
    } else {
        raw.to_string()
    }
}

fn single_drive_letter(segment: &str) -> Option<char> {
    let mut chars = segment.chars();
    match (chars.next(), chars.next()) {
        (Some(letter), None) if letter.is_ascii_alphabetic() => Some(letter.to_ascii_uppercase()),
        _ => None,
    }
}

fn drive_path(letter: char, rest: &str) -> String {
    let tail = rest.trim_start_matches(['/', '\\']).replace('/', "\\");
    format!("{letter}:\\{tail}")
}

fn split_first_segment(path: &str) -> (&str, &str) {
    match path.find('/') {
        Some(index) => (&path[..index], &path[index..]),
        None => (path, ""),
    }
}

fn posix_drive_path(after_root: &str) -> Option<String> {
    let after_cygdrive = after_root.strip_prefix("cygdrive/").unwrap_or(after_root);
    let (segment, rest) = split_first_segment(after_cygdrive);
    single_drive_letter(segment).map(|letter| drive_path(letter, rest))
}

fn unc_path(after_double_slash: &str) -> Option<String> {
    let (server, _) = split_first_segment(after_double_slash);
    if server.is_empty() {
        return None;
    }
    Some(format!("\\\\{}", after_double_slash.replace('/', "\\")))
}

fn drive_qualified_path(raw: &str) -> Option<String> {
    let mut chars = raw.chars();
    let letter = chars.next().filter(char::is_ascii_alphabetic)?;
    if chars.next() != Some(':') {
        return None;
    }
    let rest = chars.as_str();
    if rest.is_empty() || rest.starts_with(['/', '\\']) {
        Some(drive_path(letter.to_ascii_uppercase(), rest))
    } else {
        None
    }
}

pub fn windows_path_from_shell(raw: &str) -> String {
    let translated = if let Some(after) = raw.strip_prefix("//") {
        unc_path(after)
    } else if let Some(after) = raw.strip_prefix('/') {
        posix_drive_path(after)
    } else {
        drive_qualified_path(raw)
    };
    translated.unwrap_or_else(|| raw.to_string())
}

#[cfg(test)]
#[path = "shell_cwd_probe_test_support.rs"]
pub(crate) mod test_support;

#[cfg(test)]
#[path = "shell_cwd_probe_tests.rs"]
mod tests;
