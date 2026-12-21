use std::collections::HashSet;
use std::time::Duration;

use anyhow::{Context, Result as ConfigResult, anyhow, ensure};
use serde::{Deserialize, Serialize};

use crate::outbound::{ExtraRoots, OutboundNetwork};
use crate::web::error::{Unavailability, WebError};
use crate::web::policy::WebPolicy;
use crate::web::request::SearchRequest;
use crate::web::searxng_wire::{SearxngConfig, SearxngResponse, SearxngResult};
use crate::web::text::{strip_tags, truncate_chars};

pub const MAX_SNIPPET_CHARS: usize = 500;
pub const ADULT_CATEGORY: &str = "adult";
const SEARCH_TIMEOUT: Duration = Duration::from_secs(12);
const MAX_SEARCH_BODY_BYTES: usize = 4 * 1024 * 1024;
pub const SEARCH_REQUIRE_TLS_ENV: &str = "GATEWAY_WEB_SEARCH_REQUIRE_TLS";
pub const SEARCH_CA_FILE_ENV: &str = "GATEWAY_WEB_SEARCH_CA_FILE";

#[derive(Debug, Clone, Default)]
pub(crate) struct SearchTransport {
    https_only: bool,
    roots: ExtraRoots,
}

impl SearchTransport {
    pub(crate) fn from_settings(
        url: Option<&str>,
        require_tls: Option<&str>,
        ca_file: Option<&str>,
    ) -> ConfigResult<Self> {
        Self::from_policy(
            url,
            require_tls,
            ca_file,
            gateway_core::transport_policy::development(),
        )
    }

    fn from_policy(
        url: Option<&str>,
        require_tls: Option<&str>,
        ca_file: Option<&str>,
        development: bool,
    ) -> ConfigResult<Self> {
        let https_only = match require_tls.map(str::trim) {
            Some("true") => true,
            None | Some("" | "false") => false,
            Some(_) => return Err(anyhow!("{SEARCH_REQUIRE_TLS_ENV} must be true or false")),
        };
        let ca_file = ca_file.map(str::trim).filter(|path| !path.is_empty());
        let configured_tls = https_only || ca_file.is_some();
        let https_only = configured_tls || !development;
        if configured_tls {
            ensure!(
                url.is_some(),
                "GATEWAY_WEB_SEARCH_URL must be set when search TLS is configured"
            );
        }
        if let Some(raw) = url {
            let url = reqwest::Url::parse(raw).context("invalid search index URL")?;
            ensure!(
                matches!(url.scheme(), "http" | "https"),
                "unsupported search index URL scheme"
            );
            if https_only {
                ensure!(
                    url.scheme() == "https",
                    "GATEWAY_WEB_SEARCH_URL must use HTTPS when search TLS is configured"
                );
                ensure!(
                    url.host_str().is_some()
                        && url.username().is_empty()
                        && url.password().is_none()
                        && url.query().is_none()
                        && url.fragment().is_none(),
                    "the HTTPS search index URL must have a host and contain no user information, query or fragment"
                );
            }
        }
        let roots = ca_file
            .map(ExtraRoots::load)
            .transpose()
            .map_err(|_| {
                anyhow!("{SEARCH_CA_FILE_ENV} must point to a readable PEM certificate bundle")
            })?
            .unwrap_or_default();
        ensure!(
            roots.only_current_authorities(),
            "{SEARCH_CA_FILE_ENV} must contain only currently valid certificate authorities"
        );
        Ok(Self { https_only, roots })
    }

    pub(crate) fn from_env(url: Option<&str>) -> ConfigResult<Self> {
        let setting = |name| match std::env::var(name) {
            Ok(value) => Ok(Some(value)),
            Err(std::env::VarError::NotPresent) => Ok(None),
            Err(std::env::VarError::NotUnicode(_)) => Err(anyhow!("{name} must be UTF-8")),
        };
        Self::from_settings(
            url,
            setting(SEARCH_REQUIRE_TLS_ENV)?.as_deref(),
            setting(SEARCH_CA_FILE_ENV)?.as_deref(),
        )
    }

    fn builder(&self, network: &OutboundNetwork) -> reqwest::ClientBuilder {
        let builder = if self.roots.certificates().is_empty() {
            network.client_builder()
        } else {
            network.client_builder_with_roots(&self.roots)
        };
        builder
            .https_only(self.https_only || !gateway_core::transport_policy::development())
            .redirect(reqwest::redirect::Policy::none())
            .timeout(SEARCH_TIMEOUT)
    }

    pub(crate) fn client(&self) -> Result<reqwest::Client, WebError> {
        self.builder(crate::outbound::current())
            .build()
            .map_err(|error| {
                tracing::warn!(error = %error.without_url(), "the search index client could not be created");
                index_unavailable(Unavailability::ClientUnavailable)
            })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchHit {
    pub title: String,
    pub url: String,
    pub snippet: String,
    pub engines: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub published_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedSearch {
    pub hits: Vec<SearchHit>,
    pub unresponsive_engines: Vec<String>,
}

fn index_unavailable(reason: Unavailability) -> WebError {
    WebError::unavailable(reason)
}

pub fn index_host(base: &str) -> String {
    reqwest::Url::parse(base.trim())
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .unwrap_or_default()
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SafeSearch {
    #[default]
    Moderate,
    Strict,
}

impl SafeSearch {
    pub fn as_param(self) -> &'static str {
        match self {
            Self::Moderate => "1",
            Self::Strict => "2",
        }
    }

    pub fn for_policy(policy: &WebPolicy) -> Self {
        if policy.blocks_category(ADULT_CATEGORY) && !policy.is_observing() {
            Self::Strict
        } else {
            Self::Moderate
        }
    }
}

pub fn search_url(
    base: &str,
    request: &SearchRequest,
    safesearch: SafeSearch,
) -> Result<reqwest::Url, WebError> {
    let trimmed = base.trim().trim_end_matches('/');
    let mut url = reqwest::Url::parse(&format!("{trimmed}/search"))
        .map_err(|_| index_unavailable(Unavailability::IndexMisconfigured))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(index_unavailable(Unavailability::IndexMisconfigured));
    }
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("q", &request.query);
        pairs.append_pair("format", "json");
        pairs.append_pair("categories", request.category.as_str());
        if let Some(range) = request.time_range {
            pairs.append_pair("time_range", range.as_str());
        }
        if let Some(language) = &request.language {
            pairs.append_pair("language", language);
        }
        pairs.append_pair("pageno", &request.page.to_string());
        pairs.append_pair("safesearch", safesearch.as_param());
    }
    Ok(url)
}

pub fn normalised_url_key(raw: &str) -> String {
    match reqwest::Url::parse(raw) {
        Ok(url) => {
            let host = url
                .host_str()
                .map(|host| host.trim_end_matches('.').to_ascii_lowercase())
                .unwrap_or_default();
            let host = host.strip_prefix("www.").unwrap_or(&host).to_string();
            let path = url.path().trim_end_matches('/');
            let query = url
                .query()
                .map(|query| format!("?{query}"))
                .unwrap_or_default();
            format!("{host}{path}{query}")
        }
        Err(_) => raw.trim().to_string(),
    }
}

fn present(text: Option<String>) -> Option<String> {
    text.map(|text| text.trim().to_string())
        .filter(|text| !text.is_empty())
}

fn web_url(raw: Option<String>) -> Option<String> {
    let raw = present(raw)?;
    let parsed = reqwest::Url::parse(&raw).ok()?;
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return None;
    }
    parsed.host_str()?;
    Some(raw)
}

fn hit_from(result: SearxngResult) -> Option<SearchHit> {
    let url = web_url(result.url)?;
    let title = present(result.title)
        .map(|title| strip_tags(&title))
        .filter(|title| !title.is_empty())
        .unwrap_or_else(|| url.clone());
    let snippet = present(result.content)
        .map(|content| truncate_chars(&strip_tags(&content), MAX_SNIPPET_CHARS))
        .unwrap_or_default();
    Some(SearchHit {
        title,
        url,
        snippet,
        engines: result.engines,
        published_date: present(result.published_date),
    })
}

pub fn parse_searxng(body: &[u8]) -> Result<ParsedSearch, WebError> {
    let response: SearxngResponse = serde_json::from_slice(body)
        .map_err(|_| index_unavailable(Unavailability::IndexMalformed))?;
    let unresponsive_engines = response
        .unresponsive_engines
        .into_iter()
        .map(|engine| engine.into_name())
        .collect();
    let mut seen = HashSet::new();
    let hits: Vec<SearchHit> = response
        .results
        .into_iter()
        .filter_map(hit_from)
        .filter(|hit| seen.insert(normalised_url_key(&hit.url)))
        .collect();
    Ok(ParsedSearch {
        hits,
        unresponsive_engines,
    })
}

pub fn search_client() -> Result<reqwest::Client, WebError> {
    SearchTransport::default().client()
}

pub fn enabled_engines(config: &SearxngConfig, category: &str) -> HashSet<String> {
    config
        .engines
        .iter()
        .filter(|engine| engine.enabled)
        .filter(|engine| engine.categories.iter().any(|entry| entry == category))
        .map(|engine| engine.name.clone())
        .collect()
}

pub fn every_engine_failed(enabled: &HashSet<String>, unresponsive: &[String]) -> bool {
    if unresponsive.is_empty() {
        return false;
    }
    enabled.is_empty() || enabled.iter().all(|engine| unresponsive.contains(engine))
}

async fn category_engines(client: &reqwest::Client, base: &str, category: &str) -> HashSet<String> {
    let Ok(url) = reqwest::Url::parse(&format!("{}/config", base.trim().trim_end_matches('/')))
    else {
        return HashSet::new();
    };
    let Ok(response) = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
    else {
        return HashSet::new();
    };
    if !response.status().is_success() {
        return HashSet::new();
    }
    let Ok(body) = crate::web::fetch::read_capped(response, MAX_SEARCH_BODY_BYTES).await else {
        return HashSet::new();
    };
    serde_json::from_slice::<SearxngConfig>(&body.bytes)
        .map(|config| enabled_engines(&config, category))
        .unwrap_or_default()
}

pub async fn request_searxng(
    client: &reqwest::Client,
    base: &str,
    request: &SearchRequest,
    safesearch: SafeSearch,
) -> Result<ParsedSearch, WebError> {
    let url = search_url(base, request, safesearch)?;
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|error| {
            tracing::warn!(
                error = %error.without_url(),
                host = %index_host(base),
                "search index request failed"
            );
            index_unavailable(Unavailability::IndexUnreachable)
        })?;
    let status = response.status();
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(index_unavailable(Unavailability::IndexThrottled));
    }
    if !status.is_success() {
        tracing::warn!(
            status = status.as_u16(),
            "search index returned an error status"
        );
        return Err(index_unavailable(Unavailability::IndexError));
    }
    let body = crate::web::fetch::read_capped(response, MAX_SEARCH_BODY_BYTES)
        .await
        .map_err(|_| index_unavailable(Unavailability::IndexMalformed))?;
    let parsed = parse_searxng(&body.bytes)?;
    if !parsed.unresponsive_engines.is_empty() {
        tracing::warn!(
            engines = ?parsed.unresponsive_engines,
            "search index reported unresponsive engines"
        );
    }
    Ok(parsed)
}

pub async fn settle_search(
    client: &reqwest::Client,
    base: &str,
    request: &SearchRequest,
    parsed: ParsedSearch,
) -> Result<Vec<SearchHit>, WebError> {
    if parsed.hits.is_empty() && !parsed.unresponsive_engines.is_empty() {
        let enabled = category_engines(client, base, request.category.as_str()).await;
        if every_engine_failed(&enabled, &parsed.unresponsive_engines) {
            return Err(index_unavailable(Unavailability::NoEnginesReachable));
        }
    }
    Ok(parsed.hits)
}

#[cfg(any(test, feature = "testing"))]
pub async fn query_searxng(
    client: &reqwest::Client,
    base: &str,
    request: &SearchRequest,
) -> Result<Vec<SearchHit>, WebError> {
    let parsed = request_searxng(client, base, request, SafeSearch::Moderate).await?;
    settle_search(client, base, request, parsed).await
}

#[cfg(test)]
#[path = "searxng_tests.rs"]
mod tests;
