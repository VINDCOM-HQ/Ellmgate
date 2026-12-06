mod verifier;

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::time::SystemTime;

use base64::Engine;
use serde_json::Value;

#[cfg(test)]
pub use verifier::TrustSource;
pub use verifier::tls_config_with;

pub(crate) const CONFIG_KEY: &str = "trustedCaCertificates";
const LIMIT_PEM: usize = 16_384;
const LIMIT_COUNT: usize = 10;
const LINE_WIDTH: usize = 64;
const HEADER: &str = "-----BEGIN CERTIFICATE-----";
const FOOTER: &str = "-----END CERTIFICATE-----";
const EXTRA_FILE: &str = "extra-ca.pem";
const BUNDLE_FILE: &str = "ca-bundle.pem";
const BUNDLE_VARIABLES: [&str; 4] = [
    "SSL_CERT_FILE",
    "REQUESTS_CA_BUNDLE",
    "GIT_SSL_CAINFO",
    "CURL_CA_BUNDLE",
];
const NODE_VARIABLE: &str = "NODE_EXTRA_CA_CERTS";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PemError {
    Invalid,
    Multiple,
    Length,
}

impl PemError {
    #[cfg(test)]
    pub(crate) fn code(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::Multiple => "multiple",
            Self::Length => "length",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CaProblem {
    Invalid,
    NotCa,
    Expired,
    NotYetValid,
}

impl CaProblem {
    fn reason(self) -> &'static str {
        match self {
            Self::Invalid => "invalid",
            Self::NotCa => "not_ca",
            Self::Expired => "expired",
            Self::NotYetValid => "not_yet_valid",
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct TrustedCa {
    pub pem: String,
    pub(crate) der: Vec<u8>,
}

pub struct TrustSet {
    pub(crate) generation: u64,
    pub(crate) authorities: Vec<TrustedCa>,
}

impl TrustSet {
    pub fn new(generation: u64, authorities: Vec<TrustedCa>) -> Self {
        Self {
            generation,
            authorities,
        }
    }
}

fn base64_body(body: &str) -> bool {
    let unpadded = body.trim_end_matches('=');
    !body.is_empty()
        && body.len().is_multiple_of(4)
        && body.len() - unpadded.len() <= 2
        && unpadded
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/')
}

fn wrap(body: &str) -> String {
    body.as_bytes()
        .chunks(LINE_WIDTH)
        .map(|chunk| String::from_utf8_lossy(chunk).into_owned())
        .collect::<Vec<_>>()
        .join("\n")
}

pub(crate) fn canonical_pem(input: &str) -> Result<String, PemError> {
    if input.encode_utf16().count() > LIMIT_PEM {
        return Err(PemError::Length);
    }
    if !input.is_ascii() {
        return Err(PemError::Invalid);
    }
    let normalised = input.replace("\r\n", "\n");
    let text = normalised.trim_matches(|c| matches!(c, ' ' | '\t' | '\n' | '\x0c' | '\r'));
    if text.matches("-----BEGIN").count() > 1 {
        return Err(PemError::Multiple);
    }
    let inner = text
        .strip_prefix(&format!("{HEADER}\n"))
        .and_then(|rest| rest.strip_suffix(&format!("\n{FOOTER}")))
        .ok_or(PemError::Invalid)?;
    let body: String = inner.chars().filter(|c| *c != '\n').collect();
    if !base64_body(&body) {
        return Err(PemError::Invalid);
    }
    Ok(format!("{HEADER}\n{}\n{FOOTER}\n", wrap(&body)))
}

pub(crate) fn canonical_pem_list(value: &Value) -> Result<Vec<String>, PemError> {
    let entries = value.as_array().ok_or(PemError::Invalid)?;
    if entries.is_empty() || entries.len() > LIMIT_COUNT {
        return Err(PemError::Invalid);
    }
    let mut canonical: Vec<String> = Vec::with_capacity(entries.len());
    for entry in entries {
        let pem = canonical_pem(entry.as_str().ok_or(PemError::Invalid)?)?;
        if !canonical.contains(&pem) {
            canonical.push(pem);
        }
    }
    Ok(canonical)
}

fn der_of(pem: &str) -> Option<Vec<u8>> {
    let body: String = pem
        .lines()
        .filter(|line| !line.starts_with("-----"))
        .collect();
    base64::engine::general_purpose::STANDARD.decode(body).ok()
}

pub fn inspect(pem: &str, now: SystemTime) -> Result<TrustedCa, CaProblem> {
    let canonical = canonical_pem(pem).map_err(|_| CaProblem::Invalid)?;
    let der = der_of(&canonical).ok_or(CaProblem::Invalid)?;
    let (_, certificate) =
        x509_parser::parse_x509_certificate(&der).map_err(|_| CaProblem::Invalid)?;
    let is_ca = certificate
        .basic_constraints()
        .ok()
        .flatten()
        .is_some_and(|extension| extension.value.ca);
    if !is_ca {
        return Err(CaProblem::NotCa);
    }
    let seconds = now
        .duration_since(SystemTime::UNIX_EPOCH)
        .map(|elapsed| i64::try_from(elapsed.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0);
    let validity = certificate.validity();
    if validity.not_after.timestamp() <= seconds {
        return Err(CaProblem::Expired);
    }
    if validity.not_before.timestamp() > seconds {
        return Err(CaProblem::NotYetValid);
    }
    Ok(TrustedCa {
        pem: canonical,
        der,
    })
}

pub(crate) fn usable_authorities(pems: &[String], now: SystemTime) -> Vec<TrustedCa> {
    let mut kept: Vec<TrustedCa> = Vec::new();
    for pem in pems {
        match inspect(pem, now) {
            Ok(authority) if !kept.contains(&authority) => kept.push(authority),
            Ok(_) => {}
            Err(problem) => tracing::warn!(
                event = "network_trust",
                outcome = "ignored",
                reason = problem.reason(),
                "a managed certificate authority is not usable and is ignored"
            ),
        }
    }
    kept
}

pub(crate) fn configured_pems(config: &Value, machine: &[String]) -> Vec<String> {
    let managed = config
        .get(CONFIG_KEY)
        .and_then(|value| canonical_pem_list(value).ok())
        .unwrap_or_default();
    let mut merged = managed;
    for pem in machine.iter().filter_map(|pem| canonical_pem(pem).ok()) {
        if !merged.contains(&pem) {
            merged.push(pem);
        }
    }
    merged
}

pub(crate) struct ToolFiles {
    pub(crate) extra: PathBuf,
    pub(crate) bundle: PathBuf,
}

fn public_roots_pem() -> String {
    webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|certificate| {
            let body = base64::engine::general_purpose::STANDARD.encode(certificate.as_ref());
            format!("{HEADER}\n{}\n{FOOTER}\n", wrap(&body))
        })
        .collect()
}

fn write_private(dir: &Path, name: &str, contents: &str) -> Result<(), String> {
    use std::io::Write;
    let mut nonce = [0u8; 8];
    getrandom::getrandom(&mut nonce).map_err(|error| error.to_string())?;
    let temporary = dir.join(format!(".{name}.{}.tmp", hex::encode(nonce)));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let written = options
        .open(&temporary)
        .and_then(|mut file| {
            file.write_all(contents.as_bytes())?;
            file.sync_all()
        })
        .and_then(|()| std::fs::rename(&temporary, dir.join(name)));
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temporary);
        return Err(format!("could not write {name}: {error}"));
    }
    Ok(())
}

pub(crate) fn write_tool_files(dir: &Path, authorities: &[TrustedCa]) -> Option<ToolFiles> {
    let files = ToolFiles {
        extra: dir.join(EXTRA_FILE),
        bundle: dir.join(BUNDLE_FILE),
    };
    if authorities.is_empty() {
        let _ = std::fs::remove_file(&files.extra);
        let _ = std::fs::remove_file(&files.bundle);
        return None;
    }
    let extra: String = authorities
        .iter()
        .map(|authority| authority.pem.as_str())
        .collect();
    let written = crate::provision::ensure_managed_dir(dir)
        .and_then(|()| write_private(dir, EXTRA_FILE, &extra))
        .and_then(|()| write_private(dir, BUNDLE_FILE, &(public_roots_pem() + &extra)));
    match written {
        Ok(()) => Some(files),
        Err(error) => {
            tracing::warn!(event = "network_trust", %error, "the certificate bundle for tools could not be written");
            None
        }
    }
}

pub(crate) fn tool_env_for(files: Option<&ToolFiles>) -> Vec<(String, String)> {
    let Some(files) = files else {
        return Vec::new();
    };
    let bundle = files.bundle.to_string_lossy().to_string();
    let mut env: Vec<(String, String)> = BUNDLE_VARIABLES
        .iter()
        .map(|name| (name.to_string(), bundle.clone()))
        .collect();
    env.push((
        NODE_VARIABLE.to_string(),
        files.extra.to_string_lossy().to_string(),
    ));
    env
}

struct Installed {
    set: Arc<TrustSet>,
    files: Option<ToolFiles>,
}

static CURRENT: RwLock<Option<Installed>> = RwLock::new(None);

pub(crate) fn current() -> Arc<TrustSet> {
    CURRENT
        .read()
        .ok()
        .and_then(|slot| slot.as_ref().map(|installed| installed.set.clone()))
        .unwrap_or_else(|| Arc::new(TrustSet::new(0, Vec::new())))
}

fn tool_dir() -> PathBuf {
    crate::config::state_dir().join("trust")
}

pub(crate) fn install(pems: &[String]) {
    let authorities = usable_authorities(pems, SystemTime::now());
    let Ok(mut slot) = CURRENT.write() else {
        return;
    };
    let previous = slot.as_ref().map(|installed| installed.set.clone());
    if previous
        .as_ref()
        .is_some_and(|set| set.authorities == authorities)
    {
        return;
    }
    let generation = previous.map(|set| set.generation + 1).unwrap_or(1);
    let files = write_tool_files(&tool_dir(), &authorities);
    *slot = Some(Installed {
        set: Arc::new(TrustSet::new(generation, authorities)),
        files,
    });
}

pub(crate) fn tool_env() -> Vec<(String, String)> {
    CURRENT
        .read()
        .ok()
        .map(|slot| tool_env_for(slot.as_ref().and_then(|installed| installed.files.as_ref())))
        .unwrap_or_default()
}

pub(crate) fn extra_ca_file() -> Option<PathBuf> {
    CURRENT.read().ok().and_then(|slot| {
        slot.as_ref()
            .and_then(|installed| installed.files.as_ref())
            .map(|files| files.extra.clone())
    })
}

pub(crate) fn tls_config() -> Result<rustls::ClientConfig, rustls::Error> {
    tls_config_with(Arc::new(current))
}

#[cfg(test)]
#[path = "network_trust_tests.rs"]
mod tests;
