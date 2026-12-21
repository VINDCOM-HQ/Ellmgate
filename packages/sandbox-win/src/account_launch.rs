use anyhow::{bail, Context, Result};
use std::path::{Path, PathBuf};
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{SetHandleInformation, HANDLE, HANDLE_FLAG_INHERIT};
use windows::Win32::System::Console::{
    GetStdHandle, STD_ERROR_HANDLE, STD_INPUT_HANDLE, STD_OUTPUT_HANDLE,
};
use windows::Win32::System::Registry::{KEY_READ, REG_BINARY, REG_DWORD};
use windows::Win32::System::Threading::{
    CreateProcessWithLogonW, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    LOGON_WITH_PROFILE, PROCESS_INFORMATION, STARTF_USESHOWWINDOW, STARTF_USESTDHANDLES,
    STARTUPINFOW,
};

use crate::args::Args;
use crate::dpapi::unprotect;
use crate::job::JobObject;
use crate::launch_plan::Accounts;
use crate::maintenance::ACCOUNT_REQUEST_FLAG;
use crate::registry::MachineKey;
use crate::sandbox_account::{
    parse_request, request_lines, AccountKind, ACCOUNTS_KEY_PATH, GROUP_NAME, INSTALLED_VALUE,
};
use crate::win_security::fill_random;
use crate::write_grant::{ensure_read_access, ensure_trustee_access, WriteSid};
use crate::write_scope::writable_roots;

const MAX_CREDENTIAL_BYTES: usize = 4096;
const MAX_REQUEST_BYTES: u64 = 64 * 1024;
const SW_HIDE: u16 = 0;

fn open_accounts_key() -> Option<MachineKey> {
    MachineKey::open(ACCOUNTS_KEY_PATH, KEY_READ)
}

pub fn read_installed_marker() -> Option<u32> {
    let key = open_accounts_key()?;
    let bytes = key.read_value(INSTALLED_VALUE, REG_DWORD, MAX_CREDENTIAL_BYTES)?;
    let word: [u8; 4] = bytes.get(..4)?.try_into().ok()?;
    Some(u32::from_le_bytes(word))
}

pub fn accounts() -> Accounts {
    if read_installed_marker() == Some(1) {
        Accounts::Installed
    } else {
        Accounts::Absent
    }
}

pub struct Secret(Vec<u16>);

impl Secret {
    fn as_pcwstr(&self) -> PCWSTR {
        PCWSTR(self.0.as_ptr())
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        self.0.iter_mut().for_each(|unit| *unit = 0);
    }
}

pub fn read_password(kind: AccountKind) -> Result<Secret> {
    let key = open_accounts_key().context("the sandbox account credentials are not readable")?;
    let blob = key
        .read_value(kind.credential_value(), REG_BINARY, MAX_CREDENTIAL_BYTES)
        .context("a sandbox account credential is missing")?;
    let text = unprotect(&blob, |plain| {
        std::str::from_utf8(plain).map(|text| {
            text.encode_utf16()
                .chain(std::iter::once(0))
                .collect::<Vec<u16>>()
        })
    })?;
    Ok(Secret(
        text.context("a sandbox account credential is not text")?,
    ))
}

fn group_sid() -> Result<Vec<u8>> {
    crate::account_install::account_sid(GROUP_NAME)
}

fn grant_group(args: &Args, group: &[u8]) -> Result<()> {
    writable_roots(&args.workspace, &args.state_dir, &args.allow_paths)
        .iter()
        .filter(|root| root.exists())
        .try_for_each(|root| {
            ensure_trustee_access(root, group).context(
                "failed to let the sandbox account use a writable folder (the user must own the folder or be allowed to change its permissions)",
            )
        })
}

fn grant_group_reads(read_paths: &[PathBuf], group: &[u8]) {
    let refused = read_paths
        .iter()
        .filter(|path| path.is_dir())
        .filter(|path| crate::read_grant::ensure_read_tree(path, group).is_err())
        .count();
    if refused > 0 {
        eprintln!("ellmgate-sandbox: warning: the sandbox account could not be allowed to read a read-only folder, so a command that reads it will fail");
    }
}

fn random_suffix() -> Result<String> {
    let mut random = [0u8; 16];
    fill_random(&mut random)?;
    Ok(random.iter().map(|byte| format!("{byte:02x}")).collect())
}

struct RequestFile(PathBuf);

impl Drop for RequestFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn write_request(state_dir: &Path, raw: &[String]) -> Result<RequestFile> {
    let text = request_lines(raw).context("the sandbox request contains a NUL byte")?;
    let path = state_dir.join(format!(".account-request-{}", random_suffix()?));
    std::fs::write(&path, text).context("writing the sandbox account request")?;
    Ok(RequestFile(path))
}

fn inheritable_std_handles() -> [HANDLE; 3] {
    [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE].map(|which| unsafe {
        let handle = GetStdHandle(which).unwrap_or_default();
        if !handle.is_invalid() {
            let _ = SetHandleInformation(handle, HANDLE_FLAG_INHERIT.0, HANDLE_FLAG_INHERIT);
        }
        handle
    })
}

fn launch_inner(kind: AccountKind, request: &Path, system: &Path) -> Result<PROCESS_INFORMATION> {
    let helper = crate::self_image::helper_path().context("locating the sandbox helper")?;
    let helper_text = helper.to_string_lossy();
    let request_text = request.to_string_lossy();
    if helper_text.contains('"') || request_text.contains('"') {
        bail!("the sandbox helper or request path contains a quote");
    }
    let application: Vec<u16> = helper_text
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let mut command_line: Vec<u16> =
        format!("\"{helper_text}\" {ACCOUNT_REQUEST_FLAG} \"{request_text}\"")
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
    let cwd: Vec<u16> = system
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let password = read_password(kind)?;
    let [input, output, error] = inheritable_std_handles();
    let startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        dwFlags: STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW,
        wShowWindow: SW_HIDE,
        hStdInput: input,
        hStdOutput: output,
        hStdError: error,
        ..Default::default()
    };
    let mut process = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessWithLogonW(
            &HSTRING::from(kind.user_name()),
            &HSTRING::from("."),
            password.as_pcwstr(),
            LOGON_WITH_PROFILE,
            PCWSTR(application.as_ptr()),
            PWSTR(command_line.as_mut_ptr()),
            CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            None,
            PCWSTR(cwd.as_ptr()),
            &startup,
            &mut process,
        )
    }
    .context("CreateProcessWithLogonW failed (the sandbox account may be disabled or denied sign-in by policy)")?;
    Ok(process)
}

pub fn run_as_account(args: &Args, kind: AccountKind, system: &Path) -> Result<i32> {
    let group = group_sid().context("the sandbox account group is missing")?;
    grant_group(args, &group)?;
    if args.home.is_dir() {
        ensure_read_access(&args.home, &group)
            .context("failed to let the sandbox account read the home folder")?;
    }
    grant_group_reads(&args.read_paths, &group);
    let request = write_request(&args.state_dir, &args.forwarded_argv()?)?;
    let job = JobObject::create(args.mode).context("failed to create Job Object")?;
    let process = launch_inner(kind, &request.0, system)?;
    let child = crate::spawn::ChildHandles {
        process: process.hProcess,
        thread: process.hThread,
    };
    crate::spawn::assign_and_verify_job(&job, &child)?;
    let exit = crate::spawn::resume_and_wait(&child)?;
    drop(child);
    drop(job);
    drop(request);
    Ok(exit)
}

fn read_request(path: &Path) -> Result<Vec<String>> {
    let metadata = std::fs::symlink_metadata(path).context("reading the sandbox request")?;
    if !metadata.is_file() || metadata.len() > MAX_REQUEST_BYTES {
        bail!("the sandbox request is not a plain file of a sensible size");
    }
    let text = std::fs::read_to_string(path).context("reading the sandbox request")?;
    let _ = std::fs::remove_file(path);
    Ok(parse_request(&text))
}

fn inner_args(path: &Path) -> Result<Args> {
    use clap::Parser;
    let argv = read_request(path)?;
    let parsed =
        Args::try_parse_from(std::iter::once(String::from("ellmgate-sandbox")).chain(argv))
            .map_err(|_| {
                anyhow::anyhow!("the sandbox request is not a valid sandbox invocation")
            })?;
    parsed.validate()?;
    Ok(parsed)
}

pub fn run_request(path: &Path) -> Result<i32> {
    let args = inner_args(path)?;
    crate::spawn::refuse_protected_roots(&args)?;
    let write_sids: Vec<WriteSid> =
        writable_roots(&args.workspace, &args.state_dir, &args.allow_paths)
            .iter()
            .filter(|root| root.exists())
            .map(|root| WriteSid::for_path(root))
            .collect::<Result<_>>()?;
    crate::spawn::run_restricted_token(args, &write_sids)
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "ellmgate-sbx-account-request-{}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("scratch folder");
        dir
    }

    #[test]
    fn the_account_request_rebuilt_from_parsed_args_parses_back_to_the_same_args() {
        let state = scratch();
        let state_text = state.to_str().expect("utf-8 scratch path");
        let args = Args::try_parse_from([
            "ellmgate-sandbox",
            "--mode",
            "workspace",
            "--workspace",
            r"C:\ws",
            "--state-dir",
            state_text,
            "--home",
            r"C:\Users\u",
            "--shell",
            "powershell.exe",
            "--allow-path",
            r"C:\extra dir",
            "--protected-path",
            r"C:\managed",
            "--allow-host",
            "api.example",
            "--allow-net",
            "--",
            "Write-Output",
            "a \"b\"",
            "--",
        ])
        .expect("should parse");
        let request = write_request(&args.state_dir, &args.forwarded_argv().expect("argv"))
            .expect("request written");
        let inner = inner_args(&request.0).expect("request parses");
        drop(request);
        std::fs::remove_dir(&state).expect("scratch folder removed");
        assert_eq!(inner, args);
    }
}
