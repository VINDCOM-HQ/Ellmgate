use crate::args::Shell;
use anyhow::{bail, Result};
use std::ffi::OsStr;
use std::path::{Path, PathBuf};

const MAX_COMMAND_LINE: usize = 32_000;
const MAX_CMD_COMMAND_LINE: usize = 8_000;
const CMD_SWITCHES: &str = "/D /E:ON /V:OFF /S /C";
const POWERSHELL_SWITCHES: &str = "-NoProfile -NonInteractive -OutputFormat Text -EncodedCommand";

fn search_absolute_path(name: &str, path_var: Option<&OsStr>) -> Option<PathBuf> {
    let path_var = path_var?;
    std::env::split_paths(path_var)
        .filter(|entry| entry.is_absolute())
        .map(|entry| entry.join(name))
        .find(|candidate| candidate.is_file())
}

pub fn resolve_shell(
    shell: Shell,
    system_dir: &Path,
    program_files: Option<&Path>,
    path_var: Option<&OsStr>,
) -> Option<PathBuf> {
    let candidate = match shell {
        Shell::Cmd => Some(system_dir.join("cmd.exe")),
        Shell::WinPs => Some(
            system_dir
                .join("WindowsPowerShell")
                .join("v1.0")
                .join("powershell.exe"),
        ),
        Shell::Pwsh => program_files
            .map(|root| root.join("PowerShell").join("7").join("pwsh.exe"))
            .filter(|path| path.is_file())
            .or_else(|| search_absolute_path("pwsh.exe", path_var)),
    };
    candidate.filter(|path| path.is_absolute() && path.is_file())
}

fn encode_powershell(script: &str) -> String {
    const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = chunk.get(1).copied().map(u32::from).unwrap_or(0);
        let b2 = chunk.get(2).copied().map(u32::from).unwrap_or(0);
        let triple = (b0 << 16) | (b1 << 8) | b2;
        let symbol = |shift: u32| char::from(ALPHABET[((triple >> shift) & 0x3f) as usize]);
        out.push(symbol(18));
        out.push(symbol(12));
        out.push(if chunk.len() > 1 { symbol(6) } else { '=' });
        out.push(if chunk.len() > 2 { symbol(0) } else { '=' });
    }
    out
}

pub fn powershell_script(cwd: &Path, user_command: &str) -> String {
    let location = cwd.to_string_lossy().replace('\'', "''");
    format!("Set-Location -LiteralPath '{location}'\n{user_command}")
}

pub fn command_line(shell: Shell, executable: &Path, user_command: &str) -> Result<String> {
    if user_command.contains('\0') {
        bail!("command contains NUL byte");
    }
    let exe = executable.to_string_lossy();
    if exe.contains('"') {
        bail!("shell path contains a quote");
    }
    let line = match shell {
        Shell::Cmd => {
            if user_command.contains(['\r', '\n']) {
                bail!("cmd.exe commands must be a single line");
            }
            let line = format!("\"{exe}\" {CMD_SWITCHES} \"{user_command}\"");
            if line.len() > MAX_CMD_COMMAND_LINE {
                bail!("command is too long for cmd.exe");
            }
            line
        }
        Shell::Pwsh | Shell::WinPs => {
            if user_command.contains('\r') {
                bail!("PowerShell scripts must use LF line endings");
            }
            format!(
                "\"{exe}\" {POWERSHELL_SWITCHES} {}",
                encode_powershell(user_command)
            )
        }
    };
    if line.encode_utf16().count() > MAX_COMMAND_LINE {
        bail!("command line is too long");
    }
    Ok(line)
}

fn starts_with_ignoring_case(path: &Path, root: &Path) -> bool {
    let path = path.to_string_lossy().to_lowercase().replace('/', "\\");
    let root = root.to_string_lossy().to_lowercase().replace('/', "\\");
    let root = root.trim_end_matches('\\');
    path == root || path.starts_with(&format!("{root}\\"))
}

fn without_verbatim_drive_prefix(path: PathBuf) -> PathBuf {
    let text = path.to_string_lossy();
    match text.strip_prefix(r"\\?\") {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') => PathBuf::from(rest),
        _ => path,
    }
}

fn resolve_existing(path: &Path) -> PathBuf {
    std::fs::canonicalize(path)
        .map(without_verbatim_drive_prefix)
        .unwrap_or_else(|_| path.to_path_buf())
}

pub fn child_cwd(
    workspace: &Path,
    allow_paths: &[PathBuf],
    requested: Option<&Path>,
) -> Result<PathBuf> {
    let Some(requested) = requested else {
        return Ok(workspace.to_path_buf());
    };
    let has_traversal = requested
        .to_string_lossy()
        .split(['/', '\\'])
        .any(|segment| segment == "." || segment == "..");
    if has_traversal {
        bail!("cwd must not contain . or .. segments");
    }
    let resolved = resolve_existing(requested);
    let allowed = std::iter::once(workspace)
        .chain(allow_paths.iter().map(PathBuf::as_path))
        .any(|root| starts_with_ignoring_case(&resolved, &resolve_existing(root)));
    if !allowed {
        bail!("cwd must be inside the workspace or an allowed path");
    }
    Ok(resolved)
}

#[cfg(test)]
#[path = "shell_command_tests.rs"]
mod tests;
