use std::sync::Arc;
use std::time::Duration;

use async_trait::async_trait;

use crate::admin::AdminClient;
use crate::auth_context::AuthContext;
use crate::ids::TenantId;
use crate::ratelimit::RateLimiter;
use crate::web::category_pack::CategoryPacks;
use crate::web::error::{Unavailability, WebError};
use crate::web::extract::{PageKind, classify, extract_page_blocking};
use crate::web::fetch::{Fetcher, HopGuard, OpenHops};
use crate::web::governance::{
    SearchAudit, audit, dlp_refusal_outcome, fetch_events, refuse_secret_query, refuse_secret_url,
    refused_fetch_event, refused_search_event, search_event, subject,
};
use crate::web::policy::{
    PolicyCache, WebPolicy, blocked_count, filtering_view, observing_denials, url_hostname,
};
use crate::web::render::{filter_hits, mark_untrusted, render_text, search_cache_key};
use crate::web::request::{FetchRequest, SearchRequest};
use crate::web::searxng::{SafeSearch, SearchHit, request_searxng, search_client, settle_search};
use crate::web::text::truncate_chars;
use ellmgate_gateway_api::web::{
    FetchFormat, WebAccessDetail, WebFetchResponse, WebSearchResponse, WebSearchResult,
};

pub const WEB_SEARCH_OPERATION: &str = "search";
pub const WEB_FETCH_OPERATION: &str = "fetch";
pub const WEB_SEARCH_BUDGET_PER_MINUTE: u32 = 30;
pub const WEB_FETCH_BUDGET_PER_MINUTE: u32 = 60;
pub const SEARCH_CACHE_TTL_SECS: i64 = 600;
pub const CONTENT_RESULT_COUNT: usize = 3;
pub const CONTENT_CHAR_BUDGET: usize = 4000;
const CONTENT_FETCH_TIMEOUT: Duration = Duration::from_secs(10);
const HTML_ACCEPT: &str = "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5";
const TEXT_ACCEPT: &str = "text/plain,text/html;q=0.9,*/*;q=0.5";

#[async_trait]
pub trait SearchCache: Send + Sync {
    async fn get(&self, key: &str) -> Option<Vec<SearchHit>>;
    async fn put(&self, key: &str, hits: &[SearchHit]);

    async fn note_unresponsive(&self, _backend: &str, _category: &str, _engines: &[String]) {}
}

#[async_trait]
impl SearchCache for RateLimiter {
    async fn get(&self, key: &str) -> Option<Vec<SearchHit>> {
        self.get_json::<Vec<SearchHit>>(key).await
    }

    async fn put(&self, key: &str, hits: &[SearchHit]) {
        self.set_json(key, &hits, SEARCH_CACHE_TTL_SECS).await;
    }

    async fn note_unresponsive(&self, backend: &str, category: &str, engines: &[String]) {
        crate::web::health::record_unresponsive(self.redis(), backend, category, engines).await;
    }
}

#[cfg(any(test, feature = "testing"))]
pub struct NoSearchCache;

#[cfg(any(test, feature = "testing"))]
#[async_trait]
impl SearchCache for NoSearchCache {
    async fn get(&self, _key: &str) -> Option<Vec<SearchHit>> {
        None
    }

    async fn put(&self, _key: &str, _hits: &[SearchHit]) {}
}

pub struct ScannedText {
    pub text: String,
    pub redactions: usize,
}

pub struct WebCaller<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub rate_limiter: &'a RateLimiter,
    pub authed: &'a AuthContext,
}

pub struct WebService {
    search_url: Option<String>,
    search_client: Option<reqwest::Client>,
    fetcher: Fetcher,
    policies: PolicyCache,
}

pub struct SearchIndex {
    pub base: String,
    pub client: reqwest::Client,
}

fn search_not_configured() -> WebError {
    WebError::unavailable(Unavailability::NotConfigured)
}

fn content_type_label(content_type: &str, bytes: &[u8]) -> String {
    let media = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !media.is_empty() {
        return media;
    }
    match classify(content_type, bytes) {
        PageKind::Html => String::from("text/html"),
        PageKind::Text => String::from("text/plain"),
        PageKind::Pdf => String::from("application/pdf"),
        PageKind::Binary => String::from("application/octet-stream"),
    }
}

pub fn dense_lines(text: &str) -> String {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .collect::<Vec<_>>()
        .join("\n")
}

fn unscanned(text: &str) -> ScannedText {
    ScannedText {
        text: text.to_string(),
        redactions: 0,
    }
}

pub(crate) async fn scan_with(
    scanner: Option<&dyn crate::content_dlp::ContentScanner>,
    authed: &AuthContext,
    surface: &'static str,
    text: &str,
) -> Result<ScannedText, WebError> {
    let Some(scanner) = scanner else {
        return Ok(unscanned(text));
    };
    let mut texts = [text.to_string()];
    let redactions = crate::content_dlp::scan_outbound_texts(
        scanner,
        authed,
        &gateway_core::content_dlp::DlpScanContext::surface(surface),
        &mut texts,
    )
    .await
    .map_err(WebError::from_gateway)?;
    let [scanned] = texts;
    Ok(ScannedText {
        text: scanned,
        redactions,
    })
}

impl WebService {
    pub fn new(search_url: Option<String>, fetcher: Fetcher) -> Self {
        Self::with_search_client(search_url, fetcher, search_client().ok())
    }

    pub(crate) fn with_search_client(
        search_url: Option<String>,
        fetcher: Fetcher,
        search_client: Option<reqwest::Client>,
    ) -> Self {
        Self {
            search_url: search_url
                .map(|url| url.trim().to_string())
                .filter(|url| !url.is_empty()),
            search_client,
            fetcher,
            policies: PolicyCache::new(),
        }
    }

    pub fn with_category_packs(self, packs: CategoryPacks) -> Self {
        Self {
            policies: PolicyCache::with_packs(packs),
            ..self
        }
    }

    pub fn fetcher(&self) -> &Fetcher {
        &self.fetcher
    }

    pub fn backend_url(&self) -> Result<String, WebError> {
        self.search_url.clone().ok_or_else(search_not_configured)
    }

    pub fn search_index(&self) -> Result<SearchIndex, WebError> {
        let base = self.backend_url()?;
        let client = self
            .search_client
            .clone()
            .ok_or_else(|| WebError::unavailable(Unavailability::ClientUnavailable))?;
        Ok(SearchIndex { base, client })
    }

    pub async fn policy_for(
        &self,
        admin: &dyn AdminClient,
        tenant: TenantId,
    ) -> Result<Arc<WebPolicy>, WebError> {
        self.policies.load(admin, tenant).await
    }

    async fn admit(
        &self,
        caller: &WebCaller<'_>,
        operation: &str,
        budget: u32,
    ) -> Result<Arc<WebPolicy>, WebError> {
        caller
            .rate_limiter
            .check_web_operation(
                caller.authed.tenant(),
                &crate::routes::mcp::mcp_operation_principal(caller.authed),
                operation,
                budget,
            )
            .await
            .map_err(WebError::from_gateway)?;
        self.policies
            .load(caller.admin.as_ref(), caller.authed.tenant())
            .await
    }

    async fn scan(
        &self,
        caller: &WebCaller<'_>,
        surface: &'static str,
        text: &str,
    ) -> Result<ScannedText, WebError> {
        let scanner = crate::routes::chat::resolve_content_scanner(
            caller.admin,
            caller.rate_limiter,
            caller.authed,
        )
        .await
        .map_err(WebError::from_gateway)?;
        scan_with(scanner.as_deref(), caller.authed, surface, text).await
    }

    pub async fn search(
        &self,
        caller: &WebCaller<'_>,
        request: SearchRequest,
        content: &dyn HopGuard,
    ) -> Result<WebSearchResponse, WebError> {
        let policy = self
            .admit(caller, WEB_SEARCH_OPERATION, WEB_SEARCH_BUDGET_PER_MINUTE)
            .await?;
        let category = request.category.as_str();
        let user = subject(caller.authed);
        let scanned_query = match self
            .scan(
                caller,
                gateway_core::content_dlp::DLP_SURFACE_WEB_SEARCH,
                &request.query,
            )
            .await
        {
            Ok(scanned) => scanned,
            Err(error) => {
                let outcome = dlp_refusal_outcome(&error);
                audit(
                    caller,
                    refused_search_event(&user, category, WebAccessDetail::Dlp, outcome),
                );
                return Err(error);
            }
        };
        let query = scanned_query.text;
        if let Err(error) = refuse_secret_query(&query) {
            let outcome = dlp_refusal_outcome(&error);
            audit(
                caller,
                refused_search_event(&user, category, WebAccessDetail::SecretDetected, outcome),
            );
            return Err(error);
        }
        let scanned = SearchRequest { query, ..request };
        let outcome = self
            .search_with_policy_guarded(
                caller.authed.tenant(),
                &policy,
                &scanned,
                caller.rate_limiter,
                content,
            )
            .await;
        let would_withhold = match &outcome {
            Ok(response) if policy.is_observing() => {
                let urls: Vec<&str> = response
                    .results
                    .iter()
                    .map(|item| item.url.as_str())
                    .collect();
                blocked_count(&policy, &urls)
            }
            _ => 0,
        };
        let recorded = SearchAudit {
            user_subject: &user,
            policy: Some(policy.policy()),
            category,
            scanned_query: &scanned.query,
            would_withhold,
        };
        audit(caller, search_event(&recorded, &outcome));
        outcome
    }

    pub async fn search_with_policy(
        &self,
        tenant: TenantId,
        policy: &WebPolicy,
        request: &SearchRequest,
        cache: &dyn SearchCache,
    ) -> Result<WebSearchResponse, WebError> {
        self.search_with_policy_guarded(tenant, policy, request, cache, &OpenHops)
            .await
    }

    pub async fn search_with_policy_guarded(
        &self,
        tenant: TenantId,
        policy: &WebPolicy,
        request: &SearchRequest,
        cache: &dyn SearchCache,
        content: &dyn HopGuard,
    ) -> Result<WebSearchResponse, WebError> {
        let backend = self.backend_url()?;
        let safesearch = SafeSearch::for_policy(policy);
        let key = search_cache_key(tenant, &backend, request, safesearch);
        let hits = match cache.get(&key).await {
            Some(hits) => hits,
            None => {
                let index = self.search_index()?;
                let parsed =
                    request_searxng(&index.client, &index.base, request, safesearch).await?;
                if !parsed.unresponsive_engines.is_empty() {
                    cache
                        .note_unresponsive(
                            &backend,
                            request.category.as_str(),
                            &parsed.unresponsive_engines,
                        )
                        .await;
                }
                let hits = settle_search(&index.client, &index.base, request, parsed).await?;
                if !hits.is_empty() {
                    cache.put(&key, &hits).await;
                }
                hits
            }
        };
        let filtered = filter_hits(&filtering_view(policy), &hits, request.num_results as usize);
        let contents = if request.include_content {
            self.page_extracts(policy, &filtered.allowed, content).await
        } else {
            Vec::new()
        };
        let results: Vec<WebSearchResult> = filtered
            .allowed
            .into_iter()
            .enumerate()
            .map(|(index, hit)| WebSearchResult {
                title: hit.title,
                url: hit.url,
                snippet: hit.snippet,
                engines: hit.engines,
                published_date: hit.published_date,
                content: contents.get(index).cloned().flatten(),
            })
            .collect();
        let text = render_text(&request.query, &results, filtered.withheld);
        Ok(WebSearchResponse {
            query: request.query.clone(),
            results,
            withheld: filtered.withheld,
            text,
        })
    }

    async fn page_extract(
        &self,
        policy: &WebPolicy,
        raw_url: &str,
        content: &dyn HopGuard,
    ) -> Option<String> {
        let url = reqwest::Url::parse(raw_url).ok()?;
        content.check(&url).await.ok()?;
        let page = self
            .fetcher
            .fetch_guarded(policy, &url, HTML_ACCEPT, CONTENT_FETCH_TIMEOUT, content)
            .await
            .ok()?;
        let extracted = extract_page_blocking(page, FetchFormat::Text).await.ok()?;
        let content = dense_lines(&extracted.content);
        (!content.is_empty()).then(|| truncate_chars(&content, CONTENT_CHAR_BUDGET))
    }

    async fn page_extracts(
        &self,
        policy: &WebPolicy,
        hits: &[SearchHit],
        content: &dyn HopGuard,
    ) -> Vec<Option<String>> {
        let pending = hits
            .iter()
            .take(CONTENT_RESULT_COUNT)
            .map(|hit| self.page_extract(policy, &hit.url, content));
        futures::future::join_all(pending).await
    }

    pub async fn fetch(
        &self,
        caller: &WebCaller<'_>,
        request: FetchRequest,
        hops: &dyn HopGuard,
    ) -> Result<WebFetchResponse, WebError> {
        let policy = self
            .admit(caller, WEB_FETCH_OPERATION, WEB_FETCH_BUDGET_PER_MINUTE)
            .await?;
        let user = subject(caller.authed);
        let scanned_url = match self
            .scan(
                caller,
                gateway_core::content_dlp::DLP_SURFACE_WEB_FETCH,
                request.url.as_str(),
            )
            .await
        {
            Ok(scanned) => scanned,
            Err(error) => {
                let outcome = dlp_refusal_outcome(&error);
                audit(
                    caller,
                    refused_fetch_event(&user, WebAccessDetail::Dlp, outcome),
                );
                return Err(error);
            }
        };
        if scanned_url.redactions > 0 || scanned_url.text != request.url.as_str() {
            let error = WebError::invalid(
                "url",
                "The URL contains content this organisation's data protection policy does not permit to leave the network.",
            );
            audit(
                caller,
                refused_fetch_event(&user, WebAccessDetail::Dlp, dlp_refusal_outcome(&error)),
            );
            return Err(error);
        }
        if let Err(error) = refuse_secret_url(&scanned_url.text) {
            audit(
                caller,
                refused_fetch_event(
                    &user,
                    WebAccessDetail::SecretDetected,
                    dlp_refusal_outcome(&error),
                ),
            );
            return Err(error);
        }
        let requested_host = url_hostname(request.url.as_str());
        let (outcome, observed) =
            observing_denials(self.fetch_with_policy_guarded(&policy, &request, hops)).await;
        for recorded in fetch_events(&user, requested_host.as_deref(), &outcome, &observed) {
            audit(caller, recorded);
        }
        outcome
    }

    pub async fn fetch_with_policy(
        &self,
        policy: &WebPolicy,
        request: &FetchRequest,
    ) -> Result<WebFetchResponse, WebError> {
        self.fetch_with_policy_guarded(policy, request, &OpenHops)
            .await
    }

    pub async fn fetch_with_policy_guarded(
        &self,
        policy: &WebPolicy,
        request: &FetchRequest,
        hops: &dyn HopGuard,
    ) -> Result<WebFetchResponse, WebError> {
        let accept = match request.format {
            FetchFormat::Text => TEXT_ACCEPT,
            FetchFormat::Markdown | FetchFormat::Html => HTML_ACCEPT,
        };
        let page = self
            .fetcher
            .fetch_guarded(
                policy,
                &request.url,
                accept,
                Duration::from_secs(request.timeout_secs),
                hops,
            )
            .await?;
        let url = page.final_url.to_string();
        let content_type = content_type_label(&page.content_type, &page.bytes);
        let downloaded_in_part = page.truncated;
        let extracted = extract_page_blocking(page, request.format).await?;
        let over_budget = extracted.content.chars().count() > request.max_chars;
        let budgeted = if over_budget {
            truncate_chars(&extracted.content, request.max_chars)
        } else {
            extracted.content
        };
        let truncated = downloaded_in_part || over_budget;
        let content = mark_untrusted(&url, &budgeted);
        Ok(WebFetchResponse {
            url,
            content_type,
            title: extracted.title,
            content,
            truncated,
        })
    }
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
