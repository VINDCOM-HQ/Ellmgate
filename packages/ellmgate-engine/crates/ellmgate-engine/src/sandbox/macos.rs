use super::netproxy::{ProxyInfo, ProxyScope};
use super::policy::SandboxSpec;

const SANDBOX_EXEC: &str = "/usr/bin/sandbox-exec";

pub(super) fn path_is_dsl_safe(value: &str) -> bool {
    !value
        .bytes()
        .any(|b| matches!(b, 0 | b'\r' | b'\n' | b'"' | b'\\' | b'(' | b')' | b';'))
}

fn host_is_dsl_safe(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|b| matches!(b, b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-'))
}

fn assert_safe_path(value: &str) -> Result<String, String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || !trimmed.starts_with('/') {
        return Err("sandbox path must be absolute".to_string());
    }
    if trimmed.split('/').any(|seg| seg == "..") {
        return Err("sandbox path contains traversal segment".to_string());
    }
    if !path_is_dsl_safe(trimmed) {
        return Err("sandbox path contains characters unsafe for the Seatbelt DSL".to_string());
    }
    Ok(trimmed.to_string())
}

fn assert_safe_host(value: &str) -> Result<String, String> {
    let trimmed = value.trim().to_lowercase();
    if !host_is_dsl_safe(&trimmed) {
        return Err("sandbox host contains characters unsafe for the Seatbelt DSL".to_string());
    }
    Ok(trimmed)
}

const DNS_RESOLVER_SOCKET: &str = "/private/var/run/mDNSResponder";

fn proxy_only_network(proxy: &ProxyInfo) -> Vec<String> {
    let mut lines = vec!["(deny network*)".to_string()];
    for port in [proxy.http_port, proxy.socks_port] {
        lines.push(format!(
            "(allow network-outbound (remote ip \"localhost:{port}\"))"
        ));
    }
    if proxy.scope == ProxyScope::WebPolicyOnly {
        lines.push(format!(
            "(allow network-outbound (remote unix-socket (path-literal \"{DNS_RESOLVER_SOCKET}\")))"
        ));
        if proxy.reach_local_services {
            lines.push("(allow network-outbound (remote ip \"localhost:*\"))".to_string());
            lines.push("(allow network-outbound (remote unix-socket))".to_string());
        }
        lines.push("(allow network-bind (local ip \"localhost:*\"))".to_string());
        lines.push("(allow network-inbound (local ip \"localhost:*\"))".to_string());
    }
    lines
}

fn build_profile(
    spec: &SandboxSpec,
    workspace: &str,
    state_dir: &str,
    home: &str,
    proxy: Option<&ProxyInfo>,
) -> Result<String, String> {
    let workspace = assert_safe_path(workspace)?;
    let state_dir = assert_safe_path(state_dir)?;
    let home = assert_safe_path(home)?;
    let allow_paths: Vec<String> = spec
        .allow_paths
        .iter()
        .map(|p| assert_safe_path(p))
        .collect::<Result<_, _>>()?;

    let mut lines: Vec<String> = vec![
        "(version 1)".to_string(),
        "(deny default)".to_string(),
        "(allow process-fork)".to_string(),
        "(allow process-exec)".to_string(),
        "(allow signal (target self))".to_string(),
        "(allow sysctl-read)".to_string(),
        "(allow mach-lookup)".to_string(),
        "(allow iokit-open)".to_string(),
    ];

    if spec.mode == "strict" {
        lines.push("(allow file-read*)".to_string());
        lines.push("(deny file-read* (subpath \"/Users\"))".to_string());
        lines.push("(deny file-read* (subpath \"/private/tmp\"))".to_string());
        lines.push("(deny file-read* (subpath \"/tmp\"))".to_string());
        lines.push("(deny file-read* (subpath \"/private/var/folders\"))".to_string());
        lines.push(format!("(deny file-read* (subpath \"{home}\"))"));
        lines.push(format!("(allow file-read* (subpath \"{workspace}\"))"));
        if state_dir != workspace {
            lines.push(format!("(allow file-read* (subpath \"{state_dir}\"))"));
        }
        for p in &allow_paths {
            lines.push(format!("(allow file-read* (subpath \"{p}\"))"));
        }
    } else {
        lines.push("(allow file-read*)".to_string());
    }

    lines.push("(deny file-write*)".to_string());
    lines.push(format!("(allow file-write* (subpath \"{workspace}\"))"));
    if state_dir != workspace {
        lines.push(format!("(allow file-write* (subpath \"{state_dir}\"))"));
    }
    lines.push("(allow file-write* (subpath \"/tmp\"))".to_string());
    lines.push("(allow file-write* (subpath \"/private/tmp\"))".to_string());
    lines.push("(allow file-write* (subpath \"/private/var/folders\"))".to_string());
    for p in &allow_paths {
        lines.push(format!("(allow file-write* (subpath \"{p}\"))"));
    }

    let protected = crate::protected_locations::sandbox_entries("macos", &home, true);
    lines.extend(super::protected_profiles::seatbelt(
        &protected,
        &path_is_dsl_safe,
    )?);
    lines.push(format!("(deny file-write* (subpath \"{home}/.ssh\"))"));
    lines.push(format!("(deny file-write* (subpath \"{home}/.aws\"))"));
    lines.push(format!("(deny file-read* (subpath \"{home}/.ssh\"))"));
    lines.push(format!("(deny file-read* (subpath \"{home}/.aws\"))"));

    if let Some(proxy) = proxy {
        lines.extend(proxy_only_network(proxy));
    } else if !spec.wants_network() {
        lines.push("(deny network*)".to_string());
    } else if !spec.allow_hosts.is_empty() {
        lines.push("(deny network*)".to_string());
        for host in &spec.allow_hosts {
            let safe_host = assert_safe_host(host)?;
            lines.push(format!(
                "(allow network-outbound (remote host \"{safe_host}\"))"
            ));
        }
    } else {
        lines.push("(allow network*)".to_string());
    }

    lines.push("(deny process-exec (literal \"/usr/bin/sudo\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/bin/su\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/bin/doas\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/bin/osascript\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/bin/csrutil\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/sbin/spctl\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/sbin/dtrace\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/bin/dtruss\"))".to_string());
    lines.push("(deny process-exec (literal \"/usr/bin/lldb\"))".to_string());

    Ok(lines.join("\n"))
}

pub fn build_argv(
    spec: &SandboxSpec,
    workspace: &str,
    state_dir: &str,
    home: &str,
    shell: &str,
    command: &str,
    proxy: Option<&ProxyInfo>,
) -> Result<(String, Vec<String>), String> {
    if !shell.starts_with('/') {
        return Err("shell must be an absolute path".to_string());
    }
    if shell.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err("shell contains a control character".to_string());
    }
    if command.contains('\0') {
        return Err("command contains a NUL byte".to_string());
    }
    let profile = build_profile(spec, workspace, state_dir, home, proxy)?;
    let args = vec![
        "-p".to_string(),
        profile,
        shell.to_string(),
        "-c".to_string(),
        command.to_string(),
    ];
    Ok((SANDBOX_EXEC.to_string(), args))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(mode: &str, network: bool, hosts: &[&str], paths: &[&str]) -> SandboxSpec {
        SandboxSpec {
            mode: mode.to_string(),
            allow_network: network,
            allow_hosts: hosts.iter().map(|s| s.to_string()).collect(),
            allow_paths: paths.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn strict_profile_denies_users_network_and_privesc() {
        let (_bin, args) = build_argv(
            &spec("strict", false, &[], &[]),
            "/ws",
            "/state",
            "/home/u",
            "/bin/zsh",
            "echo hi",
            None,
        )
        .unwrap();
        let profile = &args[1];
        assert!(profile.contains("(deny default)"));
        assert!(profile.contains("(deny file-read* (subpath \"/Users\"))"));
        assert!(profile.contains("(deny network*)"));
        assert!(profile.contains("(deny process-exec (literal \"/usr/bin/sudo\"))"));
        assert!(profile.contains("(allow file-write* (subpath \"/ws\"))"));
        assert!(profile.contains("(allow file-read* (subpath \"/state\"))"));
        let home_denied = profile
            .find("(deny file-read* (subpath \"/home/u\"))")
            .expect("strict denies reads of the home folder");
        let workspace_allowed = profile
            .find("(allow file-read* (subpath \"/ws\"))")
            .expect("strict allows reads of the workspace");
        assert!(home_denied < workspace_allowed);
    }

    #[test]
    fn workspace_profile_allows_reads_and_network() {
        let (_bin, args) = build_argv(
            &spec("workspace", true, &[], &[]),
            "/ws",
            "/state",
            "/home/u",
            "/bin/zsh",
            "ls",
            None,
        )
        .unwrap();
        let profile = &args[1];
        assert!(profile.contains("(allow file-read*)"));
        assert!(profile.contains("(allow network*)"));
        assert!(!profile.contains("(subpath \"/Users\")"));
    }

    fn direct_profile(mode: &str, network: bool, hosts: &[&str]) -> String {
        build_argv(
            &spec(mode, network, hosts, &[]),
            "/ws",
            "/state",
            "/home/u",
            "/bin/zsh",
            "curl https://api.example",
            None,
        )
        .unwrap()
        .1[1]
            .clone()
    }

    #[test]
    fn switching_the_network_off_denies_it_in_workspace_mode_too() {
        for mode in ["workspace", "strict"] {
            let denied = direct_profile(mode, false, &[]);
            assert!(denied.contains("(deny network*)"), "{mode}");
            assert!(!denied.contains("(allow network"), "{mode}");
            assert!(
                direct_profile(mode, true, &[]).contains("(allow network*)"),
                "{mode}"
            );
            let hosts = direct_profile(mode, true, &["api.example"]);
            assert!(hosts.contains("(deny network*)"), "{mode}");
            assert!(
                hosts.contains("(allow network-outbound (remote host \"api.example\"))"),
                "{mode}"
            );
            assert!(!hosts.contains("(allow network*)"), "{mode}");
        }
        assert!(direct_profile("workspace", false, &[]).contains("(allow file-read*)\n"));
    }

    fn proxy_profile(scope: ProxyScope, reach_local_services: bool) -> String {
        let proxy = ProxyInfo {
            http_port: 8080,
            socks_port: 8081,
            bridge: None,
            scope,
            reach_local_services,
        };
        let (_bin, args) = build_argv(
            &spec("workspace", true, &[], &[]),
            "/ws",
            "/state",
            "/home/u",
            "/bin/zsh",
            "curl https://api.example",
            Some(&proxy),
        )
        .unwrap();
        args[1].clone()
    }

    #[test]
    fn proxy_profile_denies_network_except_the_proxy_ports() {
        let profile = proxy_profile(ProxyScope::HostAllowlist, false);
        assert!(profile.contains("(deny network*)"));
        assert!(profile.contains("(allow network-outbound (remote ip \"localhost:8080\"))"));
        assert!(profile.contains("(allow network-outbound (remote ip \"localhost:8081\"))"));
        assert!(!profile.contains("(allow network*)"));
        assert!(!profile.contains("unix-socket"));
        assert!(!profile.contains("127.0.0.1"));
    }

    #[test]
    fn web_policy_profile_reaches_only_the_proxy_and_the_dns_resolver() {
        let profile = proxy_profile(ProxyScope::WebPolicyOnly, false);
        assert!(profile.contains("(deny network*)"));
        assert!(!profile.contains("(allow network*)"));
        let outbound: Vec<&str> = profile
            .lines()
            .filter(|line| line.starts_with("(allow network-outbound"))
            .collect();
        assert_eq!(
            outbound,
            vec![
                "(allow network-outbound (remote ip \"localhost:8080\"))",
                "(allow network-outbound (remote ip \"localhost:8081\"))",
                "(allow network-outbound (remote unix-socket (path-literal \"/private/var/run/mDNSResponder\")))",
            ]
        );
        assert!(profile.contains("(allow network-bind (local ip \"localhost:*\"))"));
        assert!(profile.contains("(allow network-inbound (local ip \"localhost:*\"))"));
    }

    #[test]
    fn web_policy_profile_with_local_services_also_reaches_loopback_and_unix_sockets() {
        let profile = proxy_profile(ProxyScope::WebPolicyOnly, true);
        assert!(profile.contains("(deny network*)"));
        assert!(!profile.contains("(allow network*)"));
        let outbound: Vec<&str> = profile
            .lines()
            .filter(|line| line.starts_with("(allow network-outbound"))
            .collect();
        assert_eq!(
            outbound,
            vec![
                "(allow network-outbound (remote ip \"localhost:8080\"))",
                "(allow network-outbound (remote ip \"localhost:8081\"))",
                "(allow network-outbound (remote unix-socket (path-literal \"/private/var/run/mDNSResponder\")))",
                "(allow network-outbound (remote ip \"localhost:*\"))",
                "(allow network-outbound (remote unix-socket))",
            ]
        );
        assert!(!profile.contains("(remote ip \"*:"));
        assert!(!profile.contains("remote tcp"));
    }

    #[test]
    fn an_internet_only_profile_reaches_nothing_but_the_proxy_ports() {
        for reach_local_services in [false, true] {
            let profile = proxy_profile(ProxyScope::InternetOnly, reach_local_services);
            assert!(profile.contains("(deny network*)"));
            assert!(!profile.contains("(allow network*)"));
            let network: Vec<&str> = profile
                .lines()
                .filter(|line| line.starts_with("(allow network"))
                .collect();
            assert_eq!(
                network,
                vec![
                    "(allow network-outbound (remote ip \"localhost:8080\"))",
                    "(allow network-outbound (remote ip \"localhost:8081\"))",
                ]
            );
        }
    }

    #[test]
    fn a_strict_internet_only_command_never_gets_the_host_network() {
        let proxy = ProxyInfo {
            http_port: 8080,
            socks_port: 8081,
            bridge: None,
            scope: ProxyScope::InternetOnly,
            reach_local_services: false,
        };
        let (_bin, args) = build_argv(
            &spec("strict", true, &[], &[]),
            "/ws",
            "/state",
            "/home/u",
            "/bin/zsh",
            "curl http://127.0.0.1:3000",
            Some(&proxy),
        )
        .unwrap();
        assert!(args[1].contains("(deny network*)"));
        assert!(!args[1].contains("(allow network*)"));
        assert!(!args[1].contains("localhost:*"));
    }

    #[test]
    fn host_allowlist_profile_never_opens_local_services() {
        assert_eq!(
            proxy_profile(ProxyScope::HostAllowlist, true),
            proxy_profile(ProxyScope::HostAllowlist, false)
        );
        let profile = proxy_profile(ProxyScope::HostAllowlist, true);
        assert!(!profile.contains("localhost:*"));
        assert!(!profile.contains("unix-socket"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn every_proxy_profile_compiles_under_sandbox_exec() {
        use std::process::Command;
        for (scope, reach_local_services) in [
            (ProxyScope::HostAllowlist, false),
            (ProxyScope::InternetOnly, false),
            (ProxyScope::WebPolicyOnly, false),
            (ProxyScope::WebPolicyOnly, true),
        ] {
            let proxy = ProxyInfo {
                http_port: 8080,
                socks_port: 8081,
                bridge: None,
                scope,
                reach_local_services,
            };
            let (bin, args) = build_argv(
                &spec("workspace", true, &[], &[]),
                "/tmp",
                "/tmp",
                "/var/empty",
                "/bin/sh",
                "exit 0",
                Some(&proxy),
            )
            .unwrap();
            let output = Command::new(bin).args(&args).output().unwrap();
            assert!(
                output.status.success(),
                "{scope:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn argv_layout_is_stable() {
        let (bin, args) = build_argv(
            &spec("workspace", true, &[], &[]),
            "/ws",
            "/state",
            "/home/u",
            "/bin/zsh",
            "echo hi",
            None,
        )
        .unwrap();
        assert_eq!(bin, "/usr/bin/sandbox-exec");
        assert_eq!(args[0], "-p");
        assert_eq!(args[2], "/bin/zsh");
        assert_eq!(args[3], "-c");
        assert_eq!(args[4], "echo hi");
    }

    #[test]
    fn rejects_dsl_unsafe_allow_path() {
        let malicious = spec("strict", false, &[], &["/ws\") (allow default) ;"]);
        assert!(
            build_argv(
                &malicious, "/ws", "/state", "/home/u", "/bin/zsh", "ls", None
            )
            .is_err()
        );
    }

    #[test]
    fn rejects_relative_shell() {
        assert!(
            build_argv(
                &spec("workspace", true, &[], &[]),
                "/ws",
                "/state",
                "/home/u",
                "zsh",
                "ls",
                None
            )
            .is_err()
        );
    }

    #[cfg(target_os = "macos")]
    fn nanos() -> u128 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn seatbelt_enforces_workspace_write_boundary() {
        use std::process::Command;
        let home = match std::env::var("HOME") {
            Ok(h) if h.starts_with('/') => h,
            _ => return,
        };
        let workspace = std::env::temp_dir().join(format!("ellmgate-sbx-ws-{}", nanos()));
        std::fs::create_dir_all(&workspace).unwrap();
        let workspace_str = workspace.to_string_lossy().to_string();
        let deny_target = format!("{home}/ellmgate-sbx-deny-{}", nanos());
        let allow_target = workspace.join("allowed.txt");
        let s = spec("strict", false, &[], &[]);

        let (bin, args) = build_argv(
            &s,
            &workspace_str,
            &workspace_str,
            &home,
            "/bin/sh",
            &format!("echo ok > {}", allow_target.display()),
            None,
        )
        .unwrap();
        let allowed = Command::new(&bin).args(&args).status().unwrap();
        assert!(
            allowed.success(),
            "write inside the workspace must be allowed"
        );
        assert!(
            allow_target.exists(),
            "allowed file should have been created"
        );

        let (bin2, args2) = build_argv(
            &s,
            &workspace_str,
            &workspace_str,
            &home,
            "/bin/sh",
            &format!("echo bad > {deny_target}"),
            None,
        )
        .unwrap();
        let denied = Command::new(&bin2).args(&args2).status().unwrap();
        assert!(
            !denied.success(),
            "write outside the workspace must be denied"
        );
        assert!(
            !std::path::Path::new(&deny_target).exists(),
            "denied write must not create the file"
        );

        let _ = std::fs::remove_dir_all(&workspace);
        let _ = std::fs::remove_file(&deny_target);
    }
}
