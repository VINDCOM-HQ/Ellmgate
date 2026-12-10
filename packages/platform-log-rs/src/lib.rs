pub mod background;
mod dirs;
pub mod hygiene;
pub mod level;
mod redact;
pub mod redaction;
pub mod roller;
#[cfg(feature = "http-sink")]
pub mod ship;
mod utc;

pub use dirs::{logs_dir, logs_dir_for};
pub use level::{
    parse_utc_timestamp, reloadable_filter, Applied, LevelHandle, ManagedLevel, ManagedLogging,
};
pub use redact::RedactingMakeWriter;
pub use redaction::{install_redactor, SecretRedactor};
pub use roller::{Retention, SizedRoller};

use std::path::PathBuf;
use std::sync::OnceLock;

use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::{EnvFilter, Layer, Registry};

#[derive(Clone, Copy)]
pub enum LogDest {
    FileOnly,
    FileAndStdout,
    StderrOnly,
    StdoutOnly,
}

impl LogDest {
    fn writes_file(self) -> bool {
        !matches!(self, Self::StdoutOnly)
    }

    fn console_ansi(self, no_color: Option<&str>) -> bool {
        !matches!(self, Self::StdoutOnly) && no_color.is_none_or(str::is_empty)
    }
}

pub struct InitOpts {
    pub dest: LogDest,
    pub level: Option<String>,
    pub client_log_dir: Option<PathBuf>,
    pub log_file_refused: bool,
    #[cfg(feature = "http-sink")]
    pub shipper: Option<ship::LogShipper>,
}

impl Default for InitOpts {
    fn default() -> Self {
        Self::new(LogDest::FileAndStdout)
    }
}

impl InitOpts {
    pub fn new(dest: LogDest) -> Self {
        Self {
            dest,
            level: None,
            client_log_dir: None,
            log_file_refused: false,
            #[cfg(feature = "http-sink")]
            shipper: None,
        }
    }

    pub fn with_client_log_dir(self, client_log_dir: Option<PathBuf>) -> Self {
        Self {
            client_log_dir,
            ..self
        }
    }

    pub fn for_client(self, chosen: Option<PathBuf>) -> Self {
        Self {
            log_file_refused: chosen.is_none(),
            client_log_dir: chosen,
            ..self
        }
    }

    #[cfg(feature = "http-sink")]
    pub fn with_shipper(self, shipper: ship::LogShipper) -> Self {
        Self {
            shipper: Some(shipper),
            ..self
        }
    }
}

pub struct LogGuard {
    pub log_dir: PathBuf,
    pub log_file: Option<PathBuf>,
    pub level: LevelHandle,
    writers: Vec<background::BackgroundFlush>,
}

impl LogGuard {
    pub fn flush(&self) -> bool {
        self.writers
            .iter()
            .all(|writer| writer.flush(background::FLUSH_WAIT))
    }
}

impl Drop for LogGuard {
    fn drop(&mut self) {
        let _ = self.flush();
    }
}

fn nonempty_env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|value| !value.is_empty())
}

fn default_level() -> &'static str {
    if cfg!(debug_assertions) {
        "debug"
    } else {
        "info"
    }
}

fn log_directive(
    level: Option<&str>,
    release_client: bool,
    ellmgate_log: Option<String>,
    rust_log: Option<String>,
) -> String {
    let from_environment = (!release_client)
        .then(|| ellmgate_log.or(rust_log))
        .flatten();
    level
        .map(str::to_string)
        .or(from_environment)
        .unwrap_or_else(|| default_level().to_string())
}

fn honours_managed(release_client: bool, environment_override: bool) -> bool {
    release_client || !environment_override
}

fn valid_directive(directive: String) -> String {
    if EnvFilter::try_new(&directive).is_ok() {
        directive
    } else {
        default_level().to_string()
    }
}

static ACTIVE_LEVEL: OnceLock<LevelHandle> = OnceLock::new();

#[must_use]
pub fn active_level() -> LevelHandle {
    ACTIVE_LEVEL
        .get()
        .cloned()
        .unwrap_or_else(LevelHandle::inert)
}

pub fn set_active_level(level: LevelHandle) -> bool {
    ACTIVE_LEVEL.set(level).is_ok()
}

pub fn apply_managed_level(managed: Option<ManagedLogging>) -> Applied {
    active_level().apply(managed)
}

type BoxedLayer = Box<dyn Layer<Registry> + Send + Sync>;

fn queued_layer(
    name: &str,
    ansi: bool,
    sink: impl background::RecordSink,
    writers: &mut Vec<background::BackgroundFlush>,
) -> Option<BoxedLayer> {
    let (writer, flush) = background::spawn(name, sink, background::QUEUED_RECORDS).ok()?;
    writers.push(flush);
    Some(
        tracing_subscriber::fmt::layer()
            .with_ansi(ansi)
            .with_writer(RedactingMakeWriter::new(writer))
            .boxed(),
    )
}

fn console_layer(
    dest: LogDest,
    ansi: bool,
    writers: &mut Vec<background::BackgroundFlush>,
) -> Option<BoxedLayer> {
    match dest {
        LogDest::FileOnly => None,
        LogDest::FileAndStdout | LogDest::StdoutOnly => queued_layer(
            "log-stdout",
            ansi,
            |record: &[u8]| {
                let _ = std::io::Write::write_all(&mut std::io::stdout(), record);
            },
            writers,
        ),
        LogDest::StderrOnly => queued_layer(
            "log-stderr",
            ansi,
            |record: &[u8]| {
                let _ = std::io::Write::write_all(&mut std::io::stderr(), record);
            },
            writers,
        ),
    }
}

pub fn init(service: &str, opts: InitOpts) -> LogGuard {
    let log_dir = dirs::logs_dir_for(opts.client_log_dir.as_deref());
    let file_name = format!("{service}.log");
    let writes_file = opts.dest.writes_file() && !opts.log_file_refused;
    if writes_file {
        let _ = std::fs::create_dir_all(&log_dir);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&log_dir, std::fs::Permissions::from_mode(0o700));
        }
    }

    let roller = writes_file
        .then(|| SizedRoller::open(&log_dir, &file_name, Retention::default()).ok())
        .flatten();
    let mut writers = Vec::new();
    let file_layer: Option<BoxedLayer> = roller.and_then(|roller| {
        queued_layer(
            "log-file",
            false,
            move |record: &[u8]| {
                let _ = roller.append(record);
            },
            &mut writers,
        )
    });
    let writes_file = file_layer.is_some();

    let release_client =
        !cfg!(debug_assertions) && (opts.client_log_dir.is_some() || opts.log_file_refused);
    let ellmgate_log = nonempty_env("ELLMGATE_LOG");
    let rust_log = nonempty_env("RUST_LOG");
    let environment_override = ellmgate_log.is_some() || rust_log.is_some();
    let bootstrap = valid_directive(log_directive(
        opts.level.as_deref(),
        release_client,
        ellmgate_log,
        rust_log,
    ));
    let (filter, level) = level::reloadable_filter(
        &bootstrap,
        honours_managed(release_client, environment_override),
    );

    let ansi = opts
        .dest
        .console_ansi(std::env::var("NO_COLOR").ok().as_deref());
    let local: Vec<BoxedLayer> = file_layer
        .into_iter()
        .chain(console_layer(opts.dest, ansi, &mut writers))
        .collect();

    #[cfg(feature = "http-sink")]
    let ship_layer: Option<BoxedLayer> = opts.shipper.as_ref().map(|shipper| {
        shipper
            .layer()
            .with_filter(tracing::level_filters::LevelFilter::INFO)
            .boxed()
    });
    #[cfg(not(feature = "http-sink"))]
    let ship_layer: Option<BoxedLayer> = None;

    let layers: Vec<BoxedLayer> = std::iter::once(local.with_filter(filter).boxed())
        .chain(ship_layer)
        .collect();
    if tracing_subscriber::registry()
        .with(layers)
        .try_init()
        .is_ok()
    {
        set_active_level(level.clone());
    }

    let log_file = writes_file.then(|| log_dir.join(&file_name));
    LogGuard {
        log_dir,
        log_file,
        level,
        writers,
    }
}

#[cfg(test)]
mod tests {
    use super::{log_directive, LogDest};

    #[test]
    fn a_release_client_never_takes_its_log_level_from_the_environment() {
        let level = log_directive(None, true, Some("off".into()), Some("off".into()));
        assert_ne!(level, "off");
        assert_eq!(
            log_directive(Some("warn"), true, Some("off".into()), None),
            "warn"
        );
    }

    #[test]
    fn the_gateway_and_debug_clients_keep_the_environment_level() {
        assert_eq!(
            log_directive(None, false, Some("trace".into()), None),
            "trace"
        );
        assert_eq!(log_directive(None, false, None, Some("off".into())), "off");
    }

    #[test]
    fn the_environment_turns_the_console_level_off_only_outside_release_clients() {
        assert!(super::honours_managed(true, true));
        assert!(super::honours_managed(true, false));
        assert!(super::honours_managed(false, false));
        assert!(!super::honours_managed(false, true));
    }

    #[test]
    fn an_unparsable_environment_directive_falls_back_to_the_default() {
        assert_eq!(
            super::valid_directive("[[[".to_string()),
            super::default_level()
        );
        assert_eq!(super::valid_directive("warn".to_string()), "warn");
    }

    #[test]
    fn a_refused_client_folder_turns_the_log_file_off() {
        let refused = super::InitOpts::new(LogDest::FileOnly).for_client(None);
        assert!(refused.log_file_refused);
        let chosen = std::path::PathBuf::from("/machine/logs/1000");
        let accepted = super::InitOpts::new(LogDest::FileOnly).for_client(Some(chosen.clone()));
        assert!(!accepted.log_file_refused);
        assert_eq!(accepted.client_log_dir, Some(chosen));
    }

    #[test]
    fn only_stdout_only_skips_the_log_file() {
        assert!(!LogDest::StdoutOnly.writes_file());
        for dest in [
            LogDest::FileOnly,
            LogDest::FileAndStdout,
            LogDest::StderrOnly,
        ] {
            assert!(dest.writes_file());
        }
    }

    #[test]
    fn stdout_only_never_writes_ansi_colour() {
        assert!(!LogDest::StdoutOnly.console_ansi(None));
        assert!(!LogDest::StdoutOnly.console_ansi(Some("")));
    }

    #[test]
    fn no_color_turns_colour_off_for_the_console() {
        for dest in [LogDest::FileAndStdout, LogDest::StderrOnly] {
            assert!(dest.console_ansi(None));
            assert!(dest.console_ansi(Some("")));
            assert!(!dest.console_ansi(Some("1")));
        }
    }
}
