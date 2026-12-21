mod attach_policy;
mod audit_outbox;
mod auth_effects;
mod cli;
mod effects;
mod enrollment_cli;
mod harness_effects;
mod keychain;
mod list_loader;
mod local_data_notice;
mod local_effects;
mod local_sign_in_cli;
mod local_sign_in_effects;
mod managed_log_level;
mod policy_effects;
mod runtime;
mod session_end;
mod session_export_effects;
mod shell_effects;
mod sidecar;
mod sidecar_wait;
mod sign_in_audit;
mod startup;
mod startup_guidance;
mod turn_refusal;
mod ui;
mod ui_availability;
mod ui_jump_to_live;
mod ui_local_sign_in;
mod ui_session_export;
mod ui_sign_in;

pub(crate) use ellmgate_app_core::{
    clipboard, dialog, login_form, mcp, prefs, question, state, theme, transcript,
};

use std::sync::Arc;

use anyhow::Result;
use ellmgate_client::Client;
use ellmgate_tui_core::enterprise::EnterpriseAuth;
use futures_util::StreamExt;
use ratatui::crossterm::event::EventStream;
use tokio::sync::mpsc;

use state::{AppEvent, AppState, ConnState};

const AUDIT_FLUSH_AT_EXIT: std::time::Duration = std::time::Duration::from_secs(2);

struct TerminalGuard;

impl Drop for TerminalGuard {
    fn drop(&mut self) {
        runtime::restore_terminal();
    }
}

fn build_client(connection: &startup::Connection, trusted_attach: bool) -> Result<Client> {
    let url = connection
        .url
        .clone()
        .unwrap_or_else(|| "http://127.0.0.1:4096".to_string());
    let mut client = match startup::endpoint(&url)? {
        startup::Endpoint::Http(url) => Client::for_attach(&url, trusted_attach)?,
        #[cfg(unix)]
        startup::Endpoint::Unix(socket) => Client::new_unix(socket),
    };
    if let Some(pass) = &connection.password {
        let user = startup::api_user(|key| std::env::var(key).ok());
        client = client.with_basic_auth(user, pass.clone());
    }
    if let Some(dir) = &connection.directory {
        client = client.with_workspace(dir.clone());
    }
    Ok(client)
}

static ACTIVE_LOG_DIR: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

pub(crate) fn active_log_dir() -> Option<std::path::PathBuf> {
    ACTIVE_LOG_DIR.get().cloned()
}

fn release_log_folder() -> Option<ellmgate_local_storage::layout::ClientLogFolder> {
    (!cfg!(debug_assertions)).then(ellmgate_local_storage::layout::choose_client_log_folder)
}

#[cfg(debug_assertions)]
fn load_development_dotenv() {
    let _ = dotenvy::dotenv();
}

#[cfg(not(debug_assertions))]
fn load_development_dotenv() {}

pub fn run(enterprise_auth: Arc<dyn EnterpriseAuth>) {
    let action = match ellmgate_process_self::arguments()
        .map_err(|error| error.to_string())
        .and_then(cli::parse)
    {
        Ok(action) => action,
        Err(error) => {
            eprintln!("{error}\nUse --help for usage.");
            std::process::exit(2);
        }
    };
    if matches!(action, cli::Action::Run(_)) {
        load_development_dotenv();
    }
    if !matches!(action, cli::Action::Help | cli::Action::Version)
        && let Err(error) = ellmgate_local_storage::layout::require_user_layout()
    {
        eprintln!("{error:#}");
        std::process::exit(78);
    }
    let env_password = startup::take_password_env();
    let runtime = match tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
    {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("Ellmgate could not start its runtime: {error}");
            std::process::exit(1);
        }
    };
    runtime.block_on(dispatch(action, env_password, enterprise_auth));
}

async fn dispatch(
    action: cli::Action,
    env_password: Option<String>,
    enterprise_auth: Arc<dyn EnterpriseAuth>,
) {
    let options = match action {
        cli::Action::Run(options) => options,
        cli::Action::Help => {
            println!("{}", cli::HELP);
            return;
        }
        cli::Action::Version => {
            println!("{}", ellmgate_product_version::current());
            return;
        }
        cli::Action::Enrollment(command) => {
            std::process::exit(enrollment_cli::run(command).await);
        }
        cli::Action::SignIn => {
            std::process::exit(local_sign_in_cli::run().await);
        }
        cli::Action::Keychain(command) => {
            let outcome = match command {
                cli::KeychainCommand::List => keychain::list(),
                cli::KeychainCommand::Forget { account, confirmed } => {
                    keychain::forget(&account, confirmed)
                }
            };
            match outcome {
                Ok(report) => print!("{report}"),
                Err(error) => {
                    eprintln!("{error}");
                    std::process::exit(1);
                }
            }
            return;
        }
    };

    let log_folder = release_log_folder();
    let log_options =
        ellmgate_platform_log::InitOpts::new(ellmgate_platform_log::LogDest::FileOnly);
    let log_options = match &log_folder {
        Some(folder) => log_options.for_client(folder.dir.clone()),
        None => log_options,
    };
    let _log = ellmgate_platform_log::init("ellmgate-tui", log_options);
    if _log.log_file.is_some() {
        let _ = ACTIVE_LOG_DIR.set(_log.log_dir.clone());
    }
    if let Some(folder) = log_folder
        && let Some(notice) = folder.notice
    {
        if folder.dir.is_none() {
            eprintln!("{notice}");
        }
        tracing::warn!("{notice}");
    }

    let default_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        runtime::restore_terminal();
        tracing::error!("panic: {info}");
        eprintln!("\nEllmgate hit a fatal error and exited. Your terminal has been restored.");
        default_hook(info);
    }));

    match run_session(options, env_password, enterprise_auth).await {
        Ok(None) => {}
        Ok(Some(reason)) => {
            tracing::warn!("ellmgate could not start: {reason}");
            eprintln!(
                "\n{}",
                startup_guidance::exit_report(&reason, active_log_dir().as_deref())
            );
        }
        Err(error) => {
            runtime::restore_terminal();
            tracing::error!("fatal: {error:?}");
            eprintln!(
                "\n{}",
                startup_guidance::exit_report(&format!("{error:#}"), active_log_dir().as_deref())
            );
            std::process::exit(1);
        }
    }
}

async fn run_session(
    options: cli::Options,
    env_password: Option<String>,
    enterprise_auth: Arc<dyn EnterpriseAuth>,
) -> Result<Option<String>> {
    let connection = startup::Connection::resolve(&options, env_password)?;
    let startup_options = startup::state_options(&options)?;
    let attach = connection.url.is_some();
    let trusted_attach = attach_policy::trusted_local_attach(
        options.attach_url.as_deref(),
        connection.password.is_some(),
    );
    let release = attach_policy::release_build();
    attach_policy::attach_permitted(release, attach, trusted_attach)?;
    let (client, sidecar) = if attach {
        (build_client(&connection, trusted_attach)?, None)
    } else {
        let managed_dir = ellmgate_tui_core::managed_dir::user_state_dir()?;
        eprintln!("Starting the Ellmgate server...");
        let directory = connection.directory.clone().or_else(|| {
            std::env::current_dir()
                .ok()
                .map(|path| path.to_string_lossy().into_owned())
        });
        let sidecar = sidecar::spawn(&managed_dir, directory.as_deref()).await?;
        let client = sidecar.client(directory.as_deref());
        (client, Some(sidecar))
    };
    let owns_engine = sidecar.is_some();
    attach_policy::ensure_compatible(&client).await?;
    audit_outbox::start(&client);

    let _guard = TerminalGuard;
    let mut terminal = runtime::enter_terminal()?;

    let (tx, mut rx) = mpsc::channel::<AppEvent>(512);
    let mut app = AppState::new();
    app.attach_mode = attach;
    app.focus = state::Focus::Composer;
    app.prefs = prefs::load();
    if let Some(name) = app.prefs.theme.clone()
        && let Some(theme) = theme::Theme::named(&name)
    {
        app.theme = theme;
        app.theme_name = name;
    }
    app.no_color = ellmgate_app_core::persona_colour::no_color_requested(
        std::env::var("NO_COLOR").ok().as_deref(),
    );
    app.configure_startup(startup_options);
    app.enterprise_auth = enterprise_auth;
    handle(&mut app, &client, &tx, AppEvent::BootAuth);
    local_data_notice::claim_pending(&client, &tx);
    {
        let shutdown_tx = tx.clone();
        tokio::spawn(async move {
            shutdown_signal().await;
            let _ = shutdown_tx.send(AppEvent::Shutdown).await;
        });
    }
    {
        let refresh_tx = tx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
            interval.tick().await;
            loop {
                interval.tick().await;
                if refresh_tx.send(AppEvent::RefreshTick).await.is_err() {
                    break;
                }
            }
        });
    }
    {
        let config_tx = tx.clone();
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(std::time::Duration::from_secs(60));
            interval.tick().await;
            loop {
                interval.tick().await;
                if config_tx.send(AppEvent::ConfigRefreshTick).await.is_err() {
                    break;
                }
            }
        });
    }
    let mut input = EventStream::new();
    let mut ticker = tokio::time::interval(ellmgate_app_core::state::TICK_INTERVAL);
    ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

    let mut last_title = String::new();
    loop {
        terminal.draw(|frame| ui::draw(frame, &mut app))?;

        if app.terminal_title {
            let title = format!("Ellmgate — {}", app.current_title().unwrap_or("no session"));
            if title != last_title {
                runtime::set_terminal_title(&title);
                last_title = title;
            }
        }

        let event: Option<AppEvent> = tokio::select! {
            biased;
            maybe = input.next() => maybe.and_then(|result| result.ok()).map(AppEvent::Input),
            received = rx.recv() => received,
            _ = ticker.tick() => Some(AppEvent::Tick),
        };

        let Some(event) = event else {
            continue;
        };
        let reconnected = app.conn != ConnState::Connected
            && matches!(&event, AppEvent::Conn(ConnState::Connected));
        let refresh = matches!(&event, AppEvent::RefreshTick);
        handle(&mut app, &client, &tx, event);
        if refresh || reconnected {
            local_data_notice::claim_pending(&client, &tx);
        }
        if reconnected {
            let refresh_tx = tx.clone();
            tokio::spawn(async move {
                let _ = refresh_tx.send(AppEvent::ConfigRefreshTick).await;
            });
        }
        while let Ok(event) = rx.try_recv() {
            handle(&mut app, &client, &tx, event);
        }

        if app.take_bell() {
            runtime::ring_bell();
        }

        if app.should_quit {
            flush_state(&app);
            break;
        }

        if let Some(draft) = app.editor_request.take() {
            match runtime::edit_in_external_editor(&draft, &mut terminal, app.mouse_capture_enabled)
            {
                Ok(Some(edited)) => app.apply_editor_output(&edited),
                Ok(None) => {}
                Err(_) => app.last_event = Some(String::from("editor failed")),
            }
        }

        if let Some(path) = app.editor_file.take()
            && runtime::view_in_external_editor(&path, &mut terminal, app.mouse_capture_enabled)
                .is_err()
        {
            app.last_event = Some(String::from("editor failed"));
        }

        if app.should_suspend {
            app.should_suspend = false;
            runtime::suspend_process(&mut terminal, app.mouse_capture_enabled)?;
        }
    }

    auth_effects::end_session_at_exit(&app, &client, owns_engine).await;
    audit_outbox::flush(&client, AUDIT_FLUSH_AT_EXIT).await;
    Ok(app.fatal.take())
}

fn handle(app: &mut AppState, client: &Client, tx: &mpsc::Sender<AppEvent>, event: AppEvent) {
    if matches!(&event, AppEvent::AuthSucceeded(_)) && !app.runtime_started {
        app.runtime_started = true;
        runtime::spawn_client(client.clone(), tx.clone());
        runtime::spawn_global_events(client.clone(), tx.clone());
    }
    if let AppEvent::EngineConfig(settings) = &event {
        managed_log_level::apply(settings);
    }
    let effect = app.apply(event);
    let Some(effect) = effect else {
        return;
    };
    effects::run_effect(app, client, tx, effect);
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        match (
            signal(SignalKind::terminate()),
            signal(SignalKind::hangup()),
        ) {
            (Ok(mut term), Ok(mut hup)) => {
                tokio::select! {
                    _ = term.recv() => {}
                    _ = hup.recv() => {}
                }
            }
            _ => std::future::pending::<()>().await,
        }
    }
    #[cfg(not(unix))]
    {
        std::future::pending::<()>().await;
    }
}

fn flush_state(app: &AppState) {
    if app.history_dirty
        && let Some(scope) = app.sensitive_scope.clone()
    {
        let _ = prefs::save_history(&scope, &prefs::serialize_list(&app.prompt_history));
    }
    if app.drafts_dirty
        && let Some(scope) = app.sensitive_scope.clone()
    {
        let _ = prefs::save_drafts(&scope, &prefs::serialize_list(&app.saved_drafts));
    }
}
