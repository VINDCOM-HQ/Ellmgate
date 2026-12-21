use std::net::SocketAddr;
use std::str::FromStr;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use base64::Engine;
use gateway_core::auth::{
    ENV_OIDC_CLAIM_TENANT_ID, ENV_OIDC_CLAIM_USER_ID, ENV_OIDC_TENANT_DIRECTORY_ID,
    IdentityClaimConfig,
};
use ipnet::IpNet;
use secrecy::SecretString;

use crate::admin::ModelInfo;
use crate::session_title;
use crate::trusted_issuers::registry::AccessTokenProfile;
use crate::trusted_issuers::source::TrustVerification;

#[path = "config_cors.rs"]
mod cors_origins;
#[path = "config_transport.rs"]
mod transport;

pub use cors_origins::{CORS_ALLOWED_ORIGINS_ENV, parse_cors_allowed_origins, parse_cors_origin};
pub use transport::{
    ALLOW_INSECURE_OIDC_ENV, ALLOW_PLAINTEXT_CONSOLE_URL_ENV, ConsoleTransport, TransportFlags,
    console_transport_from, is_internal_host, validate_external_url,
};

#[derive(Debug, Clone)]
pub struct Config {
    pub bind_addr: SocketAddr,
    pub metrics_bind_addr: SocketAddr,
    pub database_url: SecretString,
    pub redis_url: SecretString,
    pub admin_console_url: String,
    pub gateway_to_console_token: SecretString,
    pub console_to_gateway_token: SecretString,
    pub oidc: OidcConfig,
    pub trust_mode: TrustMode,
    pub trust_sync_interval: Duration,
    pub trust_verification: TrustVerification,
    pub encryption_key: SecretString,
    pub cors_allowed_origins: Vec<String>,
    pub log_level: String,
    pub max_streams_per_pod: u32,
    pub trusted_proxy_cidrs: Vec<IpNet>,
    pub rate_limit_fail_open: bool,
    pub requests_per_user_per_minute: u32,
    pub requests_per_tenant_per_minute: u32,
    pub chat_per_user_per_minute: u32,
    pub chat_per_tenant_per_minute: u32,
    pub bytes_per_user_per_minute: u64,
    pub bytes_per_tenant_per_minute: u64,
    pub db_pool_size: u32,
    pub admin_status_cache_ttl_sec: u64,
    pub allow_insecure_oidc: bool,
    pub console_transport: ConsoleTransport,
    pub allow_superuser_db: bool,
    pub title_model: Option<ModelInfo>,
    pub web_search_url: Option<String>,
    pub(crate) web_search_transport: crate::web::searxng::SearchTransport,
    pub web_category_pack_dir: Option<std::path::PathBuf>,
    pub device_refusal_audit_max_windows: usize,
    pub outbound: crate::outbound::OutboundNetwork,
}

pub const COMMUNITY_TOKEN_AUDIENCE: &str = "ellmgate-gateway";

const TRUST_SYNC_INTERVAL_ENV: &str = "GATEWAY_TRUST_SYNC_INTERVAL_SECS";
pub const DEVICE_REFUSAL_AUDIT_MAX_WINDOWS_ENV: &str = "GATEWAY_DEVICE_REFUSAL_AUDIT_MAX_WINDOWS";
const TRUST_ANCHOR_ENV: &str = "GATEWAY_CONFIG_TRUST_ANCHOR";
const ALLOW_UNSIGNED_TRUST_ENV: &str = "GATEWAY_ALLOW_UNSIGNED_TRUST";
const ALLOW_NO_AUDIENCE_ENV: &str = "GATEWAY_OIDC_ALLOW_NO_AUDIENCE";
const ALLOW_NO_ISSUER_ENV: &str = "GATEWAY_OIDC_ALLOW_NO_ISSUER";
const ALLOW_SUPERUSER_DB_ENV: &str = "GATEWAY_ALLOW_SUPERUSER_DB";
const RELEASE_BUILD: bool = !cfg!(debug_assertions);
const DEFAULT_TRUST_SYNC_SECS: u64 = 30;
const MIN_TRUST_SYNC_SECS: u64 = 10;
const MAX_TRUST_SYNC_SECS: u64 = 300;
const STATIC_ONLY_SETTINGS: &[&str] = &[
    "GATEWAY_OIDC_AUDIENCE",
    "GATEWAY_OIDC_ADDITIONAL_AUDIENCES",
    ENV_OIDC_CLAIM_USER_ID,
    ENV_OIDC_CLAIM_TENANT_ID,
    ENV_OIDC_TENANT_DIRECTORY_ID,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustMode {
    Managed,
    Static,
}

#[must_use]
pub fn trust_mode_from(issuer: Option<&str>, discovery_url: Option<&str>) -> TrustMode {
    let pinned = |value: Option<&str>| value.is_some_and(|raw| !raw.trim().is_empty());
    if pinned(issuer) || pinned(discovery_url) {
        TrustMode::Static
    } else {
        TrustMode::Managed
    }
}

pub fn trust_verification_from(
    anchor: Option<&str>,
    allow_unsigned: bool,
    allow_insecure_oidc: bool,
    release_build: bool,
) -> Result<TrustVerification> {
    match anchor.map(str::trim).filter(|raw| !raw.is_empty()) {
        Some(raw) => crate::trusted_issuers::signature::parse_anchor(raw)
            .map(TrustVerification::Pinned)
            .ok_or_else(|| {
                anyhow!("{TRUST_ANCHOR_ENV} is not a valid config signing key pin (expected kid:publicKey)")
            }),
        None if allow_unsigned && release_build => Err(anyhow!(
            "{ALLOW_UNSIGNED_TRUST_ENV} is a development switch and release builds refuse it; set {TRUST_ANCHOR_ENV} instead"
        )),
        None if allow_unsigned && allow_insecure_oidc => Ok(TrustVerification::Unsigned),
        None if allow_unsigned => Err(anyhow!(
            "{ALLOW_UNSIGNED_TRUST_ENV} is only honoured in debug builds for local development together with {ALLOW_INSECURE_OIDC_ENV}=true; set {TRUST_ANCHOR_ENV} instead"
        )),
        None => Err(anyhow!(
            "{TRUST_ANCHOR_ENV} is required: copy the config signing key pin from the admin console (Settings > Config signing > Copy pin value) so the gateway only trusts identity settings the console signed. For local development only, set {ALLOW_UNSIGNED_TRUST_ENV}=true instead."
        )),
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DevSecuritySwitches {
    pub allow_no_audience: bool,
    pub allow_no_issuer: bool,
    pub allow_superuser_db: bool,
}

impl DevSecuritySwitches {
    fn requested_names(self) -> Vec<&'static str> {
        [
            (self.allow_no_audience, ALLOW_NO_AUDIENCE_ENV),
            (self.allow_no_issuer, ALLOW_NO_ISSUER_ENV),
            (self.allow_superuser_db, ALLOW_SUPERUSER_DB_ENV),
        ]
        .into_iter()
        .filter_map(|(requested, name)| requested.then_some(name))
        .collect()
    }
}

pub fn dev_security_switches_from(
    requested: DevSecuritySwitches,
    release_build: bool,
) -> Result<DevSecuritySwitches> {
    let refused = requested.requested_names();
    if !release_build || refused.is_empty() {
        return Ok(requested);
    }
    Err(anyhow!(
        "{} disables a core security control and is only honoured in debug builds for local development; remove it from this release deployment",
        refused.join(", ")
    ))
}

pub fn validate_entitlement_settings(
    lookup: impl Fn(&'static str) -> Option<String>,
) -> Result<()> {
    gateway_core::entitlement::EntitlementConfig::from_lookup(lookup)
        .map(|_| ())
        .map_err(|error| anyhow!("{error}"))
}

#[must_use]
pub fn parse_trust_sync_interval(raw: Option<&str>) -> Duration {
    let seconds = raw
        .and_then(|value| value.trim().parse::<u64>().ok())
        .unwrap_or(DEFAULT_TRUST_SYNC_SECS)
        .clamp(MIN_TRUST_SYNC_SECS, MAX_TRUST_SYNC_SECS);
    Duration::from_secs(seconds)
}

#[must_use]
pub fn ignored_static_settings(
    lookup: impl Fn(&'static str) -> Option<String>,
) -> Vec<&'static str> {
    STATIC_ONLY_SETTINGS
        .iter()
        .copied()
        .filter(|name| lookup(name).is_some_and(|value| !value.trim().is_empty()))
        .collect()
}

#[derive(Debug, Clone)]
pub struct OidcConfig {
    pub discovery_url: Option<String>,
    pub issuer: Option<String>,
    pub audience: Option<String>,
    pub additional_audiences: Vec<String>,
    pub identity: IdentityClaimConfig,
    pub access_token_profile: AccessTokenProfile,
}

impl OidcConfig {
    pub fn audiences(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(a) = &self.audience {
            out.push(a.clone());
        }
        for a in &self.additional_audiences {
            if !out.contains(a) {
                out.push(a.clone());
            }
        }
        out
    }
}

pub fn resolve_oidc_config(
    admin_console_url: &str,
    explicit_discovery: Option<String>,
    explicit_issuer: Option<String>,
    explicit_audience: Option<String>,
    additional_audiences: Vec<String>,
) -> OidcConfig {
    if explicit_issuer.is_none() && explicit_discovery.is_none() {
        let base = admin_console_url.trim_end_matches('/');
        return OidcConfig {
            discovery_url: Some(format!("{base}/.well-known/openid-configuration")),
            issuer: Some(base.to_string()),
            audience: Some(
                explicit_audience.unwrap_or_else(|| COMMUNITY_TOKEN_AUDIENCE.to_string()),
            ),
            additional_audiences,
            identity: IdentityClaimConfig::default().with_issuer(Some(base)),
            access_token_profile: AccessTokenProfile::default(),
        };
    }

    let identity = IdentityClaimConfig::default().with_issuer(explicit_issuer.as_deref());
    OidcConfig {
        discovery_url: explicit_discovery,
        issuer: explicit_issuer,
        audience: explicit_audience,
        additional_audiences,
        identity,
        access_token_profile: AccessTokenProfile::default(),
    }
}

impl Config {
    pub fn from_env() -> Result<Self> {
        crate::dev_dotenv::load_development_dotenv();

        let bind_addr = env_or("GATEWAY_BIND_ADDR", "0.0.0.0:8787");
        let bind_addr = SocketAddr::from_str(&bind_addr)
            .with_context(|| format!("invalid GATEWAY_BIND_ADDR: {bind_addr}"))?;
        let metrics_bind_addr =
            metrics_bind_addr(bind_addr, env_optional(METRICS_BIND_ADDR_ENV).as_deref())?;

        let database_url = SecretString::from(env_required("GATEWAY_DATABASE_URL")?);
        gateway_core::transport_policy::postgres_options(
            secrecy::ExposeSecret::expose_secret(&database_url),
            gateway_core::transport_policy::development(),
        )
        .context("Gateway database transport")?;
        let redis_url = SecretString::from(env_required("GATEWAY_REDIS_URL")?);

        let allow_insecure_oidc = env_bool(ALLOW_INSECURE_OIDC_ENV, false);
        let dev_switches = dev_security_switches_from(
            DevSecuritySwitches {
                allow_no_audience: env_bool(ALLOW_NO_AUDIENCE_ENV, false),
                allow_no_issuer: env_bool(ALLOW_NO_ISSUER_ENV, false),
                allow_superuser_db: env_bool(ALLOW_SUPERUSER_DB_ENV, false),
            },
            RELEASE_BUILD,
        )?;
        validate_entitlement_settings(env_optional)?;

        let admin_console_url = env_required("GATEWAY_ADMIN_CONSOLE_URL")?;
        let console_transport = console_transport_from(
            &admin_console_url,
            TransportFlags {
                allow_insecure_oidc,
                allow_plaintext_console: env_bool(ALLOW_PLAINTEXT_CONSOLE_URL_ENV, false),
            },
        )
        .context("GATEWAY_ADMIN_CONSOLE_URL")?;

        let service_tokens = service_tokens_from(
            env_optional(GATEWAY_TO_CONSOLE_TOKEN_ENV).as_deref(),
            env_optional(CONSOLE_TO_GATEWAY_TOKEN_ENV).as_deref(),
        )?;

        let additional_audiences = env_optional("GATEWAY_OIDC_ADDITIONAL_AUDIENCES")
            .map(|s| {
                s.split(',')
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .collect()
            })
            .unwrap_or_default();

        let trust_mode = trust_mode_from(
            env_optional("GATEWAY_OIDC_ISSUER").as_deref(),
            env_optional("GATEWAY_OIDC_DISCOVERY_URL").as_deref(),
        );
        let trust_sync_interval =
            parse_trust_sync_interval(env_optional(TRUST_SYNC_INTERVAL_ENV).as_deref());
        let trust_verification = match trust_mode {
            TrustMode::Managed => trust_verification_from(
                env_optional(TRUST_ANCHOR_ENV).as_deref(),
                env_bool(ALLOW_UNSIGNED_TRUST_ENV, false),
                allow_insecure_oidc,
                RELEASE_BUILD,
            )?,
            TrustMode::Static => TrustVerification::Unsigned,
        };

        let explicit_discovery = env_optional("GATEWAY_OIDC_DISCOVERY_URL");
        if let Some(url) = &explicit_discovery {
            validate_external_url(url, allow_insecure_oidc)
                .context("GATEWAY_OIDC_DISCOVERY_URL")?;
        }

        let oidc = resolve_oidc_config(
            &admin_console_url,
            explicit_discovery,
            env_optional("GATEWAY_OIDC_ISSUER"),
            env_optional("GATEWAY_OIDC_AUDIENCE"),
            additional_audiences,
        );

        if oidc.audiences().is_empty() && !dev_switches.allow_no_audience {
            return Err(anyhow!(
                "GATEWAY_OIDC_AUDIENCE is required (or set \
                 GATEWAY_OIDC_ALLOW_NO_AUDIENCE=true for dev). \
                 Without an audience, any token signed by the issuer will be accepted."
            ));
        }

        if oidc.issuer.is_none() && !dev_switches.allow_no_issuer {
            return Err(anyhow!(
                "GATEWAY_OIDC_ISSUER is required (or set \
                 GATEWAY_OIDC_ALLOW_NO_ISSUER=true for dev). \
                 Without an issuer, a token minted by any issuer whose key is in \
                 the JWKS would be accepted."
            ));
        }

        let identity = IdentityClaimConfig::new(
            env_optional(ENV_OIDC_CLAIM_USER_ID).as_deref(),
            env_optional(ENV_OIDC_CLAIM_TENANT_ID).as_deref(),
            env_optional(ENV_OIDC_TENANT_DIRECTORY_ID).as_deref(),
            oidc.issuer.as_deref(),
        )?;
        let access_token_profile =
            match env_optional("GATEWAY_OIDC_ACCESS_TOKEN_PROFILE").as_deref() {
                None | Some("jwt") => AccessTokenProfile::Jwt,
                Some(provider @ ("entra" | "keycloak" | "okta" | "auth0")) => {
                    AccessTokenProfile::for_provider(provider)
                }
                Some(_) => return Err(anyhow!("invalid GATEWAY_OIDC_ACCESS_TOKEN_PROFILE")),
            };
        let oidc = OidcConfig {
            identity,
            access_token_profile,
            ..oidc
        };

        let encryption_key = decode_encryption_key(&env_required("GATEWAY_ENCRYPTION_KEY")?)
            .context("GATEWAY_ENCRYPTION_KEY")?;

        let cors_allowed_origins = parse_cors_allowed_origins(
            env_optional(CORS_ALLOWED_ORIGINS_ENV).as_deref(),
            RELEASE_BUILD,
        )?;

        let log_level = env_or("GATEWAY_LOG_LEVEL", "info");

        let max_streams_per_pod: u32 = env_or("GATEWAY_MAX_STREAMS_PER_POD", "250")
            .parse()
            .context("GATEWAY_MAX_STREAMS_PER_POD must be a positive integer")?;

        let trusted_proxy_cidrs = parse_trusted_proxies(
            env_optional("GATEWAY_TRUSTED_PROXY_CIDRS").as_deref(),
            std::env::var_os(crate::inbound_tls::CERT_FILE).is_some(),
        )?;

        let rate_limit_fail_open = env_bool("GATEWAY_RATE_LIMIT_FAIL_OPEN", false);
        let requests_per_user_per_minute =
            env_u32_positive("GATEWAY_REQUESTS_PER_USER_PER_MINUTE", 300)?;
        let requests_per_tenant_per_minute =
            env_u32_positive("GATEWAY_REQUESTS_PER_TENANT_PER_MINUTE", 5000)?;
        let chat_per_user_per_minute = env_u32_positive("GATEWAY_CHAT_PER_USER_PER_MINUTE", 60)?;
        let chat_per_tenant_per_minute =
            env_u32_positive("GATEWAY_CHAT_PER_TENANT_PER_MINUTE", 1000)?;
        let bytes_per_user_per_minute =
            env_u64_positive("GATEWAY_BYTES_PER_USER_PER_MINUTE", 200 * 1024 * 1024)?;
        let bytes_per_tenant_per_minute = env_u64_positive(
            "GATEWAY_BYTES_PER_TENANT_PER_MINUTE",
            2 * 1024 * 1024 * 1024,
        )?;
        let db_pool_size = env_u32_positive("GATEWAY_DB_POOL_SIZE", 32)?;
        let admin_status_cache_ttl_sec = env_or("GATEWAY_ADMIN_STATUS_CACHE_TTL_SEC", "10")
            .parse::<u64>()
            .context("GATEWAY_ADMIN_STATUS_CACHE_TTL_SEC must be a non-negative integer")?;
        let allow_superuser_db = dev_switches.allow_superuser_db;

        let title_model = session_title::parse_title_model_env(env_optional("GATEWAY_TITLE_MODEL"))
            .context("GATEWAY_TITLE_MODEL")?;

        let web_search_url = env_optional("GATEWAY_WEB_SEARCH_URL");
        let web_search_transport =
            crate::web::searxng::SearchTransport::from_env(web_search_url.as_deref())
                .context("search index transport settings")?;

        let web_category_pack_dir = crate::web::category_pack::pack_dir(
            env_optional(crate::web::category_pack::CATEGORY_PACK_DIR_ENV).as_deref(),
        );
        let device_refusal_audit_max_windows =
            parse_audit_max_windows(env_optional(DEVICE_REFUSAL_AUDIT_MAX_WINDOWS_ENV).as_deref())?;
        let outbound = crate::outbound::OutboundNetwork::from_lookup(env_optional)
            .context("outbound network settings")?;

        Ok(Self {
            bind_addr,
            metrics_bind_addr,
            database_url,
            redis_url,
            admin_console_url,
            gateway_to_console_token: service_tokens.gateway_to_console,
            console_to_gateway_token: service_tokens.console_to_gateway,
            oidc,
            trust_mode,
            trust_sync_interval,
            trust_verification,
            encryption_key,
            cors_allowed_origins,
            log_level,
            max_streams_per_pod,
            trusted_proxy_cidrs,
            rate_limit_fail_open,
            requests_per_user_per_minute,
            requests_per_tenant_per_minute,
            chat_per_user_per_minute,
            chat_per_tenant_per_minute,
            bytes_per_user_per_minute,
            bytes_per_tenant_per_minute,
            db_pool_size,
            admin_status_cache_ttl_sec,
            allow_insecure_oidc,
            console_transport,
            allow_superuser_db,
            title_model,
            web_search_url,
            web_search_transport,
            web_category_pack_dir,
            device_refusal_audit_max_windows,
            outbound,
        })
    }
}

fn decode_encryption_key(raw: &str) -> Result<SecretString> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(anyhow!("GATEWAY_ENCRYPTION_KEY is empty"));
    }

    if let Ok(bytes) = hex::decode(trimmed) {
        if bytes.len() >= 32 {
            return Ok(SecretString::from(trimmed.to_string()));
        }
        return Err(anyhow!(
            "GATEWAY_ENCRYPTION_KEY hex must decode to at least 32 bytes"
        ));
    }

    let attempts = [
        base64::engine::general_purpose::STANDARD
            .decode(trimmed)
            .ok(),
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(trimmed)
            .ok(),
        base64::engine::general_purpose::URL_SAFE
            .decode(trimmed)
            .ok(),
    ];
    for bytes in attempts.into_iter().flatten() {
        if bytes.len() >= 32 {
            return Ok(SecretString::from(trimmed.to_string()));
        }
    }

    Err(anyhow!(
        "GATEWAY_ENCRYPTION_KEY must be hex (>=64 chars) or base64 decoding to >=32 bytes. \
         Generate one with `openssl rand -hex 32`."
    ))
}

fn parse_trusted_proxies(raw: Option<&str>, direct_tls: bool) -> Result<Vec<IpNet>> {
    let default = [
        "10.0.0.0/8",
        "172.16.0.0/12",
        "192.168.0.0/16",
        "127.0.0.0/8",
        "::1/128",
        "fd00::/8",
    ];
    let input = raw.unwrap_or("").trim();
    if input.eq_ignore_ascii_case("none") || (direct_tls && input.is_empty()) {
        return Ok(Vec::new());
    }
    if input.is_empty() {
        return default
            .iter()
            .map(|c| {
                c.parse::<IpNet>()
                    .map_err(|e| anyhow!("builtin trusted proxy CIDR {c}: {e}"))
            })
            .collect();
    }
    input
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|c| {
            c.parse::<IpNet>()
                .map_err(|e| anyhow!("GATEWAY_TRUSTED_PROXY_CIDRS entry {c}: {e}"))
        })
        .collect()
}

pub const GATEWAY_TO_CONSOLE_TOKEN_ENV: &str = "GATEWAY_TO_CONSOLE_TOKEN";
pub const CONSOLE_TO_GATEWAY_TOKEN_ENV: &str = "CONSOLE_TO_GATEWAY_TOKEN";
const MIN_SERVICE_TOKEN_CHARS: usize = 32;

#[derive(Debug, Clone)]
pub struct ServiceTokens {
    pub gateway_to_console: SecretString,
    pub console_to_gateway: SecretString,
}

fn service_token(name: &'static str, raw: Option<&str>) -> Result<String> {
    let value = raw.map(str::trim).unwrap_or_default();
    if value.chars().count() < MIN_SERVICE_TOKEN_CHARS {
        return Err(anyhow!(
            "{name} must be a secret of at least {MIN_SERVICE_TOKEN_CHARS} characters;              generate one with `openssl rand -hex 32`"
        ));
    }
    Ok(value.to_string())
}

pub fn service_tokens_from(
    gateway_to_console: Option<&str>,
    console_to_gateway: Option<&str>,
) -> Result<ServiceTokens> {
    let outbound = service_token(GATEWAY_TO_CONSOLE_TOKEN_ENV, gateway_to_console)?;
    let inbound = service_token(CONSOLE_TO_GATEWAY_TOKEN_ENV, console_to_gateway)?;
    if outbound == inbound {
        return Err(anyhow!(
            "{GATEWAY_TO_CONSOLE_TOKEN_ENV} and {CONSOLE_TO_GATEWAY_TOKEN_ENV} must be different secrets,              one per direction"
        ));
    }
    Ok(ServiceTokens {
        gateway_to_console: SecretString::from(outbound),
        console_to_gateway: SecretString::from(inbound),
    })
}

fn env_required(name: &'static str) -> Result<String> {
    std::env::var(name).with_context(|| format!("{name} not set"))
}

fn env_optional(name: &'static str) -> Option<String> {
    std::env::var(name).ok().filter(|v| !v.is_empty())
}

fn env_or(name: &'static str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn env_bool(name: &'static str, default: bool) -> bool {
    parse_bool(name, std::env::var(name).ok().as_deref(), default)
}

fn parse_bool(name: &str, raw: Option<&str>, default: bool) -> bool {
    match raw.map(str::trim).filter(|value| !value.is_empty()) {
        Some("true" | "1" | "yes" | "on") => true,
        Some("false" | "0" | "no" | "off") => false,
        Some(other) => {
            tracing::warn!(
                env = name,
                value = other,
                "invalid boolean env value, using default"
            );
            default
        }
        None => default,
    }
}

fn env_u32_positive(name: &'static str, default: u32) -> Result<u32> {
    parse_u32_positive(name, std::env::var(name).ok().as_deref(), default)
}

fn env_u64_positive(name: &'static str, default: u64) -> Result<u64> {
    parse_u64_positive(name, std::env::var(name).ok().as_deref(), default)
}

fn parse_u64_positive(name: &str, raw: Option<&str>, default: u64) -> Result<u64> {
    match raw.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(default),
        Some(value) => {
            let parsed: u64 = value
                .parse()
                .with_context(|| format!("{name} must be a positive integer, got {value:?}"))?;
            if parsed == 0 {
                return Err(anyhow!("{name} must be greater than 0"));
            }
            Ok(parsed)
        }
    }
}

pub const METRICS_BIND_ADDR_ENV: &str = "GATEWAY_METRICS_BIND_ADDR";
const DEFAULT_METRICS_BIND_ADDR: &str = "127.0.0.1:9464";

pub fn metrics_bind_addr(public: SocketAddr, raw: Option<&str>) -> Result<SocketAddr> {
    let value = raw
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_METRICS_BIND_ADDR);
    let parsed = SocketAddr::from_str(value)
        .with_context(|| format!("invalid {METRICS_BIND_ADDR_ENV}: {value}"))?;
    if parsed.port() == public.port() {
        return Err(anyhow!(
            "{METRICS_BIND_ADDR_ENV} must use a different port from GATEWAY_BIND_ADDR"
        ));
    }
    Ok(parsed)
}

fn parse_audit_max_windows(raw: Option<&str>) -> Result<usize> {
    use crate::device_assertion::audit::{DEFAULT_MAX_WINDOWS, MAX_MAX_WINDOWS, MIN_MAX_WINDOWS};
    let Some(value) = raw.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(DEFAULT_MAX_WINDOWS);
    };
    let parsed: usize = value.parse().with_context(|| {
        format!("{DEVICE_REFUSAL_AUDIT_MAX_WINDOWS_ENV} must be a whole number, got {value:?}")
    })?;
    if !(MIN_MAX_WINDOWS..=MAX_MAX_WINDOWS).contains(&parsed) {
        return Err(anyhow!(
            "{DEVICE_REFUSAL_AUDIT_MAX_WINDOWS_ENV} must be between {MIN_MAX_WINDOWS} and {MAX_MAX_WINDOWS}"
        ));
    }
    Ok(parsed)
}

fn parse_u32_positive(name: &str, raw: Option<&str>, default: u32) -> Result<u32> {
    match raw.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(default),
        Some(value) => {
            let parsed: u32 = value
                .parse()
                .with_context(|| format!("{name} must be a positive integer, got {value:?}"))?;
            if parsed == 0 {
                return Err(anyhow!("{name} must be greater than 0"));
            }
            Ok(parsed)
        }
    }
}

#[cfg(test)]
#[path = "config_tests.rs"]
mod tests;
