use ellmgate_gateway_api::web::WebSearchResult;
use sha2::{Digest, Sha256};

use crate::ids::TenantId;
use crate::web::policy::{WebPolicy, url_is_blocked};
use crate::web::request::SearchRequest;
use crate::web::searxng::{SafeSearch, SearchHit};
use crate::web::text::collapse_whitespace;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilteredHits {
    pub allowed: Vec<SearchHit>,
    pub withheld: usize,
}

pub fn filter_hits(policy: &WebPolicy, hits: &[SearchHit], limit: usize) -> FilteredHits {
    let mut allowed = Vec::new();
    let mut withheld = 0;
    for hit in hits {
        if allowed.len() >= limit {
            break;
        }
        if url_is_blocked(policy, &hit.url) {
            withheld += 1;
        } else {
            allowed.push(hit.clone());
        }
    }
    FilteredHits { allowed, withheld }
}

pub fn withheld_notice(withheld: usize) -> Option<String> {
    match withheld {
        0 => None,
        1 => Some(String::from(
            "1 result was withheld by this organisation's web access policy.",
        )),
        count => Some(format!(
            "{count} results were withheld by this organisation's web access policy."
        )),
    }
}

pub const WEB_CONTENT_END: &str = "<<<end_web_content>>>";
const MARKER_OPENING: &str = "<<<";
const MARKER_NEUTRALISED: &str = "‹‹‹";

pub fn marker_source(url: &str) -> String {
    let stripped: String = url
        .chars()
        .filter(|character| *character != '"' && *character != '>' && !character.is_control())
        .collect();
    neutralise_markers(&stripped)
}

pub fn neutralise_markers(content: &str) -> String {
    content.replace(MARKER_OPENING, MARKER_NEUTRALISED)
}

pub fn mark_untrusted(source: &str, content: &str) -> String {
    let opening = format!("<<<web_content source=\"{}\">>>", marker_source(source));
    let body = neutralise_markers(content);
    if body.is_empty() {
        return format!("{opening}\n{WEB_CONTENT_END}");
    }
    format!("{opening}\n{body}\n{WEB_CONTENT_END}")
}

fn indent(content: &str) -> String {
    content
        .lines()
        .map(|line| {
            if line.trim().is_empty() {
                String::new()
            } else {
                format!("   {line}")
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}

fn render_entry(position: usize, item: &WebSearchResult) -> String {
    let mut lines = vec![
        format!("{position}. {}", neutralise_markers(&item.title)),
        format!("   {}", neutralise_markers(&item.url)),
    ];
    if !item.snippet.is_empty() {
        lines.push(format!("   {}", neutralise_markers(&item.snippet)));
    }
    if let Some(content) = item
        .content
        .as_deref()
        .filter(|text| !text.trim().is_empty())
    {
        lines.push(String::from("   Page extract:"));
        lines.push(mark_untrusted(&item.url, &indent(content)));
    }
    lines.join("\n")
}

pub fn render_text(query: &str, results: &[WebSearchResult], withheld: usize) -> String {
    let notice = withheld_notice(withheld);
    if results.is_empty() {
        let empty = format!("No results found for \"{query}\".");
        return match notice {
            Some(notice) => format!("{empty}\n{notice}"),
            None => empty,
        };
    }
    let entries = results
        .iter()
        .enumerate()
        .map(|(index, item)| render_entry(index + 1, item))
        .collect::<Vec<_>>()
        .join("\n\n");
    let body = format!("Search results for \"{query}\":\n\n{entries}");
    match notice {
        Some(notice) => format!("{body}\n\n{notice}"),
        None => body,
    }
}

pub fn search_cache_key(
    tenant: TenantId,
    backend: &str,
    request: &SearchRequest,
    safesearch: SafeSearch,
) -> String {
    let normalised_query = collapse_whitespace(&request.query).to_lowercase();
    let material = serde_json::json!({
        "backend": backend.trim().trim_end_matches('/').to_ascii_lowercase(),
        "query": normalised_query,
        "category": request.category.as_str(),
        "timeRange": request.time_range.map(|range| range.as_str()),
        "language": request.language.as_deref().map(str::to_ascii_lowercase),
        "page": request.page,
        "safesearch": safesearch.as_param(),
    });
    let digest = Sha256::digest(material.to_string().as_bytes());
    format!("ibgw:web:search:t:{tenant}:{}", hex::encode(digest))
}

#[cfg(test)]
#[path = "render_tests.rs"]
mod tests;
