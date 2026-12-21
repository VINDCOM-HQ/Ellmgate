use crate::preview_origin::PreviewOrigin;
use anyhow::{bail, Context, Result};
use clap::Parser;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;

pub const MAX_PATTERNS: usize = 1000;

pub const MAX_EXTRA_PORTS: usize = 16;

pub const DEFAULT_MAX_CONNECTIONS: usize = 512;

pub const DEFAULT_ACCEPT_RATE: u32 = 100;

pub const DEFAULT_MAX_CONNECTION_LIFETIME_SEC: u64 = 300;

#[derive(Debug, Parser)]
#[command(
    name = "ellmgate-netproxy",
    about = "Cross-platform HTTP CONNECT + SOCKS5 allowlisting proxy",
    long_about = "Accepts HTTP/1.1 and SOCKS5 connections from a sandboxed child, \
                  enforces a domain allowlist, tunnels permitted traffic to its \
                  upstream, and emits a JSON audit record for every attempt. \
                  Intended to run alongside an OS-level network-namespace sandbox.",
    version = ellmgate_product_version::PRODUCT_VERSION
)]
pub struct RawArgs {
    #[arg(
        long = "http-listen",
        help = "ip:port for the HTTP/1.1 listener. Use port 0 for a kernel-assigned port; the bound address is reported in the `listening` event."
    )]
    pub http_listen: SocketAddr,

    #[arg(
        long = "socks-listen",
        help = "ip:port for the SOCKS5 listener. Same semantics as --http-listen."
    )]
    pub socks_listen: SocketAddr,

    #[arg(
        long = "unix-listen",
        help = "Optional Unix socket path for an additional HTTP listener (Linux and macOS only; ignored on Windows with a warning).",
        long_help = "Optional Unix socket path for an additional HTTP listener. Linux and macOS only; ignored on Windows with a warning. The socket is created with mode 0o600 (owner read/write only) and removed on shutdown.\n\nHTTP only: Unix-socket callers must use `CONNECT host:port` or an absolute-URI forward-proxy request. SOCKS5 callers use --unix-socks-listen."
    )]
    pub unix_listen: Option<PathBuf>,

    #[arg(long = "unix-socks-listen")]
    pub unix_socks_listen: Option<PathBuf>,

    #[arg(
        long = "allow-host",
        help = "Allowlist entry. Repeat: --allow-host a.example.com --allow-host '*.corp'."
    )]
    pub allow_hosts: Vec<String>,

    #[arg(
        long = "allow-port",
        help = "Additional upstream port to permit beyond the default {80, 443, 8080, 8443} set. Repeat up to 16 times (e.g. --allow-port 3000 --allow-port 9090)."
    )]
    pub allow_ports: Vec<u16>,

    #[arg(
        long = "allow-ip-literals",
        default_value_t = false,
        help = "Permit SOCKS5 CONNECT requests that use IPv4 or IPv6 literal addresses instead of a domain.",
        long_help = "Permit SOCKS5 CONNECT requests that use IPv4 or IPv6 literal address types instead of a domain. Defaults to false: the allowlist applies to hostnames.\n\nOnly enable this if the calling sandbox constrains the destination independently (e.g. a kernel-level firewall)."
    )]
    pub allow_ip_literals: bool,

    #[arg(long = "web-policy")]
    pub web_policy: Option<PathBuf>,

    #[arg(long = "web-policy-only", default_value_t = false)]
    pub web_policy_only: bool,

    #[arg(long = "web-policy-stdin", default_value_t = false)]
    pub web_policy_stdin: bool,

    #[arg(long = "decisions-stdout", default_value_t = false)]
    pub decisions_stdout: bool,

    #[arg(long = "upstream-proxy-from-env", default_value_t = false)]
    pub upstream_proxy_from_env: bool,

    #[arg(long = "upstream-ca-file")]
    pub upstream_ca_file: Option<PathBuf>,

    #[arg(long = "upstream-proxy-resolves-names", default_value_t = false)]
    pub upstream_proxy_resolves_names: bool,

    #[arg(long = "upstream-credentials-file")]
    pub upstream_credentials_file: Option<PathBuf>,

    #[arg(long = "deny-loopback", default_value_t = false)]
    pub deny_loopback: bool,

    #[arg(
        long = "internet-only",
        default_value_t = false,
        help = "Forward to any public host and port, and refuse every destination on this machine or a private, link-local or shared network. Cannot be combined with --allow-host."
    )]
    pub internet_only: bool,

    #[arg(long = "preview-loopback", conflicts_with_all = ["internet_only", "deny_loopback", "allow_hosts", "allow_ports", "allow_ip_literals", "web_policy", "web_policy_only", "web_policy_stdin", "upstream_proxy_from_env"])]
    pub preview_loopback: Option<PreviewOrigin>,

    #[arg(
        long = "parent-pid",
        help = "OS process ID to monitor. The proxy shuts down when this process exits."
    )]
    pub parent_pid: u32,

    #[arg(
        long = "log-file",
        help = "JSON-lines audit log file. Must be writable by the user running the proxy. Missing parent directories are not created."
    )]
    pub log_file: PathBuf,

    #[arg(
        long = "log-level",
        value_parser = ["error", "warn", "info", "debug"],
        help = "Diagnostic log level on stderr: error, warn, info or debug. Release builds ignore RUST_LOG."
    )]
    pub log_level: Option<String>,

    #[arg(long = "max-connections", default_value_t = DEFAULT_MAX_CONNECTIONS, help = "Global cap on concurrent proxied connections. Extra accepts are rejected immediately and counted in the `accept_dropped` audit event.")]
    pub max_connections: usize,

    #[arg(long = "accept-rate-per-sec", default_value_t = DEFAULT_ACCEPT_RATE, help = "Maximum accepted connections per second (token bucket).")]
    pub accept_rate_per_sec: u32,

    #[arg(
        long = "max-connection-lifetime-sec",
        default_value_t = DEFAULT_MAX_CONNECTION_LIFETIME_SEC,
        help = "Absolute lifetime cap for a single proxied connection, in seconds. Defaults to 300; 0 disables the cap (not recommended).",
    )]
    pub max_connection_lifetime_sec: u64,

    #[cfg(feature = "observation-mode")]
    #[arg(
        long = "deny-log-only",
        default_value_t = false,
        help = "Observation mode: log every denied request but forward it anyway. Available only in builds with the observation-mode feature."
    )]
    pub deny_log_only: bool,
}

#[derive(Debug, Clone)]
pub struct Args {
    pub http_listen: SocketAddr,
    pub socks_listen: SocketAddr,
    pub unix_listen: Option<PathBuf>,
    pub unix_socks_listen: Option<PathBuf>,
    pub allow_hosts: Vec<String>,
    pub allow_ports: Vec<u16>,
    pub allow_ip_literals: bool,
    pub web_policy: Option<PathBuf>,
    pub web_policy_only: bool,
    pub web_policy_stdin: bool,
    pub decisions_stdout: bool,
    pub upstream_proxy_from_env: bool,
    pub upstream_ca_file: Option<PathBuf>,
    pub upstream_proxy_resolves_names: bool,
    pub upstream_credentials_file: Option<PathBuf>,
    pub deny_loopback: bool,
    pub internet_only: bool,
    pub preview_loopback: Option<PreviewOrigin>,
    pub parent_pid: u32,
    pub log_file: PathBuf,
    pub log_level: Option<String>,
    pub max_connections: usize,
    pub accept_rate_per_sec: u32,
    pub max_connection_lifetime_sec: u64,
    pub deny_log_only: bool,
}

impl Args {
    pub fn from_raw(raw: RawArgs) -> Result<Self> {
        validate_loopback(&raw.http_listen, "--http-listen")?;
        validate_loopback(&raw.socks_listen, "--socks-listen")?;
        validate_unix_path(raw.unix_listen.as_deref(), "--unix-listen")?;
        validate_unix_path(raw.unix_socks_listen.as_deref(), "--unix-socks-listen")?;
        if raw.unix_listen.is_some() && raw.unix_listen == raw.unix_socks_listen {
            bail!("--unix-listen and --unix-socks-listen must be different paths");
        }
        validate_allow_hosts(&raw.allow_hosts)?;
        validate_allow_ports(&raw.allow_ports)?;
        validate_web_policy(&raw)?;
        if raw.upstream_proxy_resolves_names && !raw.upstream_proxy_from_env {
            bail!("--upstream-proxy-resolves-names requires --upstream-proxy-from-env");
        }
        if raw.upstream_credentials_file.is_some() && !raw.upstream_proxy_from_env {
            bail!("--upstream-credentials-file requires --upstream-proxy-from-env");
        }
        validate_parent_pid(raw.parent_pid)?;
        validate_log_file(&raw.log_file)?;
        validate_max_connections(raw.max_connections)?;
        validate_accept_rate(raw.accept_rate_per_sec)?;

        #[cfg(feature = "observation-mode")]
        let deny_log_only = {
            if raw.preview_loopback.is_some() && raw.deny_log_only {
                bail!("--preview-loopback does not support observation mode");
            }
            raw.deny_log_only
        };
        #[cfg(not(feature = "observation-mode"))]
        let deny_log_only = false;

        Ok(Self {
            http_listen: raw.http_listen,
            socks_listen: raw.socks_listen,
            unix_listen: raw.unix_listen,
            unix_socks_listen: raw.unix_socks_listen,
            allow_hosts: raw.allow_hosts,
            allow_ports: raw.allow_ports,
            allow_ip_literals: raw.allow_ip_literals,
            web_policy: raw.web_policy,
            web_policy_only: raw.web_policy_only,
            web_policy_stdin: raw.web_policy_stdin,
            decisions_stdout: raw.decisions_stdout,
            upstream_proxy_from_env: raw.upstream_proxy_from_env,
            upstream_ca_file: raw.upstream_ca_file,
            upstream_proxy_resolves_names: raw.upstream_proxy_resolves_names,
            upstream_credentials_file: raw.upstream_credentials_file,
            deny_loopback: raw.deny_loopback,
            internet_only: raw.internet_only,
            preview_loopback: raw.preview_loopback,
            parent_pid: raw.parent_pid,
            log_file: raw.log_file,
            log_level: raw.log_level,
            max_connections: raw.max_connections,
            accept_rate_per_sec: raw.accept_rate_per_sec,
            max_connection_lifetime_sec: raw.max_connection_lifetime_sec,
            deny_log_only,
        })
    }
}

fn validate_loopback(addr: &SocketAddr, flag: &str) -> Result<()> {
    let ip = addr.ip();
    if !is_loopback(ip) {
        bail!("{flag}: listener must bind to loopback (127.0.0.1 or ::1); got {ip}");
    }
    Ok(())
}

fn is_loopback(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => v6.is_loopback(),
    }
}

fn validate_unix_path(path: Option<&std::path::Path>, flag: &str) -> Result<()> {
    let Some(p) = path else { return Ok(()) };
    let Some(s) = p.to_str() else {
        bail!("{flag}: path is not valid UTF-8");
    };
    if s.contains('\0') {
        bail!("{flag}: path contains null byte");
    }
    if s.contains('\r') || s.contains('\n') {
        bail!("{flag}: path contains CR or LF");
    }
    Ok(())
}

fn validate_allow_hosts(hosts: &[String]) -> Result<()> {
    if hosts.len() > MAX_PATTERNS {
        bail!(
            "--allow-host: too many patterns ({}); max {MAX_PATTERNS}",
            hosts.len()
        );
    }
    Ok(())
}

fn validate_allow_ports(ports: &[u16]) -> Result<()> {
    if ports.len() > MAX_EXTRA_PORTS {
        bail!(
            "--allow-port: too many entries ({}); max {MAX_EXTRA_PORTS}",
            ports.len()
        );
    }
    for &p in ports {
        if p == 0 {
            bail!("--allow-port: port 0 is not a valid upstream port");
        }
    }
    Ok(())
}

fn validate_web_policy(raw: &RawArgs) -> Result<()> {
    if let Some(p) = raw.web_policy.as_deref() {
        let text = p
            .to_str()
            .context("--web-policy: path is not valid UTF-8")?;
        if text.is_empty() {
            bail!("--web-policy: path is empty");
        }
        if text.contains('\0') || text.contains('\r') || text.contains('\n') {
            bail!("--web-policy: path contains a control character");
        }
    }
    let has_policy = raw.web_policy.is_some() || raw.web_policy_stdin;
    if raw.web_policy.is_some() && raw.web_policy_stdin {
        bail!("--web-policy and --web-policy-stdin cannot be combined");
    }
    if raw.web_policy_only && !has_policy {
        bail!("--web-policy-only requires --web-policy or --web-policy-stdin");
    }
    if raw.web_policy_only && !raw.allow_hosts.is_empty() {
        bail!("--web-policy-only cannot be combined with --allow-host");
    }
    if raw.decisions_stdout && !has_policy {
        bail!("--decisions-stdout requires a web policy");
    }
    if raw.deny_loopback && !raw.web_policy_only {
        bail!("--deny-loopback requires --web-policy-only");
    }
    if raw.internet_only && !raw.allow_hosts.is_empty() {
        bail!("--internet-only cannot be combined with --allow-host");
    }
    Ok(())
}

fn validate_parent_pid(pid: u32) -> Result<()> {
    if pid == 0 {
        bail!("--parent-pid: must be non-zero");
    }
    Ok(())
}

fn validate_log_file(path: &std::path::Path) -> Result<()> {
    if path.as_os_str().is_empty() {
        bail!("--log-file: path is empty");
    }
    if let Some(s) = path.to_str() {
        if s.contains('\0') {
            bail!("--log-file: path contains null byte");
        }
    }
    Ok(())
}

fn validate_max_connections(n: usize) -> Result<()> {
    if n == 0 {
        bail!("--max-connections: must be at least 1");
    }
    if n > 65_536 {
        bail!("--max-connections: exceeds 65536 limit");
    }
    Ok(())
}

fn validate_accept_rate(n: u32) -> Result<()> {
    if n == 0 {
        bail!("--accept-rate-per-sec: must be at least 1");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn raw(http: SocketAddr, socks: SocketAddr) -> RawArgs {
        RawArgs {
            http_listen: http,
            socks_listen: socks,
            unix_listen: None,
            unix_socks_listen: None,
            allow_hosts: vec!["example.com".to_string()],
            allow_ports: Vec::new(),
            allow_ip_literals: false,
            web_policy: None,
            web_policy_only: false,
            web_policy_stdin: false,
            decisions_stdout: false,
            upstream_proxy_from_env: false,
            upstream_ca_file: None,
            upstream_proxy_resolves_names: false,
            upstream_credentials_file: None,
            deny_loopback: false,
            internet_only: false,
            preview_loopback: None,
            parent_pid: 1,
            log_file: PathBuf::from("/tmp/t.jsonl"),
            log_level: None,
            max_connections: DEFAULT_MAX_CONNECTIONS,
            accept_rate_per_sec: DEFAULT_ACCEPT_RATE,
            max_connection_lifetime_sec: DEFAULT_MAX_CONNECTION_LIFETIME_SEC,
            #[cfg(feature = "observation-mode")]
            deny_log_only: false,
        }
    }

    #[test]
    fn loopback_v4_ok() {
        let a = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let r = raw(a, a);
        assert!(Args::from_raw(r).is_ok());
    }

    #[test]
    fn loopback_v6_ok() {
        let a = SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 0);
        let r = raw(a, a);
        assert!(Args::from_raw(r).is_ok());
    }

    #[test]
    fn rejects_wildcard_bind_v4() {
        let a = SocketAddr::new(IpAddr::V4(Ipv4Addr::UNSPECIFIED), 0);
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let r = raw(a, lo);
        let err = Args::from_raw(r).unwrap_err().to_string();
        assert!(err.contains("loopback"));
    }

    #[test]
    fn rejects_wildcard_bind_v6() {
        let a = SocketAddr::new(IpAddr::V6(Ipv6Addr::UNSPECIFIED), 0);
        let lo = SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), 0);
        let r = raw(lo, a);
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_routable_bind() {
        let a = SocketAddr::new(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 1)), 1234);
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let r = raw(a, lo);
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_zero_pid() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.parent_pid = 0;
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_too_many_patterns() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.allow_hosts = (0..MAX_PATTERNS + 1)
            .map(|i| format!("h{i}.example"))
            .collect();
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_unix_with_null() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.unix_listen = Some(PathBuf::from("/tmp/bad\0name.sock"));
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_a_bad_or_shared_unix_socks_path() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut bad = raw(lo, lo);
        bad.unix_socks_listen = Some(PathBuf::from("/tmp/bad\nname.sock"));
        assert!(Args::from_raw(bad).is_err());
        let mut shared = raw(lo, lo);
        shared.unix_listen = Some(PathBuf::from("/tmp/p.sock"));
        shared.unix_socks_listen = Some(PathBuf::from("/tmp/p.sock"));
        assert!(Args::from_raw(shared).is_err());
        let mut both = raw(lo, lo);
        both.unix_listen = Some(PathBuf::from("/tmp/http.sock"));
        both.unix_socks_listen = Some(PathBuf::from("/tmp/socks.sock"));
        let parsed = Args::from_raw(both).unwrap();
        assert_eq!(
            parsed.unix_socks_listen,
            Some(PathBuf::from("/tmp/socks.sock"))
        );
    }

    #[test]
    fn rejects_too_many_allow_ports() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.allow_ports = (1..=(MAX_EXTRA_PORTS as u16 + 1)).collect();
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_zero_allow_port() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.allow_ports = vec![0];
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn accepts_allow_ip_literals_flag() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.allow_ip_literals = true;
        let a = Args::from_raw(r).unwrap();
        assert!(a.allow_ip_literals);
    }

    #[test]
    fn default_allow_ip_literals_is_false() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let r = raw(lo, lo);
        let a = Args::from_raw(r).unwrap();
        assert!(!a.allow_ip_literals);
    }

    #[test]
    fn web_policy_only_requires_a_policy_file() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.allow_hosts = Vec::new();
        r.web_policy_only = true;
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn web_policy_only_cannot_be_combined_with_a_host_allowlist() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.web_policy = Some(PathBuf::from("/tmp/policy.json"));
        r.web_policy_only = true;
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn web_policy_only_is_accepted_with_a_policy_and_no_hosts() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.allow_hosts = Vec::new();
        r.web_policy = Some(PathBuf::from("/tmp/policy.json"));
        r.web_policy_only = true;
        let a = Args::from_raw(r).unwrap();
        assert!(a.web_policy_only);
        assert_eq!(a.web_policy, Some(PathBuf::from("/tmp/policy.json")));
    }

    #[test]
    fn web_policy_path_rejects_control_characters() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.web_policy = Some(PathBuf::from("/tmp/a\nb.json"));
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn web_policy_flags_parse_from_the_command_line() {
        let parsed = RawArgs::try_parse_from([
            "ellmgate-netproxy",
            "--http-listen",
            "127.0.0.1:0",
            "--socks-listen",
            "127.0.0.1:0",
            "--parent-pid",
            "1",
            "--log-file",
            "/tmp/x.jsonl",
            "--web-policy",
            "/tmp/policy.json",
            "--web-policy-only",
        ])
        .unwrap();
        assert!(parsed.web_policy_only);
        assert_eq!(parsed.web_policy, Some(PathBuf::from("/tmp/policy.json")));
    }

    fn web_only(lo: SocketAddr) -> RawArgs {
        let mut r = raw(lo, lo);
        r.allow_hosts = Vec::new();
        r.web_policy_stdin = true;
        r.web_policy_only = true;
        r
    }

    #[test]
    fn the_policy_can_arrive_on_stdin_but_not_from_two_sources() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let parsed = Args::from_raw(web_only(lo)).unwrap();
        assert!(parsed.web_policy_stdin && parsed.web_policy_only);
        let mut both = web_only(lo);
        both.web_policy = Some(PathBuf::from("/tmp/policy.json"));
        assert!(Args::from_raw(both).is_err());
    }

    #[test]
    fn egress_options_require_the_web_policy_only_mode() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut options = web_only(lo);
        options.decisions_stdout = true;
        options.upstream_proxy_from_env = true;
        options.deny_loopback = true;
        assert!(Args::from_raw(options).is_ok());

        let mut no_policy = raw(lo, lo);
        no_policy.decisions_stdout = true;
        assert!(Args::from_raw(no_policy).is_err());
        let mut layered = raw(lo, lo);
        layered.web_policy_stdin = true;
        layered.deny_loopback = true;
        assert!(Args::from_raw(layered).is_err());
    }

    #[test]
    fn every_mode_may_chain_through_an_upstream_proxy_with_extra_authorities() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut allow_host = raw(lo, lo);
        allow_host.upstream_proxy_from_env = true;
        allow_host.upstream_ca_file = Some(PathBuf::from("/tmp/extra-ca.pem"));
        let parsed = Args::from_raw(allow_host).unwrap();
        assert!(parsed.upstream_proxy_from_env);
        assert_eq!(
            parsed.upstream_ca_file,
            Some(PathBuf::from("/tmp/extra-ca.pem"))
        );
        let mut layered = raw(lo, lo);
        layered.web_policy_stdin = true;
        layered.upstream_proxy_from_env = true;
        assert!(Args::from_raw(layered).is_ok());
    }

    #[test]
    fn upstream_credentials_require_an_upstream_proxy() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut without = raw(lo, lo);
        without.upstream_credentials_file = Some(PathBuf::from("/tmp/c"));
        assert!(Args::from_raw(without).is_err());
        let mut chained = raw(lo, lo);
        chained.upstream_proxy_from_env = true;
        chained.upstream_credentials_file = Some(PathBuf::from("/tmp/c"));
        assert_eq!(
            Args::from_raw(chained).unwrap().upstream_credentials_file,
            Some(PathBuf::from("/tmp/c"))
        );
    }

    #[test]
    fn upstream_name_resolution_requires_an_upstream_proxy() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut without = raw(lo, lo);
        without.upstream_proxy_resolves_names = true;
        assert!(Args::from_raw(without).is_err());
        let mut chained = raw(lo, lo);
        chained.upstream_proxy_from_env = true;
        chained.upstream_proxy_resolves_names = true;
        assert!(
            Args::from_raw(chained)
                .unwrap()
                .upstream_proxy_resolves_names
        );
        assert!(
            !Args::from_raw(raw(lo, lo))
                .unwrap()
                .upstream_proxy_resolves_names
        );
    }

    #[test]
    fn egress_flags_parse_from_the_command_line() {
        let parsed = RawArgs::try_parse_from([
            "ellmgate-netproxy",
            "--http-listen",
            "127.0.0.1:0",
            "--socks-listen",
            "127.0.0.1:0",
            "--parent-pid",
            "1",
            "--log-file",
            "/tmp/x.jsonl",
            "--web-policy-stdin",
            "--web-policy-only",
            "--decisions-stdout",
            "--upstream-proxy-from-env",
            "--upstream-ca-file",
            "/tmp/extra-ca.pem",
            "--deny-loopback",
            "--internet-only",
            "--upstream-proxy-resolves-names",
        ])
        .unwrap();
        assert!(parsed.upstream_proxy_resolves_names);
        assert_eq!(
            parsed.upstream_ca_file,
            Some(PathBuf::from("/tmp/extra-ca.pem"))
        );
        assert!(parsed.web_policy_stdin);
        assert!(parsed.decisions_stdout);
        assert!(parsed.upstream_proxy_from_env);
        assert!(parsed.deny_loopback);
        assert!(parsed.internet_only);
    }

    #[test]
    fn internet_only_needs_no_policy_but_never_takes_a_host_allowlist() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut alone = raw(lo, lo);
        alone.allow_hosts = Vec::new();
        alone.internet_only = true;
        assert!(Args::from_raw(alone).unwrap().internet_only);
        let mut with_hosts = raw(lo, lo);
        with_hosts.internet_only = true;
        assert!(Args::from_raw(with_hosts).is_err());
        let mut layered = web_only(lo);
        layered.internet_only = true;
        assert!(Args::from_raw(layered).unwrap().internet_only);
        assert!(!Args::from_raw(web_only(lo)).unwrap().internet_only);
    }

    #[test]
    fn rejects_zero_max_connections() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.max_connections = 0;
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn rejects_zero_accept_rate() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let mut r = raw(lo, lo);
        r.accept_rate_per_sec = 0;
        assert!(Args::from_raw(r).is_err());
    }

    #[test]
    fn deny_log_only_default_false_without_feature() {
        let lo = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), 0);
        let r = raw(lo, lo);
        let a = Args::from_raw(r).unwrap();
        assert!(!a.deny_log_only);
    }

    #[cfg(not(feature = "observation-mode"))]
    #[test]
    fn deny_log_only_rejected_at_parse_when_feature_off() {
        let err = RawArgs::try_parse_from([
            "ellmgate-netproxy",
            "--http-listen",
            "127.0.0.1:0",
            "--socks-listen",
            "127.0.0.1:0",
            "--parent-pid",
            "1",
            "--log-file",
            "/tmp/x.jsonl",
            "--deny-log-only",
        ]);
        let e = err.expect_err("flag must be rejected without feature");
        let msg = e.to_string().to_ascii_lowercase();
        assert!(
            msg.contains("unexpected") || msg.contains("unknown") || msg.contains("argument"),
            "unexpected err: {msg}"
        );
    }

    #[test]
    fn the_log_level_flag_takes_only_the_four_managed_levels() {
        let with = |level: &str| {
            RawArgs::try_parse_from([
                "ellmgate-netproxy",
                "--http-listen",
                "127.0.0.1:0",
                "--socks-listen",
                "127.0.0.1:0",
                "--parent-pid",
                "1",
                "--log-file",
                "/tmp/x.jsonl",
                "--log-level",
                level,
            ])
        };
        for level in ["error", "warn", "info", "debug"] {
            assert_eq!(
                with(level)
                    .ok()
                    .and_then(|parsed| parsed.log_level)
                    .as_deref(),
                Some(level)
            );
        }
        for level in ["trace", "off", "INFO", "ellmgate_netproxy=debug"] {
            assert!(with(level).is_err(), "{level}");
        }
    }
}
