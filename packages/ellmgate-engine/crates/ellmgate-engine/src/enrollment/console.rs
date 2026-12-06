use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::{Mutex, OnceLock};

use serde_json::Value;

use super::console_url::{ConsoleUrlError, normalize_console_url};

pub(crate) const ENROLLMENT_CONFIG_FILE: &str = ".enrollment-config";
const MAX_ENROLLMENT_CONFIG_BYTES: u64 = 64 * 1024;

#[path = "managed_dirs.rs"]
mod managed_dirs;

#[cfg(any(test, feature = "testing"))]
pub(crate) use managed_dirs::is_test_managed_dir;
#[cfg(test)]
pub(crate) use managed_dirs::{ManagedDirScope, carried};
pub(crate) use managed_dirs::{managed_dir, provisioned_dir};

pub(crate) fn is_production() -> bool {
    if !cfg!(debug_assertions) {
        return true;
    }
    let node_env =
        crate::config::development_env("NODE_ENV").is_some_and(|value| value == "production");
    let tls_cert = crate::config::development_env("TLS_CERT").is_some();
    let require_https = crate::config::development_env("ELLMGATE_REQUIRE_HTTPS")
        .is_some_and(|value| value == "true");
    node_env || tls_cert || require_https
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InvalidAdminConsole {
    Url(ConsoleUrlError),
    InsecureScheme,
    EnrollmentConfig,
    MachinePolicy,
}

impl InvalidAdminConsole {
    pub(crate) fn reason(self) -> &'static str {
        match self {
            Self::Url(_) => "invalid-console-url",
            Self::InsecureScheme => "insecure-console-url",
            Self::EnrollmentConfig => "invalid-enrollment-config",
            Self::MachinePolicy => "invalid-machine-policy",
        }
    }

    pub(crate) fn detail(self) -> Option<&'static str> {
        match self {
            Self::Url(error) => Some(error.code()),
            Self::InsecureScheme | Self::EnrollmentConfig | Self::MachinePolicy => None,
        }
    }
}

impl std::fmt::Display for InvalidAdminConsole {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Url(error) => write!(
                f,
                "The configured admin console URL is not valid ({}).",
                error.code()
            ),
            Self::InsecureScheme => {
                f.write_str("The configured admin console URL must use HTTPS in production.")
            }
            Self::MachinePolicy => f.write_str(
                "The machine enrolment policy on this device cannot be used; ask IT to fix it.",
            ),
            Self::EnrollmentConfig => f.write_str(
                "The enrolment configuration on this device could not be read; re-enrol the device.",
            ),
        }
    }
}

impl std::error::Error for InvalidAdminConsole {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdminConsole {
    url: String,
}

impl AdminConsole {
    pub fn parse(raw: &str) -> Result<Self, InvalidAdminConsole> {
        Self::parse_for(raw, is_production())
    }

    fn parse_for(raw: &str, production: bool) -> Result<Self, InvalidAdminConsole> {
        let url = normalize_console_url(raw).map_err(InvalidAdminConsole::Url)?;
        if production && !url.starts_with("https://") {
            return Err(InvalidAdminConsole::InsecureScheme);
        }
        Ok(Self { url })
    }

    pub fn url(&self) -> &str {
        &self.url
    }

    pub(crate) fn host(&self) -> String {
        url::Url::parse(&self.url)
            .ok()
            .and_then(|url| {
                let host = url.host_str()?.to_string();
                Some(match url.port() {
                    Some(port) => format!("{host}:{port}"),
                    None => host,
                })
            })
            .unwrap_or_default()
    }
}

pub(crate) fn read_enrollment_config(dir: &Path) -> Result<Option<Value>, InvalidAdminConsole> {
    let file = match std::fs::File::open(dir.join(ENROLLMENT_CONFIG_FILE)) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(InvalidAdminConsole::EnrollmentConfig),
    };
    let mut raw = String::new();
    file.take(MAX_ENROLLMENT_CONFIG_BYTES + 1)
        .read_to_string(&mut raw)
        .map_err(|_| InvalidAdminConsole::EnrollmentConfig)?;
    if u64::try_from(raw.len()).map_or(true, |length| length > MAX_ENROLLMENT_CONFIG_BYTES) {
        return Err(InvalidAdminConsole::EnrollmentConfig);
    }
    serde_json::from_str(&raw)
        .map(Some)
        .map_err(|_| InvalidAdminConsole::EnrollmentConfig)
}

fn enrolled_console_url(dir: &Path) -> Result<Option<String>, InvalidAdminConsole> {
    let Some(data) = read_enrollment_config(dir)? else {
        return Ok(None);
    };
    match data.get("adminConsoleUrl") {
        Some(Value::String(value)) if !value.trim().is_empty() => {
            Ok(Some(value.trim().to_string()))
        }
        _ => Err(InvalidAdminConsole::EnrollmentConfig),
    }
}

fn configured_console_url() -> Result<Option<String>, InvalidAdminConsole> {
    if let Some(policy) = super::enrolled_console::machine_policy_console()
        .map_err(|_| InvalidAdminConsole::MachinePolicy)?
    {
        return Ok(Some(policy));
    }
    if let Some(enrolled) = managed_dir()
        .map(|dir| enrolled_console_url(&dir))
        .transpose()?
        .flatten()
    {
        return Ok(Some(enrolled));
    }
    let development = crate::config::development_env("ELLMGATE_ADMIN_CONSOLE_URL")
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    Ok(user_or_development_console(
        super::enrolled_console::user_enrolled_console(),
        development,
    ))
}

fn user_or_development_console(
    user_enrolled: Option<String>,
    development: Option<String>,
) -> Option<String> {
    match (user_enrolled, development) {
        (Some(enrolled), Some(development)) => {
            let same = AdminConsole::parse(&development)
                .is_ok_and(|development| development.url() == enrolled);
            if !same && super::acl::first_report(format!("development_console:{development}")) {
                tracing::warn!(
                    event = "admin_console_config",
                    outcome = "development_override_ignored",
                    "ELLMGATE_ADMIN_CONSOLE_URL names a different admin console than the one this device is enrolled with, so the enrolled console is used; unenrol the device to use another console"
                );
            }
            Some(enrolled)
        }
        (enrolled, development) => enrolled.or(development),
    }
}

pub(crate) fn resolve_admin_console() -> Result<Option<AdminConsole>, InvalidAdminConsole> {
    configured_console_url()?
        .map(|raw| AdminConsole::parse(&raw))
        .transpose()
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) enum ConsoleConsumer {
    Audit,
    ConfigStream,
    LogShipping,
    SessionExport,
    WebCategoryPacks,
}

impl ConsoleConsumer {
    fn as_str(self) -> &'static str {
        match self {
            Self::Audit => "audit",
            Self::ConfigStream => "config_stream",
            Self::LogShipping => "log_shipping",
            Self::SessionExport => "session_export",
            Self::WebCategoryPacks => "web_category_packs",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum ConsoleHealth {
    Usable,
    Unconfigured,
    Invalid(InvalidAdminConsole),
}

impl ConsoleHealth {
    fn of(resolved: &Result<Option<AdminConsole>, InvalidAdminConsole>) -> Self {
        match resolved {
            Ok(Some(_)) => Self::Usable,
            Ok(None) => Self::Unconfigured,
            Err(error) => Self::Invalid(*error),
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
enum HealthChange {
    BecameInvalid(InvalidAdminConsole),
    Recovered,
}

#[derive(Default)]
struct ConsoleHealthLog(HashMap<ConsoleConsumer, ConsoleHealth>);

impl ConsoleHealthLog {
    fn observe(
        &mut self,
        consumer: ConsoleConsumer,
        health: ConsoleHealth,
    ) -> Option<HealthChange> {
        let previous = self.0.insert(consumer, health);
        match (previous, health) {
            (Some(previous), next) if previous == next => None,
            (_, ConsoleHealth::Invalid(error)) => Some(HealthChange::BecameInvalid(error)),
            (Some(ConsoleHealth::Invalid(_)), _) => Some(HealthChange::Recovered),
            _ => None,
        }
    }
}

fn report_health(consumer: ConsoleConsumer, health: ConsoleHealth) {
    static LOG: OnceLock<Mutex<ConsoleHealthLog>> = OnceLock::new();
    let change = LOG
        .get_or_init(|| Mutex::new(ConsoleHealthLog::default()))
        .lock()
        .ok()
        .and_then(|mut log| log.observe(consumer, health));
    match change {
        Some(HealthChange::BecameInvalid(error)) => tracing::warn!(
            event = "admin_console_config",
            outcome = "invalid",
            consumer = consumer.as_str(),
            reason = error.reason(),
            detail = error.detail().unwrap_or("none"),
            "the configured admin console is not usable; retrying until the configuration is valid"
        ),
        Some(HealthChange::Recovered) => tracing::info!(
            event = "admin_console_config",
            outcome = "recovered",
            consumer = consumer.as_str(),
            "the configured admin console is usable again"
        ),
        None => {}
    }
}

pub(crate) fn resolve_admin_console_for(
    consumer: ConsoleConsumer,
) -> Result<Option<AdminConsole>, InvalidAdminConsole> {
    let resolved = resolve_admin_console();
    report_health(consumer, ConsoleHealth::of(&resolved));
    resolved
}

pub(crate) fn console_url_for(consumer: ConsoleConsumer) -> Option<String> {
    resolve_admin_console_for(consumer)
        .ok()
        .flatten()
        .map(|console| console.url)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    struct ManagedDir {
        root: PathBuf,
        _managed: crate::enrollment::console::ManagedDirScope,
        _guard: std::sync::MutexGuard<'static, ()>,
    }

    impl ManagedDir {
        fn with_enrollment(label: &str, contents: &str) -> Self {
            let guard = crate::config_get::managed_config_test_lock()
                .lock()
                .unwrap_or_else(std::sync::PoisonError::into_inner);
            let root = std::env::temp_dir().join(format!(
                "ellmgate-console-{label}-{}-{}",
                std::process::id(),
                crate::clock::now_ms()
            ));
            std::fs::create_dir_all(&root).expect("managed dir");
            std::fs::write(root.join(ENROLLMENT_CONFIG_FILE), contents).expect("enrollment");
            let managed_scope = crate::enrollment::console::ManagedDirScope::enter(&root);
            Self {
                root,
                _managed: managed_scope,
                _guard: guard,
            }
        }
    }

    impl Drop for ManagedDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn machine_policy_outranks_every_other_console_source_and_fails_closed() {
        let managed = ManagedDir::with_enrollment(
            "policy-precedence",
            r#"{"adminConsoleUrl":"https://enrolled.example.com"}"#,
        );
        super::super::enrolled_console::use_test_policy_console(Ok(Some(String::from(
            "https://policy.example.com",
        ))));
        let resolved = resolve_admin_console();
        super::super::enrolled_console::use_test_policy_console(Err(
            super::super::enrolled_console::UnusablePolicy,
        ));
        let unusable = resolve_admin_console();
        super::super::enrolled_console::use_test_policy_console(Ok(None));
        let without_policy = resolve_admin_console();
        drop(managed);
        assert_eq!(
            resolved.expect("console").expect("configured").url(),
            "https://policy.example.com"
        );
        assert_eq!(unusable, Err(InvalidAdminConsole::MachinePolicy));
        assert_eq!(
            InvalidAdminConsole::MachinePolicy.reason(),
            "invalid-machine-policy"
        );
        assert_eq!(
            without_policy.expect("console").expect("configured").url(),
            "https://enrolled.example.com"
        );
    }

    #[test]
    fn a_user_enrolment_outranks_the_development_console_override() {
        let enrolled = Some(String::from("http://localhost:5000"));
        let development = Some(String::from("http://127.0.0.1:5000"));
        assert_eq!(
            user_or_development_console(enrolled.clone(), development.clone()),
            enrolled
        );
        assert_eq!(
            user_or_development_console(None, development.clone()),
            development
        );
        assert_eq!(
            user_or_development_console(enrolled.clone(), None),
            enrolled
        );
        assert_eq!(user_or_development_console(None, None), None);
        assert_eq!(
            user_or_development_console(
                Some(String::from("http://localhost:5000")),
                Some(String::from("HTTP://LOCALHOST:5000/"))
            ),
            Some(String::from("http://localhost:5000"))
        );
    }

    #[test]
    fn a_console_host_is_its_canonical_host_and_explicit_port() {
        let plain = AdminConsole::parse_for("HTTPS://Console.Example.com:443/Tenant", false)
            .expect("console");
        assert_eq!(plain.host(), "console.example.com");
        let ported =
            AdminConsole::parse_for("https://console.example.com:8443", false).expect("console");
        assert_eq!(ported.host(), "console.example.com:8443");
        let idn = AdminConsole::parse_for("https://bücher.example", false).expect("console");
        assert_eq!(idn.host(), "xn--bcher-kva.example");
    }

    #[test]
    fn an_invalid_console_url_is_reported_with_its_reason() {
        assert_eq!(
            AdminConsole::parse_for("https://admin@console.example.com", false),
            Err(InvalidAdminConsole::Url(ConsoleUrlError::Userinfo))
        );
        assert_eq!(
            AdminConsole::parse_for("http://console.example.com", true),
            Err(InvalidAdminConsole::InsecureScheme)
        );
        assert!(AdminConsole::parse_for("http://console.example.com", false).is_ok());
        assert!(
            InvalidAdminConsole::Url(ConsoleUrlError::Query)
                .to_string()
                .contains("not valid (query)")
        );
    }

    #[test]
    fn an_enrolled_console_resolves_to_its_canonical_url() {
        let _managed = ManagedDir::with_enrollment(
            "canonical",
            r#"{"adminConsoleUrl":"https://Console.Example.com:443/"}"#,
        );
        assert_eq!(
            resolve_admin_console().map(|console| console.map(|console| console.url)),
            Ok(Some(String::from("https://console.example.com")))
        );
        assert_eq!(
            console_url_for(ConsoleConsumer::Audit).as_deref(),
            Some("https://console.example.com")
        );
    }

    #[test]
    fn a_consumer_logs_an_invalid_console_once_and_again_when_it_recovers() {
        let invalid = ConsoleHealth::Invalid(InvalidAdminConsole::EnrollmentConfig);
        let mut seen = ConsoleHealthLog::default();
        assert_eq!(
            seen.observe(ConsoleConsumer::Audit, invalid),
            Some(HealthChange::BecameInvalid(
                InvalidAdminConsole::EnrollmentConfig
            ))
        );
        assert_eq!(seen.observe(ConsoleConsumer::Audit, invalid), None);
        assert_eq!(
            seen.observe(ConsoleConsumer::LogShipping, invalid),
            Some(HealthChange::BecameInvalid(
                InvalidAdminConsole::EnrollmentConfig
            ))
        );
        let other = ConsoleHealth::Invalid(InvalidAdminConsole::Url(ConsoleUrlError::Query));
        assert_eq!(
            seen.observe(ConsoleConsumer::Audit, other),
            Some(HealthChange::BecameInvalid(InvalidAdminConsole::Url(
                ConsoleUrlError::Query
            )))
        );
        assert_eq!(
            seen.observe(ConsoleConsumer::Audit, ConsoleHealth::Usable),
            Some(HealthChange::Recovered)
        );
        assert_eq!(
            seen.observe(ConsoleConsumer::Audit, ConsoleHealth::Usable),
            None
        );
        assert_eq!(
            seen.observe(ConsoleConsumer::ConfigStream, ConsoleHealth::Unconfigured),
            None
        );
    }

    #[test]
    fn invalid_console_reasons_have_stable_codes() {
        assert_eq!(
            InvalidAdminConsole::Url(ConsoleUrlError::Userinfo).reason(),
            "invalid-console-url"
        );
        assert_eq!(
            InvalidAdminConsole::InsecureScheme.reason(),
            "insecure-console-url"
        );
        assert_eq!(
            InvalidAdminConsole::EnrollmentConfig.reason(),
            "invalid-enrollment-config"
        );
        assert_eq!(
            InvalidAdminConsole::Url(ConsoleUrlError::Userinfo).detail(),
            Some("userinfo")
        );
        assert_eq!(InvalidAdminConsole::EnrollmentConfig.detail(), None);
    }

    #[test]
    fn a_consumer_recovers_when_the_enrolment_config_becomes_valid_without_a_restart() {
        let managed = ManagedDir::with_enrollment("recovers", "{not json");
        assert_eq!(console_url_for(ConsoleConsumer::WebCategoryPacks), None);
        assert_eq!(
            ConsoleHealth::of(&resolve_admin_console()),
            ConsoleHealth::Invalid(InvalidAdminConsole::EnrollmentConfig)
        );
        std::fs::write(
            managed.root.join(ENROLLMENT_CONFIG_FILE),
            r#"{"adminConsoleUrl":"https://console.example.com"}"#,
        )
        .expect("repair");
        assert_eq!(
            console_url_for(ConsoleConsumer::WebCategoryPacks).as_deref(),
            Some("https://console.example.com")
        );
        assert_eq!(
            ConsoleHealth::of(&resolve_admin_console()),
            ConsoleHealth::Usable
        );
    }

    #[test]
    fn an_invalid_enrolled_console_fails_closed_instead_of_looking_unconfigured() {
        let _managed = ManagedDir::with_enrollment(
            "invalid",
            r#"{"adminConsoleUrl":"https://console.example.com/?tenant=1"}"#,
        );
        assert_eq!(
            resolve_admin_console(),
            Err(InvalidAdminConsole::Url(ConsoleUrlError::Query))
        );
        assert_eq!(console_url_for(ConsoleConsumer::SessionExport), None);
    }

    #[test]
    fn an_unusable_enrollment_config_fails_closed_instead_of_looking_unconfigured() {
        let body = r#"{"adminConsoleUrl":"https://console.example.com"}"#;
        let padding = " ".repeat(usize::try_from(MAX_ENROLLMENT_CONFIG_BYTES).unwrap_or(0));
        for contents in [
            format!("{body}{padding}"),
            String::from("{not json"),
            String::from(r#"{"configSigningPublicKey":null}"#),
            String::from(r#"{"adminConsoleUrl":7}"#),
            String::from(r#"{"adminConsoleUrl":"  "}"#),
        ] {
            let managed = ManagedDir::with_enrollment("unusable", &contents);
            assert_eq!(
                resolve_admin_console(),
                Err(InvalidAdminConsole::EnrollmentConfig),
                "{}",
                contents.chars().take(40).collect::<String>()
            );
            assert!(enrolled_console_url(&managed.root).is_err());
        }
        let managed = ManagedDir::with_enrollment("usable", body);
        assert!(matches!(read_enrollment_config(&managed.root), Ok(Some(_))));
        std::fs::remove_file(managed.root.join(ENROLLMENT_CONFIG_FILE)).expect("remove");
        assert_eq!(read_enrollment_config(&managed.root), Ok(None));
        assert!(
            InvalidAdminConsole::EnrollmentConfig
                .to_string()
                .contains("enrolment configuration")
        );
    }
}
