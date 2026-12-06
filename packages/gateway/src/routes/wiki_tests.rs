use axum::response::IntoResponse;

use super::*;

fn license(tier: crate::admin::LicenseTier) -> LicenseStatus {
    LicenseStatus {
        enforced: false,
        status: crate::admin::LicenseState::Active,
        licensed: true,
        tier,
        expires_at: None,
        entitlement_token: None,
        audit_trail: None,
    }
}

#[test]
fn the_community_edition_never_entitles_wiki_reads() {
    assert!(!crate::extensions::current().is_enterprise());
    assert!(crate::extensions::current().wiki.is_none());
    assert!(!wiki_entitled(&license(
        crate::admin::LicenseTier::Community
    )));
    assert!(!wiki_entitled(&license(
        crate::admin::LicenseTier::Enterprise
    )));
    assert!(licensed_wiki(&license(crate::admin::LicenseTier::Enterprise)).is_none());
}

#[tokio::test]
async fn a_refused_wiki_read_is_a_403_with_the_license_required_code() {
    let response = wiki_requires_enterprise().into_response();
    assert_eq!(response.status(), axum::http::StatusCode::FORBIDDEN);
    assert_eq!(
        response
            .headers()
            .get("x-ellmgate-error-code")
            .and_then(|value| value.to_str().ok()),
        Some("license_required")
    );
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("body");
    let body: serde_json::Value = serde_json::from_slice(&bytes).expect("json");
    assert_eq!(body["error"]["code"], "license_required");
    assert_eq!(body["error"]["details"]["requirement"], "edition");
}

#[tokio::test]
async fn a_wiki_read_without_the_licence_feature_names_the_feature() {
    let response = wiki_requires_feature("wikiFeature").into_response();
    assert_eq!(response.status(), axum::http::StatusCode::FORBIDDEN);
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("body");
    let body: serde_json::Value = serde_json::from_slice(&bytes).expect("json");
    assert_eq!(body["error"]["code"], "license_required");
    assert_eq!(body["error"]["details"]["requirement"], "feature");
    assert_eq!(body["error"]["details"]["feature"], "wikiFeature");
}

fn parse(raw: &str) -> std::result::Result<WikiSectionsQuery, String> {
    let uri: axum::http::Uri = format!("http://gateway.test/api/v1/wiki/sections?{raw}")
        .parse()
        .unwrap_or_else(|error| panic!("uri: {error}"));
    Query::<WikiSectionsQuery>::try_from_uri(&uri)
        .map(|Query(query)| query)
        .map_err(|error| error.to_string())
}

fn query(raw: &str) -> WikiSectionsQuery {
    parse(raw).unwrap_or_else(|error| panic!("query: {error}"))
}

#[test]
fn the_list_query_pages_by_cursor_and_refuses_offsets() {
    assert!(parse("offset=10").is_err());
    let parsed = query("cursor=eyJ2IjoxLCJwIjo1MH0&limit=20&pageSlug=platform");
    let page = validated_page(&parsed).unwrap_or_else(|error| panic!("page: {error:?}"));
    assert_eq!(page.limit, 20);
    assert_eq!(page.cursor, Some("eyJ2IjoxLCJwIjo1MH0"));
    assert_eq!(page.page_slug, Some("platform"));
}

#[test]
fn the_list_query_refuses_an_out_of_range_limit_or_a_malformed_cursor() {
    assert!(validated_page(&query("limit=0")).is_err());
    assert!(validated_page(&query("limit=101")).is_err());
    assert!(validated_page(&query("cursor=a%20b")).is_err());
}

#[test]
fn an_unreachable_wiki_is_a_503_with_retry_after() {
    let response = GatewayError::Refused(WIKI_UNAVAILABLE).into_response();
    assert_eq!(
        response.status(),
        axum::http::StatusCode::SERVICE_UNAVAILABLE
    );
    assert!(response.headers().get("retry-after").is_some());
}

fn parse_retrieval(raw: &str) -> std::result::Result<WikiRetrievalQuery, String> {
    let uri: axum::http::Uri = format!("http://gateway.test/api/v1/wiki/retrieval?{raw}")
        .parse()
        .unwrap_or_else(|error| panic!("uri: {error}"));
    Query::<WikiRetrievalQuery>::try_from_uri(&uri)
        .map(|Query(query)| query)
        .map_err(|error| error.to_string())
}

fn retrieval(raw: &str) -> WikiRetrievalQuery {
    parse_retrieval(raw).unwrap_or_else(|error| panic!("query: {error}"))
}

#[test]
fn the_retrieval_query_takes_a_trimmed_query_and_a_bounded_limit() {
    let parsed = retrieval("query=%20release%20policy%20&limit=5");
    let request = validated_retrieval(&parsed).unwrap_or_else(|error| panic!("{error:?}"));
    assert_eq!(request.query, "release policy");
    assert_eq!(request.limit, 5);
    let defaulted = retrieval("query=release");
    assert_eq!(
        validated_retrieval(&defaulted)
            .unwrap_or_else(|error| panic!("{error:?}"))
            .limit,
        DEFAULT_RETRIEVAL_LIMIT
    );
}

#[test]
fn the_retrieval_query_refuses_scope_fields_empty_text_and_out_of_range_limits() {
    assert!(parse_retrieval("query=q&clearance=restricted").is_err());
    assert!(parse_retrieval("query=q&tenantId=t").is_err());
    assert!(parse_retrieval("limit=3").is_err());
    assert!(validated_retrieval(&retrieval("query=%20%20")).is_err());
    assert!(validated_retrieval(&retrieval("query=q&limit=0")).is_err());
    assert!(validated_retrieval(&retrieval("query=q&limit=21")).is_err());
    assert!(validated_retrieval(&retrieval("query=a%00b")).is_err());
    let long = "a".repeat(MAX_RETRIEVAL_QUERY_CHARS + 1);
    assert!(validated_retrieval(&retrieval(&format!("query={long}"))).is_err());
}

#[tokio::test]
async fn the_community_gateway_refuses_a_retrieval_with_license_required() {
    let router = axum::Router::new().route(
        "/api/v1/wiki/retrieval",
        axum::routing::get(|Query(query): Query<WikiRetrievalQuery>| async move {
            if crate::extensions::current().wiki.is_none() {
                return wiki_requires_enterprise().into_response();
            }
            validated_retrieval(&query).map(|_| ()).into_response()
        }),
    );
    let response = tower::ServiceExt::oneshot(
        router,
        axum::http::Request::builder()
            .uri("/api/v1/wiki/retrieval?query=release")
            .body(axum::body::Body::empty())
            .unwrap_or_else(|error| panic!("{error}")),
    )
    .await
    .unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(response.status(), axum::http::StatusCode::FORBIDDEN);
}

const SEARCH_TOOL: &str = "knowledge_search";

fn persona_named(name: &str, rules: &[(&str, &str)]) -> crate::admin::PersonaInfo {
    crate::admin::PersonaInfo {
        name: name.to_string(),
        permission: rules
            .iter()
            .map(|(tool, action)| {
                (
                    (*tool).to_string(),
                    crate::admin::PermissionRule::Action((*action).to_string()),
                )
            })
            .collect(),
        ..crate::test_support::fake_admin::stock_default_persona()
    }
}

fn caller() -> crate::auth_context::AuthContext {
    crate::auth_context::AuthContext::for_test(
        crate::ids::TenantId::new(uuid::Uuid::from_u128(0x7e)),
        crate::ids::UserId::new(uuid::Uuid::from_u128(0x5e)),
    )
}

async fn search_outcome(
    admin: &crate::test_support::fake_admin::FakeAdmin,
    persona: Option<&str>,
) -> Result<()> {
    require_search_permitted(admin, &caller(), persona, SEARCH_TOOL).await
}

async fn refusal_code(outcome: Result<()>) -> (axum::http::StatusCode, String) {
    let response = match outcome {
        Ok(()) => panic!("the retrieval was permitted"),
        Err(error) => error.into_response(),
    };
    let status = response.status();
    let code = response
        .headers()
        .get("x-ellmgate-error-code")
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    (status, code)
}

#[tokio::test]
async fn a_named_persona_that_denies_the_search_tool_refuses_the_retrieval() {
    let admin = crate::test_support::fake_admin::FakeAdmin {
        persona: Some(persona_named("denied", &[(SEARCH_TOOL, "deny")])),
        ..Default::default()
    };
    let (status, code) = refusal_code(search_outcome(&admin, Some("denied")).await).await;
    assert_eq!(status, axum::http::StatusCode::FORBIDDEN);
    assert_eq!(code, "wiki_search_not_permitted");
}

#[tokio::test]
async fn a_named_persona_that_permits_the_search_tool_allows_the_retrieval() {
    let admin = crate::test_support::fake_admin::FakeAdmin {
        persona: Some(persona_named(
            "allowed",
            &[("*", "deny"), (SEARCH_TOOL, "allow")],
        )),
        ..Default::default()
    };
    assert!(search_outcome(&admin, Some("allowed")).await.is_ok());
}

#[tokio::test]
async fn without_a_named_persona_the_caller_app_default_persona_decides() {
    let denying = crate::test_support::fake_admin::FakeAdmin {
        default_persona: Some(persona_named("build", &[(SEARCH_TOOL, "deny")])),
        ..Default::default()
    };
    let (status, _) = refusal_code(search_outcome(&denying, None).await).await;
    assert_eq!(status, axum::http::StatusCode::FORBIDDEN);
    assert_eq!(
        denying.default_persona_apps(),
        vec![crate::routes::chat::system_context::caller_persona_app(
            &caller()
        )]
    );
    let permitting = crate::test_support::fake_admin::FakeAdmin::default();
    assert!(search_outcome(&permitting, None).await.is_ok());
}

#[tokio::test]
async fn a_persona_that_cannot_be_resolved_refuses_the_retrieval() {
    let admin = crate::test_support::fake_admin::FakeAdmin {
        persona: Some(persona_named("other", &[])),
        ..Default::default()
    };
    let (status, code) = refusal_code(search_outcome(&admin, Some("missing")).await).await;
    assert_eq!(status, axum::http::StatusCode::FORBIDDEN);
    assert_eq!(code, "wiki_search_not_permitted");
    let without_default = crate::test_support::fake_admin::FakeAdmin {
        no_default_persona: true,
        ..Default::default()
    };
    assert!(search_outcome(&without_default, None).await.is_err());
}

#[test]
fn the_retrieval_query_takes_a_bounded_persona_name() {
    let parsed = retrieval("query=q&persona=%20reviewer%20");
    assert_eq!(
        validated_retrieval_persona(&parsed).unwrap_or_else(|error| panic!("{error:?}")),
        Some(String::from("reviewer"))
    );
    assert_eq!(
        validated_retrieval_persona(&retrieval("query=q"))
            .unwrap_or_else(|error| panic!("{error:?}")),
        None
    );
    assert!(validated_retrieval_persona(&retrieval("query=q&persona=%20")).is_err());
    let long = "p".repeat(512);
    assert!(validated_retrieval_persona(&retrieval(&format!("query=q&persona={long}"))).is_err());
}

#[test]
fn the_retrieval_route_checks_the_persona_after_the_licence_and_before_the_wiki_call() {
    let source = include_str!("wiki.rs");
    let body = source
        .split("pub async fn retrieve(")
        .nth(1)
        .unwrap_or_else(|| panic!("retrieve handler"));
    let licensed = body.find("require_wiki(").unwrap_or(usize::MAX);
    let permitted = body.find("require_search_permitted(").unwrap_or(usize::MAX);
    let retrieved = body.find("wiki.retrieve(").unwrap_or(usize::MAX);
    assert!(licensed < permitted, "{body}");
    assert!(permitted < retrieved, "{body}");
}

#[test]
fn the_retrieval_caller_takes_the_declared_engine_client_for_the_persona_app() {
    let mut headers = HeaderMap::new();
    headers.insert(
        ellmgate_engine_api::version::CLIENT_HEADER,
        axum::http::HeaderValue::from_static("tui/1.2.3"),
    );
    let authed = AuthedUser::for_test(
        crate::ids::TenantId::new(uuid::Uuid::from_u128(0x7e)),
        crate::ids::UserId::new(uuid::Uuid::from_u128(0x5e)),
    );
    let declared = retrieval_caller(&authed, &headers);
    let undeclared = retrieval_caller(&authed, &HeaderMap::new());
    assert_eq!(declared.client_type(), Some("tui"));
    assert_eq!(undeclared.client_type(), None);
}
