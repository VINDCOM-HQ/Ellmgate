use super::AdapterRequest;
#[cfg(test)]
use super::netproxy::{ProxyInfo, ProxyScope};
#[cfg(test)]
use super::policy::SandboxSpec;
use std::path::{Path, PathBuf};

const HELPER_NAME: &str = "ellmgate-sandbox";

pub(super) struct Programs {
    pub(super) engine: Option<PathBuf>,
    pub(super) helper: Option<PathBuf>,
}

pub(super) fn programs() -> Programs {
    let engine = ellmgate_process_self::image_path().ok();
    let helper = find_helper_beside(engine.as_deref()).map(PathBuf::from);
    Programs { engine, helper }
}

pub(super) fn find_helper() -> Option<String> {
    programs()
        .helper
        .map(|helper| helper.to_string_lossy().to_string())
}

fn find_helper_beside(engine: Option<&Path>) -> Option<String> {
    if let Some(explicit) = crate::config::development_env("ELLMGATE_SANDBOX_BIN") {
        let trimmed = explicit.trim();
        let path = Path::new(trimmed);
        if path.is_absolute() && path.is_file() {
            return Some(trimmed.to_string());
        }
    }
    if let Some(dir) = engine.and_then(Path::parent) {
        let sibling = dir.join(format!("{HELPER_NAME}.exe"));
        if sibling.is_file() {
            return Some(sibling.to_string_lossy().to_string());
        }
    }
    if !cfg!(debug_assertions) {
        return None;
    }
    crate::tools::trusted_program::find(HELPER_NAME).map(|p| p.to_string_lossy().to_string())
}

fn reject_control(value: &str, label: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("{label} is empty"));
    }
    if value.bytes().any(|b| matches!(b, 0 | b'\r' | b'\n')) {
        return Err(format!("{label} contains a control character"));
    }
    Ok(())
}

fn helper_shell(shell: &str) -> Result<&'static str, String> {
    match crate::shell_cwd_probe::shell_name(shell).as_str() {
        "cmd" => Ok("cmd.exe"),
        "powershell" => Ok("powershell.exe"),
        "pwsh" => Ok("pwsh.exe"),
        other => Err(format!(
            "the Windows sandbox can only run commands through cmd.exe or PowerShell, not {other}"
        )),
    }
}

fn validate_command(helper_shell: &str, command: &str) -> Result<(), String> {
    if command.is_empty() {
        return Err("command is empty".to_string());
    }
    let forbidden: &[u8] = if helper_shell == "cmd.exe" {
        &[0, b'\r', b'\n']
    } else {
        &[0, b'\r']
    };
    if command.bytes().any(|b| forbidden.contains(&b)) {
        return Err("command contains a control character".to_string());
    }
    Ok(())
}

pub(super) fn opens_network(spec: &super::policy::SandboxSpec) -> bool {
    spec.wants_network()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SandboxAccounts {
    Installed,
    Absent,
}

const ACCOUNT_STATUS_VERB: &str = "account-status";

fn probe_accounts() -> SandboxAccounts {
    let Some(helper) = find_helper() else {
        return SandboxAccounts::Absent;
    };
    let mut command = std::process::Command::new(helper);
    command
        .arg(ACCOUNT_STATUS_VERB)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    hide_window(&mut command);
    match command.status() {
        Ok(status) if status.success() => SandboxAccounts::Installed,
        _ => {
            tracing::warn!("{ACCOUNTS_ABSENT_NOTICE}");
            SandboxAccounts::Absent
        }
    }
}

const ACCOUNTS_ABSENT_NOTICE: &str = "the Windows sandbox accounts are not installed on this computer, so every workspace-mode command runs in an AppContainer through cmd.exe with its reads confined; an administrator runs ellmgate-sandbox.exe install-account (the Desktop installer does this) and then restarts Ellmgate";

#[cfg(windows)]
fn hide_window(command: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    command.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(windows))]
fn hide_window(_command: &mut std::process::Command) {}

pub(super) fn sandbox_accounts() -> SandboxAccounts {
    if !cfg!(windows) {
        return SandboxAccounts::Absent;
    }
    static PROBED: std::sync::OnceLock<SandboxAccounts> = std::sync::OnceLock::new();
    *PROBED.get_or_init(probe_accounts)
}

pub(super) fn runs_in_app_container(
    spec: &super::policy::SandboxSpec,
    confined: bool,
    accounts: SandboxAccounts,
) -> bool {
    confined || spec.mode == "strict" || accounts == SandboxAccounts::Absent
}

pub(super) fn with_local_services(args: Vec<String>, allowed: bool) -> Vec<String> {
    if !allowed {
        return args;
    }
    let separator = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    args[..separator]
        .iter()
        .cloned()
        .chain(std::iter::once(String::from("--allow-local-services")))
        .chain(args[separator..].iter().cloned())
        .collect()
}

pub(super) fn strict_reaches_local_services(
    spec: &super::policy::SandboxSpec,
    confined: bool,
    web_policy: Option<&serde_json::Value>,
) -> bool {
    spec.mode == "strict"
        && opens_network(spec)
        && !confined
        && web_policy
            .and_then(|policy| policy.get("allowLocalServices"))
            .and_then(serde_json::Value::as_bool)
            == Some(true)
}

fn build_with_helper(
    binary: String,
    request: &AdapterRequest,
) -> Result<(String, Vec<String>), String> {
    reject_control(request.workspace, "workspace")?;
    reject_control(request.state_dir, "state dir")?;
    reject_control(request.home, "home")?;
    reject_control(request.cwd, "cwd")?;
    let shell = helper_shell(request.shell)?;
    validate_command(shell, request.command)?;

    let mode = if request.spec.mode == "strict" {
        "strict"
    } else {
        "workspace"
    };
    let mut args: Vec<String> = vec![
        "--mode".into(),
        mode.into(),
        "--workspace".into(),
        request.workspace.to_string(),
        "--state-dir".into(),
        request.state_dir.to_string(),
        "--home".into(),
        request.home.to_string(),
        "--cwd".into(),
        request.cwd.to_string(),
        "--shell".into(),
        shell.to_string(),
    ];

    for p in &request.spec.allow_paths {
        reject_control(p, "allow-path")?;
        args.push("--allow-path".into());
        args.push(p.clone());
    }
    reject_control(request.private_root, "private root")?;
    args.extend(super::harness_checks::windows_read_args(
        request.private_root,
    ));
    for h in &request.spec.allow_hosts {
        reject_control(h, "allow-host")?;
        args.push("--allow-host".into());
        args.push(h.clone());
    }

    if let Some(proxy) = request.proxy {
        args.push("--proxy-http-port".into());
        args.push(proxy.http_port.to_string());
        args.push("--proxy-socks-port".into());
        args.push(proxy.socks_port.to_string());
        if !proxy.reach_local_services {
            args.push("--loopback-proxy-only".into());
        }
    } else if opens_network(request.spec) {
        args.push("--allow-net".into());
    }

    args.push("--".into());
    args.push(request.command.to_string());

    Ok((binary, args))
}

pub(super) fn protect(args: Vec<String>, protected: &[String]) -> Vec<String> {
    let separator = args
        .iter()
        .position(|arg| arg == "--")
        .unwrap_or(args.len());
    let flags = protected
        .iter()
        .filter(|path| reject_control(path, "protected path").is_ok())
        .flat_map(|path| [String::from("--protected-path"), path.clone()]);
    args[..separator]
        .iter()
        .cloned()
        .chain(flags)
        .chain(args[separator..].iter().cloned())
        .collect()
}

pub fn build_argv(request: &AdapterRequest) -> Result<(String, Vec<String>), String> {
    let binary = find_helper().ok_or_else(|| {
        "the Windows sandbox helper (ellmgate-sandbox.exe) was not found".to_string()
    })?;
    build_with_helper(binary, request)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(mode: &str, network: bool, paths: &[&str], hosts: &[&str]) -> SandboxSpec {
        SandboxSpec {
            mode: mode.to_string(),
            allow_network: network,
            allow_hosts: hosts.iter().map(|s| s.to_string()).collect(),
            allow_paths: paths.iter().map(|s| s.to_string()).collect(),
        }
    }

    fn helper(
        spec: &SandboxSpec,
        shell: &str,
        command: &str,
        proxy: Option<&ProxyInfo>,
    ) -> Result<(String, Vec<String>), String> {
        build_with_helper(
            "helper.exe".into(),
            &AdapterRequest {
                private_root: "/home/u/.local/share/ellmgate",
                spec,
                workspace: "C:\\ws",
                state_dir: "C:\\state",
                home: "C:\\home",
                cwd: "C:\\ws\\sub",
                shell,
                command,
                proxy,
            },
        )
    }

    #[test]
    fn maps_only_cmd_and_powershell_and_refuses_every_other_shell() {
        assert_eq!(
            helper_shell("C:\\Windows\\System32\\cmd.exe"),
            Ok("cmd.exe")
        );
        assert_eq!(
            helper_shell("C:\\Windows\\System32\\pwsh.exe"),
            Ok("pwsh.exe")
        );
        assert_eq!(helper_shell("powershell"), Ok("powershell.exe"));
        for shell in [
            "/bin/sh",
            "C:\\Program Files\\Git\\bin\\bash.exe",
            "fish",
            "nu",
        ] {
            assert!(helper_shell(shell).is_err(), "{shell}");
            assert!(
                helper(
                    &spec("strict", false, &[], &[]),
                    shell,
                    "echo 'x & calc'",
                    None
                )
                .is_err(),
                "{shell}"
            );
        }
    }

    #[test]
    fn passes_the_session_cwd_separately_from_the_workspace_root() {
        let (_bin, args) =
            helper(&spec("strict", false, &[], &[]), "cmd.exe", "dir", None).unwrap();
        assert!(args.windows(2).any(|w| w == ["--workspace", "C:\\ws"]));
        assert!(args.windows(2).any(|w| w == ["--cwd", "C:\\ws\\sub"]));
    }

    #[test]
    fn line_breaks_are_refused_for_cmd_but_allowed_for_the_powershell_script() {
        let strict = spec("strict", false, &[], &[]);
        assert!(helper(&strict, "cmd.exe", "echo a\necho b", None).is_err());
        assert!(helper(&strict, "cmd.exe", "echo a\recho b", None).is_err());
        assert!(helper(&strict, "pwsh.exe", "Get-Date\nGet-Location", None).is_ok());
        assert!(helper(&strict, "pwsh.exe", "Get-Date\r\nGet-Location", None).is_err());
        assert!(helper(&strict, "pwsh.exe", "a\0b", None).is_err());
    }

    #[test]
    fn strict_without_network_omits_allow_net() {
        let (_bin, args) =
            helper(&spec("strict", false, &[], &[]), "cmd.exe", "echo hi", None).unwrap();
        assert!(!args.iter().any(|a| a == "--allow-net"));
        assert_eq!(args[0], "--mode");
        assert_eq!(args[1], "strict");
        assert_eq!(args[args.len() - 2], "--");
        assert_eq!(args[args.len() - 1], "echo hi");
    }

    #[test]
    fn workspace_with_paths_and_hosts_and_network() {
        let (_bin, args) = helper(
            &spec("workspace", true, &["C:\\opt\\cache"], &["api.example"]),
            "cmd.exe",
            "build",
            None,
        )
        .unwrap();
        assert!(
            args.windows(2)
                .any(|w| w == ["--allow-path", "C:\\opt\\cache"])
        );
        assert!(
            args.windows(2)
                .any(|w| w == ["--allow-host", "api.example"])
        );
        assert!(args.iter().any(|a| a == "--allow-net"));
    }

    #[test]
    fn both_modes_honour_the_allow_network_switch() {
        for mode in ["workspace", "strict"] {
            for network in [true, false] {
                let (_bin, args) =
                    helper(&spec(mode, network, &[], &[]), "cmd.exe", "curl", None).unwrap();
                assert_eq!(
                    args.iter().any(|a| a == "--allow-net"),
                    network,
                    "{mode} {network}"
                );
            }
        }
    }

    #[test]
    fn only_unconfined_workspace_mode_with_the_sandbox_accounts_runs_outside_an_appcontainer() {
        for network in [true, false] {
            assert!(!runs_in_app_container(
                &spec("workspace", network, &[], &[]),
                false,
                SandboxAccounts::Installed
            ));
            assert!(runs_in_app_container(
                &spec("workspace", network, &[], &[]),
                false,
                SandboxAccounts::Absent
            ));
            assert!(runs_in_app_container(
                &spec("workspace", network, &[], &[]),
                true,
                SandboxAccounts::Installed
            ));
            for accounts in [SandboxAccounts::Installed, SandboxAccounts::Absent] {
                assert!(runs_in_app_container(
                    &spec("strict", network, &[], &[]),
                    false,
                    accounts
                ));
            }
        }
    }

    #[test]
    fn strict_mode_reaches_local_services_only_when_the_web_policy_says_so() {
        let open = spec("strict", true, &[], &[]);
        let allowed = serde_json::json!({ "allowLocalServices": true });
        let refused = serde_json::json!({ "allowLocalServices": false });
        assert!(strict_reaches_local_services(&open, false, Some(&allowed)));
        assert!(!strict_reaches_local_services(&open, false, Some(&refused)));
        assert!(!strict_reaches_local_services(&open, false, None));
        assert!(!strict_reaches_local_services(&open, true, Some(&allowed)));
        assert!(!strict_reaches_local_services(
            &spec("strict", false, &[], &[]),
            false,
            Some(&allowed)
        ));
        assert!(!strict_reaches_local_services(
            &spec("workspace", true, &[], &[]),
            false,
            Some(&allowed)
        ));
    }

    #[test]
    fn the_local_services_flag_goes_before_the_command() {
        let (_bin, args) =
            helper(&spec("strict", true, &[], &[]), "cmd.exe", "curl --", None).unwrap();
        let with = with_local_services(args.clone(), true);
        let separator = with.iter().position(|a| a == "--").unwrap();
        assert!(
            with[..separator]
                .iter()
                .any(|a| a == "--allow-local-services")
        );
        assert_eq!(with[separator + 1], "curl --");
        assert_eq!(with_local_services(args.clone(), false), args);
    }

    #[test]
    fn rejects_control_chars_in_command() {
        let result = helper(
            &spec("strict", false, &[], &[]),
            "cmd.exe",
            "echo\0hi",
            None,
        );
        assert!(result.is_err());
    }

    #[test]
    fn proxy_uses_proxy_ports_not_allow_net() {
        let proxy = ProxyInfo {
            http_port: 8080,
            socks_port: 8081,
            bridge: None,
            scope: ProxyScope::HostAllowlist,
            reach_local_services: false,
        };
        let (_bin, args) = helper(
            &spec("strict", false, &[], &["api.example"]),
            "cmd.exe",
            "curl",
            Some(&proxy),
        )
        .unwrap();
        assert!(args.windows(2).any(|w| w == ["--proxy-http-port", "8080"]));
        assert!(args.windows(2).any(|w| w == ["--proxy-socks-port", "8081"]));
        assert!(!args.iter().any(|a| a == "--allow-net"));
    }

    fn proxy(scope: ProxyScope, reach_local_services: bool) -> ProxyInfo {
        ProxyInfo {
            http_port: 8080,
            socks_port: 8081,
            bridge: None,
            scope,
            reach_local_services,
        }
    }

    fn helper_args(proxy: &ProxyInfo) -> Vec<String> {
        helper(
            &spec("workspace", true, &[], &[]),
            "cmd.exe",
            "curl",
            Some(proxy),
        )
        .unwrap()
        .1
    }

    fn flag_before_command(args: &[String], flag: &str) -> bool {
        let separator = args.iter().position(|a| a == "--").unwrap();
        args[..separator].iter().any(|a| a == flag)
    }

    #[test]
    fn local_services_off_narrows_loopback_to_the_proxy_ports() {
        let args = helper_args(&proxy(ProxyScope::WebPolicyOnly, false));
        assert!(flag_before_command(&args, "--loopback-proxy-only"));
    }

    #[test]
    fn local_services_on_keeps_the_port_agnostic_loopback_exemption() {
        let args = helper_args(&proxy(ProxyScope::WebPolicyOnly, true));
        assert!(!args.iter().any(|a| a == "--loopback-proxy-only"));
    }

    #[test]
    fn host_allowlist_tier_always_narrows_loopback() {
        let args = helper_args(&proxy(ProxyScope::HostAllowlist, false));
        assert!(flag_before_command(&args, "--loopback-proxy-only"));
    }

    #[test]
    fn protected_folders_are_passed_to_the_helper_before_the_command() {
        let (_bin, args) = helper(
            &spec("workspace", true, &[], &[]),
            "cmd.exe",
            "dir --",
            None,
        )
        .unwrap();
        let protected = protect(
            args,
            &[
                String::from(r"C:\managed"),
                String::from("C:\\bad\npath"),
                String::from(r"C:\Program Files\Ellmgate"),
            ],
        );
        let separator = protected.iter().position(|a| a == "--").unwrap();
        let flags: Vec<&[String]> = protected[..separator]
            .windows(2)
            .filter(|pair| pair[0] == "--protected-path")
            .collect();
        assert_eq!(
            flags,
            vec![
                &[
                    String::from("--protected-path"),
                    String::from(r"C:\managed")
                ][..],
                &[
                    String::from("--protected-path"),
                    String::from(r"C:\Program Files\Ellmgate")
                ][..],
            ]
        );
        assert_eq!(protected[separator + 1], "dir --");
    }

    #[test]
    fn no_proxy_never_requests_loopback_narrowing() {
        let (_bin, args) =
            helper(&spec("workspace", true, &[], &[]), "cmd.exe", "curl", None).unwrap();
        assert!(!args.iter().any(|a| a == "--loopback-proxy-only"));
    }

    #[test]
    fn the_check_folder_is_a_read_path_and_never_a_writable_one() {
        for mode in ["workspace", "strict"] {
            let spec = spec(mode, false, &[], &[]);
            let (_bin, args) = build_with_helper(
                "helper.exe".into(),
                &AdapterRequest {
                    private_root: "C:\\Users\\u\\AppData\\Local\\Ellmgate\\",
                    spec: &spec,
                    workspace: "C:\\ws",
                    state_dir: "C:\\state",
                    home: "C:\\home",
                    cwd: "C:\\ws",
                    shell: "cmd.exe",
                    command: "dir",
                    proxy: None,
                },
            )
            .unwrap();
            let separator = args.iter().position(|a| a == "--").unwrap();
            let checks = "C:\\Users\\u\\AppData\\Local\\Ellmgate\\harness-checks";
            assert!(
                args[..separator]
                    .windows(2)
                    .any(|pair| pair == ["--read-path", checks]),
                "{mode}: {args:?}"
            );
            assert!(!args.iter().any(|a| a == "--allow-path"), "{mode}");
        }
    }
}
