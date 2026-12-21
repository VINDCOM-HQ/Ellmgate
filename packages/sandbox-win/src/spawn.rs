use crate::appcontainer::{self, AppContainerProfile};
use crate::args::{Args, Shell};
use crate::env::{build_account_env, build_appcontainer_env, build_env_block};
use crate::firewall_marker::NOT_INSTALLED_MESSAGE;
use crate::job::JobObject;
use crate::launch_plan::{self, ContainerNetwork, Launch};
use crate::loopback;
use crate::loopback_scope::{loopback_grant, LoopbackScope};
use crate::startup_info::AttributeList;
use crate::token::{create_restricted, TokenHandle};
use crate::wfp::{self, NarrowingError, WfpGuard};
use crate::write_grant::{ensure_write_access, WriteSid};
use crate::write_scope::writable_roots;
use anyhow::{bail, Context, Result};
use std::ffi::OsString;
use std::mem;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::ffi::OsStringExt;
use std::path::Path;
use windows::core::{w, PCWSTR, PWSTR};
use windows::Win32::Foundation::{
    CloseHandle, BOOL, E_ACCESSDENIED, HANDLE, WAIT_FAILED, WAIT_OBJECT_0,
};
use windows::Win32::Security::PSID;
use windows::Win32::System::JobObjects::IsProcessInJob;
use windows::Win32::System::LibraryLoader::SetDllDirectoryW;
use windows::Win32::System::SystemInformation::GetSystemDirectoryW;
use windows::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, GetExitCodeProcess, ResumeThread, TerminateProcess,
    WaitForSingleObject, CREATE_BREAKAWAY_FROM_JOB, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, INFINITE, PROCESS_CREATION_FLAGS, PROCESS_INFORMATION,
    STARTUPINFOW,
};

fn to_utf16(s: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    s.as_ref().encode_wide().chain(std::iter::once(0)).collect()
}

fn system_directory() -> Result<std::path::PathBuf> {
    let mut buffer = vec![0u16; 260];
    let written = unsafe { GetSystemDirectoryW(Some(&mut buffer)) } as usize;
    if written == 0 || written >= buffer.len() {
        bail!("GetSystemDirectoryW failed");
    }
    Ok(std::path::PathBuf::from(OsString::from_wide(
        &buffer[..written],
    )))
}

pub fn harden_process_search_paths() -> Result<()> {
    unsafe { SetDllDirectoryW(w!("")) }.context("SetDllDirectoryW failed")?;
    std::env::set_current_dir(system_directory()?).context("set_current_dir failed")?;
    Ok(())
}

struct ShellLaunch {
    application: Vec<u16>,
    command_line: Vec<u16>,
    cwd: Vec<u16>,
    cwd_path: std::path::PathBuf,
}

impl ShellLaunch {
    fn prepare(args: &Args) -> Result<Self> {
        let system = system_directory()?;
        let program_files = std::env::var_os("ProgramFiles").map(std::path::PathBuf::from);
        let path_var = std::env::var_os("PATH");
        let executable = crate::shell_command::resolve_shell(
            args.shell,
            &system,
            program_files.as_deref(),
            path_var.as_deref(),
        )
        .ok_or_else(|| {
            anyhow::anyhow!("the requested shell was not found in a trusted location")
        })?;
        let cwd_path = crate::shell_command::child_cwd(
            &args.workspace,
            &args.allow_paths,
            args.cwd.as_deref(),
        )?;
        let script = match args.shell {
            Shell::Cmd => args.command_string(),
            Shell::Pwsh | Shell::WinPs => {
                crate::shell_command::powershell_script(&cwd_path, &args.command_string())
            }
        };
        let line = crate::shell_command::command_line(args.shell, &executable, &script)?;
        Ok(Self {
            application: to_utf16(executable.as_os_str()),
            command_line: to_utf16(OsString::from(line)),
            cwd: to_utf16(cwd_path.as_os_str()),
            cwd_path,
        })
    }
}

fn current_process_is_in_a_job() -> bool {
    let mut in_job = BOOL::default();
    unsafe { IsProcessInJob(GetCurrentProcess(), None, &mut in_job) }.is_ok() && in_job.as_bool()
}

fn create_process_once(
    token: HANDLE,
    launch: &mut ShellLaunch,
    flags: PROCESS_CREATION_FLAGS,
    env_block: &[u16],
    startup: &STARTUPINFOW,
) -> windows::core::Result<PROCESS_INFORMATION> {
    let mut pi = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessAsUserW(
            token,
            PCWSTR(launch.application.as_ptr()),
            PWSTR(launch.command_line.as_mut_ptr()),
            None,
            None,
            false,
            flags,
            Some(env_block.as_ptr() as *const _),
            PCWSTR(launch.cwd.as_ptr()),
            startup,
            &mut pi,
        )?;
    }
    Ok(pi)
}

fn create_process_as_user(
    token: HANDLE,
    launch: &mut ShellLaunch,
    flags: PROCESS_CREATION_FLAGS,
    env_block: &[u16],
    startup: &STARTUPINFOW,
) -> Result<PROCESS_INFORMATION> {
    match create_process_once(token, launch, flags, env_block, startup) {
        Err(error) if error.code() == E_ACCESSDENIED && current_process_is_in_a_job() => {
            let nested = PROCESS_CREATION_FLAGS(flags.0 & !CREATE_BREAKAWAY_FROM_JOB.0);
            create_process_once(token, launch, nested, env_block, startup)
        }
        other => other,
    }
    .context("CreateProcessAsUserW failed")
}

pub struct ChildHandles {
    pub process: HANDLE,
    pub thread: HANDLE,
}

impl Drop for ChildHandles {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.thread);
            let _ = CloseHandle(self.process);
        }
    }
}

fn cwd_is_directory(p: &Path) -> bool {
    std::fs::metadata(p).map(|m| m.is_dir()).unwrap_or(false)
}

pub fn refuse_protected_roots(args: &Args) -> Result<()> {
    let helper = crate::self_image::helper_path().ok();
    let system = system_directory().ok();
    let protected = crate::protected_roots::protected_folders(
        &crate::protected_roots::Inputs {
            passed: &args.protected_paths,
            state_dir: &args.state_dir,
            helper: helper.as_deref(),
            system_dir: system.as_deref(),
        },
        &|name| std::env::var(name).ok(),
    );
    let roots = writable_roots(&args.workspace, &args.state_dir, &args.allow_paths);
    let protected = crate::protected_roots::with_resolved(&protected);
    crate::protected_roots::refuse_covering(
        &crate::protected_roots::with_resolved(&roots),
        &protected,
    )?;
    crate::protected_roots::refuse_broad_reads(
        &crate::protected_roots::with_resolved(&args.read_paths),
        &protected,
    )
}

pub fn run(args: Args) -> Result<i32> {
    args.validate()?;
    refuse_protected_roots(&args)?;
    let launch = launch_plan::launch(
        args.mode,
        args.network(),
        args.local_reach(),
        crate::account_launch::accounts(),
    );
    if matches!(launch, Launch::AppContainer(_)) && args.shell != Shell::Cmd {
        bail!("PowerShell cannot run inside the AppContainer that confines this command; the command must run through cmd.exe");
    }
    let write_sids = grant_writable_roots(&args)?;
    record_grants(&args);
    match launch {
        Launch::SandboxAccount(kind) => {
            crate::account_launch::run_as_account(&args, kind, &system_directory()?)
        }
        Launch::AppContainer(network) => run_appcontainer(args, &write_sids, network),
    }
}

fn record_grants(args: &Args) {
    let roots: Vec<std::path::PathBuf> =
        writable_roots(&args.workspace, &args.state_dir, &args.allow_paths)
            .into_iter()
            .filter(|root| root.exists())
            .collect();
    let recorded = crate::grant_record::read_recorded();
    let updated = crate::grant_record::with_added(&recorded, &roots);
    if updated != recorded && crate::grant_record::write_recorded(&updated).is_err() {
        eprintln!("ellmgate-sandbox: warning: the folder grant record could not be updated, so cleanup may miss a folder");
    }
}

pub fn run_cleanup(request: &crate::maintenance::CleanupRequest) -> i32 {
    let recorded = crate::grant_record::read_recorded();
    let plan = crate::grant_record::plan_cleanup(&recorded, &request.keep);
    println!("{}", crate::grant_record::describe(&plan, request.apply));
    if !request.apply {
        return 0;
    }
    let group = crate::account_install::account_sid(crate::sandbox_account::GROUP_NAME).ok();
    let failed: Vec<std::path::PathBuf> = plan
        .remove
        .iter()
        .filter(|path| path.exists())
        .filter(|path| {
            let Ok(sid) = WriteSid::for_path(path) else {
                return true;
            };
            let trustees: Vec<&[u8]> = sid
                .both()
                .into_iter()
                .chain(group.iter().map(Vec::as_slice))
                .collect();
            crate::write_grant::remove_access(path, &trustees).is_err()
        })
        .cloned()
        .collect();
    let remaining: Vec<std::path::PathBuf> = plan
        .keep
        .iter()
        .cloned()
        .chain(failed.iter().cloned())
        .collect();
    if crate::grant_record::write_recorded(&remaining).is_err() {
        eprintln!("ellmgate-sandbox: cleanup could not rewrite the folder grant record");
        return 3;
    }
    if failed.is_empty() {
        0
    } else {
        eprintln!("ellmgate-sandbox: cleanup could not change the permissions of some folders; they stay in the record");
        3
    }
}

fn grant_writable_roots(args: &Args) -> Result<Vec<WriteSid>> {
    let roots = writable_roots(&args.workspace, &args.state_dir, &args.allow_paths);
    roots
        .iter()
        .filter(|root| root.exists())
        .map(|root| {
            let sid = WriteSid::for_path(root)
                .context("failed to derive the write capability for a writable folder")?;
            ensure_write_access(root, &sid).context(
                "failed to grant the sandbox write access to a writable folder (the user must own the folder or be allowed to change its permissions)",
            )?;
            Ok(sid)
        })
        .collect()
}

fn run_appcontainer(args: Args, write_sids: &[WriteSid], network: ContainerNetwork) -> Result<i32> {
    let job = JobObject::create(args.mode).context("failed to create Job Object")?;

    let profile_name = appcontainer::generate_profile_name();
    let profile = AppContainerProfile::create(&profile_name)
        .context("failed to create AppContainer profile")?;

    let network_sids = appcontainer::network_capability_sids(network.capabilities())
        .context("failed to build the AppContainer network capabilities")?;
    let loopback_guard = match network.loopback(args.loopback_scope()) {
        Some(scope) => grant_loopback(scope, profile.sid(), network)?,
        None => None,
    };

    let token: TokenHandle = create_restricted(args.mode, write_sids)
        .context("failed to create restricted token for AppContainer child")?;

    let mut launch = ShellLaunch::prepare(&args)?;
    let env_pairs = build_appcontainer_env(&args, network);
    let env_block = build_env_block(&env_pairs);
    if !cwd_is_directory(&launch.cwd_path) {
        eprintln!("ellmgate-sandbox: warning: working directory does not exist");
    }

    let mut attr_list = AttributeList::with_security_capabilities(
        profile.sid(),
        appcontainer::capability_entries(write_sids, &network_sids),
    )
    .context("failed to build attribute list for AppContainer")?;
    let si_ex = attr_list.startup_info_ex();

    let creation_flags = CREATE_SUSPENDED
        | CREATE_BREAKAWAY_FROM_JOB
        | CREATE_UNICODE_ENVIRONMENT
        | EXTENDED_STARTUPINFO_PRESENT;

    let pi = create_process_as_user(
        token.raw(),
        &mut launch,
        creation_flags,
        &env_block,
        &si_ex.StartupInfo,
    )?;

    let child = ChildHandles {
        process: pi.hProcess,
        thread: pi.hThread,
    };

    assign_and_verify_job(&job, &child)?;

    let exit = resume_and_wait(&child)?;

    drop(child);
    drop(job);
    drop(token);
    drop(loopback_guard);
    drop(profile);
    Ok(exit)
}

fn grant_loopback(
    scope: LoopbackScope,
    sid: PSID,
    network: ContainerNetwork,
) -> Result<Option<WfpGuard>> {
    let attempt = match (scope, network) {
        (LoopbackScope::ProxyPortsOnly, ContainerNetwork::Proxy { http, socks }) => {
            Some(wfp::restrict_loopback_to_proxy(sid, http, socks))
        }
        (LoopbackScope::ProxyPortsOnly, _) => {
            bail!("loopback can only be narrowed to the proxy ports of a proxied command")
        }
        (LoopbackScope::AnyPort, _) => None,
    };
    let (narrowing, failure) = match attempt {
        None => (None, None),
        Some(Ok(guard)) => (Some(guard), None),
        Some(Err(error)) => (None, Some(error)),
    };
    let grant = loopback_grant(scope, narrowing.is_some());
    if grant.adds_exemption() {
        loopback::add_exemption(sid)
            .context("failed to register AppContainer loopback exemption")?;
    } else {
        match failure {
            Some(NarrowingError::NotInstalled) => eprintln!("{NOT_INSTALLED_MESSAGE}"),
            _ => eprintln!(
                "ellmgate-sandbox: loopback could not be limited to the proxy ports; network access is off for this command"
            ),
        }
    }
    Ok(narrowing)
}

pub fn run_restricted_token(args: Args, write_sids: &[WriteSid]) -> Result<i32> {
    let job = JobObject::create(args.mode).context("failed to create Job Object")?;

    let token: TokenHandle =
        create_restricted(args.mode, write_sids).context("failed to create restricted token")?;

    let mut launch = ShellLaunch::prepare(&args)?;
    let env_pairs = build_account_env(&args);
    let env_block = build_env_block(&env_pairs);
    if !cwd_is_directory(&launch.cwd_path) {
        eprintln!("ellmgate-sandbox: warning: working directory does not exist");
    }

    let si = STARTUPINFOW {
        cb: mem::size_of::<STARTUPINFOW>() as u32,
        ..STARTUPINFOW::default()
    };

    let creation_flags = CREATE_SUSPENDED | CREATE_BREAKAWAY_FROM_JOB | CREATE_UNICODE_ENVIRONMENT;

    let pi = create_process_as_user(token.raw(), &mut launch, creation_flags, &env_block, &si)?;

    let child = ChildHandles {
        process: pi.hProcess,
        thread: pi.hThread,
    };

    assign_and_verify_job(&job, &child)?;

    let exit = resume_and_wait(&child)?;

    drop(child);
    drop(job);
    drop(token);
    Ok(exit)
}

pub fn assign_and_verify_job(job: &JobObject, child: &ChildHandles) -> Result<()> {
    if let Err(e) = job.assign(child.process) {
        unsafe {
            let _ = TerminateProcess(child.process, 1);
        }
        return Err(e).context("failed to assign child to Job Object");
    }

    let mut in_any_job: BOOL = BOOL(0);
    let ok = unsafe { IsProcessInJob(child.process, None, &mut in_any_job) };
    if ok.is_err() || !in_any_job.as_bool() {
        unsafe {
            let _ = TerminateProcess(child.process, 1);
        }
        bail!("Job Object assignment did not take effect — refusing to run child");
    }
    Ok(())
}

pub fn resume_and_wait(child: &ChildHandles) -> Result<i32> {
    let prev_suspend = unsafe { ResumeThread(child.thread) };
    if prev_suspend == u32::MAX {
        bail!("ResumeThread failed");
    }

    let wait_result = unsafe { WaitForSingleObject(child.process, INFINITE) };
    if wait_result == WAIT_FAILED {
        bail!("WaitForSingleObject failed");
    }
    if wait_result != WAIT_OBJECT_0 {
        bail!(
            "WaitForSingleObject unexpected result: {:#x}",
            wait_result.0
        );
    }

    let mut exit: u32 = 0;
    unsafe {
        GetExitCodeProcess(child.process, &mut exit).context("GetExitCodeProcess failed")?;
    }
    Ok(exit as i32)
}
