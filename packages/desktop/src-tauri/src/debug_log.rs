use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use ellmgate_platform_log::{ManagedLevel, ManagedLogging, Retention, SizedRoller};
use serde::{Deserialize, Serialize};

const LOG_FILE: &str = "enterprise-auth.log";
const MAX_MESSAGE_CHARS: usize = 4096;
const RETENTION: Retention = Retention {
    max_file_bytes: 2 * 1024 * 1024,
    max_rotated_files: 2,
    max_age: Duration::from_secs(14 * 24 * 60 * 60),
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum DebugLogLevel {
    Error,
    Warn,
    Info,
    Debug,
}

impl DebugLogLevel {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Error => "error",
            Self::Warn => "warn",
            Self::Info => "info",
            Self::Debug => "debug",
        }
    }

    const fn managed(self) -> ManagedLevel {
        match self {
            Self::Error => ManagedLevel::Error,
            Self::Warn => ManagedLevel::Warn,
            Self::Info => ManagedLevel::Info,
            Self::Debug => ManagedLevel::Debug,
        }
    }
}

static LOG_DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
static ROLLER: OnceLock<Option<SizedRoller>> = OnceLock::new();

pub(crate) fn record_log_dir(guard: &ellmgate_platform_log::LogGuard) {
    let _ = LOG_DIR.set(guard.log_file.as_ref().map(|_| guard.log_dir.clone()));
}

fn is_format_or_separator(character: char) -> bool {
    matches!(
        character,
        '\u{00AD}'
            | '\u{0600}'..='\u{0605}'
            | '\u{061C}'
            | '\u{06DD}'
            | '\u{070F}'
            | '\u{0890}'..='\u{0891}'
            | '\u{08E2}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{110BD}'
            | '\u{110CD}'
            | '\u{13430}'..='\u{1343F}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

pub(crate) fn neutralised(message: &str) -> String {
    message
        .chars()
        .take(MAX_MESSAGE_CHARS)
        .map(|character| {
            if character.is_control() || is_format_or_separator(character) {
                ' '
            } else {
                character
            }
        })
        .collect()
}

fn timestamped(level: DebugLogLevel, message: &str) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    let redacted = ellmgate_platform_log::redaction::redact_text(&neutralised(message));
    format!(
        "[{}.{:03}] [{}] {redacted}\n",
        now.as_secs(),
        now.subsec_millis(),
        level.as_str()
    )
}

pub(crate) fn append_debug_line(
    roller: &SizedRoller,
    level: DebugLogLevel,
    message: &str,
) -> Result<(), String> {
    roller
        .append(timestamped(level, message).as_bytes())
        .map(|_| ())
        .map_err(|error| format!("Failed to write debug log: {}", error.kind()))
}

pub(crate) fn open_roller(logs_dir: &Path) -> Result<SizedRoller, String> {
    SizedRoller::open(logs_dir, LOG_FILE, RETENTION)
        .map_err(|error| format!("Failed to open debug log: {}", error.kind()))
}

fn roller() -> Option<&'static SizedRoller> {
    ROLLER
        .get_or_init(|| {
            LOG_DIR
                .get()
                .cloned()
                .flatten()
                .and_then(|dir| open_roller(&dir).ok())
        })
        .as_ref()
}

#[tauri::command]
#[specta::specta]
pub fn write_debug_log(
    level: DebugLogLevel,
    message: String,
) -> Result<(), crate::ipc_error::IpcError> {
    let unavailable = crate::ipc_error::IpcErrorCode::LogUnavailable;
    let roller = roller().ok_or_else(|| crate::ipc_error::IpcError::from(unavailable))?;
    append_debug_line(roller, level, &message)
        .map_err(crate::ipc_error::IpcError::because(unavailable))
}

pub(crate) fn managed_logging(
    level: Option<DebugLogLevel>,
    debug_until: Option<&str>,
) -> Option<ManagedLogging> {
    level.map(|level| ManagedLogging {
        level: level.managed(),
        debug_until: debug_until.and_then(ellmgate_platform_log::parse_utc_timestamp),
    })
}

pub(crate) const EFFECTIVE_SETTINGS_PATH: &str = "/api/v1/settings/effective";
const MIN_REFRESH_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Deserialize)]
struct EffectiveSettingsReply {
    data: EffectiveLogging,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EffectiveLogging {
    #[serde(default)]
    logging: Option<ellmgate_engine_api::settings::ManagedLogging>,
}

const fn engine_level(level: ellmgate_engine_api::settings::LogLevel) -> DebugLogLevel {
    use ellmgate_engine_api::settings::LogLevel;
    match level {
        LogLevel::Error => DebugLogLevel::Error,
        LogLevel::Warn => DebugLogLevel::Warn,
        LogLevel::Info => DebugLogLevel::Info,
        LogLevel::Debug => DebugLogLevel::Debug,
    }
}

pub(crate) fn desktop_logging(body: &[u8]) -> Option<Option<ManagedLogging>> {
    let reply: EffectiveSettingsReply = serde_json::from_slice(body).ok()?;
    Some(reply.data.logging.and_then(|logging| {
        let level = logging.level_for(ellmgate_engine_api::settings::LoggingComponent::Desktop);
        managed_logging(Some(engine_level(level)), logging.debug_until.as_deref())
    }))
}

async fn read_engine_logging(app: &tauri::AppHandle) -> Option<Option<ManagedLogging>> {
    let endpoint = crate::enrollment::ready_endpoint(app).await.ok()?;
    let client = crate::enrollment::engine_client().ok()?;
    let response = endpoint
        .request(&client, reqwest::Method::GET, EFFECTIVE_SETTINGS_PATH)
        .ok()?
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    desktop_logging(&response.bytes().await.ok()?)
}

pub(crate) fn refresh_due(last: &std::sync::Mutex<Option<std::time::Instant>>) -> bool {
    let now = std::time::Instant::now();
    let mut last = last
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if last.is_some_and(|previous| now.saturating_duration_since(previous) < MIN_REFRESH_INTERVAL) {
        return false;
    }
    *last = Some(now);
    true
}

pub(crate) async fn refresh_from_engine(app: &tauri::AppHandle) {
    static LAST: std::sync::Mutex<Option<std::time::Instant>> = std::sync::Mutex::new(None);
    if !refresh_due(&LAST) {
        return;
    }
    match read_engine_logging(app).await {
        Some(managed) => {
            ellmgate_platform_log::apply_managed_level(managed);
        }
        None => tracing::debug!(
            "the engine's managed log level could not be read; the last level stays"
        ),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn refresh_managed_log_level(app: tauri::AppHandle) {
    refresh_from_engine(&app).await;
}

#[cfg(test)]
#[path = "debug_log_tests.rs"]
mod tests;
