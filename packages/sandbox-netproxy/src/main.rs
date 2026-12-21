use anyhow::{Context, Result};
use clap::Parser;
use std::io::Read;
use std::process::ExitCode;
use std::sync::atomic::AtomicU64;
use std::sync::Arc;
use tokio::net::TcpListener;
use tracing_subscriber::fmt::format::FmtSpan;
use tracing_subscriber::prelude::*;
use tracing_subscriber::EnvFilter;

mod accept_gate;
mod allowlist;
mod args;
mod audit;
mod config;
mod http_parse;
mod http_proxy;
mod ip_filter;
mod lifecycle;
mod preview_origin;
#[cfg(unix)]
mod sandbox_shim;
mod socks5_proxy;
#[cfg(unix)]
mod unix_listener;
mod upstream;
mod upstream_proxy;
mod upstream_tls;
mod web_gate;
mod web_policy;

#[cfg(test)]
mod internet_only_tests;
#[cfg(test)]
mod test_util;
#[cfg(test)]
mod upstream_chain_tests;
#[cfg(test)]
mod web_policy_proxy_tests;

use crate::accept_gate::AcceptGate;
use crate::allowlist::Allowlist;
use crate::args::{Args, RawArgs};
use crate::audit::{AuditLog, Event};
use crate::config::ProxyConfig;
use ellmgate_engine_api::netproxy::{
    NetproxyAnnouncement, NetproxyEventKind, NetproxyListeners, NetproxyPackRejection,
};

const EXIT_OK: u8 = 0;
const EXIT_ARG: u8 = 2;
const EXIT_RUNTIME: u8 = 3;

fn main() -> ExitCode {
    #[cfg(unix)]
    if let Some(rest) = shim_arguments(ellmgate_process_self::arguments()) {
        return sandbox_shim::run_from_args(&rest);
    }
    let raw = RawArgs::parse();
    let validated = match Args::from_raw(raw) {
        Ok(a) => a,
        Err(e) => {
            eprintln!("ellmgate-netproxy: {e}");
            return ExitCode::from(EXIT_ARG);
        }
    };

    init_tracing(validated.log_level.as_deref());

    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("ellmgate-netproxy: failed to init runtime: {e}");
            return ExitCode::from(EXIT_RUNTIME);
        }
    };

    match rt.block_on(run(validated)) {
        Ok(()) => ExitCode::from(EXIT_OK),
        Err(e) => {
            tracing::error!(error = %format!("{e:#}"), "fatal");
            ExitCode::from(EXIT_RUNTIME)
        }
    }
}

#[cfg(unix)]
fn shim_arguments(
    arguments: Result<Vec<String>, ellmgate_process_self::NonUnicodeArgument>,
) -> Option<Vec<String>> {
    let arguments = arguments.ok()?;
    let (first, rest) = arguments.split_first()?;
    (first == sandbox_shim::SUBCOMMAND).then(|| rest.to_vec())
}

async fn run(args: Args) -> Result<()> {
    let allowlist =
        Arc::new(Allowlist::from_args(&args.allow_hosts).context("parsing --allow-host patterns")?);

    let web_policy = load_web_policy(&args).inspect_err(announce_pack_rejection)?;
    let credentials = args
        .upstream_credentials_file
        .as_deref()
        .map(upstream_proxy::take_credentials_file)
        .transpose()
        .context("reading --upstream-credentials-file")?;
    let upstream = if args.upstream_proxy_from_env {
        let trust = upstream_tls::client_config(args.upstream_ca_file.as_deref())
            .context("loading --upstream-ca-file")?;
        upstream_proxy::UpstreamProxies::from_environment().map(|proxies| {
            let proxies = proxies
                .with_trust(trust)
                .with_resolves_names(args.upstream_proxy_resolves_names);
            match credentials.as_deref() {
                Some(credentials) => proxies.with_credentials(credentials),
                None => proxies,
            }
        })
    } else {
        None
    };

    let audit = AuditLog::open(&args.log_file)
        .await
        .context("opening audit log")?;

    let shutdown = lifecycle::install(args.parent_pid);

    let http_listener = TcpListener::bind(args.http_listen)
        .await
        .with_context(|| format!("binding http listener on {}", args.http_listen))?;
    let http_addr = http_listener.local_addr()?;

    let socks_listener = TcpListener::bind(args.socks_listen)
        .await
        .with_context(|| format!("binding socks listener on {}", args.socks_listen))?;
    let socks_addr = socks_listener.local_addr()?;

    #[cfg(unix)]
    let unix_http = bind_unix(args.unix_listen.as_deref()).await?;
    #[cfg(unix)]
    let unix_socks = bind_unix(args.unix_socks_listen.as_deref()).await?;
    #[cfg(not(unix))]
    if args.unix_listen.is_some() || args.unix_socks_listen.is_some() {
        anyhow::bail!("unix socket listeners are not supported on this platform");
    }

    let listeners = NetproxyListeners {
        http: http_addr.to_string(),
        socks: socks_addr.to_string(),
        unix: path_text(args.unix_listen.as_deref()),
        unix_socks: path_text(args.unix_socks_listen.as_deref()),
    };
    announce(&NetproxyAnnouncement::Listening(listeners.clone()));
    audit
        .emit(Event::new(NetproxyEventKind::Listening).listeners(listeners))
        .await;

    let proxy_config = ProxyConfig::new(
        args.allow_ports.clone(),
        args.allow_ip_literals,
        args.max_connection_lifetime_sec,
    )
    .with_web_policy(
        web_policy,
        args.web_policy_only || args.internet_only || args.preview_loopback.is_some(),
    )
    .with_preview_loopback(args.preview_loopback)
    .with_egress_options(config::EgressOptions {
        report_decisions: args.decisions_stdout,
        deny_loopback: args.deny_loopback,
        internet_only: args.internet_only,
        upstream,
    });
    let gate = AcceptGate::new(args.max_connections, args.accept_rate_per_sec);

    let counter = Arc::new(AtomicU64::new(0));
    let http = Arc::new(http_proxy::HttpProxy::new(
        Arc::clone(&allowlist),
        audit.clone(),
        Arc::clone(&counter),
        args.deny_log_only,
        proxy_config.clone(),
        gate.clone(),
    ));
    let socks = Arc::new(socks5_proxy::Socks5Proxy::new(
        Arc::clone(&allowlist),
        audit.clone(),
        Arc::clone(&counter),
        args.deny_log_only,
        proxy_config.clone(),
        gate.clone(),
    ));

    let http_task = tokio::spawn(http_proxy::run(
        Arc::clone(&http),
        http_listener,
        shutdown.clone(),
    ));
    #[cfg(unix)]
    let unix_tasks = [
        unix_listener::spawn(
            unix_http,
            unix_listener::UnixService::Http(Arc::clone(&http)),
            shutdown.clone(),
        ),
        unix_listener::spawn(
            unix_socks,
            unix_listener::UnixService::Socks(Arc::clone(&socks)),
            shutdown.clone(),
        ),
    ];
    let socks_task = tokio::spawn(socks5_proxy::run(socks, socks_listener, shutdown.clone()));

    let mut shutdown_rx = shutdown.clone();
    loop {
        if shutdown_rx.changed().await.is_err() || *shutdown_rx.borrow() {
            break;
        }
    }

    audit.emit(Event::new(NetproxyEventKind::Shutdown)).await;

    let _ = tokio::time::timeout(std::time::Duration::from_millis(500), http_task).await;
    let _ = tokio::time::timeout(std::time::Duration::from_millis(500), socks_task).await;
    #[cfg(unix)]
    for task in unix_tasks {
        let _ = tokio::time::timeout(std::time::Duration::from_millis(500), task).await;
    }

    Ok(())
}

#[cfg(unix)]
async fn bind_unix(
    path: Option<&std::path::Path>,
) -> Result<Option<(tokio::net::UnixListener, std::path::PathBuf)>> {
    let Some(path) = path else {
        return Ok(None);
    };
    let listener = unix_listener::bind(path)
        .await
        .with_context(|| format!("binding unix listener on {}", path.display()))?;
    Ok(Some((listener, path.to_path_buf())))
}

fn load_web_policy(args: &Args) -> Result<Option<Arc<web_policy::WebPolicy>>> {
    if args.web_policy_stdin {
        let mut bytes = Vec::new();
        std::io::stdin()
            .lock()
            .take(web_policy::MAX_POLICY_BYTES + 1)
            .read_to_end(&mut bytes)
            .context("reading the web policy from stdin")?;
        if bytes.len() as u64 > web_policy::MAX_POLICY_BYTES {
            anyhow::bail!(
                "web policy on stdin exceeds {} bytes",
                web_policy::MAX_POLICY_BYTES
            );
        }
        let policy =
            web_policy::WebPolicy::from_json(&bytes).context("loading --web-policy-stdin")?;
        return Ok(Some(Arc::new(policy)));
    }
    match &args.web_policy {
        Some(path) => Ok(Some(Arc::new(
            web_policy::WebPolicy::load(path).context("loading --web-policy")?,
        ))),
        None => Ok(None),
    }
}

fn path_text(path: Option<&std::path::Path>) -> Option<String> {
    path.and_then(std::path::Path::to_str).map(str::to_string)
}

fn announcement_line(announcement: &NetproxyAnnouncement) -> Option<String> {
    serde_json::to_string(announcement).ok()
}

fn pack_rejection(error: &anyhow::Error) -> Option<NetproxyAnnouncement> {
    error
        .chain()
        .find_map(|cause| cause.downcast_ref::<web_policy::PackDigestMismatch>())
        .map(|mismatch| {
            NetproxyAnnouncement::PackDigestMismatch(NetproxyPackRejection { pack: mismatch.0 })
        })
}

fn announce_pack_rejection(error: &anyhow::Error) {
    if let Some(announcement) = pack_rejection(error) {
        announce(&announcement);
    }
}

fn announce(announcement: &NetproxyAnnouncement) {
    match announcement_line(announcement) {
        Some(line) => eprintln!("{line}"),
        None => tracing::error!("the listening announcement could not be serialised"),
    }
}

fn log_directive(level: Option<&str>, rust_log: Option<String>, release: bool) -> String {
    let managed = format!("ellmgate_netproxy={}", level.unwrap_or("info"));
    if release {
        return managed;
    }
    rust_log
        .filter(|directive| !directive.trim().is_empty())
        .unwrap_or(managed)
}

fn init_tracing(level: Option<&str>) {
    let directive = log_directive(
        level,
        std::env::var("RUST_LOG").ok(),
        !cfg!(debug_assertions),
    );
    let env_filter =
        EnvFilter::try_new(&directive).unwrap_or_else(|_| EnvFilter::new("ellmgate_netproxy=info"));
    let fmt = tracing_subscriber::fmt::layer()
        .json()
        .with_current_span(false)
        .with_span_list(false)
        .with_writer(std::io::stderr)
        .with_target(false)
        .with_span_events(FmtSpan::NONE)
        .with_ansi(false);
    let _ = tracing_subscriber::registry()
        .with(env_filter)
        .with(fmt)
        .try_init();
}

#[cfg(test)]
#[path = "main_tests.rs"]
mod tests;
