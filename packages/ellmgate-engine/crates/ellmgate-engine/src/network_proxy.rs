mod credential_store;
mod rules;

use std::sync::{Arc, RwLock};

use serde_json::{Map, Value, json};
use url::{Host, Url};
use zeroize::Zeroizing;

#[cfg(test)]
use rules::BypassError;
pub use rules::canonical_bypass_entry;
use rules::{Rule, is_loopback};

pub(crate) const CONFIG_KEY: &str = "networkProxy";
const LIMIT_URL: usize = 2048;
const LIMIT_BYPASS_ENTRIES: usize = 100;
const LIMIT_USERNAME: usize = 256;
const LIMIT_PASSWORD: usize = 1024;
pub const UPSTREAM_VARIABLES: [&str; 8] = [
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "ALL_PROXY",
    "all_proxy",
    "NO_PROXY",
    "no_proxy",
];

pub type ProxySource = Arc<dyn Fn() -> Option<Arc<ManagedProxy>> + Send + Sync>;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrlError {
    Invalid,
    Scheme,
    Userinfo,
    Path,
    Query,
    Fragment,
    Port,
    Length,
}

impl UrlError {
    #[cfg(test)]
    const ALL: [Self; 8] = [
        Self::Invalid,
        Self::Scheme,
        Self::Userinfo,
        Self::Path,
        Self::Query,
        Self::Fragment,
        Self::Port,
        Self::Length,
    ];

    #[cfg(test)]
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Scheme => "scheme",
            Self::Userinfo => "userinfo",
            Self::Path => "path",
            Self::Query => "query",
            Self::Fragment => "fragment",
            Self::Port => "port",
            Self::Length => "length",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvalidProxy;

#[derive(Clone)]
struct Credentials {
    username: String,
    password: Zeroizing<String>,
}

#[derive(Clone)]
pub struct ManagedProxy {
    url: String,
    via: Url,
    bypass: Vec<String>,
    rules: Vec<Rule>,
    credentials: Option<Credentials>,
    share_with_tools: Option<bool>,
    resolves_names: Option<bool>,
}

impl std::fmt::Debug for ManagedProxy {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("ManagedProxy")
            .field("url", &self.url)
            .field("bypass", &self.bypass)
            .field("credentials", &self.credentials.is_some())
            .field("resolves_names", &self.resolves_names)
            .finish()
    }
}

fn trim_ascii_whitespace(input: &str) -> &str {
    input.trim_matches(|c| matches!(c, ' ' | '\t' | '\n' | '\x0c' | '\r'))
}

fn printable_ascii(value: &str) -> bool {
    value.bytes().all(|byte| (0x21..=0x7e).contains(&byte))
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn has_http_scheme(value: &str) -> bool {
    let lowered = value.to_ascii_lowercase();
    lowered.starts_with("http://") || lowered.starts_with("https://")
}

pub fn canonical_url(input: &str) -> Result<String, UrlError> {
    let trimmed = trim_ascii_whitespace(input);
    if utf16_len(trimmed) > LIMIT_URL {
        return Err(UrlError::Length);
    }
    if !printable_ascii(trimmed) {
        return Err(UrlError::Invalid);
    }
    if !has_http_scheme(trimmed) {
        return Err(UrlError::Scheme);
    }
    for (marker, error) in [
        ('@', UrlError::Userinfo),
        ('?', UrlError::Query),
        ('#', UrlError::Fragment),
    ] {
        if trimmed.contains(marker) {
            return Err(error);
        }
    }
    let parsed = Url::parse(trimmed).map_err(|_| UrlError::Invalid)?;
    let host = parsed
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or(UrlError::Invalid)?;
    if parsed.path() != "/" {
        return Err(UrlError::Path);
    }
    let port = match parsed.port() {
        Some(0) => return Err(UrlError::Port),
        Some(port) => format!(":{port}"),
        None => String::new(),
    };
    Ok(format!("{}://{host}{port}", parsed.scheme()))
}

fn strict_encode(value: &str) -> String {
    value
        .bytes()
        .map(|byte| {
            if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
                char::from(byte).to_string()
            } else {
                format!("%{byte:02X}")
            }
        })
        .collect()
}

fn with_credentials(
    endpoint: &Url,
    credentials: Option<&Credentials>,
) -> Result<Url, InvalidProxy> {
    let mut via = endpoint.clone();
    if let Some(credentials) = credentials {
        via.set_username(&strict_encode(&credentials.username))
            .map_err(|_| InvalidProxy)?;
        via.set_password(Some(&strict_encode(&credentials.password)))
            .map_err(|_| InvalidProxy)?;
    }
    Ok(via)
}

fn bounded_text(value: &Value, max: usize) -> Result<String, InvalidProxy> {
    let text = value.as_str().ok_or(InvalidProxy)?;
    let length = text.chars().count();
    let control = text.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}');
    if length == 0 || length > max || control {
        return Err(InvalidProxy);
    }
    Ok(text.to_string())
}

fn parse_credentials(value: &Value) -> Result<Credentials, InvalidProxy> {
    let object = value.as_object().ok_or(InvalidProxy)?;
    if object.len() != 2 {
        return Err(InvalidProxy);
    }
    let username = bounded_text(object.get("username").ok_or(InvalidProxy)?, LIMIT_USERNAME)?;
    let password = bounded_text(object.get("password").ok_or(InvalidProxy)?, LIMIT_PASSWORD)?;
    if username.contains(':') {
        return Err(InvalidProxy);
    }
    Ok(Credentials {
        username,
        password: Zeroizing::new(password),
    })
}

pub(crate) fn canonical_bypass_list(entries: &[String]) -> Result<Vec<String>, InvalidProxy> {
    parse_bypass(Some(&Value::from(entries.to_vec())))
}

fn parse_bypass(value: Option<&Value>) -> Result<Vec<String>, InvalidProxy> {
    let Some(value) = value else {
        return Ok(Vec::new());
    };
    let entries = value.as_array().ok_or(InvalidProxy)?;
    if entries.len() > LIMIT_BYPASS_ENTRIES {
        return Err(InvalidProxy);
    }
    let mut canonical: Vec<String> = Vec::with_capacity(entries.len());
    for entry in entries {
        let text = entry.as_str().ok_or(InvalidProxy)?;
        let normalised = canonical_bypass_entry(text).map_err(|_| InvalidProxy)?;
        if !canonical.contains(&normalised) {
            canonical.push(normalised);
        }
    }
    Ok(canonical)
}

fn build(
    url: String,
    bypass: Vec<String>,
    credentials: Option<Credentials>,
) -> Result<ManagedProxy, InvalidProxy> {
    let endpoint = Url::parse(&url).map_err(|_| InvalidProxy)?;
    if endpoint.scheme() != "https" && !ellmgate_engine_api::launch::development_transport() {
        return Err(InvalidProxy);
    }
    let via = with_credentials(&endpoint, credentials.as_ref())?;
    let rules = bypass
        .iter()
        .filter_map(|entry| Rule::parse(entry))
        .collect();
    Ok(ManagedProxy {
        url,
        via,
        bypass,
        rules,
        credentials,
        share_with_tools: None,
        resolves_names: None,
    })
}

fn optional_flag(value: Option<&Value>) -> Result<Option<bool>, InvalidProxy> {
    value
        .map(|flag| flag.as_bool().ok_or(InvalidProxy))
        .transpose()
}

pub fn parse_managed(value: &Value) -> Result<ManagedProxy, InvalidProxy> {
    let object = value.as_object().ok_or(InvalidProxy)?;
    if object.keys().any(|key| {
        !matches!(
            key.as_str(),
            "url" | "bypass" | "credentials" | "shareCredentialsWithTools" | "proxyResolvesNames"
        )
    }) {
        return Err(InvalidProxy);
    }
    let raw_url = object
        .get("url")
        .and_then(Value::as_str)
        .ok_or(InvalidProxy)?;
    let url = canonical_url(raw_url).map_err(|_| InvalidProxy)?;
    let bypass = parse_bypass(object.get("bypass"))?;
    let credentials = object
        .get("credentials")
        .map(parse_credentials)
        .transpose()?;
    let share_with_tools = optional_flag(object.get("shareCredentialsWithTools"))?;
    let resolves_names = optional_flag(object.get("proxyResolvesNames"))?;
    build(url, bypass, credentials).map(|proxy| ManagedProxy {
        share_with_tools,
        resolves_names,
        ..proxy
    })
}

impl ManagedProxy {
    pub(crate) fn via(&self) -> &Url {
        &self.via
    }

    pub(crate) fn proxy_resolves_names(&self) -> bool {
        self.resolves_names == Some(true)
    }

    #[cfg(test)]
    pub(crate) fn url(&self) -> &str {
        &self.url
    }

    pub(crate) fn to_value(&self) -> Value {
        let mut out = Map::new();
        out.insert("url".into(), json!(self.url));
        out.insert("bypass".into(), json!(self.bypass));
        if let Some(credentials) = &self.credentials {
            out.insert(
                "credentials".into(),
                json!({
                    "username": credentials.username,
                    "password": credentials.password.as_str(),
                }),
            );
        }
        if let Some(share) = self.share_with_tools {
            out.insert("shareCredentialsWithTools".into(), json!(share));
        }
        if let Some(resolves) = self.resolves_names {
            out.insert("proxyResolvesNames".into(), json!(resolves));
        }
        Value::Object(out)
    }

    pub(crate) fn to_persisted_value(&self) -> Value {
        let mut value = self.to_value();
        if let Some(object) = value.as_object_mut() {
            object.remove("credentials");
        }
        value
    }

    fn bypasses(&self, host: &Host<&str>) -> bool {
        self.rules.iter().any(|rule| rule.matches(host))
    }

    fn tool_proxy_url(&self) -> String {
        if self.share_with_tools == Some(true) {
            self.via.to_string()
        } else {
            self.url.clone()
        }
    }

    fn tool_no_proxy(&self) -> String {
        let entries = TOOL_LOOPBACK
            .iter()
            .copied()
            .chain(
                self.bypass
                    .iter()
                    .map(String::as_str)
                    .filter(|entry| *entry != rules::LOCAL_HOSTS),
            )
            .collect::<Vec<_>>();
        entries.join(",")
    }
}

const TOOL_LOOPBACK: [&str; 3] = ["localhost", "127.0.0.1", "::1"];
const TOOL_PROXY_VARIABLES: [&str; 4] = ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"];
const TOOL_NO_PROXY_VARIABLES: [&str; 2] = ["NO_PROXY", "no_proxy"];

pub(crate) fn proxy_tool_env_for(proxy: Option<&ManagedProxy>) -> Vec<(String, String)> {
    let Some(proxy) = proxy else {
        return Vec::new();
    };
    let url = proxy.tool_proxy_url();
    let no_proxy = proxy.tool_no_proxy();
    TOOL_PROXY_VARIABLES
        .iter()
        .map(|name| (name.to_string(), url.clone()))
        .chain(
            TOOL_NO_PROXY_VARIABLES
                .iter()
                .map(|name| (name.to_string(), no_proxy.clone())),
        )
        .collect()
}

pub(crate) fn tool_env(netproxy_in_front: bool) -> Vec<(String, String)> {
    ensure_loaded();
    let mut env = crate::network_trust::tool_env();
    if !netproxy_in_front {
        env.extend(proxy_tool_env_for(current().as_deref()));
    }
    env
}

pub(crate) fn from_settings(
    settings: &ellmgate_engine_config::NetworkProxySettings,
) -> Option<ManagedProxy> {
    let parsed = serde_json::to_value(settings)
        .ok()
        .and_then(|raw| parse_managed(&raw).ok());
    if parsed.is_none() {
        tracing::warn!(
            event = "network_proxy",
            outcome = "ignored",
            "the managed network proxy setting is not valid and is ignored"
        );
    }
    parsed
}

pub(crate) fn persist_credentials(
    settings: Option<&ellmgate_engine_config::NetworkProxySettings>,
) -> anyhow::Result<()> {
    let delivered = settings.and_then(from_settings);
    match delivered {
        Some(ManagedProxy {
            url,
            credentials: Some(credentials),
            ..
        }) => credential_store::save(&url, &credentials),
        _ => credential_store::clear(),
    }
}

pub(crate) fn with_stored_credentials(proxy: ManagedProxy) -> ManagedProxy {
    if proxy.credentials.is_some() {
        return proxy;
    }
    let Some(credentials) = credential_store::load(&proxy.url) else {
        return proxy;
    };
    match build(proxy.url.clone(), proxy.bypass.clone(), Some(credentials)) {
        Ok(merged) => ManagedProxy {
            share_with_tools: proxy.share_with_tools,
            resolves_names: proxy.resolves_names,
            ..merged
        },
        Err(_) => proxy,
    }
}

pub(crate) fn from_machine_policy(
    policy: &crate::enrollment::policy::MachinePolicy,
) -> Option<ManagedProxy> {
    let url = policy.proxy_url.clone()?;
    build(url, policy.proxy_bypass.clone(), None).ok()
}

pub(crate) fn choose_proxy(
    config: &Value,
    machine: Option<&crate::enrollment::policy::MachinePolicy>,
) -> Option<ManagedProxy> {
    from_config(config).or_else(|| machine.and_then(from_machine_policy))
}

pub(crate) fn from_config(config: &Value) -> Option<ManagedProxy> {
    let raw = config.get(CONFIG_KEY).filter(|value| !value.is_null())?;
    match parse_managed(raw) {
        Ok(proxy) => Some(proxy),
        Err(_) => {
            tracing::warn!(
                event = "network_proxy",
                outcome = "ignored",
                "the managed network proxy setting is not valid and is ignored"
            );
            None
        }
    }
}

pub(crate) fn development_proxy_from(
    lookup: &dyn Fn(&str) -> Option<String>,
) -> Option<ManagedProxy> {
    let raw = [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ]
    .iter()
    .find_map(|name| lookup(name).filter(|value| !value.trim().is_empty()))?;
    let mut endpoint = Url::parse(raw.trim()).ok()?;
    if !matches!(endpoint.scheme(), "http" | "https") || endpoint.host_str().is_none() {
        return None;
    }
    let credentials = (!endpoint.username().is_empty()).then(|| Credentials {
        username: percent_decode(endpoint.username()),
        password: Zeroizing::new(endpoint.password().map(percent_decode).unwrap_or_default()),
    });
    endpoint.set_username("").ok()?;
    endpoint.set_password(None).ok()?;
    let url = canonical_url(&endpoint.origin().ascii_serialization()).ok()?;
    let bypass: Vec<String> = ["NO_PROXY", "no_proxy"]
        .iter()
        .find_map(|name| lookup(name))
        .map(|raw| {
            raw.split(',')
                .filter_map(|entry| canonical_bypass_entry(entry).ok())
                .collect()
        })
        .unwrap_or_default();
    build(url, bypass, credentials).ok()
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        let decoded = (bytes[index] == b'%')
            .then(|| raw.get(index + 1..index + 3))
            .flatten()
            .and_then(|hex| u8::from_str_radix(hex, 16).ok());
        match decoded {
            Some(byte) => {
                out.push(byte);
                index += 3;
            }
            None => {
                out.push(bytes[index]);
                index += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn route(
    target: &Url,
    managed: Option<&ManagedProxy>,
    development: Option<&ManagedProxy>,
) -> Option<Url> {
    let host = target.host()?;
    if is_loopback(&host) {
        return None;
    }
    let proxy = managed.or(development)?;
    (!proxy.bypasses(&host)).then(|| proxy.via.clone())
}

pub(crate) fn snapshot_for(target: &Url) -> Option<Arc<ManagedProxy>> {
    ensure_loaded();
    let managed = current();
    let development = development();
    route(target, managed.as_deref(), development.as_deref())?;
    managed.or(development)
}

static CURRENT: RwLock<Option<Arc<ManagedProxy>>> = RwLock::new(None);

pub(crate) fn install(proxy: Option<ManagedProxy>) {
    if let Ok(mut slot) = CURRENT.write() {
        *slot = proxy.map(Arc::new);
    }
}

pub(crate) fn current() -> Option<Arc<ManagedProxy>> {
    CURRENT.read().ok().and_then(|slot| slot.clone())
}

fn development() -> Option<Arc<ManagedProxy>> {
    static DEVELOPMENT: std::sync::OnceLock<Option<Arc<ManagedProxy>>> = std::sync::OnceLock::new();
    DEVELOPMENT
        .get_or_init(|| {
            development_proxy_from(&|name: &str| crate::config::development_env(name)).map(Arc::new)
        })
        .clone()
}

pub fn apply_with(
    builder: reqwest::ClientBuilder,
    managed: ProxySource,
    development: ProxySource,
) -> reqwest::ClientBuilder {
    builder
        .no_proxy()
        .proxy(reqwest::Proxy::custom(move |target| {
            route(target, managed().as_deref(), development().as_deref())
        }))
}

fn with_managed_trust(
    builder: reqwest::ClientBuilder,
) -> Result<reqwest::ClientBuilder, rustls::Error> {
    Ok(builder.use_preconfigured_tls(crate::network_trust::tls_config()?))
}

pub(crate) fn apply(
    builder: reqwest::ClientBuilder,
    tls: &rustls::ClientConfig,
) -> reqwest::ClientBuilder {
    let builder = builder
        .user_agent(user_agent())
        .https_only(!ellmgate_engine_api::launch::development_transport());
    if bot_worker() {
        return builder;
    }
    ensure_loaded();
    apply_with(
        builder.use_preconfigured_tls(tls.clone()),
        Arc::new(current),
        Arc::new(development),
    )
}

pub(crate) fn builder() -> Result<reqwest::ClientBuilder, rustls::Error> {
    ensure_loaded();
    if TRANSPORT_REFUSED.load(std::sync::atomic::Ordering::SeqCst) {
        return Err(rustls::Error::General(String::from(
            "configured proxy requires HTTPS outside explicit development",
        )));
    }
    Ok(apply(
        reqwest::Client::builder(),
        &crate::network_trust::tls_config()?,
    ))
}

pub(crate) fn user_agent() -> &'static str {
    static USER_AGENT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    USER_AGENT.get_or_init(|| format!("Ellmgate-Engine/{}", ellmgate_product_version::current()))
}

pub(crate) fn apply_snapshot(
    builder: reqwest::ClientBuilder,
    snapshot: Option<Arc<ManagedProxy>>,
) -> anyhow::Result<reqwest::ClientBuilder> {
    let builder = with_managed_trust(
        builder
            .no_proxy()
            .user_agent(user_agent())
            .https_only(!ellmgate_engine_api::launch::development_transport()),
    )?;
    match snapshot {
        Some(proxy) => Ok(builder.proxy(reqwest::Proxy::all(proxy.via.as_str())?)),
        None => Ok(builder),
    }
}

pub(crate) fn snapshot_builder(
    snapshot: Option<Arc<ManagedProxy>>,
) -> anyhow::Result<reqwest::ClientBuilder> {
    apply_snapshot(reqwest::Client::builder(), snapshot)
}

fn bot_worker() -> bool {
    crate::bot_seam::hooks().active()
}

pub(crate) fn upstream_env_for(
    managed: Option<&ManagedProxy>,
    inherit_when_unmanaged: bool,
) -> Vec<(&'static str, Option<String>)> {
    let cleared = || {
        UPSTREAM_VARIABLES
            .iter()
            .map(|name| (*name, None))
            .collect()
    };
    let Some(proxy) = managed else {
        return if inherit_when_unmanaged {
            Vec::new()
        } else {
            cleared()
        };
    };
    let via = proxy.url.clone();
    let no_proxy = proxy.bypass.join(",");
    UPSTREAM_VARIABLES
        .iter()
        .map(|name| match *name {
            "HTTPS_PROXY" | "HTTP_PROXY" => (*name, Some(via.clone())),
            "NO_PROXY" => (*name, Some(no_proxy.clone())),
            _ => (*name, None),
        })
        .collect()
}

pub(crate) fn upstream_credentials(proxy: &ManagedProxy) -> Option<Zeroizing<String>> {
    proxy.credentials.as_ref().map(|credentials| {
        Zeroizing::new(format!(
            "{}:{}",
            credentials.username,
            credentials.password.as_str()
        ))
    })
}

pub(crate) fn loaded() -> Option<Arc<ManagedProxy>> {
    ensure_loaded();
    current()
}

pub(crate) fn upstream_env(proxy: Option<&ManagedProxy>) -> Vec<(&'static str, Option<String>)> {
    upstream_env_for(proxy, ellmgate_engine_api::launch::development_transport())
}

pub(crate) fn select_machine_policy(
    console: Option<&crate::enrollment::console::AdminConsole>,
    scoped: &dyn Fn(
        &crate::enrollment::console::AdminConsole,
    ) -> crate::enrollment::policy::PolicyInput,
    unscoped: &dyn Fn() -> Option<crate::enrollment::policy::MachinePolicy>,
) -> Option<crate::enrollment::policy::MachinePolicy> {
    match console {
        Some(console) => scoped(console).usable().cloned(),
        None => unscoped(),
    }
}

static TRANSPORT_REFUSED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

static LOADED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub(crate) fn refresh() {
    let state = crate::managed_overlay::managed_state();
    let console = crate::enrollment::console::resolve_admin_console()
        .ok()
        .flatten();
    let machine = select_machine_policy(
        console.as_ref(),
        &crate::enrollment::policy::load_machine_policy,
        &|| {
            crate::enrollment::policy::read_unscoped_machine_policy()
                .ok()
                .flatten()
        },
    );
    let configured_proxy = state
        .config()
        .get(CONFIG_KEY)
        .and_then(|value| value.get("url"))
        .and_then(Value::as_str)
        .or_else(|| {
            machine
                .as_ref()
                .and_then(|policy| policy.proxy_url.as_deref())
        });
    let refused = !ellmgate_engine_api::launch::development_transport()
        && configured_proxy
            .is_some_and(|raw| !Url::parse(raw).is_ok_and(|url| url.scheme() == "https"));
    TRANSPORT_REFUSED.store(refused, std::sync::atomic::Ordering::SeqCst);
    if refused {
        tracing::error!(
            event = "network_proxy",
            outcome = "refused",
            "configured proxy requires HTTPS outside explicit development"
        );
        return;
    }
    install(choose_proxy(state.config(), machine.as_ref()).map(with_stored_credentials));
    let machine_authorities = machine
        .map(|policy| policy.trusted_ca_certificates)
        .unwrap_or_default();
    crate::network_trust::install(&crate::network_trust::configured_pems(
        state.config(),
        &machine_authorities,
    ));
    LOADED.store(true, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(not(test))]
fn ensure_loaded() {
    if !LOADED.load(std::sync::atomic::Ordering::SeqCst) {
        refresh();
    }
}

#[cfg(test)]
fn ensure_loaded() {}

pub(crate) async fn watch(mut events: tokio::sync::broadcast::Receiver<crate::event_hub::Notice>) {
    loop {
        match events.recv().await {
            Ok(event)
                if event.payload.get("type").and_then(Value::as_str)
                    == Some(crate::event_kind::EventKind::ProvisioningChanged.name()) =>
            {
                let _ = crate::blocking::spawn_blocking(refresh).await;
            }
            Ok(_) => {}
            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                let _ = crate::blocking::spawn_blocking(refresh).await;
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
        }
    }
}

#[cfg(test)]
#[path = "network_proxy_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "network_proxy_coverage_tests.rs"]
mod coverage_tests;
