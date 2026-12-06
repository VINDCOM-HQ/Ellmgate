use std::path::PathBuf;
use std::process::ExitCode;

use anyhow::{Result, anyhow, bail};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetMode {
    Off,
    Open,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApplyConfig {
    pub ro: Vec<PathBuf>,
    pub rw: Vec<PathBuf>,
    pub net: NetMode,
    pub command: Vec<String>,
}

pub fn parse_args(args: &[String]) -> Result<ApplyConfig> {
    let mut ro = Vec::new();
    let mut rw = Vec::new();
    let mut net = NetMode::Off;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--ro" => {
                ro.push(PathBuf::from(need(args, i + 1, "--ro")?));
                i += 2;
            }
            "--rw" => {
                rw.push(PathBuf::from(need(args, i + 1, "--rw")?));
                i += 2;
            }
            "--net" => {
                net = match need(args, i + 1, "--net")? {
                    "off" => NetMode::Off,
                    "open" => NetMode::Open,
                    other => bail!("--net must be 'off' or 'open', got '{other}'"),
                };
                i += 2;
            }
            "--" => {
                i += 1;
                break;
            }
            other => bail!("unexpected sandbox-apply argument: {other}"),
        }
    }
    let command: Vec<String> = args[i..].to_vec();
    if command.is_empty() {
        bail!("no command supplied after --");
    }
    Ok(ApplyConfig { ro, rw, net, command })
}

fn need<'a>(args: &'a [String], idx: usize, flag: &str) -> Result<&'a str> {
    args.get(idx)
        .map(|s| s.as_str())
        .ok_or_else(|| anyhow!("{flag} needs a value"))
}

pub fn run_from_args(args: &[String]) -> ExitCode {
    if args.len() == 1 && args[0] == "--abi" {
        println!("{}", landlock_abi());
        return ExitCode::from(0);
    }

    let cfg = match parse_args(args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("sandbox-apply: {e}");
            return ExitCode::from(2);
        }
    };
    #[cfg(target_os = "linux")]
    {
        run_linux(cfg)
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = cfg;
        eprintln!("sandbox-apply: only supported on Linux");
        ExitCode::from(3)
    }
}

#[cfg(target_os = "linux")]
fn landlock_abi() -> i64 {
    const LANDLOCK_CREATE_RULESET_VERSION: libc::c_uint = 1;
    let ret = unsafe {
        libc::syscall(
            libc::SYS_landlock_create_ruleset,
            std::ptr::null::<libc::c_void>(),
            0usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    if ret < 0 { 0 } else { ret }
}

#[cfg(not(target_os = "linux"))]
fn landlock_abi() -> i64 {
    0
}

#[cfg(target_os = "linux")]
fn run_linux(cfg: ApplyConfig) -> ExitCode {
    unsafe {
        libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
    }

    if let Err(e) = apply_landlock(&cfg) {
        eprintln!("sandbox-apply: landlock: {e}");
        return ExitCode::from(3);
    }
    if let Err(e) = apply_seccomp(cfg.net) {
        eprintln!("sandbox-apply: seccomp: {e}");
        return ExitCode::from(3);
    }

    let err = exec_command(&cfg.command);
    eprintln!("sandbox-apply: exec {}: {err}", cfg.command[0]);
    ExitCode::from(3)
}

#[cfg(target_os = "linux")]
fn apply_landlock(cfg: &ApplyConfig) -> Result<()> {
    use landlock::{
        ABI, Access, AccessFs, CompatLevel, Compatible, Ruleset, RulesetAttr, RulesetCreatedAttr,
        RulesetStatus, path_beneath_rules,
    };

    let abi = ABI::V1;
    let read_only = AccessFs::from_read(abi);
    let read_write = AccessFs::from_all(abi);

    let created = Ruleset::default()
        .set_compatibility(CompatLevel::BestEffort)
        .handle_access(AccessFs::from_all(abi))?
        .create()?;

    let ro_paths: Vec<PathBuf> = cfg.ro.iter().filter(|p| p.exists()).cloned().collect();
    let rw_paths: Vec<PathBuf> = cfg.rw.iter().filter(|p| p.exists()).cloned().collect();

    let status = created
        .add_rules(path_beneath_rules(ro_paths, read_only))?
        .add_rules(path_beneath_rules(rw_paths, read_write))?
        .restrict_self()?;

    if status.ruleset == RulesetStatus::NotEnforced {
        bail!("Landlock is not supported or enabled on this kernel");
    }
    Ok(())
}

#[cfg(target_os = "linux")]
fn blocked_syscalls() -> Vec<libc::c_long> {
    vec![
        libc::SYS_ptrace,
        libc::SYS_process_vm_readv,
        libc::SYS_process_vm_writev,
        libc::SYS_bpf,
        libc::SYS_keyctl,
        libc::SYS_add_key,
        libc::SYS_request_key,
        libc::SYS_userfaultfd,
        libc::SYS_perf_event_open,
        libc::SYS_unshare,
        libc::SYS_setns,
        libc::SYS_mount,
        libc::SYS_umount2,
        libc::SYS_pivot_root,
        libc::SYS_kexec_load,
        libc::SYS_init_module,
        libc::SYS_finit_module,
        libc::SYS_delete_module,
        libc::SYS_io_uring_setup,
        libc::SYS_io_uring_enter,
        libc::SYS_io_uring_register,
    ]
}

#[cfg(target_os = "linux")]
fn target_arch() -> Result<seccompiler::TargetArch> {
    #[cfg(target_arch = "x86_64")]
    {
        Ok(seccompiler::TargetArch::x86_64)
    }
    #[cfg(target_arch = "aarch64")]
    {
        Ok(seccompiler::TargetArch::aarch64)
    }
    #[cfg(not(any(target_arch = "x86_64", target_arch = "aarch64")))]
    {
        bail!("unsupported architecture for seccomp filtering")
    }
}

#[cfg(target_os = "linux")]
fn apply_seccomp(net: NetMode) -> Result<()> {
    use seccompiler::{
        BpfProgram, SeccompAction, SeccompCmpArgLen, SeccompCmpOp, SeccompCondition, SeccompFilter,
        SeccompRule, apply_filter,
    };
    use std::collections::BTreeMap;

    let mut rules: BTreeMap<libc::c_long, Vec<SeccompRule>> = BTreeMap::new();
    for sc in blocked_syscalls() {
        rules.insert(sc, Vec::new());
    }

    if net == NetMode::Off {
        let inet = |domain: i64| -> Result<SeccompRule> {
            Ok(SeccompRule::new(vec![SeccompCondition::new(
                0,
                SeccompCmpArgLen::Dword,
                SeccompCmpOp::Eq,
                domain as u64,
            )?])?)
        };
        rules.insert(
            libc::SYS_socket,
            vec![
                inet(libc::AF_INET as i64)?,
                inet(libc::AF_INET6 as i64)?,
                inet(libc::AF_PACKET as i64)?,
            ],
        );
    }

    let filter = SeccompFilter::new(
        rules,
        SeccompAction::Allow,
        SeccompAction::Errno(libc::EPERM as u32),
        target_arch()?,
    )?;
    let program: BpfProgram = filter.try_into()?;
    apply_filter(&program)?;
    Ok(())
}

#[cfg(target_os = "linux")]
fn exec_command(command: &[String]) -> std::io::Error {
    use std::os::unix::process::CommandExt;
    std::process::Command::new(&command[0])
        .args(&command[1..])
        .exec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_paths_and_net() {
        let args: Vec<String> = [
            "--ro", "/usr", "--ro", "/lib", "--rw", "/work", "--net", "off", "--", "/bin/sh", "-c",
            "true",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let cfg = parse_args(&args).unwrap();
        assert_eq!(cfg.ro, vec![PathBuf::from("/usr"), PathBuf::from("/lib")]);
        assert_eq!(cfg.rw, vec![PathBuf::from("/work")]);
        assert_eq!(cfg.net, NetMode::Off);
        assert_eq!(cfg.command, vec!["/bin/sh", "-c", "true"]);
    }

    #[test]
    fn net_open_parsed() {
        let args: Vec<String> = ["--net", "open", "--", "/bin/true"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(parse_args(&args).unwrap().net, NetMode::Open);
    }

    #[test]
    fn defaults_net_off_when_unset() {
        let args: Vec<String> = ["--rw", "/work", "--", "/bin/true"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(parse_args(&args).unwrap().net, NetMode::Off);
    }

    #[test]
    fn rejects_bad_net() {
        let args: Vec<String> = ["--net", "loopback", "--", "/bin/true"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(parse_args(&args).is_err());
    }

    #[test]
    fn rejects_empty_command() {
        let args: Vec<String> = ["--ro", "/usr", "--"].iter().map(|s| s.to_string()).collect();
        assert!(parse_args(&args).is_err());
    }

    #[test]
    fn rejects_unknown_flag() {
        let args: Vec<String> = ["--bogus", "x", "--", "/bin/true"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert!(parse_args(&args).is_err());
    }
}
