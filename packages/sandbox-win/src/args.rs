use anyhow::Result;
#[cfg(any(windows, test))]
use anyhow::{anyhow, bail, Context};
use clap::{Parser, ValueEnum};
#[cfg(any(windows, test))]
use std::path::Path;
use std::path::PathBuf;

#[derive(Copy, Clone, Debug, PartialEq, Eq, ValueEnum)]
pub enum Mode {
    #[value(
        help = "Writes confined to the workspace, state folder and allowed paths; no network unless --allow-net or proxy ports are given"
    )]
    Workspace,
    #[value(
        help = "Workspace mode plus reads limited to shared folders, no privileges and a memory cap"
    )]
    Strict,
}

#[cfg(any(windows, test))]
#[derive(Copy, Clone, Debug, PartialEq, Eq)]
pub enum Network {
    Open,
    Proxy { http: u16, socks: u16 },
    Denied,
}

#[derive(Copy, Clone, Debug, PartialEq, Eq, ValueEnum)]
pub enum Shell {
    #[value(name = "cmd.exe", help = "Classic command processor")]
    Cmd,
    #[value(name = "pwsh.exe", help = "PowerShell 7 or later")]
    Pwsh,
    #[value(name = "powershell.exe", help = "Windows PowerShell 5")]
    WinPs,
}

#[derive(Debug, PartialEq, Eq, Parser)]
#[command(
    name = "ellmgate-sandbox",
    about = "Ellmgate Windows sandbox helper (restricted token + Job Object)",
    long_about = "Spawns a child under a restricted primary token assigned to a \
                  Job Object with process / memory / lifetime limits. Used by the \
                  Ellmgate TypeScript sandbox adapter on Windows.",
    version = ellmgate_product_version::PRODUCT_VERSION
)]
pub struct Args {
    #[arg(
        long,
        value_enum,
        help = "Sandbox mode: workspace (permissive) or strict (locked down)"
    )]
    pub mode: Mode,

    #[arg(long, value_parser = parse_absolute_path, help = "Absolute path to the project workspace")]
    pub workspace: PathBuf,

    #[arg(long = "state-dir", value_parser = parse_absolute_path, help = "Absolute path to the per-user state directory")]
    pub state_dir: PathBuf,

    #[arg(long, value_parser = parse_absolute_path, help = "Absolute path to the user's home directory")]
    pub home: PathBuf,

    #[arg(long, value_enum, help = "Shell to invoke")]
    pub shell: Shell,

    #[arg(long, value_parser = parse_absolute_path)]
    pub cwd: Option<PathBuf>,

    #[arg(long = "allow-path", value_parser = parse_absolute_path, help = "Additional absolute path granted read-write access (repeatable)")]
    pub allow_paths: Vec<PathBuf>,

    #[arg(long = "protected-path", value_parser = parse_absolute_path, help = "Absolute path no writable folder may be or contain (repeatable)")]
    pub protected_paths: Vec<PathBuf>,

    #[arg(long = "read-path", value_parser = parse_absolute_path, help = "Absolute folder the sandbox account may read and run from but never write (repeatable)")]
    pub read_paths: Vec<PathBuf>,

    #[arg(long = "allow-host", value_parser = parse_host, help = "DNS name or IP literal the egress proxy allows (repeatable, informational)")]
    pub allow_hosts: Vec<String>,

    #[arg(
        long = "allow-net",
        default_value_t = false,
        help = "Allow unfiltered outbound network"
    )]
    pub allow_net: bool,

    #[arg(long = "proxy-http-port", value_parser = parse_port, help = "Loopback port of the HTTP proxy")]
    pub proxy_http_port: Option<u16>,

    #[arg(long = "proxy-socks-port", value_parser = parse_port, help = "Loopback port of the SOCKS proxy")]
    pub proxy_socks_port: Option<u16>,

    #[arg(long = "loopback-proxy-only", default_value_t = false)]
    pub loopback_proxy_only: bool,

    #[arg(
        long = "allow-local-services",
        default_value_t = false,
        help = "Let a strict-mode command with the network open reach services on this machine and the local network"
    )]
    pub allow_local_services: bool,

    #[arg(
        last = true,
        required = true,
        help = "Command to run inside the sandbox, after --"
    )]
    pub command: Vec<String>,
}

impl Args {
    #[cfg(windows)]
    pub fn command_string(&self) -> String {
        self.command.join(" ")
    }

    #[cfg(any(windows, test))]
    pub fn network(&self) -> Network {
        match (self.proxy_http_port, self.proxy_socks_port) {
            (Some(http), Some(socks)) => Network::Proxy { http, socks },
            _ if self.allow_net => Network::Open,
            _ => Network::Denied,
        }
    }

    #[cfg(any(windows, test))]
    pub fn appcontainer_path(&self) -> bool {
        self.proxy_http_port.is_some() && self.proxy_socks_port.is_some()
    }

    #[cfg(any(windows, test))]
    pub fn local_reach(&self) -> crate::launch_plan::LocalReach {
        if self.allow_local_services {
            crate::launch_plan::LocalReach::Allowed
        } else {
            crate::launch_plan::LocalReach::Refused
        }
    }

    #[cfg(any(windows, test))]
    pub fn loopback_scope(&self) -> crate::loopback_scope::LoopbackScope {
        if self.loopback_proxy_only {
            crate::loopback_scope::LoopbackScope::ProxyPortsOnly
        } else {
            crate::loopback_scope::LoopbackScope::AnyPort
        }
    }

    #[cfg(any(windows, test))]
    pub fn validate(&self) -> Result<()> {
        for p in std::iter::once(&self.workspace)
            .chain(std::iter::once(&self.state_dir))
            .chain(std::iter::once(&self.home))
            .chain(self.allow_paths.iter())
            .chain(self.protected_paths.iter())
            .chain(self.read_paths.iter())
        {
            ensure_absolute_utf16_safe(p).with_context(|| "path validation failed")?;
        }
        if let Some(cwd) = &self.cwd {
            ensure_absolute_utf16_safe(cwd).with_context(|| "cwd validation failed")?;
            crate::shell_command::child_cwd(&self.workspace, &self.allow_paths, Some(cwd))?;
        }
        if self.loopback_proxy_only && !self.appcontainer_path() {
            bail!("--loopback-proxy-only requires both proxy ports");
        }
        if self.command.is_empty() {
            bail!("command is required after `--`");
        }
        for part in &self.command {
            if part.contains('\0') {
                bail!("command contains NUL byte");
            }
        }
        Ok(())
    }

    #[cfg(any(windows, test))]
    pub fn forwarded_argv(&self) -> Result<Vec<String>> {
        let required = [
            format!("--mode={}", value_name(&self.mode)?),
            path_option("workspace", &self.workspace)?,
            path_option("state-dir", &self.state_dir)?,
            path_option("home", &self.home)?,
            format!("--shell={}", value_name(&self.shell)?),
        ];
        let paths = self
            .cwd
            .iter()
            .map(|path| path_option("cwd", path))
            .chain(
                self.allow_paths
                    .iter()
                    .map(|path| path_option("allow-path", path)),
            )
            .chain(
                self.protected_paths
                    .iter()
                    .map(|path| path_option("protected-path", path)),
            )
            .chain(
                self.read_paths
                    .iter()
                    .map(|path| path_option("read-path", path)),
            )
            .collect::<Result<Vec<String>>>()?;
        let hosts = self
            .allow_hosts
            .iter()
            .map(|host| format!("--allow-host={host}"));
        let ports = self
            .proxy_http_port
            .map(|port| format!("--proxy-http-port={port}"))
            .into_iter()
            .chain(
                self.proxy_socks_port
                    .map(|port| format!("--proxy-socks-port={port}")),
            );
        let flags = [
            (self.allow_net, "--allow-net"),
            (self.loopback_proxy_only, "--loopback-proxy-only"),
            (self.allow_local_services, "--allow-local-services"),
        ]
        .into_iter()
        .filter(|(set, _)| *set)
        .map(|(_, flag)| flag.to_string());
        Ok(required
            .into_iter()
            .chain(paths)
            .chain(hosts)
            .chain(ports)
            .chain(flags)
            .chain(std::iter::once(String::from("--")))
            .chain(self.command.iter().cloned())
            .collect())
    }
}

#[cfg(any(windows, test))]
fn value_name(value: &impl ValueEnum) -> Result<String> {
    value
        .to_possible_value()
        .map(|possible| possible.get_name().to_string())
        .ok_or_else(|| anyhow!("an option value has no command-line name"))
}

#[cfg(any(windows, test))]
fn path_option(name: &str, path: &Path) -> Result<String> {
    let text = path
        .to_str()
        .ok_or_else(|| anyhow!("path contains invalid UTF-8"))?;
    Ok(format!("--{name}={text}"))
}

fn parse_absolute_path(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty() {
        return Err("path is empty".to_string());
    }
    if raw.len() > 4096 {
        return Err("path exceeds 4096 characters".to_string());
    }
    if raw.contains('\0') {
        return Err("path contains NUL byte".to_string());
    }
    if raw.chars().any(|c| matches!(c, '\r' | '\n')) {
        return Err("path contains CRLF".to_string());
    }
    let p = PathBuf::from(raw);
    if !p.is_absolute() {
        return Err("path must be absolute".to_string());
    }
    if p.components().any(|c| {
        matches!(
            c,
            std::path::Component::ParentDir | std::path::Component::CurDir
        )
    }) {
        return Err("path contains `..` or `.` traversal segment".to_string());
    }
    Ok(p)
}

#[cfg(any(windows, test))]
fn ensure_absolute_utf16_safe(p: &Path) -> Result<()> {
    let s = p
        .to_str()
        .ok_or_else(|| anyhow!("path contains invalid UTF-8"))?;
    if s.contains('\0') {
        bail!("path contains NUL byte");
    }
    if s.chars().any(|c| matches!(c, '\r' | '\n')) {
        bail!("path contains CRLF");
    }
    if !p.is_absolute() {
        bail!("path must be absolute");
    }
    Ok(())
}

fn parse_port(raw: &str) -> Result<u16, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("port is empty".to_string());
    }
    if trimmed.len() > 5 {
        return Err("port value too long".to_string());
    }
    if !trimmed.chars().all(|c| c.is_ascii_digit()) {
        return Err("port must be numeric".to_string());
    }
    let n: u32 = trimmed
        .parse()
        .map_err(|_| "port is not a valid number".to_string())?;
    if n == 0 {
        return Err("port must be > 0".to_string());
    }
    if n > 65535 {
        return Err("port must be <= 65535".to_string());
    }
    Ok(n as u16)
}

fn parse_host(raw: &str) -> Result<String, String> {
    let v = raw.trim().to_ascii_lowercase();
    if v.is_empty() || v.len() > 253 {
        return Err("host length out of range".to_string());
    }
    if v.contains("..") {
        return Err("host contains consecutive dots".to_string());
    }
    if !v
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-'))
    {
        return Err("host contains invalid characters".to_string());
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_host_accepts_dns_name() {
        assert_eq!(parse_host("example.com").unwrap(), "example.com");
        assert_eq!(parse_host("API.example.COM").unwrap(), "api.example.com");
    }

    #[test]
    fn parse_host_rejects_space() {
        assert!(parse_host("bad host.com").is_err());
    }

    #[test]
    fn parse_host_rejects_consecutive_dots() {
        assert!(parse_host("bad..com").is_err());
    }

    #[test]
    fn parse_host_rejects_control() {
        assert!(parse_host("bad\nhost.com").is_err());
    }

    #[test]
    fn parse_absolute_path_rejects_traversal() {
        assert!(parse_absolute_path("..").is_err());
        assert!(parse_absolute_path(r"C:\foo\..\bar").is_err());
    }

    #[test]
    fn parse_absolute_path_rejects_nul() {
        assert!(parse_absolute_path("/foo\0bar").is_err());
    }

    #[test]
    fn parse_absolute_path_rejects_crlf() {
        assert!(parse_absolute_path("/foo\nbar").is_err());
    }

    #[test]
    fn parse_port_accepts_valid_range() {
        assert_eq!(parse_port("1").unwrap(), 1);
        assert_eq!(parse_port("8080").unwrap(), 8080);
        assert_eq!(parse_port("65535").unwrap(), 65535);
    }

    #[test]
    fn parse_port_rejects_zero() {
        assert!(parse_port("0").is_err());
    }

    #[test]
    fn parse_port_rejects_over_max() {
        assert!(parse_port("65536").is_err());
        assert!(parse_port("99999").is_err());
    }

    #[test]
    fn parse_port_rejects_non_numeric() {
        assert!(parse_port("abc").is_err());
        assert!(parse_port("80a").is_err());
        assert!(parse_port("-80").is_err());
        assert!(parse_port("0x80").is_err());
    }

    #[test]
    fn parse_port_rejects_empty() {
        assert!(parse_port("").is_err());
        assert!(parse_port("   ").is_err());
    }

    #[test]
    fn parse_port_rejects_too_long() {
        assert!(parse_port("123456").is_err());
    }

    #[test]
    fn parse_port_trims_whitespace() {
        assert_eq!(parse_port(" 443 ").unwrap(), 443);
    }

    #[cfg(unix)]
    fn base_argv() -> Vec<&'static str> {
        vec![
            "ellmgate-sandbox",
            "--mode",
            "strict",
            "--workspace",
            "/ws",
            "--state-dir",
            "/state",
            "--home",
            "/home/u",
            "--shell",
            "cmd.exe",
        ]
    }

    #[cfg(windows)]
    fn base_argv() -> Vec<&'static str> {
        vec![
            "ellmgate-sandbox",
            "--mode",
            "strict",
            "--workspace",
            r"C:\ws",
            "--state-dir",
            r"C:\state",
            "--home",
            r"C:\Users\u",
            "--shell",
            "cmd.exe",
        ]
    }

    #[test]
    fn args_parses_both_proxy_ports() {
        let mut argv = base_argv();
        argv.extend_from_slice(&[
            "--proxy-http-port",
            "8888",
            "--proxy-socks-port",
            "1080",
            "--",
            "echo",
            "hi",
        ]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(args.proxy_http_port, Some(8888));
        assert_eq!(args.proxy_socks_port, Some(1080));
        assert!(args.appcontainer_path());
    }

    #[test]
    fn network_is_denied_unless_allow_net_or_both_proxy_ports_are_given() {
        for mode in ["workspace", "strict"] {
            let argv = |extra: &[&'static str]| {
                let mut argv = base_argv();
                argv[2] = mode;
                argv.extend_from_slice(extra);
                argv.extend_from_slice(&["--", "echo"]);
                Args::try_parse_from(argv).expect("should parse")
            };
            assert_eq!(argv(&[]).network(), Network::Denied, "{mode}");
            assert_eq!(
                argv(&["--allow-host", "api.example"]).network(),
                Network::Denied,
                "{mode}"
            );
            assert_eq!(
                argv(&["--proxy-http-port", "8888"]).network(),
                Network::Denied,
                "{mode}"
            );
            assert_eq!(argv(&["--allow-net"]).network(), Network::Open, "{mode}");
            assert_eq!(
                argv(&[
                    "--allow-net",
                    "--proxy-http-port",
                    "8888",
                    "--proxy-socks-port",
                    "1080"
                ])
                .network(),
                Network::Proxy {
                    http: 8888,
                    socks: 1080
                },
                "{mode}"
            );
        }
    }

    #[test]
    fn args_rejects_non_port_value() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--proxy-http-port", "notaport", "--", "echo"]);
        assert!(Args::try_parse_from(argv).is_err());
    }

    #[test]
    fn args_rejects_port_over_65535() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--proxy-socks-port", "70000", "--", "echo"]);
        assert!(Args::try_parse_from(argv).is_err());
    }

    #[test]
    fn args_without_proxy_ports_uses_restricted_token_path() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--", "echo"]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(args.proxy_http_port, None);
        assert_eq!(args.proxy_socks_port, None);
        assert!(!args.appcontainer_path());
    }

    #[test]
    fn args_with_only_http_port_is_not_appcontainer() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--proxy-http-port", "8888", "--", "echo"]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert!(!args.appcontainer_path());
    }

    #[test]
    fn loopback_scope_defaults_to_any_port() {
        let mut argv = base_argv();
        argv.extend_from_slice(&[
            "--proxy-http-port",
            "8888",
            "--proxy-socks-port",
            "1080",
            "--",
            "echo",
        ]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(
            args.loopback_scope(),
            crate::loopback_scope::LoopbackScope::AnyPort
        );
        assert!(args.validate().is_ok());
    }

    #[test]
    fn loopback_proxy_only_narrows_the_scope() {
        let mut argv = base_argv();
        argv.extend_from_slice(&[
            "--proxy-http-port",
            "8888",
            "--proxy-socks-port",
            "1080",
            "--loopback-proxy-only",
            "--",
            "echo",
        ]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(
            args.loopback_scope(),
            crate::loopback_scope::LoopbackScope::ProxyPortsOnly
        );
        assert!(args.validate().is_ok());
    }

    #[test]
    fn local_services_are_refused_unless_the_flag_is_given() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--allow-net", "--", "echo"]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(args.local_reach(), crate::launch_plan::LocalReach::Refused);
        let mut allowed = base_argv();
        allowed.extend_from_slice(&["--allow-net", "--allow-local-services", "--", "echo"]);
        let args = Args::try_parse_from(allowed).expect("should parse");
        assert_eq!(args.local_reach(), crate::launch_plan::LocalReach::Allowed);
    }

    #[test]
    fn loopback_proxy_only_without_proxy_ports_is_rejected() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--loopback-proxy-only", "--", "echo"]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert!(args.validate().is_err());
    }

    #[test]
    fn protected_paths_are_parsed_and_must_be_absolute() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--protected-path", r"C:\managed", "--", "dir"]);
        #[cfg(unix)]
        {
            let managed = argv.len() - 3;
            argv[managed] = "/managed";
        }
        let parsed = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(parsed.protected_paths.len(), 1);
        let mut relative = base_argv();
        relative.extend_from_slice(&["--protected-path", "managed", "--", "dir"]);
        assert!(Args::try_parse_from(relative).is_err());
    }

    #[test]
    fn read_paths_are_parsed_and_must_be_absolute() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--read-path", r"C:\data\harness-checks", "--", "dir"]);
        #[cfg(unix)]
        {
            let checks = argv.len() - 3;
            argv[checks] = "/data/harness-checks";
        }
        let parsed = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(parsed.read_paths.len(), 1);
        assert!(
            parsed.allow_paths.is_empty(),
            "a read path is never writable"
        );
        for bad in ["harness-checks", r"C:\data\..\harness-checks"] {
            let mut relative = base_argv();
            relative.extend_from_slice(&["--read-path", bad, "--", "dir"]);
            assert!(Args::try_parse_from(relative).is_err(), "{bad}");
        }
    }

    fn reparsed(args: &Args) -> Args {
        let forwarded = args.forwarded_argv().expect("forwarded argv");
        Args::try_parse_from(std::iter::once(String::from("ellmgate-sandbox")).chain(forwarded))
            .expect("forwarded argv should parse")
    }

    #[test]
    fn forwarded_argv_reparses_to_the_same_minimal_args() {
        let mut argv = base_argv();
        argv.extend_from_slice(&["--", "echo"]);
        let args = Args::try_parse_from(argv).expect("should parse");
        assert_eq!(reparsed(&args), args);
    }

    #[cfg(unix)]
    fn every_option() -> Vec<&'static str> {
        vec![
            "--cwd",
            "/ws/sub dir",
            "--allow-path",
            "/extra/one",
            "--allow-path",
            "/extra/two=x",
            "--protected-path",
            "/managed",
            "--read-path",
            "/data/harness-checks",
            "--allow-host",
            "API.example.COM",
            "--allow-host",
            "10.0.0.1",
        ]
    }

    #[cfg(windows)]
    fn every_option() -> Vec<&'static str> {
        vec![
            "--cwd",
            r"C:\ws\sub dir",
            "--allow-path",
            r"C:\extra\one",
            "--allow-path",
            r"D:\extra\two=x",
            "--protected-path",
            r"C:\managed",
            "--read-path",
            r"C:\data\harness-checks",
            "--allow-host",
            "API.example.COM",
            "--allow-host",
            "10.0.0.1",
        ]
    }

    #[test]
    fn forwarded_argv_reparses_to_the_same_args_with_every_option() {
        let mut argv = base_argv();
        argv[2] = "workspace";
        argv[10] = "pwsh.exe";
        argv.extend(every_option());
        argv.extend_from_slice(&[
            "--allow-net",
            "--proxy-http-port",
            "8888",
            "--proxy-socks-port",
            "1080",
            "--loopback-proxy-only",
            "--allow-local-services",
            "--",
            "--not-an-option",
            "a b",
            "--",
            "\"quoted\"",
        ]);
        let args = Args::try_parse_from(argv).expect("should parse");
        let forwarded = args.forwarded_argv().expect("forwarded argv");
        assert_eq!(reparsed(&args), args);
        assert_eq!(
            forwarded[forwarded.len() - 5..],
            ["--", "--not-an-option", "a b", "--", "\"quoted\""]
        );
    }

    #[test]
    fn forwarded_argv_names_every_shell_and_mode_as_the_parser_expects() {
        for (mode, shell) in [
            ("workspace", "cmd.exe"),
            ("strict", "powershell.exe"),
            ("strict", "pwsh.exe"),
        ] {
            let mut argv = base_argv();
            argv[2] = mode;
            argv[10] = shell;
            argv.extend_from_slice(&["--", "dir"]);
            let args = Args::try_parse_from(argv).expect("should parse");
            let forwarded = args.forwarded_argv().expect("forwarded argv");
            assert!(forwarded.contains(&format!("--mode={mode}")), "{mode}");
            assert!(forwarded.contains(&format!("--shell={shell}")), "{shell}");
            assert_eq!(reparsed(&args), args);
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_cwd_inside_the_workspace_is_accepted_and_one_outside_is_refused() {
        let mut inside = base_argv();
        inside.extend_from_slice(&["--cwd", r"C:\ws\sub", "--", "dir"]);
        let parsed = Args::try_parse_from(inside).expect("should parse");
        assert!(parsed.validate().is_ok());

        let mut outside = base_argv();
        outside.extend_from_slice(&["--cwd", r"C:\Users\u", "--", "dir"]);
        let parsed = Args::try_parse_from(outside).expect("should parse");
        assert!(parsed.validate().is_err());
    }
}
