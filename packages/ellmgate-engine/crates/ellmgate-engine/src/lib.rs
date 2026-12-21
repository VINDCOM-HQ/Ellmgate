mod abort;
mod agent;
mod agent_builtins;
mod agent_controls;
mod agent_request;
mod agents_md;
mod agents_md_state;
#[doc(hidden)]
pub mod api_errors;
mod api_v1;
mod audit;
pub mod audit_sink_api;
mod audit_sink_seam;
mod auth;
mod background_processes;
mod blocking;
mod bootstrap;
#[doc(hidden)]
pub mod bot_api;
mod bot_mode;
pub mod bot_seam;
mod capability;
mod checkpoint;
pub mod clock;
#[cfg(test)]
mod clock_source_tests;
mod command;
mod compaction;
pub mod config;
pub mod config_get;
pub mod config_keys;
mod config_signature;
mod config_stream;
mod config_trust;
pub(crate) mod console_contract;
#[cfg(test)]
#[path = "testing/credential_fixtures.rs"]
mod credential_fixtures;
mod declarative;
mod delegation;
mod denial_tracker;
mod deployment_binding;
mod device_api;
#[doc(hidden)]
pub mod device_report_api;
mod device_report_seam;
mod diff;
pub(crate) mod elevated_execution;
mod enrollment;
mod event;
mod event_hub;
mod event_kind;
pub mod extensions;
#[cfg(test)]
#[path = "testing/fake_git.rs"]
mod fake_git;
mod file;
mod file_watcher;
pub mod gateway;
pub mod gateway_budget;
mod gateway_device;
mod gateway_device_proof;
pub mod gateway_failure;
mod gateway_persona;
pub mod gateway_read;
pub mod gateway_tool_parts;
mod git_path;
mod harness;
mod harness_audit;
mod harness_triggers;
mod heartbeat;
mod heartbeat_device;
mod host_identity;
mod host_instructions;
mod house_headers;
mod id_mint;
mod ids;
mod improvement;
mod legacy_state;
mod lessons;
mod local_integrity;
#[doc(hidden)]
pub mod log_export_api;
mod log_export_seam;
#[doc(hidden)]
pub mod machine_agent_api;
mod managed_authority;
mod managed_log_level;
mod managed_overlay;
mod managed_secrets;
pub mod mcp_authorization;
pub mod mcp_client;
#[cfg(any(test, feature = "testing"))]
#[path = "testing/mcp_gateway_test_server/mod.rs"]
pub mod mcp_gateway_test_server;
pub mod mcp_revocation;
mod memory;
mod messages;
mod mode_switch;
mod model_stream;
mod network_proxy;
mod network_trust;
mod not_found;
mod office_preview;
#[doc(hidden)]
pub mod office_render_api;
mod office_render_seam;
mod origin_guard;
mod part_scope;
mod patch;
mod paths;
pub mod permission;
mod persona_routing;
mod policy_block;
mod project;
mod project_id_cache;
mod projects;
pub mod prompt;
mod prompt_gate;
mod protected_locations;
mod providers;
mod provision;
mod pty;
mod question;
pub mod quota_error;
mod recovery_notices;
pub(crate) mod refusal_classes;
#[cfg(test)]
mod release_environment_guard_tests;
mod repeat_guard;
mod repository_index;
mod resources;
mod retention;
mod route_catalog;
mod routed_model;
mod run_usage;
mod runtime_auth;
mod sandbox;
pub mod section_seam;
#[doc(hidden)]
pub mod security_api;
pub mod security_seam;
mod serve_credential;
mod serve_drain;
mod serve_layers;
mod session;
mod session_cwd;
mod session_export;
mod session_timeout;
mod shell_cwd_probe;
mod shell_parser;
mod shutdown;
mod sign_in_settings;
mod skill_integrity;
mod skills;
mod slug;
mod snapshot_queue;
pub mod storage;
mod storage_recovery;
mod store;
mod system_prompt;
#[cfg(test)]
mod test_clock_build_guard_tests;
mod test_clock_start_guard;
mod test_storage_guard;
#[cfg(any(test, feature = "testing"))]
mod test_store;
#[cfg(test)]
mod test_workspace_guard;
mod tool_catalog;
pub(crate) mod tool_defaults;
mod tool_execution_audit;
pub mod tool_refusal;
pub mod tool_seam;
pub mod tools;
mod tree_capture;
mod tui;
mod turn_attachments;
mod turn_gate;
#[cfg(test)]
#[path = "turn_gate_fixture_tests.rs"]
mod turn_gate_fixture;
mod turn_timing;
mod turn_tools;
mod vcs;
mod web_category_packs;
mod worktree;

use anyhow::{Context, Result};
use axum::Router;

use storage::Storage;

pub use bot_mode::{BotMode, configure_bot_mode};
pub use bot_seam::{BotWorkerHooks, CommunityBotHooks};
pub use extensions::EngineExtensions;
pub use security_seam::{
    BlockedFinding, CommunitySecurityHooks, PreflightBlock, PromptPreflight, SecurityHooks,
};
#[cfg(any(test, feature = "testing"))]
#[doc(hidden)]
pub use serve_layers::testing as serve_security_api;

#[derive(Clone)]
pub struct AppState {
    pub client: reqwest::Client,
    pub storage: Storage,
}

fn prepare_process(extensions: EngineExtensions, args: &[String]) -> Result<()> {
    extensions.install();
    config::establish_user_layout(bot_seam::hooks().layout_home(args))?;
    bot_seam::hooks().harden(args)?;
    auth::capture_server_credentials();
    Ok(())
}

pub fn launch(extensions: EngineExtensions) -> Result<()> {
    let args = ellmgate_process_self::arguments()?;
    if let Some(sandboxed) = sandbox::exec_dispatch(&args) {
        return sandboxed;
    }
    if extensions::edition_requested(&args) {
        println!("{}", extensions.edition);
        return Ok(());
    }
    prepare_process(extensions, &args)?;
    tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()?
        .block_on(run(args))
}

async fn run(args: Vec<String>) -> Result<()> {
    test_clock_start_guard::ensure_required_test_clock()?;
    test_storage_guard::ensure_required_test_storage()?;

    if let Some(code) = bot_seam::hooks().cli_dispatch(&args).await {
        std::process::exit(code);
    }

    if let Some(code) = enrollment::cli::dispatch(&args).await {
        std::process::exit(code);
    }

    if args.iter().any(|arg| arg == "--version") {
        println!("{}", ellmgate_product_version::current());
        return Ok(());
    }

    if extensions::edition_requested(&args) {
        println!("{}", extensions::edition());
        return Ok(());
    }

    if args.first().map(String::as_str) == Some("debug")
        && args.get(1).map(String::as_str) == Some("config")
    {
        let directory = std::env::var("ELLMGATE_DIRECTORY")
            .ok()
            .or_else(|| {
                std::env::current_dir()
                    .ok()
                    .map(|path| path.to_string_lossy().into_owned())
            })
            .unwrap_or_default();
        println!(
            "{}",
            ellmgate_platform_log::redaction::redact_text(
                &config_get::config_get(&directory).to_string()
            )
        );
        return Ok(());
    }

    let log_export =
        log_export_seam::context().context("could not configure HTTP certificate trust")?;
    let log_folder =
        log_export_seam::prepare_then(log_export_seam::hooks(), config::client_log_folder);
    let log_options = ellmgate_platform_log::InitOpts::new(bot_mode::current().log_destination());
    let log_options = match &log_folder {
        Some(folder) => log_options.for_client(folder.dir.clone()),
        None => log_options,
    };
    let _log = ellmgate_platform_log::init(
        "ellmgate-engine",
        log_export_seam::hooks().attach(log_options, &log_export),
    );
    config::record_active_log_dir(&_log);
    managed_log_level::apply_from_cache();
    if let Some(fallback) = log_folder.as_ref().and_then(|folder| folder.fallback) {
        audit::report_integrity(fallback.reason());
    }
    if let Some(folder) = log_folder
        && let Some(notice) = folder.notice
    {
        if folder.dir.is_none() {
            eprintln!("{notice}");
        }
        tracing::warn!("{notice}");
    }
    legacy_state::migrate(&config::user_layout());

    #[cfg(feature = "test-clock")]
    tracing::warn!(
        variable = clock::test_offset::OFFSET_FILE_ENV,
        "the test clock is compiled in: an offset file in the state folder can move the engine clock and this build must never ship"
    );

    #[cfg(feature = "insecure-test-storage")]
    if ellmgate_local_storage::insecure_test_storage_active() {
        tracing::warn!(
            "insecure test storage is active: local storage keys are plain files and this build must never ship"
        );
        if enrollment::acl::ISOLATED_MACHINE {
            tracing::warn!("isolated test machine is active");
        }
    }

    let port: u16 = arg_value(&args, "--port")
        .and_then(|value| value.parse().ok())
        .unwrap_or(4096);
    let hostname = arg_value(&args, "--hostname").unwrap_or_else(|| String::from("127.0.0.1"));
    let directory = std::env::var("ELLMGATE_DIRECTORY").ok();
    let socket_path = arg_value(&args, "--socket")
        .or_else(|| std::env::var("ELLMGATE_SOCKET").ok())
        .filter(|value| !value.is_empty());

    if socket_path.is_none() {
        let has_server_password = auth::server_password_configured();
        if !(auth::is_loopback_authority(&hostname)
            || (auth::allow_nonloopback() && has_server_password))
        {
            anyhow::bail!(
                "refusing to bind non-loopback address '{hostname}': set ELLMGATE_ALLOW_NONLOOPBACK=1 together with ELLMGATE_SERVER_PASSWORD to expose the engine beyond localhost"
            );
        }
    }

    let state = AppState {
        client: crate::gateway_device::client(
            crate::network_proxy::builder()
                .context("could not configure HTTP certificate trust")?,
        )
        .context("could not build the HTTP client")?,
        storage: Storage::resolve().context("could not open protected local storage")?,
    };

    let proxy_updates = event_hub::subscribe();
    if crate::blocking::spawn_blocking(network_proxy::refresh)
        .await
        .is_err()
    {
        tracing::warn!("the managed network proxy could not be read");
    }
    if !state.storage.requires_identity() {
        retention::apply_before_access(&state)?;
        session::clear_stale_compacting_markers(&state.storage)
            .context("could not clear stale compaction markers")?;
    }

    if let Some(dir) = directory.as_deref() {
        bootstrap::ensure(&state, dir);
    }
    if let Ok(Some(console)) = enrollment::console::resolve_admin_console() {
        let restored =
            crate::blocking::spawn_blocking(move || session_timeout::restore(&console)).await;
        if restored.is_err() {
            tracing::warn!("the sign-in session could not be restored");
        }
    }
    tokio::task::spawn_blocking(improvement::scratch::sweep_leftovers);
    tokio::spawn(session_timeout::watch(state.clone()));
    tokio::spawn(config_stream::watch(state.clone()));
    elevated_execution::log_at_start();
    tokio::spawn(heartbeat::watch(state.clone()));
    tokio::spawn(permission::revoke_on_policy_refresh());
    tokio::spawn(audit::watch(state.clone()));
    harness_triggers::start();
    log_export_seam::hooks().start(&log_export);
    device_report_seam::hooks().start(&device_report_seam::context(state.client.clone()));
    tokio::spawn(sandbox::loopback_gc::run_at_startup());
    tokio::spawn(network_proxy::watch(proxy_updates));

    shutdown::watch_signals();

    if let Some(path) = socket_path {
        let security = serve_layers::ServeSecurity {
            credentials: auth::ExpectedCredentials::configured(),
            origins: origin_guard::AllowedOrigins::from_environment(None)?.shared(),
            trusted_transport: true,
        };
        let app = serve_layers::secured(api_v1::v1_routes(), state, security);
        serve_over_socket(&path, app).await?;
        flush_logs().await;
        return Ok(());
    }

    serve_over_tcp(&hostname, port, state).await?;
    flush_logs().await;

    Ok(())
}

async fn serve_over_tcp(hostname: &str, port: u16, state: AppState) -> Result<()> {
    let tls = ellmgate_engine_api::transport_tls::from_env()?;
    let listener = tokio::net::TcpListener::bind(format!("{hostname}:{port}"))
        .await
        .with_context(|| format!("could not bind {hostname}:{port}"))?;
    let bound_port = listener
        .local_addr()
        .map(|addr| addr.port())
        .unwrap_or(port);
    let scheme = if tls.is_some() { "https" } else { "http" };
    let url = format!("{scheme}://{hostname}:{bound_port}");
    let generated = (!auth::server_password_configured())
        .then(serve_credential::GeneratedCredential::generate)
        .transpose()?;
    let credentials = match &generated {
        Some(credential) => auth::ExpectedCredentials::exactly(credential.basic_credentials()),
        None => auth::ExpectedCredentials::configured(),
    };
    let security = serve_layers::ServeSecurity {
        trusted_transport: credentials.required(),
        credentials,
        origins: origin_guard::AllowedOrigins::from_environment(Some(bound_port))?.shared(),
    };
    let app = serve_layers::secured(api_v1::v1_routes(), state, security)
        .layer(axum::middleware::from_fn(auth::guard_host));
    let credential_file = paths::serve_credential_file();
    if let Some(credential) = &generated {
        serve_credential::publish(&credential_file, &url, credential)?;
    }
    println!("{}", ellmgate_engine_api::launch::announce_line(&url));

    let drained = match tls {
        Some(tls) => {
            serve_drain::serve(
                serve_drain::TlsListener::new(listener, tls),
                app,
                shutdown::token(),
                shutdown::DRAIN_DEADLINE,
            )
            .await
        }
        None => {
            serve_drain::serve(listener, app, shutdown::token(), shutdown::DRAIN_DEADLINE).await
        }
    };
    serve_drain::report(drained);
    if let Some(credential) = &generated {
        serve_credential::retire(&credential_file, credential);
    }
    Ok(())
}

async fn flush_logs() {
    if !log_export_seam::hooks()
        .flush(shutdown::FLUSH_DEADLINE)
        .await
    {
        tracing::warn!(
            event = "shutdown",
            outcome = "log_flush_incomplete",
            "shipped logs could not all be delivered before the engine stopped"
        );
    }
}

#[cfg(unix)]
async fn serve_over_socket(path: &str, app: Router) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;

    if std::fs::symlink_metadata(path).is_ok() {
        std::fs::remove_file(path)
            .with_context(|| format!("could not remove stale socket {path}"))?;
    }
    let listener = tokio::net::UnixListener::bind(path)
        .with_context(|| format!("could not bind unix socket {path}"))?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .with_context(|| format!("could not secure socket {path}"))?;
    println!(
        "{}",
        ellmgate_engine_api::launch::announce_line(&format!("unix:{path}"))
    );

    let drained =
        serve_drain::serve(listener, app, shutdown::token(), shutdown::DRAIN_DEADLINE).await;
    serve_drain::report(drained);

    let _ = std::fs::remove_file(path);
    Ok(())
}

#[cfg(not(unix))]
async fn serve_over_socket(_path: &str, _app: Router) -> Result<()> {
    anyhow::bail!("--socket (unix domain socket) is not supported on this platform")
}

fn arg_value(args: &[String], key: &str) -> Option<String> {
    args.iter()
        .position(|arg| arg == key)
        .and_then(|index| args.get(index + 1))
        .cloned()
}
