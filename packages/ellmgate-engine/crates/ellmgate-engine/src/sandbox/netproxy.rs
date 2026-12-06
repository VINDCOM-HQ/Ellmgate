use super::policy::SandboxSpec;
use crate::tools::web_gateway::EgressEvent;
use ellmgate_engine_api::netproxy::{
    NetproxyAnnouncement, WebDecision, WebDecisionDetail, WebDecisionRecord,
};
use ellmgate_gateway_api::web::WebEgressDetail;

use crate::tools::web_policy::Denial;
use serde_json::Value;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::mpsc;
use std::thread::JoinHandle;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const HELPER_NAME: &str = "ellmgate-netproxy";
const START_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_REPORTED_EVENTS: usize = 100;
const MAX_DECISION_BYTES: usize = 1024 * 1024;
pub const HTTP_SOCKET: &str = "http.sock";
pub const SOCKS_SOCKET: &str = "socks.sock";
const AUDIT_LOG_NAME: &str = "egress-audit.log";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyScope {
    HostAllowlist,
    WebPolicyOnly,
    InternetOnly,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bridge {
    pub helper: String,
    pub dir: String,
}

pub struct ProxyInfo {
    pub http_port: u16,
    pub socks_port: u16,
    pub bridge: Option<Bridge>,
    pub scope: ProxyScope,
    pub reach_local_services: bool,
}

struct Listening {
    http_port: u16,
    socks_port: u16,
    unix: Option<String>,
    unix_socks: Option<String>,
}

pub struct ProxyRequest<'a> {
    pub allow_hosts: &'a [String],
    pub web_policy: Option<&'a Value>,
    pub want_unix: bool,
    pub refuse_loopback: bool,
    pub internet_only: bool,
}

impl ProxyRequest<'_> {
    fn scope(&self) -> ProxyScope {
        match (self.allow_hosts.is_empty(), self.web_policy.is_some()) {
            (true, true) => ProxyScope::WebPolicyOnly,
            (true, false) if self.internet_only => ProxyScope::InternetOnly,
            _ => ProxyScope::HostAllowlist,
        }
    }

    fn reaches_local_services(&self) -> bool {
        self.scope() == ProxyScope::WebPolicyOnly && !self.refuse_loopback && !self.internet_only
    }

    fn keeps_to_internet(&self) -> bool {
        self.internet_only && self.allow_hosts.is_empty()
    }
}

pub struct NetproxyHandle {
    child: Child,
    log_file: String,
    socket_dir: Option<String>,
    decisions: Option<JoinHandle<Vec<EgressEvent>>>,
    collected: Vec<EgressEvent>,
    pub info: ProxyInfo,
    _run: RunDir,
}

pub(super) struct RunDir {
    path: std::path::PathBuf,
}

impl RunDir {
    pub(super) fn create_in(parent: &std::path::Path) -> Result<Self, String> {
        ellmgate_local_storage::scratch_file::create_private_run_dir(parent, "run")
            .map(|path| Self { path })
            .map_err(|error| format!("could not prepare the proxy's private run folder: {error:#}"))
    }

    pub(super) fn path(&self) -> &std::path::Path {
        &self.path
    }
}

impl Drop for RunDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn run_dir() -> Result<RunDir, String> {
    RunDir::create_in(&crate::config::user_layout().netproxy_runs())
}

impl NetproxyHandle {
    pub fn web_egress_events(&mut self) -> Vec<EgressEvent> {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(reader) = self.decisions.take() {
            self.collected = reader.join().unwrap_or_default();
        }
        self.collected.clone()
    }
}

fn collect_decisions(stdout: ChildStdout) -> JoinHandle<Vec<EgressEvent>> {
    std::thread::spawn(move || {
        let mut text = String::new();
        let _ = BufReader::new(stdout)
            .take(MAX_DECISION_BYTES as u64)
            .read_to_string(&mut text);
        parse_web_events(&text)
    })
}

const MAX_CATEGORY_ID_CHARS: usize = 40;

fn reported_detail(record: &WebDecisionRecord) -> Option<Denial> {
    let detail = match record.detail? {
        WebDecisionDetail::Policy => WebEgressDetail::Policy,
        WebDecisionDetail::Category => WebEgressDetail::Category,
        WebDecisionDetail::ThreatFeed => WebEgressDetail::ThreatFeed,
        WebDecisionDetail::UnrecognisedHost => WebEgressDetail::UnrecognisedHost,
        WebDecisionDetail::CategoriesUnavailable => WebEgressDetail::CategoriesUnavailable,
        WebDecisionDetail::ThreatFeedUnavailable => WebEgressDetail::ThreatFeedUnavailable,
    };
    if detail != WebEgressDetail::Category {
        return Some(Denial::of(detail));
    }
    record
        .category_id
        .as_deref()
        .filter(|id| {
            (1..=MAX_CATEGORY_ID_CHARS).contains(&id.len())
                && id.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
        })
        .map(Denial::category)
}

fn egress_event(decision: &WebDecision) -> Option<EgressEvent> {
    let record = decision.record();
    let host = record.host.trim();
    if host.is_empty() {
        return None;
    }
    let event = match decision {
        WebDecision::ConnectDenied(_) => EgressEvent::blocked(host),
        WebDecision::ConnectWouldDeny(_) => EgressEvent::would_block(host),
    };
    Some(match reported_detail(record) {
        Some(detail) => event.with_detail(detail),
        None => event,
    })
}

pub(crate) fn parse_web_events(log: &str) -> Vec<EgressEvent> {
    let mut events: Vec<EgressEvent> = Vec::new();
    for line in log.lines() {
        let Some(event) = serde_json::from_str::<WebDecision>(line)
            .ok()
            .as_ref()
            .and_then(egress_event)
        else {
            continue;
        };
        if !events.contains(&event) {
            events.push(event);
        }
        if events.len() >= MAX_REPORTED_EVENTS {
            break;
        }
    }
    events
}

impl Drop for NetproxyHandle {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(dir) = &self.socket_dir {
            let _ = std::fs::remove_dir_all(dir);
        }
        let _ = std::fs::remove_file(&self.log_file);
    }
}

pub fn required(spec: &SandboxSpec) -> bool {
    !spec.is_off() && !spec.allow_hosts.is_empty()
}

fn find_binary() -> Option<String> {
    if let Some(explicit) = crate::config::development_env("ELLMGATE_NETPROXY_BIN") {
        let trimmed = explicit.trim();
        if std::path::Path::new(trimmed).is_absolute() && std::path::Path::new(trimmed).is_file() {
            return Some(trimmed.to_string());
        }
    }
    if let Ok(exe) = ellmgate_process_self::image_path()
        && let Some(dir) = exe.parent()
    {
        for name in [HELPER_NAME.to_string(), format!("{HELPER_NAME}.exe")] {
            let sibling = dir.join(&name);
            if sibling.is_file() {
                return Some(sibling.to_string_lossy().to_string());
            }
        }
    }
    if !cfg!(debug_assertions) {
        return None;
    }
    crate::tools::trusted_program::find(HELPER_NAME).map(|p| p.to_string_lossy().to_string())
}

fn parse_loopback_port(addr: &str) -> Option<u16> {
    let (host, port) = addr.rsplit_once(':')?;
    let host = host.trim_matches(|c| c == '[' || c == ']');
    if host != "127.0.0.1" && host != "::1" {
        return None;
    }
    port.parse().ok()
}

fn parse_announcement(line: &str) -> Option<NetproxyAnnouncement> {
    serde_json::from_str(line.trim()).ok()
}

fn parse_listening(line: &str) -> Option<Listening> {
    let NetproxyAnnouncement::Listening(listeners) = parse_announcement(line)? else {
        return None;
    };
    Some(Listening {
        http_port: parse_loopback_port(&listeners.http)?,
        socks_port: parse_loopback_port(&listeners.socks)?,
        unix: listeners.unix,
        unix_socks: listeners.unix_socks,
    })
}

#[cfg(target_os = "linux")]
const BRIDGE_BASE_DIR: &str = ellmgate_local_storage::layout::EGRESS_DIR;
const MAX_UNIX_SOCKET_PATH_BYTES: usize = 107;
const RUN_SUFFIX_MASK: u128 = 0xffff_ffff_ffff;

pub(crate) fn socket_dir_name(parent_pid: u32, suffix: u128) -> String {
    format!("{parent_pid:x}-{:x}", suffix & RUN_SUFFIX_MASK)
}

pub(crate) fn socket_paths_fit(dir: &str) -> bool {
    [HTTP_SOCKET, SOCKS_SOCKET]
        .iter()
        .all(|name| socket_path(dir, name).len() <= MAX_UNIX_SOCKET_PATH_BYTES)
}

type SocketBase = fn() -> Result<std::path::PathBuf, String>;

fn create_socket_dir(base: SocketBase, parent_pid: u32, suffix: u128) -> Result<String, String> {
    let dir = base()?.join(socket_dir_name(parent_pid, suffix));
    if !socket_paths_fit(&dir.to_string_lossy()) {
        return Err(format!(
            "the proxy socket folder {} is too long for a Unix socket",
            dir.display()
        ));
    }
    #[cfg(unix)]
    let mut builder = std::fs::DirBuilder::new();
    #[cfg(not(unix))]
    let builder = std::fs::DirBuilder::new();
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder
        .create(&dir)
        .map_err(|error| format!("could not create the proxy socket directory: {error}"))?;
    Ok(dir.to_string_lossy().to_string())
}

#[cfg(target_os = "linux")]
fn socket_base() -> Result<std::path::PathBuf, String> {
    if super::linux::firejail_is_the_backend() {
        firejail_socket_base()
    } else {
        Ok(ellmgate_local_storage::user_runtime::user_runtime_base())
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn firejail_socket_base() -> Result<std::path::PathBuf, String> {
    bridge_base_in(&crate::config::user_layout().root)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn socket_base() -> Result<std::path::PathBuf, String> {
    Ok(ellmgate_local_storage::user_runtime::user_runtime_base())
}

#[cfg(not(unix))]
fn socket_base() -> Result<std::path::PathBuf, String> {
    let base = crate::config::user_layout().netproxy_runs();
    ellmgate_local_storage::layout::ensure_private_dir(&base)
        .map_err(|error| format!("could not prepare the proxy socket folder: {error:#}"))?;
    Ok(base)
}

#[cfg(target_os = "linux")]
pub(crate) fn bridge_base_in(root: &std::path::Path) -> Result<std::path::PathBuf, String> {
    use std::os::unix::fs::{DirBuilderExt, PermissionsExt};

    let base = root.join(BRIDGE_BASE_DIR);
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&base)
        .map_err(|error| format!("could not create the proxy socket folder: {error}"))?;
    if std::fs::symlink_metadata(&base).is_ok_and(|metadata| metadata.file_type().is_dir()) {
        let _ = std::fs::set_permissions(&base, std::fs::Permissions::from_mode(0o700));
    }
    ellmgate_local_storage::user_runtime::private_folder(&base)
        .ok_or_else(|| "the proxy socket folder is not private to this account".to_string())
}

fn socket_path(dir: &str, name: &str) -> String {
    format!("{dir}/{name}")
}

fn bridge_matches(listening: &Listening, dir: Option<&str>) -> bool {
    let Some(dir) = dir else {
        return true;
    };
    listening.unix.as_deref() == Some(socket_path(dir, HTTP_SOCKET).as_str())
        && listening.unix_socks.as_deref() == Some(socket_path(dir, SOCKS_SOCKET).as_str())
}

fn unique_suffix() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn build_args(
    request: &ProxyRequest,
    socket_dir: Option<&str>,
    parent_pid: u32,
    log_file: &str,
    upstream_ca: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "--http-listen".to_string(),
        "127.0.0.1:0".to_string(),
        "--socks-listen".to_string(),
        "127.0.0.1:0".to_string(),
        "--parent-pid".to_string(),
        parent_pid.to_string(),
        "--log-file".to_string(),
        log_file.to_string(),
    ];
    if let Some(dir) = socket_dir {
        args.push("--unix-listen".to_string());
        args.push(socket_path(dir, HTTP_SOCKET));
        args.push("--unix-socks-listen".to_string());
        args.push(socket_path(dir, SOCKS_SOCKET));
    }
    for host in request.allow_hosts {
        args.push("--allow-host".to_string());
        args.push(host.clone());
    }
    args.push("--upstream-proxy-from-env".to_string());
    if let Some(path) = upstream_ca {
        args.push("--upstream-ca-file".to_string());
        args.push(path.to_string());
    }
    if request.keeps_to_internet() {
        args.push("--internet-only".to_string());
        args.push("--max-connection-lifetime-sec".to_string());
        args.push("0".to_string());
    }
    if request.web_policy.is_none() {
        return args;
    }
    args.push("--web-policy-stdin".to_string());
    args.push("--decisions-stdout".to_string());
    if request.allow_hosts.is_empty() {
        args.push("--web-policy-only".to_string());
        if !request.keeps_to_internet() {
            args.push("--max-connection-lifetime-sec".to_string());
            args.push("0".to_string());
        }
        if request.refuse_loopback && !request.keeps_to_internet() {
            args.push("--deny-loopback".to_string());
        }
    }
    args
}

fn resolves_names_args(proxy: Option<&crate::network_proxy::ManagedProxy>) -> Vec<String> {
    proxy
        .filter(|proxy| proxy.proxy_resolves_names())
        .map(|_| vec![String::from("--upstream-proxy-resolves-names")])
        .unwrap_or_default()
}

pub(super) struct CredentialHandoff {
    dir: std::path::PathBuf,
    path: String,
}

impl CredentialHandoff {
    pub(super) fn write_in(parent: &std::path::Path, credentials: &str) -> Result<Self, String> {
        let dir = parent.join(format!(
            "ellmgate-upstream-{}-{}",
            std::process::id(),
            unique_suffix()
        ));
        #[cfg(unix)]
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(not(unix))]
        let builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder
            .create(&dir)
            .map_err(|error| format!("could not create the proxy credential folder: {error}"))?;
        crate::provision::secure_dir_mode(&dir);
        let file = dir.join("credentials");
        let handoff = Self {
            path: file.to_string_lossy().to_string(),
            dir,
        };
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        options
            .open(&file)
            .and_then(|mut opened| opened.write_all(credentials.as_bytes()))
            .map_err(|error| format!("could not hand the proxy credentials over: {error}"))?;
        crate::provision::secure_file_mode(&file);
        Ok(handoff)
    }

    pub(super) fn args(&self) -> Vec<String> {
        vec![
            String::from("--upstream-credentials-file"),
            self.path.clone(),
        ]
    }
}

impl Drop for CredentialHandoff {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn with_upstream_env(command: &mut Command, env: Vec<(&'static str, Option<String>)>) {
    for (name, value) in env {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
}

fn policy_bytes(policy: Option<&Value>) -> Result<Option<Vec<u8>>, String> {
    policy
        .map(|value| {
            serde_json::to_vec(value)
                .map_err(|error| format!("could not serialise the web access policy: {error}"))
        })
        .transpose()
}

pub fn start(request: &ProxyRequest) -> Result<NetproxyHandle, String> {
    let binary = find_binary()
        .ok_or_else(|| "the network proxy (ellmgate-netproxy) was not found".to_string())?;
    start_with(&binary, request)
}

fn start_with(binary: &str, request: &ProxyRequest) -> Result<NetproxyHandle, String> {
    start_with_socket_base(binary, request, socket_base)
}

fn start_with_socket_base(
    binary: &str,
    request: &ProxyRequest,
    base: SocketBase,
) -> Result<NetproxyHandle, String> {
    let managed = request
        .web_policy
        .and_then(|_| crate::enrollment::console::provisioned_dir());
    start_in(binary, request, managed, base)
}

#[cfg(test)]
fn start_with_managed(
    binary: &str,
    request: &ProxyRequest,
    managed: Option<std::path::PathBuf>,
) -> Result<NetproxyHandle, String> {
    start_in(binary, request, managed, socket_base)
}

fn start_in(
    binary: &str,
    request: &ProxyRequest,
    managed: Option<std::path::PathBuf>,
    base: SocketBase,
) -> Result<NetproxyHandle, String> {
    let parent_pid = std::process::id();
    let suffix = unique_suffix();
    let run = run_dir()?;
    let log_file = run
        .path()
        .join(AUDIT_LOG_NAME)
        .to_string_lossy()
        .to_string();
    let policy = policy_bytes(request.web_policy)?;
    let socket_dir = if request.want_unix {
        Some(create_socket_dir(base, parent_pid, suffix)?)
    } else {
        None
    };
    let discard_dir = |dir: &Option<String>| {
        if let Some(dir) = dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    };
    let scope = request.scope();
    let reach_local_services = request.reaches_local_services();

    let upstream_ca =
        crate::network_trust::extra_ca_file().map(|path| path.to_string_lossy().to_string());
    let mut args = build_args(
        request,
        socket_dir.as_deref(),
        parent_pid,
        &log_file,
        upstream_ca.as_deref(),
    );
    let upstream = crate::network_proxy::loaded();
    args.extend(resolves_names_args(upstream.as_deref()));
    args.extend(crate::managed_log_level::netproxy_args());
    let handoff = match upstream
        .as_deref()
        .and_then(crate::network_proxy::upstream_credentials)
    {
        Some(credentials) => match CredentialHandoff::write_in(run.path(), &credentials) {
            Ok(handoff) => Some(handoff),
            Err(error) => {
                discard_dir(&socket_dir);
                return Err(error);
            }
        },
        None => None,
    };
    args.extend(handoff.iter().flat_map(CredentialHandoff::args));
    let mut command = Command::new(binary);
    with_upstream_env(
        &mut command,
        crate::network_proxy::upstream_env(upstream.as_deref()),
    );
    let spawned = command
        .args(&args)
        .stdin(if policy.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(if policy.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            discard_dir(&socket_dir);
            return Err(format!("could not start network proxy: {error}"));
        }
    };

    if let Some(bytes) = &policy {
        let delivered = child
            .stdin
            .take()
            .ok_or_else(|| "network proxy has no stdin for the web access policy".to_string())
            .and_then(|mut stdin| {
                stdin.write_all(bytes).map_err(|error| {
                    format!("could not hand the web access policy to the proxy: {error}")
                })
            });
        if let Err(error) = delivered {
            discard_failed_start(&mut child, &log_file);
            discard_dir(&socket_dir);
            return Err(error);
        }
    }
    let decisions = child.stdout.take().map(collect_decisions);

    let Some(stderr) = child.stderr.take() else {
        discard_failed_start(&mut child, &log_file);
        discard_dir(&socket_dir);
        return Err("network proxy produced no stderr stream".to_string());
    };
    let (tx, rx) = mpsc::channel::<Result<Listening, String>>();
    let sent_policy = request.web_policy.cloned();
    std::thread::spawn(move || {
        let reader = BufReader::new(stderr);
        let mut announced = false;
        for line in reader.lines() {
            let Ok(line) = line else { break };
            if !announced && let Some(info) = parse_listening(&line) {
                announced = true;
                let _ = tx.send(Ok(info));
                continue;
            }
            if !announced
                && let Some(policy) = &sent_policy
                && let Some(NetproxyAnnouncement::PackDigestMismatch(rejection)) =
                    parse_announcement(&line)
            {
                crate::web_category_packs::evict_rejected_by_proxy_in(
                    managed.as_deref(),
                    policy,
                    rejection.pack,
                );
            }
            if !line.is_empty() {
                relay_line(&line);
            }
        }
        if !announced {
            let _ = tx.send(Err(
                "network proxy exited before announcing its listeners".to_string()
            ));
        }
    });

    let failure = match rx.recv_timeout(START_TIMEOUT) {
        Ok(Ok(listening)) if bridge_matches(&listening, socket_dir.as_deref()) => {
            tracing::debug!(
                http = listening.http_port,
                socks = listening.socks_port,
                bridged = socket_dir.is_some(),
                "network egress proxy ready"
            );
            let bridge = socket_dir.clone().map(|dir| Bridge {
                helper: binary.to_string(),
                dir,
            });
            return Ok(NetproxyHandle {
                child,
                log_file,
                socket_dir,
                decisions,
                collected: Vec::new(),
                info: ProxyInfo {
                    http_port: listening.http_port,
                    socks_port: listening.socks_port,
                    bridge,
                    scope,
                    reach_local_services,
                },
                _run: run,
            });
        }
        Ok(Ok(_)) => "network proxy did not open the sockets the sandbox needs".to_string(),
        Ok(Err(error)) => error,
        Err(_) => "network proxy did not report readiness in time".to_string(),
    };
    discard_failed_start(&mut child, &log_file);
    discard_dir(&socket_dir);
    Err(failure)
}

#[derive(serde::Deserialize)]
struct ProxyLogLine {
    level: String,
    #[serde(default)]
    fields: serde_json::Map<String, Value>,
}

pub(crate) fn relayed_line(line: &str) -> (tracing::Level, String) {
    let Ok(parsed) = serde_json::from_str::<ProxyLogLine>(line) else {
        return (tracing::Level::DEBUG, format!("{line:?}"));
    };
    let level = match parsed.level.as_str() {
        "ERROR" => tracing::Level::ERROR,
        "WARN" => tracing::Level::WARN,
        "INFO" => tracing::Level::INFO,
        _ => tracing::Level::DEBUG,
    };
    let message = parsed
        .fields
        .get("message")
        .and_then(Value::as_str)
        .map(|message| format!("{message:?}"))
        .unwrap_or_default();
    let details: Vec<String> = parsed
        .fields
        .iter()
        .filter(|(key, _)| key.as_str() != "message")
        .map(|(key, value)| format!("{key:?}={value}"))
        .collect();
    let text = if details.is_empty() {
        message
    } else {
        format!("{message} {}", details.join(" "))
    };
    (level, text)
}

fn relay_line(line: &str) {
    let (level, text) = relayed_line(line);
    match level {
        tracing::Level::ERROR => tracing::error!(target: "ellmgate_netproxy", proxy = %text),
        tracing::Level::WARN => tracing::warn!(target: "ellmgate_netproxy", proxy = %text),
        tracing::Level::INFO => tracing::info!(target: "ellmgate_netproxy", proxy = %text),
        _ => tracing::debug!(target: "ellmgate_netproxy", proxy = %text),
    }
}

fn discard_failed_start(child: &mut Child, log_file: &str) {
    let _ = child.kill();
    let _ = child.wait();
    let _ = std::fs::remove_file(log_file);
}

#[cfg(test)]
#[path = "netproxy_tests.rs"]
mod tests;
