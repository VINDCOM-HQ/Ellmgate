use super::AdapterRequest;
use super::linux_backend::{self, Backend};
use super::netproxy::{HTTP_SOCKET, ProxyInfo, SOCKS_SOCKET};
use super::policy::SandboxSpec;
use ellmgate_local_storage::bwrap_probe::Cause;

const BWRAP_CANDIDATES: &[&str] = &["/usr/bin/bwrap", "/usr/local/bin/bwrap", "bwrap"];
const FIREJAIL_CANDIDATES: &[&str] = &["/usr/bin/firejail", "/usr/local/bin/firejail", "firejail"];
const BRIDGE_DIR: &str = "/run/ellmgate-egress";
const BRIDGE_HELPER: &str = "/run/ellmgate-egress-bridge";
const SHIM_SUBCOMMAND: &str = "sandbox-shim";
const FIREJAIL_WITHOUT_SHELL_OPTION: (u32, u32, u32) = (0, 9, 72);
const FIREJAIL_HIDDEN_RUNTIME_PATHS: &[&str] = &[
    "/run/user",
    "/run/dbus",
    "/run/docker",
    "/run/podman",
    "/run/containerd",
    "/run/docker.sock",
    "/var/run/docker.sock",
    "/run/*.sock",
    "/run/*.socket",
    "/run/*/*.sock",
    "/run/*/*.socket",
    "/run/*/*/*.sock",
];
const RUNTIME_ROOTS: &[&str] = &["/run", "/var/run"];

static FIREJAIL_NEEDS_SHELL_NONE: std::sync::OnceLock<bool> = std::sync::OnceLock::new();

fn parse_firejail_version(text: &str) -> Option<(u32, u32, u32)> {
    let version = text
        .split_whitespace()
        .skip_while(|word| *word != "version")
        .nth(1)?;
    let mut parts = version.split('.').map(|part| part.parse::<u32>().ok());
    Some((
        parts.next()??,
        parts.next()??,
        parts.next().flatten().unwrap_or(0),
    ))
}

fn needs_shell_none(version_text: &str) -> bool {
    parse_firejail_version(version_text)
        .is_some_and(|version| version < FIREJAIL_WITHOUT_SHELL_OPTION)
}

fn firejail_needs_shell_none(binary: &str) -> bool {
    *FIREJAIL_NEEDS_SHELL_NONE.get_or_init(|| {
        std::process::Command::new(binary)
            .arg("--version")
            .output()
            .map(|output| needs_shell_none(&String::from_utf8_lossy(&output.stdout)))
            .unwrap_or(false)
    })
}

struct Confinement {
    helper: String,
    dir: String,
    http_port: u16,
    socks_port: u16,
}

fn confinement(proxy: Option<&ProxyInfo>) -> Result<Option<Confinement>, String> {
    let Some(proxy) = proxy else {
        return Ok(None);
    };
    let bridge = proxy
        .bridge
        .as_ref()
        .ok_or_else(|| "the network proxy has no sandbox bridge".to_string())?;
    Ok(Some(Confinement {
        helper: validate_path(&bridge.helper)?,
        dir: validate_path(&bridge.dir)?,
        http_port: proxy.http_port,
        socks_port: proxy.socks_port,
    }))
}

fn bridged_command(
    confined: &Confinement,
    helper: &str,
    dir: &str,
    shell: &str,
    command: &str,
) -> Vec<String> {
    vec![
        helper.to_string(),
        SHIM_SUBCOMMAND.to_string(),
        "--forward".to_string(),
        format!("{}={dir}/{HTTP_SOCKET}", confined.http_port),
        "--forward".to_string(),
        format!("{}={dir}/{SOCKS_SOCKET}", confined.socks_port),
        "--".to_string(),
        shell.to_string(),
        "-c".to_string(),
        command.to_string(),
    ]
}

fn shell_command(shell: &str, command: &str) -> Vec<String> {
    vec![shell.to_string(), "-c".to_string(), command.to_string()]
}

fn is_within(path: &str, root: &str) -> bool {
    path.strip_prefix(root)
        .is_some_and(|rest| rest.starts_with('/'))
}

fn released_binary(
    candidate: &str,
    protected: impl Fn(&std::path::Path) -> bool,
) -> Option<String> {
    let path = std::path::Path::new(candidate);
    (candidate.starts_with('/') && path.is_file() && protected(path)).then(|| candidate.to_string())
}

fn find_binary(candidate: &str) -> Option<String> {
    if !cfg!(debug_assertions) {
        return released_binary(candidate, |path| {
            ellmgate_local_storage::machine_trust::verify_protected_executable(path).is_ok()
        });
    }
    if candidate.starts_with('/') {
        let path = std::path::Path::new(candidate);
        return if path.is_file() {
            Some(candidate.to_string())
        } else {
            None
        };
    }
    crate::tools::trusted_program::find(candidate).map(|p| p.to_string_lossy().to_string())
}

fn installed(candidates: &[&str]) -> Option<String> {
    candidates
        .iter()
        .find_map(|candidate| find_binary(candidate))
}

fn select_backend() -> Result<Backend, Cause> {
    let bwrap = installed(BWRAP_CANDIDATES);
    let firejail = || installed(FIREJAIL_CANDIDATES);
    linux_backend::choose(bwrap, firejail, linux_backend::landlock_usable)
}

#[cfg(target_os = "linux")]
pub(crate) fn firejail_is_the_backend() -> bool {
    matches!(select_backend(), Ok(Backend::Firejail(_)))
}

fn validate_path(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return Err("sandbox path must be absolute".to_string());
    }
    if trimmed.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err("sandbox path contains a control character".to_string());
    }
    if trimmed.split('/').any(|seg| seg == "..") {
        return Err("sandbox path contains traversal segment".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_shell_and_command(shell: &str, command: &str) -> Result<(), String> {
    if !shell.starts_with('/') {
        return Err("shell must be an absolute path".to_string());
    }
    if shell.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err("shell contains a control character".to_string());
    }
    if command.contains('\0') {
        return Err("command contains a NUL byte".to_string());
    }
    Ok(())
}

fn network_denied(spec: &SandboxSpec) -> bool {
    spec.denies_direct_network()
}

fn net_state(spec: &SandboxSpec, confined: bool) -> &'static str {
    if confined {
        "proxy"
    } else if network_denied(spec) {
        "denied"
    } else {
        "allowed"
    }
}

fn protected_bwrap_args(
    roots: &[String],
    allowed: &[String],
    home: &str,
) -> Result<Vec<String>, String> {
    let mut writable = roots.to_vec();
    writable.extend(allowed.iter().cloned());
    let protected = crate::protected_locations::sandbox_entries("linux", home, true);
    let mut args = Vec::new();
    for op in super::protected_profiles::bwrap(
        &protected,
        &writable,
        &super::protected_profiles::on_disk,
    )? {
        for arg in op {
            args.push(if arg.starts_with("--") {
                arg
            } else {
                validate_path(&arg)?
            });
        }
    }
    Ok(args)
}

fn protected_firejail_args(
    roots: &[String],
    allowed: &[String],
    home: &str,
) -> Result<Vec<String>, String> {
    let mut writable = roots.to_vec();
    writable.extend(allowed.iter().cloned());
    let protected = crate::protected_locations::sandbox_entries("linux", home, true);
    let mut args = Vec::new();
    for arg in super::protected_profiles::firejail(
        &protected,
        &writable,
        &super::protected_profiles::on_disk,
    )? {
        let path = arg.trim_start_matches("--read-only=");
        validate_path(path)?;
        args.push(arg);
    }
    Ok(args)
}

fn build_bwrap(
    binary: String,
    request: &AdapterRequest,
    confined: Option<&Confinement>,
) -> Result<(String, Vec<String>), String> {
    let AdapterRequest {
        spec,
        workspace,
        state_dir,
        home,
        cwd,
        shell,
        command,
        ..
    } = *request;
    let workspace = validate_path(workspace)?;
    let state_dir = validate_path(state_dir)?;
    let home = validate_path(home)?;
    let cwd = validate_path(cwd)?;
    let private_root = validate_path(request.private_root)?;

    let mut args: Vec<String> = Vec::new();
    for flag in [
        "--die-with-parent",
        "--new-session",
        "--unshare-pid",
        "--unshare-uts",
        "--unshare-ipc",
        "--unshare-cgroup-try",
    ] {
        args.push(flag.to_string());
    }
    args.push("--proc".into());
    args.push("/proc".into());
    args.push("--dev".into());
    args.push("/dev".into());
    args.push("--ro-bind".into());
    args.push("/".into());
    args.push("/".into());
    args.push("--tmpfs".into());
    args.push("/run".into());
    if let Some(confined) = confined {
        for (source, target) in [
            (&confined.dir, BRIDGE_DIR),
            (&confined.helper, BRIDGE_HELPER),
        ] {
            args.push("--ro-bind".into());
            args.push(source.clone());
            args.push(target.into());
        }
    }

    if spec.mode == "strict" {
        args.push("--tmpfs".into());
        args.push(home.clone());
    } else {
        args.push("--ro-bind".into());
        args.push(home.clone());
        args.push(home.clone());
    }
    args.push("--tmpfs".into());
    args.push(private_root.clone());
    args.extend(super::harness_checks::bwrap_args(&private_root));

    args.push("--bind".into());
    args.push(workspace.clone());
    args.push(workspace.clone());
    if state_dir != workspace {
        args.push("--bind".into());
        args.push(state_dir.clone());
        args.push(state_dir.clone());
    }
    if spec.mode == "strict" {
        args.push("--tmpfs".into());
        args.push("/tmp".into());
    } else {
        args.push("--bind".into());
        args.push("/tmp".into());
        args.push("/tmp".into());
    }

    for p in &spec.allow_paths {
        let safe = validate_path(p)?;
        args.push("--bind".into());
        args.push(safe.clone());
        args.push(safe);
    }

    let writable = [workspace.clone(), state_dir.clone(), String::from("/tmp")];
    args.extend(protected_bwrap_args(&writable, &spec.allow_paths, &home)?);

    if network_denied(spec) || confined.is_some() {
        args.push("--unshare-net".into());
    }

    args.push("--setenv".into());
    args.push("HOME".into());
    args.push(home);
    args.push("--setenv".into());
    args.push("ELLMGATE_SANDBOX_NET".into());
    args.push(net_state(spec, confined.is_some()).into());

    args.push("--chdir".into());
    args.push(cwd);
    args.push("--".into());
    args.extend(match confined {
        Some(confined) => bridged_command(confined, BRIDGE_HELPER, BRIDGE_DIR, shell, command),
        None => shell_command(shell, command),
    });

    Ok((binary, args))
}

fn build_firejail(
    binary: String,
    request: &AdapterRequest,
    confined: Option<&Confinement>,
) -> Result<(String, Vec<String>), String> {
    let AdapterRequest {
        spec,
        workspace,
        state_dir,
        home,
        cwd,
        shell,
        command,
        ..
    } = *request;
    let workspace = validate_path(workspace)?;
    let state_dir = validate_path(state_dir)?;
    let home = validate_path(home)?;
    let cwd = validate_path(cwd)?;

    let mut args: Vec<String> = vec![
        "--quiet".into(),
        "--noroot".into(),
        "--caps.drop=all".into(),
        "--nonewprivs".into(),
        "--seccomp".into(),
        "--private-tmp".into(),
        format!("--private-cwd={cwd}"),
        format!("--whitelist={workspace}"),
    ];
    if firejail_needs_shell_none(&binary) {
        args.push("--shell=none".into());
    }
    if state_dir != workspace {
        args.push(format!("--whitelist={state_dir}"));
    }
    for p in &spec.allow_paths {
        let safe = validate_path(p)?;
        args.push(format!("--whitelist={safe}"));
    }
    if let Some(confined) = confined
        && [&confined.dir, &confined.helper]
            .iter()
            .any(|path| RUNTIME_ROOTS.iter().any(|root| is_within(path, root)))
    {
        return Err(
            "the sandbox bridge cannot live under /run when firejail is the sandbox backend"
                .to_string(),
        );
    }
    for path in FIREJAIL_HIDDEN_RUNTIME_PATHS {
        args.push(format!("--blacklist={path}"));
    }
    let private_root = validate_path(request.private_root)?;
    for name in ellmgate_local_storage::layout::SANDBOX_HIDDEN_DIRS {
        args.push(format!(
            "--blacklist={}/{name}",
            private_root.trim_end_matches('/')
        ));
    }
    args.extend(super::harness_checks::firejail_args(&private_root));
    if let Some(confined) = confined {
        let mut exposed = vec![confined.dir.clone()];
        if is_within(&confined.helper, &home) || is_within(&confined.helper, "/tmp") {
            exposed.push(confined.helper.clone());
        }
        for path in exposed {
            args.push(format!("--whitelist={path}"));
            args.push(format!("--read-only={path}"));
        }
    }
    let writable = [workspace.clone(), state_dir.clone()];
    args.extend(protected_firejail_args(
        &writable,
        &spec.allow_paths,
        &home,
    )?);
    if network_denied(spec) || confined.is_some() {
        args.push("--net=none".into());
    }
    args.push("--".into());
    args.extend(match confined {
        Some(confined) => {
            bridged_command(confined, &confined.helper, &confined.dir, shell, command)
        }
        None => shell_command(shell, command),
    });

    Ok((binary, args))
}

#[cfg(test)]
pub(super) fn unconfined_bwrap(request: &AdapterRequest) -> Result<(String, Vec<String>), String> {
    build_bwrap(String::from("/usr/bin/bwrap"), request, None)
}

#[cfg(test)]
pub(super) fn unconfined_firejail(
    request: &AdapterRequest,
) -> Result<(String, Vec<String>), String> {
    build_firejail(String::from("/usr/bin/firejail"), request, None)
}

pub fn build_argv(request: &AdapterRequest) -> Result<(String, Vec<String>), String> {
    validate_shell_and_command(request.shell, request.command)?;
    let confined = confinement(request.proxy)?;
    match select_backend() {
        Ok(Backend::Bwrap(binary)) => build_bwrap(binary, request, confined.as_ref()),
        Ok(Backend::Firejail(binary)) => build_firejail(binary, request, confined.as_ref()),
        Ok(Backend::Landlock(binary)) => {
            let net_denied = network_denied(request.spec) || confined.is_some();
            if confined.is_some() {
                linux_backend::warn_egress_denied();
            }
            super::landlock::build(binary, request, net_denied)
        }
        Err(cause) => {
            linux_backend::report_refusal(cause);
            Err(linux_backend::refusal(cause))
        }
    }
}

#[cfg(all(test, target_os = "linux"))]
pub(super) fn build_firejail_argv(
    binary: &str,
    request: &AdapterRequest,
) -> Result<(String, Vec<String>), String> {
    let confined = confinement(request.proxy)?;
    build_firejail(binary.to_string(), request, confined.as_ref())
}

#[cfg(test)]
mod tests {
    use super::super::netproxy::{Bridge, ProxyScope};
    use super::*;

    #[test]
    fn a_release_build_never_looks_a_sandbox_up_on_path() {
        assert_eq!(released_binary("bwrap", |_| true), None);
        assert_eq!(released_binary("firejail", |_| true), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_release_build_accepts_only_a_protected_absolute_sandbox() {
        let existing = ellmgate_process_self::image_path().expect("test binary");
        let candidate = existing.to_string_lossy().into_owned();
        assert_eq!(released_binary(&candidate, |_| false), None);
        assert_eq!(
            released_binary(&candidate, |_| true),
            Some(candidate.clone())
        );
        assert_eq!(
            released_binary("/nonexistent/ellmgate/bwrap", |_| true),
            None
        );
    }

    fn spec(mode: &str, network: bool, paths: &[&str]) -> SandboxSpec {
        SandboxSpec {
            mode: mode.to_string(),
            allow_network: network,
            allow_hosts: Vec::new(),
            allow_paths: paths.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn bwrap(
        spec: &SandboxSpec,
        workspace: &str,
        command: &str,
        confined: Option<&Confinement>,
    ) -> Result<(String, Vec<String>), String> {
        build_bwrap(
            "/usr/bin/bwrap".into(),
            &AdapterRequest {
                private_root: "/home/u/.local/share/ellmgate",
                spec,
                workspace,
                state_dir: "/state",
                home: "/home/u",
                cwd: "/ws",
                shell: "/bin/sh",
                command,
                proxy: None,
            },
            confined,
        )
    }

    fn firejail(
        spec: &SandboxSpec,
        workspace: &str,
        confined: Option<&Confinement>,
    ) -> Result<(String, Vec<String>), String> {
        build_firejail(
            "/usr/bin/firejail".into(),
            &AdapterRequest {
                private_root: "/home/u/.local/share/ellmgate",
                spec,
                workspace,
                state_dir: "/state",
                home: "/home/u",
                cwd: "/ws",
                shell: "/bin/sh",
                command: "curl https://example.com",
                proxy: None,
            },
            confined,
        )
    }

    fn proxy(bridge: Option<Bridge>) -> ProxyInfo {
        ProxyInfo {
            http_port: 41000,
            socks_port: 41001,
            bridge,
            scope: ProxyScope::WebPolicyOnly,
            reach_local_services: true,
        }
    }

    fn bridge(helper: &str) -> Bridge {
        Bridge {
            helper: helper.to_string(),
            dir: "/tmp/ellmgate-egress-1-2".to_string(),
        }
    }

    fn confined(helper: &str) -> Confinement {
        confinement(Some(&proxy(Some(bridge(helper)))))
            .unwrap()
            .unwrap()
    }

    #[test]
    fn bwrap_strict_unshares_net_and_tmpfs_home() {
        let (bin, args) = bwrap(&spec("strict", false, &[]), "/ws", "echo hi", None).unwrap();
        assert_eq!(bin, "/usr/bin/bwrap");
        assert!(args.windows(2).any(|w| w == ["--tmpfs", "/home/u"]));
        assert!(args.iter().any(|a| a == "--unshare-net"));
        assert!(args.windows(3).any(|w| w == ["--bind", "/ws", "/ws"]));
        let tail = &args[args.len() - 3..];
        assert_eq!(tail, ["/bin/sh", "-c", "echo hi"]);
    }

    #[test]
    fn bwrap_workspace_keeps_network_and_ro_home() {
        let (_bin, args) = bwrap(&spec("workspace", true, &[]), "/ws", "ls", None).unwrap();
        assert!(!args.iter().any(|a| a == "--unshare-net"));
        assert!(
            args.windows(3)
                .any(|w| w == ["--ro-bind", "/home/u", "/home/u"])
        );
    }

    #[test]
    fn switching_the_network_off_unshares_it_in_workspace_mode_too() {
        for mode in ["workspace", "strict"] {
            let (_bin, bwrap_args) = bwrap(&spec(mode, false, &[]), "/ws", "curl x", None).unwrap();
            assert!(bwrap_args.iter().any(|a| a == "--unshare-net"), "{mode}");
            assert!(
                bwrap_args
                    .windows(3)
                    .any(|w| w == ["--setenv", "ELLMGATE_SANDBOX_NET", "denied"]),
                "{mode}"
            );
            let (_bin, denied) = firejail(&spec(mode, false, &[]), "/ws", None).unwrap();
            assert!(denied.iter().any(|a| a == "--net=none"), "{mode}");
            let (_bin, open) = firejail(&spec(mode, true, &[]), "/ws", None).unwrap();
            assert!(!open.iter().any(|a| a == "--net=none"), "{mode}");
        }
        let (_bin, open) = bwrap(&spec("workspace", true, &[]), "/ws", "curl x", None).unwrap();
        assert!(!open.iter().any(|a| a == "--unshare-net"));
    }

    #[test]
    fn firejail_strict_disables_net() {
        let (bin, args) = firejail(&spec("strict", false, &[]), "/ws", None).unwrap();
        assert_eq!(bin, "/usr/bin/firejail");
        assert!(args.iter().any(|a| a == "--net=none"));
        assert!(args.iter().any(|a| a == "--whitelist=/ws"));
    }

    fn spec_with_hosts(mode: &str) -> SandboxSpec {
        SandboxSpec {
            mode: mode.to_string(),
            allow_network: true,
            allow_hosts: vec!["api.example".to_string()],
            allow_paths: Vec::new(),
        }
    }

    #[test]
    fn an_allow_host_list_without_a_bridge_denies_all_network() {
        for mode in ["strict", "workspace"] {
            let (_bin, bwrap) = bwrap(
                &spec_with_hosts(mode),
                "/ws",
                "curl https://api.example",
                None,
            )
            .unwrap();
            assert!(bwrap.iter().any(|a| a == "--unshare-net"), "{mode}");
            assert!(
                bwrap
                    .windows(3)
                    .any(|w| w == ["--setenv", "ELLMGATE_SANDBOX_NET", "denied"])
            );
            let (_bin, firejail) = firejail(&spec_with_hosts(mode), "/ws", None).unwrap();
            assert!(firejail.iter().any(|a| a == "--net=none"), "{mode}");
        }
    }

    #[test]
    fn a_confined_bwrap_command_runs_behind_the_bridge_in_its_own_network_namespace() {
        let helper = "/opt/ellmgate/ellmgate-netproxy";
        let (_bin, args) = bwrap(
            &spec("workspace", true, &[]),
            "/ws",
            "curl https://example.com",
            Some(&confined(helper)),
        )
        .unwrap();
        assert!(args.iter().any(|a| a == "--unshare-net"));
        assert!(
            args.windows(3)
                .any(|w| w == ["--ro-bind", "/tmp/ellmgate-egress-1-2", BRIDGE_DIR])
        );
        assert!(
            args.windows(3)
                .any(|w| w == ["--ro-bind", helper, BRIDGE_HELPER])
        );
        let tmpfs_run = args.windows(2).position(|w| w == ["--tmpfs", "/run"]);
        let bridge_bind = args.iter().position(|a| a == BRIDGE_DIR);
        assert!(tmpfs_run < bridge_bind, "{args:?}");
        assert!(
            args.windows(3)
                .any(|w| w == ["--setenv", "ELLMGATE_SANDBOX_NET", "proxy"])
        );
        let start = args.iter().position(|a| a == "--").unwrap() + 1;
        assert_eq!(
            &args[start..],
            [
                BRIDGE_HELPER,
                "sandbox-shim",
                "--forward",
                "41000=/run/ellmgate-egress/http.sock",
                "--forward",
                "41001=/run/ellmgate-egress/socks.sock",
                "--",
                "/bin/sh",
                "-c",
                "curl https://example.com"
            ]
        );
    }

    #[test]
    fn a_confined_firejail_command_runs_behind_the_bridge_with_no_network() {
        let (_bin, outside_home) = firejail(
            &spec("workspace", true, &[]),
            "/ws",
            Some(&confined("/opt/ellmgate/ellmgate-netproxy")),
        )
        .unwrap();
        assert!(outside_home.iter().any(|a| a == "--net=none"));
        for flag in [
            "--whitelist=/tmp/ellmgate-egress-1-2",
            "--read-only=/tmp/ellmgate-egress-1-2",
        ] {
            assert!(outside_home.iter().any(|a| a == flag), "{flag}");
        }
        assert!(!outside_home.iter().any(|a| a.contains("--whitelist=/opt")));
        let start = outside_home.iter().position(|a| a == "--").unwrap() + 1;
        assert_eq!(
            &outside_home[start..start + 4],
            [
                "/opt/ellmgate/ellmgate-netproxy",
                "sandbox-shim",
                "--forward",
                "41000=/tmp/ellmgate-egress-1-2/http.sock"
            ]
        );

        let (_bin, in_home) = firejail(
            &spec("workspace", true, &[]),
            "/ws",
            Some(&confined("/home/u/.vscode/ellmgate-netproxy")),
        )
        .unwrap();
        assert!(
            in_home
                .iter()
                .any(|a| a == "--whitelist=/home/u/.vscode/ellmgate-netproxy")
        );
        assert!(
            in_home
                .iter()
                .any(|a| a == "--read-only=/home/u/.vscode/ellmgate-netproxy")
        );
    }

    #[test]
    fn firejail_accepts_a_bridge_in_the_private_state_folder_and_refuses_one_under_run() {
        let state_bridge = Confinement {
            helper: "/opt/ellmgate/ellmgate-netproxy".to_string(),
            dir: "/home/u/.local/share/ellmgate/egress/1f40-9a3b2c".to_string(),
            http_port: 41000,
            socks_port: 41001,
        };
        let (_bin, args) =
            firejail(&spec("workspace", true, &[]), "/ws", Some(&state_bridge)).unwrap();
        for flag in [
            "--whitelist=/home/u/.local/share/ellmgate/egress/1f40-9a3b2c",
            "--read-only=/home/u/.local/share/ellmgate/egress/1f40-9a3b2c",
        ] {
            assert!(args.iter().any(|a| a == flag), "{flag}");
        }
        assert!(
            !args
                .iter()
                .any(|a| a == "--whitelist=/home/u/.local/share/ellmgate/state")
        );
        let run_bridge = Confinement {
            dir: "/run/user/1000/ellmgate-egress-1-2".to_string(),
            ..state_bridge
        };
        let refused = firejail(&spec("workspace", true, &[]), "/ws", Some(&run_bridge));
        assert!(refused.is_err());
    }

    fn blacklisted(args: &[String]) -> Vec<String> {
        args.iter()
            .filter_map(|a| a.strip_prefix("--blacklist="))
            .map(str::to_string)
            .collect()
    }

    #[test]
    fn firejail_hides_runtime_unix_sockets_in_every_tier() {
        let tiers: [(SandboxSpec, Option<Confinement>); 3] = [
            (spec("workspace", true, &[]), None),
            (spec("strict", false, &[]), None),
            (
                spec("workspace", true, &[]),
                Some(confined("/opt/ellmgate/ellmgate-netproxy")),
            ),
        ];
        for (tier_spec, tier_confined) in &tiers {
            let (_bin, args) = firejail(tier_spec, "/ws", tier_confined.as_ref()).unwrap();
            let hidden = blacklisted(&args);
            for path in [
                "/run/user",
                "/run/dbus",
                "/run/docker.sock",
                "/var/run/docker.sock",
                "/run/podman",
                "/run/containerd",
                "/run/*.sock",
                "/run/*/*.sock",
            ] {
                assert!(
                    hidden.iter().any(|h| h == path),
                    "{path} not hidden: {args:?}"
                );
            }
            let separator = args.iter().position(|a| a == "--").unwrap();
            assert!(
                args.iter()
                    .rposition(|a| a.starts_with("--blacklist="))
                    .is_some_and(|last| last < separator)
            );
        }
    }

    #[test]
    fn firejail_never_hides_the_whole_runtime_directory() {
        let (_bin, args) = firejail(&spec("workspace", true, &[]), "/ws", None).unwrap();
        let hidden = blacklisted(&args);
        for root in [
            "/run",
            "/var/run",
            "/run/systemd",
            "/run/firejail",
            "/run/*",
        ] {
            assert!(
                !hidden.iter().any(|h| h == root),
                "{root} must stay visible"
            );
        }
    }

    #[test]
    fn firejail_refuses_a_bridge_under_run() {
        let under_run = Confinement {
            helper: "/opt/ellmgate/ellmgate-netproxy".to_string(),
            dir: "/run/user/1000/ellmgate-egress-1-2".to_string(),
            http_port: 41000,
            socks_port: 41001,
        };
        assert!(firejail(&spec("workspace", true, &[]), "/ws", Some(&under_run)).is_err());
        let helper_under_var_run = Confinement {
            helper: "/var/run/ellmgate/ellmgate-netproxy".to_string(),
            dir: "/tmp/ellmgate-egress-1-2".to_string(),
            http_port: 41000,
            socks_port: 41001,
        };
        assert!(
            firejail(
                &spec("workspace", true, &[]),
                "/ws",
                Some(&helper_under_var_run)
            )
            .is_err()
        );
    }

    #[test]
    fn bwrap_hides_the_runtime_directory_in_every_tier() {
        for (tier_spec, tier_confined) in [
            (spec("workspace", true, &[]), None),
            (
                spec("workspace", true, &[]),
                Some(confined("/opt/ellmgate/ellmgate-netproxy")),
            ),
        ] {
            let (_bin, args) = bwrap(&tier_spec, "/ws", "true", tier_confined.as_ref()).unwrap();
            assert!(args.windows(2).any(|w| w == ["--tmpfs", "/run"]));
        }
    }

    #[test]
    fn a_confining_proxy_without_a_bridge_is_refused() {
        assert!(confinement(Some(&proxy(None))).is_err());
        assert!(confinement(None).unwrap().is_none());
        let relative = Bridge {
            helper: "ellmgate-netproxy".to_string(),
            dir: "/tmp/e".to_string(),
        };
        assert!(confinement(Some(&proxy(Some(relative)))).is_err());
        assert!(
            build_argv(&AdapterRequest {
                private_root: "/home/u/.local/share/ellmgate",
                spec: &spec("workspace", true, &[]),
                workspace: "/ws",
                state_dir: "/s",
                home: "/h",
                cwd: "/ws",
                shell: "/bin/sh",
                command: "x",
                proxy: Some(&proxy(None))
            })
            .is_err()
        );
    }

    #[test]
    fn only_firejail_older_than_0_9_72_gets_shell_none() {
        assert!(needs_shell_none(
            "firejail version 0.9.66\n\nCompile time support:"
        ));
        assert!(needs_shell_none("firejail version 0.9.70"));
        assert!(!needs_shell_none("firejail version 0.9.72\n"));
        assert!(!needs_shell_none("firejail version 0.10.0"));
        assert!(!needs_shell_none("unexpected output"));
        assert_eq!(
            parse_firejail_version("firejail version 0.9"),
            Some((0, 9, 0))
        );
    }

    #[test]
    fn bwrap_hides_the_private_root_in_every_mode_and_never_binds_its_tmp_or_cache() {
        let root = "/home/u/.local/share/ellmgate";
        for mode in ["strict", "workspace", "open"] {
            let (_bin, args) = bwrap(&spec(mode, true, &[]), "/ws", "true", None).unwrap();
            let home = args
                .iter()
                .position(|a| a == "/home/u")
                .expect("home is mounted");
            let masked = args
                .windows(2)
                .position(|w| w == ["--tmpfs", root])
                .expect("the private root is masked");
            let workspace = args
                .windows(3)
                .position(|w| w == ["--bind", "/ws", "/ws"])
                .expect("workspace bound");
            assert!(home < masked && masked < workspace, "{mode}: {args:?}");
            assert!(!args.iter().any(|a| a == "--bind-try"), "{mode}");
            for hidden in ["tmp", "cache", "state", "secure"] {
                let path = format!("{root}/{hidden}");
                assert!(
                    !args
                        .windows(2)
                        .any(|w| w[0].starts_with("--bind") && w[1] == path),
                    "{mode}: {path}"
                );
            }
        }
    }

    #[test]
    fn a_workspace_inside_the_private_root_is_bound_after_the_mask() {
        let worktree = "/home/u/.local/share/ellmgate/worktree/p1/main";
        let (_bin, args) = bwrap(&spec("workspace", true, &[]), worktree, "true", None).unwrap();
        let masked = args
            .windows(2)
            .position(|w| w == ["--tmpfs", "/home/u/.local/share/ellmgate"])
            .unwrap();
        let bound = args
            .windows(3)
            .position(|w| w == ["--bind", worktree, worktree])
            .unwrap();
        assert!(masked < bound);
    }

    #[test]
    fn firejail_blacklists_the_trusted_folders_of_the_private_root_in_every_tier() {
        for (mode, network) in [("workspace", true), ("strict", false), ("open", true)] {
            let (_bin, args) = firejail(&spec(mode, network, &[]), "/ws", None).unwrap();
            let hidden = blacklisted(&args);
            for name in ["state", "secure", "tmp", "storage", "logs"] {
                let path = format!("/home/u/.local/share/ellmgate/{name}");
                assert!(hidden.contains(&path), "{mode}: {path}");
            }
            assert!(!hidden.iter().any(|h| h.ends_with("/managed-sandbox")));
            assert!(!hidden.iter().any(|h| h.ends_with("/egress")));
        }
    }

    #[test]
    fn is_within_needs_a_path_boundary() {
        assert!(is_within("/home/u/bin/x", "/home/u"));
        assert!(!is_within("/home/user2/x", "/home/u"));
        assert!(!is_within("/home/u", "/home/u"));
    }

    #[test]
    fn rejects_relative_paths() {
        assert!(bwrap(&spec("strict", false, &[]), "rel", "x", None).is_err());
        assert!(firejail(&spec("workspace", true, &[]), "relative-ws", None).is_err());
    }

    #[test]
    fn build_argv_rejects_relative_shell() {
        assert!(
            build_argv(&AdapterRequest {
                private_root: "/home/u/.local/share/ellmgate",
                spec: &spec("strict", false, &[]),
                workspace: "/ws",
                state_dir: "/s",
                home: "/h",
                cwd: "/ws",
                shell: "sh",
                command: "x",
                proxy: None
            })
            .is_err()
        );
    }
}

#[cfg(test)]
pub(super) mod tests_support {
    use super::{AdapterRequest, SandboxSpec, build_bwrap, build_firejail};

    fn request(spec: &SandboxSpec) -> AdapterRequest<'_> {
        AdapterRequest {
            private_root: "/home/u/.local/share/ellmgate",
            spec,
            workspace: "/ws",
            state_dir: "/home/u/.local/state/ellmgate/sandbox",
            home: "/home/u",
            cwd: "/ws",
            shell: "/bin/sh",
            command: "true",
            proxy: None,
        }
    }

    pub(in crate::sandbox) fn bwrap_args(spec: &SandboxSpec) -> Vec<String> {
        build_bwrap(String::from("/usr/bin/bwrap"), &request(spec), None)
            .map(|(_, args)| args)
            .unwrap_or_default()
    }

    pub(in crate::sandbox) fn firejail_args(spec: &SandboxSpec) -> Vec<String> {
        build_firejail(String::from("/usr/bin/firejail"), &request(spec), None)
            .map(|(_, args)| args)
            .unwrap_or_default()
    }
}
