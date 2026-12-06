use std::collections::BTreeMap;
use std::os::unix::process::CommandExt;
use std::path::Path;

use anyhow::{Context, Result, anyhow, bail};
use landlock::{
    ABI, Access, AccessFs, AccessNet, BitFlags, CompatLevel, Compatible, PathBeneath, PathFd,
    Ruleset, RulesetAttr, RulesetCreatedAttr, RulesetStatus, Scope,
};
use seccompiler::{
    BpfProgram, SeccompAction, SeccompCmpArgLen, SeccompCmpOp, SeccompCondition, SeccompFilter,
    SeccompRule, TargetArch, sock_filter,
};

use super::landlock::{DEVICES, Net, PROXY_VARIABLES, Plan, READ_ONLY_SYSTEM};

const FLOOR: ABI = ABI::V1;
const TARGET: ABI = ABI::V6;
const X32_SYSCALL_BIT: u32 = 0x4000_0000;
const NAMESPACE_FLAGS: [libc::c_int; 7] = [
    libc::CLONE_NEWNS,
    libc::CLONE_NEWCGROUP,
    libc::CLONE_NEWUTS,
    libc::CLONE_NEWIPC,
    libc::CLONE_NEWUSER,
    libc::CLONE_NEWPID,
    libc::CLONE_NEWNET,
];

pub(crate) const DENIED_CALLS: [libc::c_long; 37] = [
    libc::SYS_unshare,
    libc::SYS_setns,
    libc::SYS_mount,
    libc::SYS_umount2,
    libc::SYS_pivot_root,
    libc::SYS_chroot,
    libc::SYS_ptrace,
    libc::SYS_process_vm_readv,
    libc::SYS_process_vm_writev,
    libc::SYS_bpf,
    libc::SYS_perf_event_open,
    libc::SYS_keyctl,
    libc::SYS_add_key,
    libc::SYS_request_key,
    libc::SYS_kexec_load,
    libc::SYS_kexec_file_load,
    libc::SYS_init_module,
    libc::SYS_finit_module,
    libc::SYS_delete_module,
    libc::SYS_userfaultfd,
    libc::SYS_io_uring_setup,
    libc::SYS_io_uring_enter,
    libc::SYS_io_uring_register,
    libc::SYS_open_by_handle_at,
    libc::SYS_name_to_handle_at,
    libc::SYS_fsopen,
    libc::SYS_fsmount,
    libc::SYS_fsconfig,
    libc::SYS_fspick,
    libc::SYS_move_mount,
    libc::SYS_open_tree,
    libc::SYS_mount_setattr,
    libc::SYS_quotactl,
    libc::SYS_swapon,
    libc::SYS_swapoff,
    libc::SYS_reboot,
    libc::SYS_acct,
];

pub(crate) fn run(args: &[String]) -> Result<()> {
    let plan = super::landlock::parse(args).map_err(|reason| anyhow!(reason))?;
    prepare_folders(&plan)?;
    restrict(&plan)?;
    install_filter(plan.net)?;
    let failure = command(&plan).exec();
    Err(anyhow!("could not start the sandboxed command: {failure}"))
}

fn prepare_folders(plan: &Plan) -> Result<()> {
    use std::os::unix::fs::DirBuilderExt;
    for dir in [&plan.home, &plan.tmp] {
        match std::fs::DirBuilder::new().mode(0o700).create(dir) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(error) => {
                return Err(error).with_context(|| format!("could not create {dir}"));
            }
        }
        let metadata =
            std::fs::symlink_metadata(dir).with_context(|| format!("could not inspect {dir}"))?;
        if !metadata.file_type().is_dir() {
            bail!("the sandbox folder {dir} is not a directory")
        }
    }
    Ok(())
}

fn rights_for(path: &Path, wanted: BitFlags<AccessFs>) -> BitFlags<AccessFs> {
    if std::fs::metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
        wanted
    } else {
        wanted & AccessFs::from_file(TARGET)
    }
}

pub(crate) fn grants(plan: &Plan) -> Vec<(String, bool)> {
    let read_only = READ_ONLY_SYSTEM
        .iter()
        .map(|path| (path.to_string(), false))
        .chain(plan.read.iter().map(|path| (path.clone(), false)));
    let writable = DEVICES
        .iter()
        .map(|path| path.to_string())
        .chain(plan.write.iter().cloned())
        .chain([plan.home.clone(), plan.tmp.clone()])
        .map(|path| (path, true));
    read_only.chain(writable).collect()
}

fn restrict(plan: &Plan) -> Result<()> {
    let read = AccessFs::from_read(TARGET);
    let all = AccessFs::from_all(TARGET);
    let mut ruleset = Ruleset::default()
        .set_compatibility(CompatLevel::HardRequirement)
        .handle_access(AccessFs::from_all(FLOOR))?
        .set_compatibility(CompatLevel::BestEffort)
        .handle_access(all)?;
    if plan.net == Net::Denied {
        ruleset = ruleset.handle_access(AccessNet::from_all(TARGET))?;
    }
    let mut created = ruleset.scope(Scope::from_all(TARGET))?.create()?;
    for (path, writable) in grants(plan) {
        let Ok(fd) = PathFd::new(&path) else {
            continue;
        };
        let wanted = if writable { all } else { read };
        created = created.add_rule(PathBeneath::new(fd, rights_for(Path::new(&path), wanted)))?;
    }
    let status = created.restrict_self()?;
    if status.ruleset == RulesetStatus::NotEnforced || !status.no_new_privs {
        bail!("the Landlock sandbox could not be enforced on this kernel")
    }
    Ok(())
}

fn condition(
    index: u8,
    len: SeccompCmpArgLen,
    op: SeccompCmpOp,
    value: u64,
) -> Result<SeccompCondition> {
    SeccompCondition::new(index, len, op, value)
        .map_err(|error| anyhow!("could not build a seccomp condition: {error}"))
}

fn rule(conditions: Vec<SeccompCondition>) -> Result<SeccompRule> {
    SeccompRule::new(conditions).map_err(|error| anyhow!("could not build a seccomp rule: {error}"))
}

fn widen(value: libc::c_int) -> Result<u64> {
    u64::try_from(value).map_err(|_| anyhow!("a seccomp value does not fit"))
}

pub(crate) fn rules(net: Net) -> Result<BTreeMap<i64, Vec<SeccompRule>>> {
    let mut rules: BTreeMap<i64, Vec<SeccompRule>> = BTreeMap::new();
    for call in DENIED_CALLS {
        rules.insert(call, Vec::new());
    }
    let unix = widen(libc::AF_UNIX)?;
    let socket = match net {
        Net::Denied => Vec::new(),
        Net::Open => vec![rule(vec![condition(
            0,
            SeccompCmpArgLen::Dword,
            SeccompCmpOp::Eq,
            unix,
        )?])?],
    };
    rules.insert(libc::SYS_socket, socket);
    rules.insert(
        libc::SYS_socketpair,
        vec![rule(vec![condition(
            0,
            SeccompCmpArgLen::Dword,
            SeccompCmpOp::Ne,
            unix,
        )?])?],
    );
    let namespaces = NAMESPACE_FLAGS
        .iter()
        .map(|flag| {
            let flag = widen(*flag)?;
            rule(vec![condition(
                0,
                SeccompCmpArgLen::Qword,
                SeccompCmpOp::MaskedEq(flag),
                flag,
            )?])
        })
        .collect::<Result<Vec<_>>>()?;
    rules.insert(libc::SYS_clone, namespaces);
    Ok(rules)
}

fn statement(code: u32, k: u32) -> sock_filter {
    sock_filter {
        code: u16::try_from(code).unwrap_or(u16::MAX),
        jt: 0,
        jf: 0,
        k,
    }
}

fn jump(code: u32, k: u32, jt: u8, jf: u8) -> sock_filter {
    sock_filter {
        code: u16::try_from(code).unwrap_or(u16::MAX),
        jt,
        jf,
        k,
    }
}

fn errno_action(errno: i32) -> Result<u32> {
    let value = u32::try_from(errno).map_err(|_| anyhow!("an errno does not fit"))?;
    Ok(libc::SECCOMP_RET_ERRNO | (value & libc::SECCOMP_RET_DATA))
}

pub(crate) fn preamble() -> Result<Vec<sock_filter>> {
    let clone3 = u32::try_from(libc::SYS_clone3).map_err(|_| anyhow!("clone3 does not fit"))?;
    Ok(vec![
        statement(libc::BPF_LD | libc::BPF_W | libc::BPF_ABS, 0),
        jump(
            libc::BPF_JMP | libc::BPF_JSET | libc::BPF_K,
            X32_SYSCALL_BIT,
            0,
            1,
        ),
        statement(libc::BPF_RET | libc::BPF_K, errno_action(libc::EPERM)?),
        jump(libc::BPF_JMP | libc::BPF_JEQ | libc::BPF_K, clone3, 0, 1),
        statement(libc::BPF_RET | libc::BPF_K, errno_action(libc::ENOSYS)?),
    ])
}

pub(crate) fn program(net: Net) -> Result<BpfProgram> {
    let errno = u32::try_from(libc::EPERM).map_err(|_| anyhow!("EPERM does not fit"))?;
    let arch = TargetArch::try_from(std::env::consts::ARCH)
        .map_err(|_| anyhow!("seccomp filters are not supported on this architecture"))?;
    let filter = SeccompFilter::new(
        rules(net)?,
        SeccompAction::Allow,
        SeccompAction::Errno(errno),
        arch,
    )
    .map_err(|error| anyhow!("could not build the seccomp filter: {error}"))?;
    let compiled = BpfProgram::try_from(filter)
        .map_err(|error| anyhow!("could not compile the seccomp filter: {error}"))?;
    Ok(preamble()?.into_iter().chain(compiled).collect())
}

fn install_filter(net: Net) -> Result<()> {
    let program = program(net)?;
    seccompiler::apply_filter_all_threads(&program)
        .map_err(|error| anyhow!("could not install the seccomp filter: {error}"))
}

fn command(plan: &Plan) -> std::process::Command {
    let (program, arguments) = match plan.command.split_first() {
        Some((program, arguments)) => (program.as_str(), arguments),
        None => ("/bin/false", &[][..]),
    };
    let mut command = std::process::Command::new(program);
    command
        .args(arguments)
        .env("HOME", &plan.home)
        .env("TMPDIR", &plan.tmp)
        .env("ELLMGATE_SANDBOX_NET", plan.net.sandbox_state());
    if plan.net == Net::Denied {
        for variable in PROXY_VARIABLES {
            command.env_remove(variable);
        }
        command.env_remove("ELLMGATE_WEB_EGRESS");
    }
    command
}

#[cfg(test)]
#[path = "landlock_exec_tests.rs"]
mod tests;
