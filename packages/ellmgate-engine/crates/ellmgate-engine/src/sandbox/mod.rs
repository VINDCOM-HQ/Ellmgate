mod policy;
mod state;

mod harness_checks;
mod landlock;
#[cfg(target_os = "linux")]
mod landlock_exec;
mod linux;
mod linux_backend;
pub(crate) mod loopback_gc;
mod macos;
mod managed_view;
mod netproxy;
pub(crate) mod protected_profiles;
mod windows;
mod windows_roots;

use serde_json::Value;
use std::path::Path;

pub struct AdapterRequest<'a> {
    pub spec: &'a policy::SandboxSpec,
    pub workspace: &'a str,
    pub state_dir: &'a str,
    pub home: &'a str,
    pub cwd: &'a str,
    pub shell: &'a str,
    pub command: &'a str,
    pub private_root: &'a str,
    pub proxy: Option<&'a netproxy::ProxyInfo>,
}

pub use policy::SandboxEntry;
pub use state::{Signing, StateLoad, StoredState};

const DANGEROUS_ENV_KEYS: &[&str] = &[
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "LD_AUDIT",
    "DYLD_INSERT_LIBRARIES",
    "DYLD_LIBRARY_PATH",
    "DYLD_FRAMEWORK_PATH",
    "BASH_ENV",
    "ENV",
    "NODE_OPTIONS",
];

pub fn is_dangerous_env_key(key: &str) -> bool {
    DANGEROUS_ENV_KEYS
        .iter()
        .any(|dangerous| dangerous.eq_ignore_ascii_case(key))
        || key.starts_with("LD_")
        || key.starts_with("DYLD_")
}

pub struct Prepared {
    pub command: String,
    pub args: Vec<String>,
    pub verbatim_command_line: Option<String>,
    pub env: Vec<(String, String)>,
    pub sandboxed: bool,
    _proxy: Option<Box<netproxy::NetproxyHandle>>,
}

#[derive(Debug, Clone, Copy)]
pub struct SandboxPaths<'a> {
    pub workspace: &'a Path,
    pub cwd: &'a Path,
}

impl Prepared {
    fn removed_env(&self) -> Vec<std::ffi::OsString> {
        let mut keys = crate::tools::shell_invocation::inherited_startup_hooks();
        if self.sandboxed {
            keys.extend(DANGEROUS_ENV_KEYS.iter().map(std::ffi::OsString::from));
        }
        keys
    }

    pub fn std_command(&self) -> std::process::Command {
        let mut command = std::process::Command::new(&self.command);
        command.args(&self.args);
        if let Some(raw) = &self.verbatim_command_line {
            crate::tools::shell_invocation::push_verbatim_std(&mut command, raw);
        }
        for key in self.removed_env() {
            command.env_remove(key);
        }
        command.envs(self.env.iter().map(|(key, value)| (key, value)));
        command
    }

    pub fn web_egress_events(&mut self) -> Vec<crate::tools::web_gateway::EgressEvent> {
        self._proxy
            .as_mut()
            .map(|handle| handle.web_egress_events())
            .unwrap_or_default()
    }
}

pub enum WrapDecision {
    Raw,
    Wrapped(Prepared),
    Blocked(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebEgressMode {
    Enforce,
    Observe,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EgressPlan {
    NoProxy,
    HostAllowlistProxy,
    WebProxyConfined,
    WebProxyAdvisory,
    InternetOnlyProxy,
}

fn has_something_to_enforce(policy: &Value) -> bool {
    if policy.get("mode").and_then(Value::as_str) != Some("blocklist") {
        return true;
    }
    let needs = crate::web_category_packs::pack_needs(policy);
    if needs.categories.is_some() || needs.threat_feed.is_some() {
        return true;
    }
    policy
        .get("blockedDomains")
        .and_then(Value::as_array)
        .is_some_and(|domains| {
            domains
                .iter()
                .any(|domain| domain.as_str().is_some_and(|d| !d.trim().is_empty()))
        })
}

pub fn allows_local_services(policy: Option<&Value>) -> bool {
    policy
        .and_then(|policy| policy.get("allowLocalServices"))
        .and_then(Value::as_bool)
        != Some(false)
}

fn proxy_refuses_loopback(plan: EgressPlan, web_policy: Option<&Value>) -> bool {
    plan == EgressPlan::WebProxyConfined && !allows_local_services(web_policy)
}

fn explicitly_allows_local_services(policy: Option<&Value>) -> bool {
    policy
        .and_then(|policy| policy.get("allowLocalServices"))
        .and_then(Value::as_bool)
        == Some(true)
}

fn strict_keeps_to_internet(spec: &policy::SandboxSpec, web_policy: Option<&Value>) -> bool {
    spec.mode == "strict"
        && spec.allow_network
        && spec.allow_hosts.is_empty()
        && !explicitly_allows_local_services(web_policy)
}

fn proxy_keeps_to_internet(
    plan: EgressPlan,
    spec: Option<&policy::SandboxSpec>,
    web_policy: Option<&Value>,
) -> bool {
    match plan {
        EgressPlan::InternetOnlyProxy => true,
        EgressPlan::WebProxyConfined => {
            spec.is_some_and(|spec| strict_keeps_to_internet(spec, web_policy))
        }
        _ => false,
    }
}

pub fn web_egress_mode(policy: Option<&Value>) -> Option<WebEgressMode> {
    let policy = policy?;
    if policy.get("enabled").and_then(Value::as_bool) != Some(true)
        || !has_something_to_enforce(policy)
    {
        return None;
    }
    match policy.get("enforcement").and_then(Value::as_str) {
        Some("observe") => Some(WebEgressMode::Observe),
        _ => Some(WebEgressMode::Enforce),
    }
}

fn has_adapter(os: &str) -> bool {
    matches!(os, "macos" | "linux" | "windows")
}

fn can_confine_to_proxy(os: &str) -> bool {
    matches!(os, "macos" | "windows" | "linux")
}

fn confines(plan: EgressPlan) -> bool {
    matches!(
        plan,
        EgressPlan::HostAllowlistProxy
            | EgressPlan::WebProxyConfined
            | EgressPlan::InternetOnlyProxy
    )
}

fn proxy_confines_internet_only(os: &str) -> bool {
    matches!(os, "macos" | "linux")
}

fn needs_namespace_bridge(os: &str, plan: EgressPlan) -> bool {
    os == "linux" && confines(plan)
}

pub fn egress_plan(
    os: &str,
    sandbox: Option<&policy::SandboxSpec>,
    web: Option<WebEgressMode>,
) -> EgressPlan {
    let Some(spec) = sandbox.filter(|spec| !spec.is_off() && has_adapter(os)) else {
        return match web {
            Some(_) => EgressPlan::WebProxyAdvisory,
            None => EgressPlan::NoProxy,
        };
    };
    if !spec.wants_network() {
        return EgressPlan::NoProxy;
    }
    if netproxy::required(spec) {
        return if can_confine_to_proxy(os) {
            EgressPlan::HostAllowlistProxy
        } else {
            EgressPlan::NoProxy
        };
    }
    match web {
        None => EgressPlan::NoProxy,
        Some(WebEgressMode::Enforce) if can_confine_to_proxy(os) => EgressPlan::WebProxyConfined,
        Some(WebEgressMode::Observe) if os == "windows" => EgressPlan::NoProxy,
        Some(_) => EgressPlan::WebProxyAdvisory,
    }
}

pub fn sandbox_egress_plan(
    os: &str,
    sandbox: Option<&policy::SandboxSpec>,
    web_policy: Option<&Value>,
) -> EgressPlan {
    let plan = egress_plan(os, sandbox, web_egress_mode(web_policy));
    let open = matches!(plan, EgressPlan::NoProxy | EgressPlan::WebProxyAdvisory);
    match sandbox {
        Some(spec)
            if open
                && proxy_confines_internet_only(os)
                && strict_keeps_to_internet(spec, web_policy) =>
        {
            EgressPlan::InternetOnlyProxy
        }
        _ => plan,
    }
}

fn proxy_env(
    spec: Option<&policy::SandboxSpec>,
    proxy: Option<&netproxy::ProxyInfo>,
    plan: EgressPlan,
) -> Vec<(String, String)> {
    let mut env: Vec<(String, String)> = Vec::new();
    if let Some(proxy) = proxy {
        let http = format!("http://127.0.0.1:{}", proxy.http_port);
        for key in ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"] {
            env.push((key.to_string(), http.clone()));
        }
        env.push((
            "ALL_PROXY".to_string(),
            format!("socks5h://127.0.0.1:{}", proxy.socks_port),
        ));
        env.push((
            "NO_PROXY".to_string(),
            "localhost,127.0.0.1,::1".to_string(),
        ));
    }
    let web_state = match plan {
        EgressPlan::WebProxyConfined => Some("network-enforced"),
        EgressPlan::WebProxyAdvisory if proxy.is_some() => Some("network-advisory"),
        EgressPlan::InternetOnlyProxy
            if proxy.is_some_and(|proxy| proxy.scope == netproxy::ProxyScope::WebPolicyOnly) =>
        {
            Some("network-advisory")
        }
        _ => None,
    };
    if let Some(state) = web_state {
        env.push(("ELLMGATE_WEB_EGRESS".to_string(), state.to_string()));
    }
    let Some(spec) = spec else {
        return env;
    };
    let net = if confines(plan) && proxy.is_some() {
        "proxy"
    } else if spec.denies_direct_network() {
        "denied"
    } else {
        "allowed"
    };
    env.push(("ELLMGATE_SANDBOX_NET".to_string(), net.to_string()));
    env
}

fn entry_of(managed: &ellmgate_engine_config::ManagedSandboxEntry) -> SandboxEntry {
    SandboxEntry {
        scope: managed.scope.as_str().to_string(),
        scope_id: managed.scope_id.clone(),
        spec: policy::SandboxSpec {
            mode: managed.spec.mode.as_str().to_string(),
            allow_network: managed.spec.allow_network,
            allow_hosts: managed.spec.allow_hosts.clone(),
            allow_paths: managed.spec.allow_paths.clone(),
        },
    }
}

pub fn persist_state(
    dir: &Path,
    signing_key: Option<&str>,
    managed: &[ellmgate_engine_config::ManagedSandboxEntry],
    data: &Value,
) -> Result<(), String> {
    let entries = managed.iter().map(entry_of).collect();
    let local_preference = match state::load_state(dir, Signing::Required) {
        StateLoad::Valid(prev) | StateLoad::Unmigrated(prev) => prev.local_preference,
        _ => None,
    };
    let user_id = data
        .get("user")
        .and_then(|user| user.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let stored = StoredState {
        entries,
        updated_at: crate::clock::now_ms(),
        user_id,
        group_ids: Vec::new(),
        hostname: None,
        local_preference,
    };
    state::write_state(dir, signing_key, &stored)
}

enum SandboxState {
    Unmanaged,
    Tampered,
    Resolved(policy::SandboxSpec),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Enrolment {
    None,
    Enrolled,
}

impl Enrolment {
    fn from_console<T, E>(console: &Result<Option<T>, E>) -> Self {
        match console {
            Ok(None) => Self::None,
            _ => Self::Enrolled,
        }
    }

    fn current() -> Self {
        Self::from_console(&crate::enrollment::console::resolve_admin_console())
    }

    fn signing(self) -> Signing {
        match self {
            Self::None => Signing::Optional,
            Self::Enrolled => Signing::Required,
        }
    }

    fn without_policy(self) -> SandboxState {
        match self {
            Self::None => SandboxState::Unmanaged,
            Self::Enrolled => SandboxState::Tampered,
        }
    }
}

fn windows_shell_for(
    spec: &policy::SandboxSpec,
    web: Option<WebEgressMode>,
    accounts: windows::SandboxAccounts,
) -> &'static str {
    let plan = egress_plan("windows", Some(spec), web);
    if windows::runs_in_app_container(spec, confines(plan), accounts) {
        "cmd.exe"
    } else {
        "powershell.exe"
    }
}

pub fn windows_sandbox_shell(web_policy: Option<&Value>) -> Option<&'static str> {
    if std::env::consts::OS != "windows" {
        return None;
    }
    match load_sandbox_state(
        crate::enrollment::console::provisioned_dir().as_deref(),
        Enrolment::current(),
    ) {
        SandboxState::Resolved(spec) if !spec.is_off() => Some(windows_shell_for(
            &spec,
            web_egress_mode(web_policy),
            windows::sandbox_accounts(),
        )),
        _ => None,
    }
}

fn load_sandbox_state(dir: Option<&Path>, enrolment: Enrolment) -> SandboxState {
    let Some(dir) = dir.filter(|dir| dir.is_dir()) else {
        return enrolment.without_policy();
    };
    match state::load_state(dir, enrolment.signing()) {
        StateLoad::Absent => enrolment.without_policy(),
        StateLoad::Tampered | StateLoad::Unmigrated(_) => SandboxState::Tampered,
        StateLoad::Valid(stored) => {
            let resolution =
                policy::resolve_from_matches(&stored.entries, stored.local_preference.as_ref());
            tracing::debug!(
                mode = %resolution.spec.mode,
                enforced = resolution.enforced,
                "resolved sandbox policy for command execution"
            );
            SandboxState::Resolved(resolution.spec)
        }
    }
}

fn with_pack_paths(policy: &Value, packs: &crate::web_category_packs::ResolvedPacks) -> Value {
    let mut enriched = policy.clone();
    let Some(object) = enriched.as_object_mut() else {
        return enriched;
    };
    for key in [
        "categoryPackPath",
        "categoryPackSha256",
        "threatFeedPackPath",
        "threatFeedPackSha256",
    ] {
        object.remove(key);
    }
    let pairs = [
        (&packs.categories, "categoryPackPath", "categoryPackSha256"),
        (
            &packs.threat_feed,
            "threatFeedPackPath",
            "threatFeedPackSha256",
        ),
    ];
    for (state, path_key, sha_key) in pairs {
        if let Some(verified) = state.ready() {
            object.insert(
                path_key.to_string(),
                Value::String(verified.path.to_string_lossy().to_string()),
            );
            object.insert(sha_key.to_string(), Value::String(verified.sha256.clone()));
        }
    }
    enriched
}

fn start_proxy(
    os: &str,
    plan: EgressPlan,
    spec: Option<&policy::SandboxSpec>,
    web_policy: Option<&Value>,
) -> Result<Option<netproxy::NetproxyHandle>, String> {
    let enriched = web_egress_mode(web_policy)
        .and(web_policy)
        .map(|policy| with_pack_paths(policy, &crate::web_category_packs::resolve(Some(policy))));
    let layered_policy = enriched.as_ref();
    let hosts: &[String] = match (plan, spec) {
        (EgressPlan::HostAllowlistProxy, Some(spec)) => &spec.allow_hosts,
        _ => &[],
    };
    let request = netproxy::ProxyRequest {
        allow_hosts: hosts,
        web_policy: layered_policy,
        want_unix: needs_namespace_bridge(os, plan),
        refuse_loopback: proxy_refuses_loopback(plan, web_policy),
        internet_only: proxy_keeps_to_internet(plan, spec, web_policy),
    };
    match plan {
        EgressPlan::NoProxy => Ok(None),
        EgressPlan::HostAllowlistProxy => netproxy::start(&request).map(Some).map_err(|error| {
            format!("could not start the network egress proxy for the allow-host policy: {error}")
        }),
        EgressPlan::WebProxyConfined => netproxy::start(&request).map(Some).map_err(|error| {
            format!(
                "could not start the network egress proxy for this organisation's web access policy: {error}"
            )
        }),
        EgressPlan::InternetOnlyProxy => netproxy::start(&request).map(Some).map_err(|error| {
            format!(
                "could not start the network egress proxy that keeps a strict sandbox to the internet: {error}"
            )
        }),
        EgressPlan::WebProxyAdvisory => match netproxy::start(&request) {
            Ok(handle) => Ok(Some(handle)),
            Err(error) => {
                tracing::warn!(%error, "web access network proxy unavailable; shell traffic is checked by command text only");
                Ok(None)
            }
        },
    }
}

fn unsandboxed_with_proxy(
    raw: &crate::tools::shell_invocation::ShellInvocation,
    plan: EgressPlan,
    proxy: Option<netproxy::NetproxyHandle>,
) -> WrapDecision {
    let Some(handle) = proxy else {
        return WrapDecision::Raw;
    };
    let env = proxy_env(None, Some(&handle.info), plan);
    WrapDecision::Wrapped(unsandboxed_prepared(raw, env, Some(Box::new(handle))))
}

fn unsandboxed_prepared(
    raw: &crate::tools::shell_invocation::ShellInvocation,
    proxy_env: Vec<(String, String)>,
    proxy: Option<Box<netproxy::NetproxyHandle>>,
) -> Prepared {
    let mut env = raw.env.clone();
    env.extend(proxy_env);
    Prepared {
        command: raw.program.clone(),
        args: raw.args.clone(),
        verbatim_command_line: raw.verbatim_command_line.clone(),
        env,
        sandboxed: false,
        _proxy: proxy,
    }
}

pub fn exec_dispatch(args: &[String]) -> Option<anyhow::Result<()>> {
    let rest = landlock::exec_arguments(args)?;
    Some(run_confined(rest))
}

#[cfg(target_os = "linux")]
fn run_confined(rest: &[String]) -> anyhow::Result<()> {
    landlock_exec::run(rest)
}

#[cfg(not(target_os = "linux"))]
fn run_confined(rest: &[String]) -> anyhow::Result<()> {
    landlock::parse(rest).map_err(|reason| anyhow::anyhow!(reason))?;
    anyhow::bail!("the Landlock sandbox exists only on Linux")
}

pub fn note_sandboxed_exit(stderr: &str, exit_code: Option<i32>) {
    if std::env::consts::OS == "linux" && linux_backend::bwrap_setup_failed(stderr, exit_code) {
        linux_backend::forget_probe();
    }
}

fn linux_writable_roots(
    spec: &policy::SandboxSpec,
    workspace: &str,
    state_dir: &str,
) -> Vec<String> {
    let mut roots = vec![workspace.to_string(), state_dir.to_string()];
    if spec.mode != "strict" {
        roots.push(String::from("/tmp"));
    }
    roots.extend(spec.allow_paths.iter().cloned());
    roots
}

fn workspace_key(workspace: &str) -> String {
    use sha2::{Digest, Sha256};
    let normalised = if cfg!(windows) {
        windows_roots::normalised(workspace)
    } else {
        workspace.trim_end_matches('/').to_string()
    };
    hex::encode(Sha256::digest(normalised.as_bytes()))
        .chars()
        .take(SCRATCH_KEY_LENGTH)
        .collect()
}

const SCRATCH_KEY_LENGTH: usize = 16;

fn scratch_root(provisioned: &Path) -> Result<std::path::PathBuf, String> {
    let name = provisioned
        .file_name()
        .map(|name| format!("{}-sandbox", name.to_string_lossy()))
        .ok_or_else(|| String::from("the provisioned folder has no name"))?;
    Ok(provisioned.with_file_name(name))
}

fn sandbox_scratch_dir(provisioned: &Path, workspace: &str) -> Result<std::path::PathBuf, String> {
    let root = scratch_root(provisioned)?;
    crate::provision::ensure_managed_dir(&root)?;
    let scratch = root.join(workspace_key(workspace));
    crate::provision::ensure_managed_dir(&scratch)?;
    Ok(scratch)
}

fn windows_writable_roots(
    spec: &policy::SandboxSpec,
    workspace: &str,
    state_dir: &str,
) -> Vec<String> {
    let roots: Vec<String> = [workspace.to_string(), state_dir.to_string()]
        .into_iter()
        .chain(spec.allow_paths.iter().cloned())
        .collect();
    windows_roots::resolved_roots(&roots)
}

fn windows_protected(provisioned: &Path, scratch: &Path) -> Vec<windows_roots::Protected> {
    let programs = windows::programs();
    let machine = crate::enrollment::console::managed_dir();
    windows_protected_programs(
        provisioned,
        scratch,
        machine.as_deref(),
        &programs,
        &|name| std::env::var(name).ok(),
    )
}

fn windows_protected_programs(
    provisioned: &Path,
    scratch: &Path,
    machine_managed: Option<&Path>,
    programs: &windows::Programs,
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Vec<windows_roots::Protected> {
    windows_roots::protected_folders(
        &windows_roots::Locations {
            provisioned,
            scratch,
            machine_managed,
            engine_program: programs.engine.as_deref(),
            sandbox_helper: programs.helper.as_deref(),
            built_in: &crate::protected_locations::sandbox_paths_with(
                "windows",
                &crate::config::home(),
                false,
            )
            .into_iter()
            .map(std::path::PathBuf::from)
            .collect::<Vec<_>>(),
        },
        lookup,
    )
}

pub fn wrap_with_web_policy(
    shell: &str,
    command: &str,
    raw: &crate::tools::shell_invocation::ShellInvocation,
    paths: SandboxPaths,
    web_policy: Option<&Value>,
) -> WrapDecision {
    let dir = crate::enrollment::console::provisioned_dir();
    let spec = match load_sandbox_state(dir.as_deref(), Enrolment::current()) {
        SandboxState::Tampered => {
            return WrapDecision::Blocked(
                "sandbox policy is missing or failed integrity verification; refusing to run the command"
                    .to_string(),
            );
        }
        SandboxState::Unmanaged => None,
        SandboxState::Resolved(spec) => Some(spec).filter(|spec| !spec.is_off()),
    };
    let os = std::env::consts::OS;
    let plan = sandbox_egress_plan(os, spec.as_ref(), web_policy);
    let proxy_handle = match start_proxy(os, plan, spec.as_ref(), web_policy) {
        Ok(handle) => handle,
        Err(reason) => return WrapDecision::Blocked(reason),
    };

    let (Some(spec), Some(dir)) = (spec, dir) else {
        return unsandboxed_with_proxy(raw, plan, proxy_handle);
    };
    if !has_adapter(os) {
        tracing::warn!(
            os,
            mode = %spec.mode,
            "no sandbox adapter exists for this platform; running unsandboxed"
        );
        return unsandboxed_with_proxy(raw, plan, proxy_handle);
    }
    let home = crate::config::home();
    let private_root = crate::config::user_layout()
        .root
        .to_string_lossy()
        .into_owned();
    let workspace = paths.workspace.to_string_lossy().to_string();
    let cwd = paths.cwd.to_string_lossy().to_string();
    let scratch = match sandbox_scratch_dir(&dir, &workspace) {
        Ok(scratch) => scratch,
        Err(reason) => return WrapDecision::Blocked(reason),
    };
    let state_dir = scratch.to_string_lossy().to_string();
    let view = match os {
        "macos" | "linux" => match managed_view::ManagedView::for_provisioned(&dir) {
            Ok(view) => Some(view),
            Err(reason) => {
                return WrapDecision::Blocked(format!(
                    "could not enforce sandbox policy: {reason}"
                ));
            }
        },
        _ => None,
    };
    if os == "linux"
        && let Some(view) = view.as_ref()
        && let Err(reason) = managed_view::refuse_covering_roots(
            view,
            &linux_writable_roots(&spec, &workspace, &state_dir),
        )
    {
        return WrapDecision::Blocked(reason);
    }
    let protected = if os == "windows" {
        let protected = windows_protected(&dir, &scratch);
        if let Err(reason) = windows_roots::refuse_covering_roots(
            &windows_writable_roots(&spec, &workspace, &state_dir),
            &protected,
        ) {
            return WrapDecision::Blocked(reason);
        }
        windows_roots::helper_protected_paths(&protected)
    } else {
        Vec::new()
    };
    let confining_proxy = proxy_handle
        .as_ref()
        .map(|handle| &handle.info)
        .filter(|_| confines(plan));

    let adapter = match os {
        "macos" => macos::build_argv(
            &spec,
            &workspace,
            &state_dir,
            &home,
            shell,
            command,
            confining_proxy,
        )
        .map(|(binary, mut args)| {
            if let (Some(view), Some(profile)) = (view.as_ref(), args.get_mut(1)) {
                *profile = managed_view::hide_private_root_in_profile(
                    managed_view::hide_in_profile(std::mem::take(profile), view),
                    &private_root,
                );
            }
            (binary, args)
        }),
        "linux" => linux::build_argv(&AdapterRequest {
            private_root: &private_root,
            spec: &spec,
            workspace: &workspace,
            state_dir: &state_dir,
            home: &home,
            cwd: &cwd,
            shell,
            command,
            proxy: confining_proxy,
        })
        .map(|(binary, args)| match view.as_ref() {
            Some(view) => {
                let args = managed_view::hide_in_linux(&binary, args, view, &home);
                (binary, args)
            }
            None => (binary, args),
        }),
        _ => windows::build_argv(&AdapterRequest {
            private_root: &private_root,
            spec: &spec,
            workspace: &workspace,
            state_dir: &state_dir,
            home: &home,
            cwd: &cwd,
            shell,
            command,
            proxy: confining_proxy,
        })
        .map(|(binary, args)| {
            let local = windows::strict_reaches_local_services(
                &spec,
                confining_proxy.is_some(),
                web_policy,
            );
            (
                binary,
                windows::with_local_services(windows::protect(args, &protected), local),
            )
        }),
    };

    match adapter {
        Ok((command_bin, args)) => {
            let env = proxy_env(
                Some(&spec),
                proxy_handle.as_ref().map(|handle| &handle.info),
                plan,
            );
            WrapDecision::Wrapped(Prepared {
                command: command_bin,
                args,
                verbatim_command_line: None,
                env,
                sandboxed: true,
                _proxy: proxy_handle.map(Box::new),
            })
        }
        Err(error) => WrapDecision::Blocked(format!("could not enforce sandbox policy: {error}")),
    }
}

#[cfg(test)]
#[path = "mod_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "protected_profile_tests.rs"]
mod protected_profile_tests;
