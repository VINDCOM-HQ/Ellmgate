use ellmgate_gateway_api::web::{
    FetchFormat, SearchCategory, TimeRange, WebFetchRequest, WebSearchRequest,
};
use once_cell::sync::Lazy;
use regex::Regex;

use crate::web::error::WebError;

pub const MAX_QUERY_CHARS: usize = 500;
pub const DEFAULT_NUM_RESULTS: u32 = 8;
pub const MAX_NUM_RESULTS: u32 = 20;
pub const MAX_PAGE: u32 = 5;
pub const DEFAULT_FETCH_TIMEOUT_SECS: u64 = 30;
pub const MAX_FETCH_TIMEOUT_SECS: u64 = 120;
pub const MAX_URL_CHARS: usize = 4096;
pub const DEFAULT_FETCH_MAX_CHARS: usize = 100_000;
pub const MIN_FETCH_MAX_CHARS: usize = 1_000;
pub const MAX_FETCH_MAX_CHARS: usize = 200_000;

static LANGUAGE_PATTERN: Lazy<Option<Regex>> =
    Lazy::new(|| Regex::new(r"^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$").ok());

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchRequest {
    pub query: String,
    pub num_results: u32,
    pub category: SearchCategory,
    pub time_range: Option<TimeRange>,
    pub language: Option<String>,
    pub page: u32,
    pub include_content: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FetchRequest {
    pub url: reqwest::Url,
    pub format: FetchFormat,
    pub timeout_secs: u64,
    pub max_chars: usize,
}

pub const INVALID_BODY_MESSAGE: &str = "The request body is not valid.";

fn wire_error(error: serde_json::Error) -> WebError {
    tracing::debug!(error = %error, "web request body did not match the contract");
    WebError::invalid("", INVALID_BODY_MESSAGE)
}

pub fn parse_search_request(body: &[u8]) -> Result<SearchRequest, WebError> {
    let wire: WebSearchRequest = serde_json::from_slice(body).map_err(wire_error)?;
    let query = wire.query.trim().to_string();
    let query_chars = query.chars().count();
    if query_chars == 0 || query_chars > MAX_QUERY_CHARS {
        return Err(WebError::invalid(
            "query",
            format!("query must be between 1 and {MAX_QUERY_CHARS} characters."),
        ));
    }
    if query.contains('\0') {
        return Err(WebError::invalid(
            "query",
            "query must not contain null characters.",
        ));
    }
    let num_results = wire.num_results.unwrap_or(DEFAULT_NUM_RESULTS);
    if !(1..=MAX_NUM_RESULTS).contains(&num_results) {
        return Err(WebError::invalid(
            "numResults",
            format!("numResults must be between 1 and {MAX_NUM_RESULTS}."),
        ));
    }
    let page = wire.page.unwrap_or(1);
    if !(1..=MAX_PAGE).contains(&page) {
        return Err(WebError::invalid(
            "page",
            format!("page must be between 1 and {MAX_PAGE}."),
        ));
    }
    let language = match wire.language {
        None => None,
        Some(language) => {
            let valid = LANGUAGE_PATTERN
                .as_ref()
                .is_some_and(|pattern| pattern.is_match(&language));
            if !valid {
                return Err(WebError::invalid(
                    "language",
                    "language must be a language code such as en, de, or en-AU.",
                ));
            }
            Some(language)
        }
    };
    Ok(SearchRequest {
        query,
        num_results,
        category: wire.category.unwrap_or_default(),
        time_range: wire.time_range,
        language,
        page,
        include_content: wire.include_content.unwrap_or(true),
    })
}

pub fn parse_fetch_url(raw: &str) -> Result<reqwest::Url, WebError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_URL_CHARS {
        return Err(WebError::invalid(
            "url",
            format!("url must be between 1 and {MAX_URL_CHARS} characters."),
        ));
    }
    if trimmed.chars().any(char::is_control) {
        return Err(WebError::invalid(
            "url",
            "url must not contain control characters.",
        ));
    }
    let url = reqwest::Url::parse(trimmed)
        .map_err(|_| WebError::invalid("url", "url must be a valid http or https URL."))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err(WebError::invalid("url", "url must use http or https."));
    }
    if url.host_str().is_none_or(str::is_empty) {
        return Err(WebError::invalid("url", "url must include a host name."));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(WebError::invalid(
            "url",
            "url must not contain credentials.",
        ));
    }
    Ok(url)
}

pub fn parse_fetch_request(body: &[u8]) -> Result<FetchRequest, WebError> {
    let wire: WebFetchRequest = serde_json::from_slice(body).map_err(wire_error)?;
    let url = parse_fetch_url(&wire.url)?;
    let timeout_secs = wire.timeout_seconds.unwrap_or(DEFAULT_FETCH_TIMEOUT_SECS);
    if !(1..=MAX_FETCH_TIMEOUT_SECS).contains(&timeout_secs) {
        return Err(WebError::invalid(
            "timeoutSeconds",
            format!("timeoutSeconds must be between 1 and {MAX_FETCH_TIMEOUT_SECS}."),
        ));
    }
    let max_chars = wire.max_chars.unwrap_or(DEFAULT_FETCH_MAX_CHARS);
    if !(MIN_FETCH_MAX_CHARS..=MAX_FETCH_MAX_CHARS).contains(&max_chars) {
        return Err(WebError::invalid(
            "maxChars",
            format!("maxChars must be between {MIN_FETCH_MAX_CHARS} and {MAX_FETCH_MAX_CHARS}."),
        ));
    }
    Ok(FetchRequest {
        url,
        format: wire.format.unwrap_or_default(),
        timeout_secs,
        max_chars,
    })
}

#[cfg(test)]
#[path = "request_tests.rs"]
mod tests;
