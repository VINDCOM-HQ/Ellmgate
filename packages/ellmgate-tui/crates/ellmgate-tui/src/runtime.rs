use std::io::{self, Stdout};
use std::time::Duration;

use anyhow::Result;
use ellmgate_app_core::usage_block::UsageBlock;
use ellmgate_client::api::EngineEvent;
use ellmgate_client::{Client, ExpiryReason};
use futures_util::StreamExt;
use ratatui::Terminal;
use ratatui::backend::CrosstermBackend;
use ratatui::crossterm::event::{
    DisableBracketedPaste, DisableFocusChange, DisableMouseCapture, EnableBracketedPaste,
    EnableFocusChange, EnableMouseCapture,
};
use ratatui::crossterm::execute;
use ratatui::crossterm::terminal::{
    EnterAlternateScreen, LeaveAlternateScreen, disable_raw_mode, enable_raw_mode,
};
use tokio::sync::mpsc::Sender;

use crate::mcp::McpInventory;
use crate::mcp::authorisation::{McpAuthorizationRefusal, launch_from_reply};
use crate::mcp::now_ms;
use crate::mcp::revocation::{McpRevocationRefusal, revocation_from_reply};
use crate::state::{AppEvent, ConnState};

pub fn enter_terminal() -> Result<Terminal<CrosstermBackend<Stdout>>> {
    enable_raw_mode()?;
    let mut stdout = io::stdout();
    execute!(
        stdout,
        EnterAlternateScreen,
        EnableBracketedPaste,
        EnableMouseCapture,
        EnableFocusChange
    )?;
    Ok(Terminal::new(CrosstermBackend::new(stdout))?)
}

pub fn restore_terminal() {
    let _ = disable_raw_mode();
    let _ = execute!(
        io::stdout(),
        DisableFocusChange,
        DisableBracketedPaste,
        DisableMouseCapture,
        LeaveAlternateScreen
    );
}

pub fn set_terminal_title(title: &str) {
    let _ = execute!(io::stdout(), ratatui::crossterm::terminal::SetTitle(title));
}

pub fn ring_bell() {
    use std::io::Write;
    let mut stdout = io::stdout();
    let _ = stdout.write_all(b"\x07");
    let _ = stdout.flush();
}

pub fn set_mouse_capture(enabled: bool) {
    let _ = if enabled {
        execute!(io::stdout(), EnableMouseCapture)
    } else {
        execute!(io::stdout(), DisableMouseCapture)
    };
}

fn leave_tui() -> Result<()> {
    disable_raw_mode()?;
    execute!(
        io::stdout(),
        DisableFocusChange,
        DisableBracketedPaste,
        DisableMouseCapture,
        LeaveAlternateScreen
    )?;
    Ok(())
}

fn resume_tui(
    terminal: &mut Terminal<CrosstermBackend<Stdout>>,
    mouse_capture: bool,
) -> Result<()> {
    enable_raw_mode()?;
    execute!(
        io::stdout(),
        EnterAlternateScreen,
        EnableBracketedPaste,
        EnableFocusChange
    )?;
    if mouse_capture {
        execute!(io::stdout(), EnableMouseCapture)?;
    }
    terminal.clear()?;
    Ok(())
}

pub fn view_in_external_editor(
    path: &str,
    terminal: &mut Terminal<CrosstermBackend<Stdout>>,
    mouse_capture: bool,
) -> Result<()> {
    let editor = std::env::var("VISUAL")
        .or_else(|_| std::env::var("EDITOR"))
        .unwrap_or_else(|_| String::from("vi"));
    let mut parts = editor.split_whitespace();
    let Some(program) = parts.next() else {
        return Ok(());
    };
    let args: Vec<String> = parts.map(str::to_string).collect();

    leave_tui()?;
    let _ = std::process::Command::new(program)
        .args(&args)
        .arg(path)
        .status();
    resume_tui(terminal, mouse_capture)?;
    Ok(())
}

pub fn edit_in_external_editor(
    draft: &str,
    terminal: &mut Terminal<CrosstermBackend<Stdout>>,
    mouse_capture: bool,
) -> Result<Option<String>> {
    let editor = std::env::var("VISUAL")
        .or_else(|_| std::env::var("EDITOR"))
        .unwrap_or_else(|_| String::from("vi"));
    let mut parts = editor.split_whitespace();
    let Some(program) = parts.next() else {
        return Ok(None);
    };
    let args: Vec<String> = parts.map(str::to_string).collect();
    let scratch = ellmgate_local_storage::scratch_file::create_in_user_tmp("ellmgate-edit", "md")?;
    let path = scratch.path;
    {
        use std::io::Write;
        let mut file = scratch.file;
        file.write_all(draft.as_bytes())?;
        file.sync_all()?;
    }

    leave_tui()?;
    let status = std::process::Command::new(program)
        .args(&args)
        .arg(&path)
        .status();
    resume_tui(terminal, mouse_capture)?;

    let result = match status {
        Ok(status) if status.success() => std::fs::read_to_string(&path).ok(),
        _ => None,
    };
    let _ = std::fs::remove_file(&path);
    Ok(result)
}

pub fn suspend_process(
    terminal: &mut Terminal<CrosstermBackend<Stdout>>,
    mouse_capture: bool,
) -> Result<()> {
    leave_tui()?;
    #[cfg(unix)]
    unsafe {
        libc::raise(libc::SIGTSTP);
    }
    resume_tui(terminal, mouse_capture)?;
    Ok(())
}

pub async fn fetch_mcp_inventory(client: &Client) -> McpInventory {
    match client.mcp_inventory().await {
        Ok(inventory) => McpInventory::from_engine(&inventory),
        Err(_) => McpInventory::unreachable(),
    }
}

pub fn refresh_mcp_inventory(client: Client, tx: Sender<AppEvent>) {
    tokio::spawn(async move {
        let inventory = fetch_mcp_inventory(&client).await;
        let _ = tx.send(AppEvent::McpInventory(Box::new(inventory))).await;
    });
}

pub fn authorise_mcp_server(client: Client, tx: Sender<AppEvent>, name: String) {
    tokio::spawn(async move {
        let event = mcp_authorisation_outcome(&client, name).await;
        let _ = tx.send(event).await;
    });
}

async fn mcp_authorisation_outcome(client: &Client, server_name: String) -> AppEvent {
    let Ok(reply) = client.mcp_authorize(&server_name).await else {
        return refused(server_name, McpAuthorizationRefusal::EngineUnreachable);
    };
    let grant = launch_from_reply(
        &server_name,
        reply.status,
        reply.error_code.as_deref(),
        reply.data.as_ref(),
        now_ms(),
    );
    match grant {
        Err(refusal) => refused(server_name, refusal),
        Ok(launch) if ellmgate_tui_core::open_url(launch.launch_url()) => {
            AppEvent::McpAuthorizationLaunched {
                server_name,
                expires_in_ms: launch.expires_in_ms(),
            }
        }
        Ok(_) => refused(server_name, McpAuthorizationRefusal::BrowserUnavailable),
    }
}

pub fn revoke_mcp_credential(client: Client, tx: Sender<AppEvent>, name: String) {
    tokio::spawn(async move {
        let event = mcp_revocation_outcome(&client, name).await;
        let _ = tx.send(event).await;
    });
}

async fn mcp_revocation_outcome(client: &Client, server_name: String) -> AppEvent {
    let Ok(reply) = client.mcp_revoke_credential(&server_name).await else {
        return revocation_refused(server_name, McpRevocationRefusal::EngineUnreachable);
    };
    match revocation_from_reply(&server_name, reply.status, reply.error_code.as_deref()) {
        Ok(revocation) => {
            tracing::info!(
                server = %revocation.server_name(),
                nothing_stored = revocation.nothing_was_stored(),
                "mcp per-user credential revoked"
            );
            AppEvent::McpCredentialRevoked {
                server_name,
                nothing_stored: revocation.nothing_was_stored(),
            }
        }
        Err(refusal) => revocation_refused(server_name, refusal),
    }
}

fn revocation_refused(server_name: String, refusal: McpRevocationRefusal) -> AppEvent {
    tracing::warn!(
        server = %server_name,
        refusal = refusal.summary(),
        "mcp credential revocation refused"
    );
    AppEvent::McpRevocationRefused {
        server_name,
        refusal,
    }
}

fn refused(server_name: String, refusal: McpAuthorizationRefusal) -> AppEvent {
    tracing::warn!(
        server = %server_name,
        refusal = refusal.summary(),
        "mcp authorisation refused"
    );
    AppEvent::McpAuthorizationRefused {
        server_name,
        refusal,
    }
}

pub fn reload_catalog(client: Client, tx: Sender<AppEvent>) {
    let providers = client.clone();
    let providers_tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(list) = providers.list_providers().await {
            let _ = providers_tx.send(AppEvent::Providers(list)).await;
        }
    });

    let commands = client.clone();
    let commands_tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(list) = commands.list_commands().await {
            let _ = commands_tx.send(AppEvent::Commands(list)).await;
        }
    });

    let agents = client.clone();
    let agents_tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(list) = agents.list_agents().await {
            let _ = agents_tx.send(AppEvent::Agents(list)).await;
        }
    });

    refresh_mcp_inventory(client.clone(), tx.clone());

    let config = client.clone();
    let config_tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(settings) = config.effective_settings().await {
            let _ = config_tx.send(AppEvent::EngineConfig(settings)).await;
        }
    });

    let resources = client.clone();
    let resources_tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(list) = resources.list_resources().await {
            let names = list.into_iter().map(|resource| resource.name).collect();
            let _ = resources_tx.send(AppEvent::Resources(names)).await;
        }
    });
}

const RECONNECT_BASE_DELAY: Duration = Duration::from_millis(500);
const RECONNECT_MAX_DELAY: Duration = Duration::from_secs(15);

fn reconnect_backoff(attempt: u32) -> Duration {
    let scale = 2u64.saturating_pow(attempt.min(10));
    RECONNECT_BASE_DELAY
        .saturating_mul(scale as u32)
        .min(RECONNECT_MAX_DELAY)
}

pub fn spawn_client(client: Client, tx: Sender<AppEvent>) {
    let boot = client.clone();
    let boot_tx = tx.clone();
    tokio::spawn(async move {
        if let Ok(sessions) = boot.list_sessions().await {
            let _ = boot_tx.send(AppEvent::Sessions(sessions)).await;
        }
    });

    reload_catalog(client.clone(), tx.clone());

    tokio::spawn(async move {
        let mut attempt: u32 = 0;
        loop {
            let _ = tx.send(AppEvent::Conn(ConnState::Connecting)).await;
            if let Ok(mut stream) = client.events().await {
                attempt = 0;
                let _ = tx.send(AppEvent::Conn(ConnState::Connected)).await;
                while let Some(item) = stream.next().await {
                    match item {
                        Ok(event) => {
                            if tx.send(AppEvent::Server(event)).await.is_err() {
                                return;
                            }
                        }
                        Err(_) => break,
                    }
                }
            }
            let _ = tx.send(AppEvent::Conn(ConnState::Disconnected)).await;
            tokio::time::sleep(reconnect_backoff(attempt)).await;
            attempt = attempt.saturating_add(1);
        }
    });
}

fn expiry_to_report(error: &anyhow::Error, already_reported: bool) -> Option<ExpiryReason> {
    if already_reported {
        return None;
    }
    error
        .downcast_ref::<ellmgate_client::SessionExpired>()
        .map(|expired| expired.reason)
}

fn global_event(event: &EngineEvent) -> Option<AppEvent> {
    match event {
        EngineEvent::SignInExpired(expired) => Some(AppEvent::RuntimeSessionExpired(
            ellmgate_client::session_expired_event(expired).reason,
        )),
        EngineEvent::UsageStatusChanged(status) => Some(match UsageBlock::from_status(status) {
            Some(block) => AppEvent::UsageBlocked(block),
            None => AppEvent::UsageUnblocked,
        }),
        event if crate::turn_refusal::invalidates_catalog(event) => {
            Some(AppEvent::CatalogInvalidated)
        }
        _ => None,
    }
}

pub fn spawn_global_events(client: Client, tx: Sender<AppEvent>) {
    tokio::spawn(async move {
        let mut attempt: u32 = 0;
        let mut expiry_reported = false;
        loop {
            let opened = client.events_global().await;
            if let Err(error) = &opened
                && let Some(reason) = expiry_to_report(error, expiry_reported)
            {
                expiry_reported = true;
                if tx
                    .send(AppEvent::RuntimeSessionExpired(reason))
                    .await
                    .is_err()
                {
                    return;
                }
            }
            if let Ok(mut stream) = opened {
                attempt = 0;
                expiry_reported = false;
                while let Some(item) = stream.next().await {
                    let Ok(event) = item else {
                        break;
                    };
                    let Some(next) = global_event(&event) else {
                        continue;
                    };
                    if tx.send(next).await.is_err() {
                        return;
                    }
                }
            }
            tokio::time::sleep(reconnect_backoff(attempt)).await;
            attempt = attempt.saturating_add(1);
        }
    });
}

#[cfg(test)]
mod stream_expiry_tests {
    use super::*;
    use ellmgate_client::SessionExpired;

    fn expired(reason: ExpiryReason) -> anyhow::Error {
        anyhow::Error::new(SessionExpired { reason })
    }

    #[test]
    fn a_session_expired_refusal_is_reported_with_its_reason() {
        assert_eq!(
            expiry_to_report(&expired(ExpiryReason::Idle), false),
            Some(ExpiryReason::Idle)
        );
    }

    #[test]
    fn an_expiry_already_reported_during_this_outage_is_not_reported_again() {
        assert_eq!(expiry_to_report(&expired(ExpiryReason::Idle), true), None);
    }

    #[test]
    fn other_connection_failures_are_not_reported_as_an_expiry() {
        assert_eq!(
            expiry_to_report(&anyhow::anyhow!("connection refused"), false),
            None
        );
    }
}

#[cfg(test)]
mod reconnect_backoff_tests {
    use super::*;

    #[test]
    fn the_first_retry_uses_the_base_delay() {
        assert_eq!(reconnect_backoff(0), RECONNECT_BASE_DELAY);
    }

    #[test]
    fn each_consecutive_failure_doubles_the_delay() {
        assert_eq!(reconnect_backoff(1), Duration::from_secs(1));
        assert_eq!(reconnect_backoff(2), Duration::from_secs(2));
        assert_eq!(reconnect_backoff(3), Duration::from_secs(4));
    }

    #[test]
    fn a_long_outage_caps_out_instead_of_growing_forever() {
        assert_eq!(reconnect_backoff(10), RECONNECT_MAX_DELAY);
        assert_eq!(reconnect_backoff(1000), RECONNECT_MAX_DELAY);
    }

    #[test]
    fn no_source_line_in_this_module_can_log_a_launch_url() {
        let markers = [
            format!("{}::", "tracing"),
            format!("{}!", "println"),
            format!("{}!", "eprintln"),
            format!("{}!", "dbg"),
        ];
        let source = include_str!("runtime.rs");
        let mut statement = String::new();
        let mut depth = 0usize;
        for line in source.lines() {
            let trimmed = line.trim();
            if depth == 0 && !markers.iter().any(|marker| trimmed.contains(marker)) {
                continue;
            }
            statement.push_str(trimmed);
            let opened = depth + trimmed.matches('(').count();
            depth = opened.saturating_sub(trimmed.matches(')').count());
            if depth > 0 {
                continue;
            }
            assert!(
                !statement.contains("launch") && !statement.contains("url"),
                "a launch url must never reach a log statement: {statement}"
            );
            statement.clear();
        }
    }

    #[test]
    fn the_launch_url_is_read_only_to_hand_it_to_a_browser() {
        let reader = format!(".{}_url()", "launch");
        let opener = format!("open_{}(", "url");
        let source = include_str!("runtime.rs");
        let mut readers = 0;
        for line in source.lines() {
            if !line.contains(&reader) {
                continue;
            }
            readers += 1;
            assert!(
                line.contains(&opener),
                "the launch url may only be handed to the browser: {line}"
            );
        }
        assert_eq!(readers, 1, "the launch url is read exactly once");
    }
}
