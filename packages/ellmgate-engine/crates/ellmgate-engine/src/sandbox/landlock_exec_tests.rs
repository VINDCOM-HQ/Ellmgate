use super::*;

fn plan(net: Net) -> Plan {
    Plan {
        net,
        home: String::from("/scratch/home"),
        tmp: String::from("/scratch/tmp"),
        read: vec![String::from("/managed/skills")],
        write: vec![String::from("/ws"), String::from("/scratch")],
        command: vec![
            String::from("/bin/sh"),
            String::from("-c"),
            String::from("true"),
        ],
    }
}

#[test]
fn only_system_paths_and_the_skills_are_read_only_and_only_the_plan_is_writable() {
    let granted = grants(&plan(Net::Denied));
    let writable: Vec<&str> = granted
        .iter()
        .filter(|(_, writable)| *writable)
        .map(|(path, _)| path.as_str())
        .collect();
    for expected in [
        "/ws",
        "/scratch",
        "/scratch/home",
        "/scratch/tmp",
        "/dev/null",
    ] {
        assert!(writable.contains(&expected), "{expected}");
    }
    for refused in [
        "/",
        "/home",
        "/tmp",
        "/run",
        "/dev/shm",
        "/managed/skills",
        "/etc",
    ] {
        assert!(!writable.contains(&refused), "{refused}");
    }
    assert!(
        granted
            .iter()
            .any(|(path, writable)| path == "/managed/skills" && !writable)
    );
}

#[test]
fn the_filter_denies_namespaces_tracing_io_uring_and_kernel_interfaces() {
    for call in [
        libc::SYS_unshare,
        libc::SYS_setns,
        libc::SYS_mount,
        libc::SYS_ptrace,
        libc::SYS_bpf,
        libc::SYS_io_uring_setup,
        libc::SYS_io_uring_enter,
        libc::SYS_keyctl,
    ] {
        assert!(DENIED_CALLS.contains(&call), "{call}");
    }
    for allowed in [
        libc::SYS_execve,
        libc::SYS_read,
        libc::SYS_openat,
        libc::SYS_wait4,
    ] {
        assert!(!DENIED_CALLS.contains(&allowed), "{allowed}");
    }
}

#[test]
fn network_denied_refuses_every_socket_and_open_refuses_only_unix_sockets() {
    let denied = rules(Net::Denied).expect("rules");
    assert_eq!(denied.get(&libc::SYS_socket).map(Vec::len), Some(0));
    let open = rules(Net::Open).expect("rules");
    assert_eq!(open.get(&libc::SYS_socket).map(Vec::len), Some(1));
    for rules in [&denied, &open] {
        assert_eq!(rules.get(&libc::SYS_socketpair).map(Vec::len), Some(1));
        assert_eq!(
            rules.get(&libc::SYS_clone).map(Vec::len),
            Some(NAMESPACE_FLAGS.len())
        );
    }
}

#[test]
fn the_program_refuses_x32_numbers_and_sends_clone3_back_to_clone() {
    let preamble = preamble().expect("preamble");
    assert_eq!(preamble.len(), 5);
    assert_eq!(preamble[1].k, X32_SYSCALL_BIT);
    assert_eq!(
        preamble[4].k,
        libc::SECCOMP_RET_ERRNO | u32::try_from(libc::ENOSYS).unwrap_or(0)
    );
    for net in [Net::Denied, Net::Open] {
        let program = program(net).expect("program");
        assert!(program.len() > preamble.len());
        assert!(
            program
                .iter()
                .any(|instruction| instruction.k == libc::SECCOMP_RET_KILL_PROCESS)
        );
    }
}

#[test]
fn a_denied_network_strips_the_proxy_variables_and_says_so() {
    let command = command(&plan(Net::Denied));
    let variables: Vec<(String, Option<String>)> = command
        .get_envs()
        .map(|(key, value)| {
            (
                key.to_string_lossy().into_owned(),
                value.map(|value| value.to_string_lossy().into_owned()),
            )
        })
        .collect();
    for proxy in PROXY_VARIABLES {
        assert!(variables.contains(&(proxy.to_string(), None)), "{proxy}");
    }
    assert!(variables.contains(&(
        String::from("ELLMGATE_SANDBOX_NET"),
        Some(String::from("denied"))
    )));
    assert!(variables.contains(&(String::from("HOME"), Some(String::from("/scratch/home")))));
    assert_eq!(command.get_program(), "/bin/sh");
}
