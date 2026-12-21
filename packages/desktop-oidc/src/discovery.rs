use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Deserialize;

use crate::ProviderMetadata;
use crate::remote::{MAX_REMOTE_BYTES, read_capped, remote_client, secure_remote_url_for};

const DISCOVERY_CACHE_TTL_SECS: u64 = 3600;
const DISCOVERY_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Discovery {
    pub provider: ProviderMetadata,
    pub token_endpoint: String,
    pub issuer: Option<String>,
    pub device_authorization_endpoint: Option<String>,
    pub authorization_challenge_endpoint: Option<String>,
    pub revocation_endpoint: Option<String>,
}

#[derive(Clone, Debug)]
struct CachedDiscovery {
    discovery: Discovery,
    fetched_at: u64,
}

static DISCOVERY_CACHE: Mutex<Option<HashMap<String, CachedDiscovery>>> = Mutex::new(None);

#[derive(Deserialize)]
struct DiscoveryDocument {
    #[serde(default)]
    issuer: Option<String>,
    #[serde(default)]
    authorization_endpoint: Option<String>,
    token_endpoint: String,
    #[serde(default)]
    claims_parameter_supported: bool,
    #[serde(default)]
    prompt_values_supported: Option<Vec<String>>,
    #[serde(default)]
    device_authorization_endpoint: Option<String>,
    #[serde(default)]
    authorization_challenge_endpoint: Option<String>,
    #[serde(default)]
    revocation_endpoint: Option<String>,
}

fn secure_optional(endpoint: Option<String>, allow_loopback_http: bool) -> Option<String> {
    endpoint.filter(|endpoint| secure_remote_url_for(endpoint, allow_loopback_http).is_ok())
}

pub fn discovery_target_for(
    discovery_url: &str,
    allow_loopback_http: bool,
) -> Result<reqwest::Url, String> {
    let trimmed = discovery_url.trim().trim_end_matches('/');
    let url = if trimmed.ends_with("openid-configuration") {
        trimmed.to_string()
    } else {
        format!("{trimmed}/.well-known/openid-configuration")
    };
    secure_remote_url_for(&url, allow_loopback_http)
}

pub fn parse_document(body: &str, allow_loopback_http: bool) -> Result<Discovery, String> {
    let document: DiscoveryDocument = serde_json::from_str(body)
        .map_err(|_| String::from("The identity provider's discovery document is not valid"))?;
    if let Some(endpoint) = document.authorization_endpoint.as_deref() {
        secure_remote_url_for(endpoint, allow_loopback_http)?;
    }
    secure_remote_url_for(&document.token_endpoint, allow_loopback_http)?;
    let challenge = document.authorization_challenge_endpoint;
    if document.authorization_endpoint.is_none() && challenge.is_none() {
        return Err(String::from(
            "The identity provider's discovery document is not valid",
        ));
    }
    Ok(Discovery {
        provider: ProviderMetadata {
            authorization_endpoint: document.authorization_endpoint.unwrap_or_default(),
            claims_parameter_supported: document.claims_parameter_supported,
            prompt_values_supported: document.prompt_values_supported,
        },
        token_endpoint: document.token_endpoint,
        issuer: document.issuer.filter(|issuer| !issuer.is_empty()),
        device_authorization_endpoint: secure_optional(
            document.device_authorization_endpoint,
            allow_loopback_http,
        ),
        authorization_challenge_endpoint: secure_optional(challenge, allow_loopback_http),
        revocation_endpoint: secure_optional(document.revocation_endpoint, allow_loopback_http),
    })
}

pub async fn fetch_for(
    discovery_url: &str,
    allow_loopback_http: bool,
) -> Result<Discovery, String> {
    let url = discovery_target_for(discovery_url, allow_loopback_http)?;
    let response = remote_client(DISCOVERY_TIMEOUT)?
        .get(url.clone())
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| format!("Discovery fetch failed for {url}"))?;
    if response.status().as_u16() != 200 {
        return Err(format!(
            "Discovery fetch failed: {} {url}",
            response.status()
        ));
    }
    let body = read_capped(response, MAX_REMOTE_BYTES).await?;
    parse_document(&body, allow_loopback_http)
}

fn cache() -> MutexGuard<'static, Option<HashMap<String, CachedDiscovery>>> {
    DISCOVERY_CACHE
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}

fn cached(discovery_url: &str, now: u64) -> Option<Discovery> {
    cache()
        .as_ref()
        .and_then(|entries| entries.get(discovery_url))
        .filter(|entry| now.saturating_sub(entry.fetched_at) < DISCOVERY_CACHE_TTL_SECS)
        .map(|entry| entry.discovery.clone())
}

fn remember(discovery_url: &str, discovery: &Discovery, now: u64) {
    cache().get_or_insert_with(HashMap::new).insert(
        discovery_url.to_string(),
        CachedDiscovery {
            discovery: discovery.clone(),
            fetched_at: now,
        },
    );
}

fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub async fn discover(discovery_url: &str) -> Result<Discovery, String> {
    let now = now_secs();
    if let Some(found) = cached(discovery_url, now) {
        return Ok(found);
    }
    let discovery = fetch_for(discovery_url, crate::remote::development_transport()).await?;
    remember(discovery_url, &discovery, now);
    Ok(discovery)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn serve_once(response: String) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let address = listener.local_addr().expect("address");
        let handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0u8; 4096];
                let _ = stream.read(&mut buffer);
                let _ = stream.write_all(response.as_bytes());
            }
        });
        (format!("http://{address}"), handle)
    }

    fn reply(status: &str, headers: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n{headers}\r\n{body}",
            body.len()
        )
    }

    fn fetch(base: &str) -> Result<Discovery, String> {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|error| error.to_string())?
            .block_on(fetch_for(base, true))
    }

    const DOCUMENT: &str = r#"{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token","claims_parameter_supported":true}"#;

    #[test]
    fn discovery_requires_https_outside_local_development() {
        assert_eq!(
            discovery_target_for("https://idp.example/realms/a", false).map(|url| url.to_string()),
            Ok(String::from(
                "https://idp.example/realms/a/.well-known/openid-configuration"
            ))
        );
        assert!(
            discovery_target_for("http://idp.example/.well-known/openid-configuration", false)
                .is_err()
        );
        assert!(
            discovery_target_for("http://idp.example/.well-known/openid-configuration", true)
                .is_err()
        );
        assert!(discovery_target_for("http://127.0.0.1:8080/realms/a", true).is_ok());
        assert!(discovery_target_for("http://127.0.0.1:8080/realms/a", false).is_err());
    }

    #[test]
    fn a_document_with_a_plain_http_endpoint_is_refused() {
        assert!(parse_document(DOCUMENT, false).is_ok());
        assert!(
            parse_document(
                r#"{"authorization_endpoint":"http://idp.example/auth","token_endpoint":"https://idp.example/token"}"#,
                false
            )
            .is_err()
        );
        assert!(
            parse_document(
                r#"{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"http://idp.example/token"}"#,
                false
            )
            .is_err()
        );
        assert!(parse_document("<html>", false).is_err());
    }

    #[test]
    fn reads_the_issuer_and_a_secure_device_authorization_endpoint() -> Result<(), String> {
        let plain = parse_document(DOCUMENT, false)?;
        assert_eq!(plain.issuer, None);
        assert_eq!(plain.device_authorization_endpoint, None);
        let device = parse_document(
            r#"{"issuer":"https://idp.example","authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token","device_authorization_endpoint":"https://idp.example/device"}"#,
            false,
        )?;
        assert_eq!(device.issuer.as_deref(), Some("https://idp.example"));
        assert_eq!(
            device.device_authorization_endpoint.as_deref(),
            Some("https://idp.example/device")
        );
        let insecure = parse_document(
            r#"{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token","device_authorization_endpoint":"http://idp.example/device"}"#,
            false,
        )?;
        assert_eq!(insecure.device_authorization_endpoint, None);
        Ok(())
    }

    #[test]
    fn reads_a_local_issuer_that_advertises_only_the_challenge_endpoint() -> Result<(), String> {
        let local = parse_document(
            r#"{"issuer":"https://console.example","token_endpoint":"https://console.example/api/oidc/token","authorization_challenge_endpoint":"https://console.example/api/oidc/authorize-challenge"}"#,
            false,
        )?;
        assert_eq!(local.provider.authorization_endpoint, "");
        assert_eq!(
            local.authorization_challenge_endpoint.as_deref(),
            Some("https://console.example/api/oidc/authorize-challenge")
        );
        assert!(
            parse_document(
                r#"{"token_endpoint":"https://console.example/api/oidc/token"}"#,
                false
            )
            .is_err()
        );
        let insecure = parse_document(
            r#"{"token_endpoint":"https://console.example/t","authorization_endpoint":"https://console.example/a","authorization_challenge_endpoint":"http://console.example/c"}"#,
            false,
        )?;
        assert_eq!(insecure.authorization_challenge_endpoint, None);
        Ok(())
    }

    #[test]
    fn fetches_and_reads_the_provider_metadata() -> Result<(), String> {
        let (base, server) = serve_once(reply("200 OK", "", DOCUMENT));
        let discovery = fetch(&base)?;
        let _ = server.join();
        assert_eq!(discovery.token_endpoint, "https://idp.example/token");
        assert!(discovery.provider.claims_parameter_supported);
        Ok(())
    }

    #[test]
    fn never_follows_a_redirect() {
        let (base, server) = serve_once(reply(
            "302 Found",
            "Location: https://elsewhere.example/.well-known/openid-configuration\r\n",
            "",
        ));
        assert!(fetch(&base).is_err());
        let _ = server.join();
    }

    #[test]
    fn refuses_an_oversized_document() {
        let padding = "x".repeat(MAX_REMOTE_BYTES + 1);
        let body = format!(
            r#"{{"authorization_endpoint":"https://idp.example/auth","token_endpoint":"https://idp.example/token","pad":"{padding}"}}"#
        );
        let (base, server) = serve_once(reply("200 OK", "", &body));
        assert_eq!(fetch(&base), Err(String::from("reply_too_large")));
        let _ = server.join();
    }

    #[test]
    fn a_stale_cache_entry_is_not_used_and_a_future_one_does_not_underflow() -> Result<(), String> {
        let discovery = parse_document(DOCUMENT, false)?;
        remember("https://cache.example", &discovery, 1_000);
        assert!(cached("https://cache.example", 1_000).is_some());
        assert!(cached("https://cache.example", 10).is_some());
        assert!(cached("https://cache.example", 1_000 + DISCOVERY_CACHE_TTL_SECS).is_none());
        Ok(())
    }
}
