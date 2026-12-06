use axum::Json;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use ellmgate_gateway_api::common::Data;
use ellmgate_gateway_api::wiki::{
    WikiRetrieval, WikiRetrievalQuery, WikiSectionList, WikiSectionsQuery,
};
use gateway_core::service_refusal::ServiceRefusal;
use tracing::warn;

use crate::admin::{AdminClient, LicenseStatus};
use crate::auth::AuthedUser;
use crate::auth_context::{AuthContext, client_type_from_client_header};
use crate::error::{ForbiddenReason, GatewayError, Result};
use crate::routes::chat::system_context::{PersonaSelector, caller_persona_app, resolve_persona};
use crate::state::AppState;
use crate::wiki_seam::{
    WikiCaller, WikiExtension, WikiRetrievalRequest, WikiSectionsPage, persona_permits_search,
};

const DEFAULT_LIMIT: u32 = 50;
const MAX_LIMIT: u32 = 100;
const MAX_CURSOR: usize = 512;
const MAX_PAGE_SLUG: usize = 256;
const DEFAULT_RETRIEVAL_LIMIT: u32 = 8;
const MAX_RETRIEVAL_LIMIT: u32 = 20;
const MAX_RETRIEVAL_QUERY_CHARS: usize = 2_000;

pub const WIKI_UNAVAILABLE: ServiceRefusal = ServiceRefusal::new(
    StatusCode::SERVICE_UNAVAILABLE,
    "wiki_unavailable",
    "The organisational wiki is unavailable. Try again shortly.",
);

pub const WIKI_SEARCH_NOT_PERMITTED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::FORBIDDEN,
    "wiki_search_not_permitted",
    "The selected agent may not search the organisational wiki.",
);

fn wiki_requires_enterprise() -> GatewayError {
    tracing::info!("wiki read refused: the Enterprise edition is required");
    GatewayError::Forbidden(ForbiddenReason::EnterpriseEditionRequired)
}

fn wiki_requires_feature(feature: &'static str) -> GatewayError {
    tracing::info!("wiki read refused: the licence does not include the wiki feature");
    GatewayError::Forbidden(ForbiddenReason::LicenseFeatureRequired(feature))
}

#[must_use]
pub fn licensed_wiki(license: &LicenseStatus) -> Option<&'static dyn WikiExtension> {
    crate::extensions::current()
        .wiki
        .filter(|wiki| wiki.licensed(license))
}

#[must_use]
pub fn wiki_entitled(license: &LicenseStatus) -> bool {
    licensed_wiki(license).is_some()
}

async fn require_wiki(state: &AppState, authed: &AuthedUser) -> Result<&'static dyn WikiExtension> {
    let Some(installed) = crate::extensions::current().wiki else {
        return Err(wiki_requires_enterprise());
    };
    let license = crate::routes::chat::license_status_cached(
        &state.admin,
        &state.rate_limiter,
        authed.tenant(),
    )
    .await
    .map_err(|_| GatewayError::Refused(WIKI_UNAVAILABLE))?;
    licensed_wiki(&license).ok_or_else(|| wiki_requires_feature(installed.license_feature()))
}

fn validated_page(query: &WikiSectionsQuery) -> Result<WikiSectionsPage<'_>> {
    let limit = query.limit.unwrap_or(DEFAULT_LIMIT);
    if !(1..=MAX_LIMIT).contains(&limit) {
        return Err(GatewayError::BadRequest("limit out of range".into()));
    }
    let cursor = query.cursor.as_deref();
    if cursor.is_some_and(|value| {
        value.is_empty()
            || value.len() > MAX_CURSOR
            || !value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
    }) {
        return Err(GatewayError::BadRequest("invalid cursor".into()));
    }
    let page_slug = query
        .page_slug
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty());
    if page_slug.is_some_and(|value| value.len() > MAX_PAGE_SLUG) {
        return Err(GatewayError::BadRequest("invalid page slug".into()));
    }
    Ok(WikiSectionsPage {
        page_slug,
        limit,
        cursor,
    })
}

pub async fn list(
    State(state): State<AppState>,
    authed: std::result::Result<AuthedUser, GatewayError>,
    Query(query): Query<WikiSectionsQuery>,
) -> Result<Json<WikiSectionList>> {
    if crate::extensions::current().wiki.is_none() {
        return Err(wiki_requires_enterprise());
    }
    let authed = authed?;
    let page = validated_page(&query)?;
    let wiki = require_wiki(&state, &authed).await?;
    let caller = WikiCaller {
        authed: &authed,
        admin: state.admin.as_ref(),
    };
    Ok(Json(wiki.list_sections(caller, page).await?))
}

fn validated_retrieval(query: &WikiRetrievalQuery) -> Result<WikiRetrievalRequest<'_>> {
    let limit = query.limit.unwrap_or(DEFAULT_RETRIEVAL_LIMIT);
    if !(1..=MAX_RETRIEVAL_LIMIT).contains(&limit) {
        return Err(GatewayError::BadRequest("limit out of range".into()));
    }
    let text = query.query.trim();
    if text.is_empty()
        || text.chars().count() > MAX_RETRIEVAL_QUERY_CHARS
        || text
            .chars()
            .any(|ch| ch.is_control() && ch != '\n' && ch != '\t')
    {
        return Err(GatewayError::BadRequest("invalid query".into()));
    }
    Ok(WikiRetrievalRequest { query: text, limit })
}

fn validated_retrieval_persona(query: &WikiRetrievalQuery) -> Result<Option<String>> {
    crate::routes::mcp::validate_persona(query.persona.as_deref())
}

pub(crate) async fn require_search_permitted(
    admin: &dyn AdminClient,
    caller: &AuthContext,
    persona: Option<&str>,
    search_tool: &str,
) -> Result<()> {
    let selector = PersonaSelector {
        id: None,
        name: persona,
        app: caller_persona_app(caller),
    };
    let resolved = resolve_persona(admin, caller.tenant(), selector).await;
    if persona_permits_search(
        resolved.as_ref().ok().map(|info| &info.permission),
        search_tool,
    ) {
        return Ok(());
    }
    warn!("wiki retrieval refused: the selected persona does not permit the wiki search tool");
    Err(GatewayError::Refused(WIKI_SEARCH_NOT_PERMITTED))
}

fn retrieval_caller(authed: &AuthedUser, headers: &HeaderMap) -> AuthContext {
    let declared = headers
        .get(ellmgate_engine_api::version::CLIENT_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(client_type_from_client_header);
    AuthContext::oidc(authed.clone()).with_client_type(declared)
}

pub async fn retrieve(
    State(state): State<AppState>,
    headers: HeaderMap,
    authed: std::result::Result<AuthedUser, GatewayError>,
    Query(query): Query<WikiRetrievalQuery>,
) -> Result<Json<Data<WikiRetrieval>>> {
    if crate::extensions::current().wiki.is_none() {
        return Err(wiki_requires_enterprise());
    }
    let authed = authed?;
    let request = validated_retrieval(&query)?;
    let persona = validated_retrieval_persona(&query)?;
    let wiki = require_wiki(&state, &authed).await?;
    require_search_permitted(
        state.admin.as_ref(),
        &retrieval_caller(&authed, &headers),
        persona.as_deref(),
        wiki.search_tool(),
    )
    .await?;
    let caller = WikiCaller {
        authed: &authed,
        admin: state.admin.as_ref(),
    };
    let data = wiki.retrieve(caller, request).await?;
    Ok(Json(Data { data }))
}

#[cfg(test)]
#[path = "wiki_tests.rs"]
mod tests;
