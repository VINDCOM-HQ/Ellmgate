use std::sync::{Arc, Mutex};

use axum::http::StatusCode;
use axum::response::Response;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use http_body_util::BodyExt as _;
use sha2::{Digest, Sha256};
use tracing_subscriber::fmt::MakeWriter;

use super::browser_document;
use super::test_support::*;
use super::{
    BrokerRefusal, CallbackParams, browser_page, browser_page_ok, clear_cookie_header,
    complete_callback,
};

const UPSTREAM_DIAGNOSTIC: &str = "upstream-detail-that-must-not-reach-a-browser";

fn every_refusal() -> Vec<BrokerRefusal> {
    vec![
        BrokerRefusal::InvalidRequest("server"),
        BrokerRefusal::ClientUnavailable,
        BrokerRefusal::DiscoveryRefused("discovery detail".to_string()),
        BrokerRefusal::LaunchTokenInvalid,
        BrokerRefusal::SessionRequired,
        BrokerRefusal::InitiatorMismatch,
        BrokerRefusal::UnknownState,
        BrokerRefusal::IssuerMismatch,
        BrokerRefusal::ProviderError,
        BrokerRefusal::AudienceRejected,
        BrokerRefusal::TokenExchangeFailed,
        BrokerRefusal::VaultUnavailable,
        BrokerRefusal::StoreUnavailable,
    ]
}

#[test]
fn the_page_suite_covers_every_refusal_variant() {
    for refusal in every_refusal() {
        match refusal {
            BrokerRefusal::InvalidRequest(_)
            | BrokerRefusal::ClientUnavailable
            | BrokerRefusal::DiscoveryRefused(_)
            | BrokerRefusal::LaunchTokenInvalid
            | BrokerRefusal::SessionRequired
            | BrokerRefusal::InitiatorMismatch
            | BrokerRefusal::UnknownState
            | BrokerRefusal::IssuerMismatch
            | BrokerRefusal::ProviderError
            | BrokerRefusal::AudienceRejected
            | BrokerRefusal::TokenExchangeFailed
            | BrokerRefusal::VaultUnavailable
            | BrokerRefusal::StoreUnavailable => {}
        }
    }
    assert_eq!(
        every_refusal().len(),
        13,
        "a new refusal variant must be added to every_refusal so the page suite renders it too"
    );
}

async fn body_of(response: Response) -> String {
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("browser page body is fully buffered")
        .to_bytes();
    String::from_utf8(bytes.to_vec()).expect("browser page body is utf-8")
}

fn header_of(response: &Response, name: &str) -> Option<String> {
    response
        .headers()
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string)
}

fn inline_block(document: &str, tag: &str) -> String {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = document
        .find(&open)
        .map(|at| at + open.len())
        .unwrap_or_else(|| panic!("the document carries an inline <{tag}> block"));
    let end = document[start..]
        .find(&close)
        .map(|at| at + start)
        .unwrap_or_else(|| panic!("the inline <{tag}> block is closed"));
    document[start..end].to_string()
}

fn sha256_source_expression(content: &str) -> String {
    format!(
        "'sha256-{}'",
        STANDARD.encode(Sha256::digest(content.as_bytes()))
    )
}

#[tokio::test]
async fn the_confirmation_page_is_branded_html_rather_than_a_debug_dump() {
    let response = browser_page_ok();

    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        header_of(&response, "content-type").as_deref(),
        Some("text/html; charset=utf-8"),
        "the last page of an authorisation flow is a rendered page, not a text dump"
    );
    assert_eq!(
        header_of(&response, "cache-control").as_deref(),
        Some("no-store")
    );
    assert_eq!(
        header_of(&response, "set-cookie"),
        Some(clear_cookie_header()),
        "the broker session cookie is still cleared on the confirmation page"
    );
    assert_eq!(
        header_of(&response, "x-content-type-options").as_deref(),
        Some("nosniff")
    );
    assert_eq!(
        header_of(&response, "referrer-policy").as_deref(),
        Some("no-referrer")
    );

    let body = body_of(response).await;
    assert!(
        body.starts_with("<!doctype html>"),
        "the confirmation page is a complete document"
    );
    assert!(body.contains("Authorisation complete"));
    assert!(
        body.contains(r#"<meta name="viewport" content="width=device-width, initial-scale=1">"#),
        "the page has to be legible on a phone"
    );
    assert!(
        body.contains("prefers-color-scheme: dark"),
        "the page renders correctly in both light and dark"
    );
}

#[test]
fn the_confirmation_page_carries_no_resource_indicator_jargon() {
    let body = browser_document::success().to_ascii_lowercase();
    for jargon in [
        "bind",
        "binding",
        "destination",
        "audience",
        "resource indicator",
        "rfc",
        "8707",
        "token",
        "oauth",
    ] {
        assert!(
            !body.contains(jargon),
            "the person who just clicked Authorize cannot act on `{jargon}`"
        );
    }
}

#[test]
fn both_audience_verdicts_render_one_confirmation_page() {
    let once = browser_document::success();
    let again = browser_document::success();
    assert_eq!(
        once, again,
        "the audience verdict is an administrator's signal, not a difference the browser renders"
    );
}

#[test]
fn the_confirmation_page_offers_closing_the_tab_without_promising_it() {
    let body = browser_document::success();
    assert!(
        body.contains("You can close this tab"),
        "not closing has to be the normal state, stated plainly"
    );
    for promise in [
        "closing in",
        "seconds",
        "automatically",
        "countdown",
        "will close",
    ] {
        assert!(
            !body.to_ascii_lowercase().contains(promise),
            "the page must not promise a close it cannot deliver: `{promise}`"
        );
    }
}

#[test]
fn the_confirmation_page_attempts_to_close_the_tab_and_the_refusal_page_does_not() {
    assert!(
        browser_document::success().contains("window.close()"),
        "the close is attempted for the window.open case where it does work"
    );
    for refusal in every_refusal() {
        assert!(
            !browser_document::refusal(&refusal).contains("window.close"),
            "a refusal has to stay on screen long enough to be read: {refusal:?}"
        );
    }
}

#[tokio::test]
async fn every_refusal_page_keeps_its_status_code_and_headers() {
    for refusal in every_refusal() {
        let expected_status = refusal.browser_status();
        let expected_code = refusal.code();
        let expected_message = refusal.browser_message();
        let response = browser_page(&refusal, Some(clear_cookie_header()));

        assert_eq!(response.status(), expected_status, "{refusal:?}");
        assert_eq!(
            header_of(&response, "content-type").as_deref(),
            Some("text/html; charset=utf-8"),
            "{refusal:?}"
        );
        assert_eq!(
            header_of(&response, "cache-control").as_deref(),
            Some("no-store"),
            "{refusal:?}"
        );
        assert_eq!(
            header_of(&response, "x-ellmgate-error-code").as_deref(),
            Some(expected_code),
            "{refusal:?}"
        );
        assert_eq!(
            header_of(&response, "set-cookie"),
            Some(clear_cookie_header()),
            "{refusal:?}"
        );

        let body = body_of(response).await;
        assert!(body.contains(expected_message), "{refusal:?}");
        assert!(body.contains(expected_code), "{refusal:?}");
        assert!(body.starts_with("<!doctype html>"), "{refusal:?}");
    }
}

#[tokio::test]
async fn a_launch_refusal_still_sets_no_cookie() {
    let response = browser_page(&BrokerRefusal::LaunchTokenInvalid, None);
    assert!(
        header_of(&response, "set-cookie").is_none(),
        "the launch leg has no session cookie to clear"
    );
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[test]
fn nothing_an_upstream_said_reaches_a_refusal_page() {
    let rendered = browser_document::refusal(&BrokerRefusal::DiscoveryRefused(
        UPSTREAM_DIAGNOSTIC.to_string(),
    ));
    assert!(
        !rendered.contains(UPSTREAM_DIAGNOSTIC),
        "the discovery refusal payload is diagnostic detail, never page content"
    );

    let rendered = browser_document::refusal(&BrokerRefusal::InvalidRequest(UPSTREAM_DIAGNOSTIC));
    assert!(
        !rendered.contains(UPSTREAM_DIAGNOSTIC),
        "the invalid-request detail names an internal field, never page content"
    );
}

#[test]
fn every_string_the_page_interpolates_is_inert_in_a_text_node() {
    for refusal in every_refusal() {
        for value in [refusal.browser_message(), refusal.code()] {
            assert_eq!(
                browser_document::escape_text_node(value),
                value,
                "escaping is a no-op today, which is what keeps the page fixed: {value}"
            );
            for metacharacter in ['<', '>', '&'] {
                assert!(
                    !value.contains(metacharacter),
                    "`{value}` carries `{metacharacter}` and would need review"
                );
            }
        }
    }
    assert_eq!(
        browser_document::escape_text_node("<b>&</b>"),
        "&lt;b&gt;&amp;&lt;/b&gt;",
        "the escaper actually escapes when it is handed something live"
    );
}

#[tokio::test]
async fn both_pages_declare_a_hash_based_policy_matching_the_bytes_they_serve() {
    let policy = browser_document::content_security_policy();

    assert!(policy.contains("default-src 'none'"), "{policy}");
    assert!(policy.contains("base-uri 'none'"), "{policy}");
    assert!(policy.contains("form-action 'none'"), "{policy}");
    assert!(policy.contains("frame-ancestors 'none'"), "{policy}");
    assert!(
        !policy.contains("unsafe-inline") && !policy.contains("unsafe-eval"),
        "a fixed page has no reason to allow arbitrary inline execution: {policy}"
    );

    for response in [
        browser_page_ok(),
        browser_page(&BrokerRefusal::UnknownState, None),
    ] {
        assert_eq!(
            header_of(&response, "content-security-policy").as_deref(),
            Some(policy)
        );
        let body = body_of(response).await;
        let style_hash = sha256_source_expression(&inline_block(&body, "style"));
        assert!(
            policy.contains(&format!("style-src {style_hash}")),
            "the style hash must be the hash of the style actually served: {policy}"
        );
        if body.contains("<script>") {
            let script_hash = sha256_source_expression(&inline_block(&body, "script"));
            assert!(
                policy.contains(&format!("script-src {script_hash}")),
                "the script hash must be the hash of the script actually served: {policy}"
            );
        }
    }
}

#[test]
fn the_pages_fetch_nothing_over_the_network() {
    let mut documents = vec![browser_document::success()];
    documents.extend(every_refusal().iter().map(browser_document::refusal));
    for document in documents {
        for external in [
            "http://", "https://", "//cdn", "<img", "<link", "@import", "url(", " src=", "<iframe",
        ] {
            assert!(
                !document.contains(external),
                "the gateway serves this page standalone: `{external}` cannot be reachable"
            );
        }
    }
}

#[test]
fn the_pages_carry_no_inline_style_attributes_or_event_handlers() {
    let mut documents = vec![browser_document::success()];
    documents.extend(every_refusal().iter().map(browser_document::refusal));
    for document in documents {
        assert!(
            !document.contains("style=\""),
            "an inline style attribute would need `unsafe-hashes` in the policy"
        );
        for handler in ["onclick", "onload", "onerror", "onfocus"] {
            assert!(
                !document.contains(handler),
                "an inline handler would need `unsafe-hashes` in the policy: {handler}"
            );
        }
    }
}

#[test]
fn a_token_exchange_failure_no_longer_claims_the_service_was_unreachable() {
    let exchange = BrokerRefusal::TokenExchangeFailed.browser_message();
    let discovery = BrokerRefusal::DiscoveryRefused(String::new()).browser_message();

    assert_ne!(
        exchange, discovery,
        "a rejected exchange proves the service answered, so it cannot be reported as unreachable"
    );
    assert!(
        !exchange.contains("could not be reached"),
        "`{exchange}` is untrue when the provider answered and named a reason"
    );
    assert!(
        exchange.contains("administrator"),
        "a misconfigured client credential is fixed by an administrator, so say so: {exchange}"
    );
}

#[derive(Clone, Default)]
struct CapturedLog(Arc<Mutex<Vec<u8>>>);

impl CapturedLog {
    fn text(&self) -> String {
        self.0
            .lock()
            .map(|buffer| String::from_utf8_lossy(&buffer).to_string())
            .unwrap_or_default()
    }
}

impl std::io::Write for CapturedLog {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.write_all(buf)?;
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for CapturedLog {
    type Writer = Self;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

async fn complete_and_capture(behaviour: MockBehaviour) -> String {
    let sink = CapturedLog::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(sink.clone())
        .with_max_level(tracing::Level::WARN)
        .with_ansi(false)
        .finish();
    let guard = tracing::subscriber::set_default(subscriber);

    let harness = harness_with(behaviour).await.expect("harness");
    let begun = begin(&harness, tenant_a(), victim())
        .await
        .expect("begin authorization");
    let (authorize_url, session) = launch(&harness, &begun).await.expect("launch");
    let issuer = harness.provider.base.origin().ascii_serialization();

    complete_callback(
        &harness.broker,
        Some(session),
        CallbackParams {
            code: Some("provider-code".to_string()),
            state: Some(state_of(&authorize_url).expect("authorize url carries state")),
            iss: Some(issuer),
            error: None,
            error_description: None,
        },
    )
    .await
    .expect("the callback completes");

    drop(guard);
    sink.text()
}

#[tokio::test]
async fn an_unverifiable_audience_is_recorded_for_an_administrator_even_though_the_page_is_silent()
{
    let logged = complete_and_capture(MockBehaviour {
        token_access_token: Some("gho_opaque_token_value".to_string()),
        ..MockBehaviour::default()
    })
    .await;

    assert!(
        logged.contains("mcp_oauth_audience_unverifiable"),
        "the unproven binding is security relevant and must reach the gateway log: {logged}"
    );
    assert!(
        logged.contains(SERVER_NAME),
        "an administrator needs to know which server issues unbound tokens: {logged}"
    );
}

#[tokio::test]
async fn a_provably_bound_token_raises_no_unverifiable_signal() {
    let logged = complete_and_capture(MockBehaviour::default()).await;

    assert!(
        !logged.contains("mcp_oauth_audience_unverifiable"),
        "a proven binding is not a warning: {logged}"
    );
}

async fn browser_answer(uri: &str) -> Response {
    use tower::ServiceExt as _;
    let harness = harness_with(MockBehaviour::default())
        .await
        .expect("harness");
    let app = axum::Router::new()
        .route(
            &format!("{}/{{authorization_id}}", super::LAUNCH_PATH_PREFIX),
            axum::routing::get(super::launch_handler),
        )
        .route(
            super::CALLBACK_PATH,
            axum::routing::get(super::callback_handler),
        )
        .with_state(Arc::new(harness.broker));
    app.oneshot(
        axum::http::Request::get(uri)
            .body(axum::body::Body::empty())
            .expect("the request is well formed"),
    )
    .await
    .expect("the browser routes answer")
}

#[tokio::test]
async fn a_malformed_launch_id_answers_the_refusal_page_without_parser_text() {
    let response = browser_answer("/mcp/oauth/launch/not-a-uuid-marker?lt=abc").await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        header_of(&response, "content-type").as_deref(),
        Some("text/html; charset=utf-8")
    );
    assert_eq!(
        header_of(&response, "x-ellmgate-error-code").as_deref(),
        Some("invalid_request")
    );
    let body = body_of(response).await;
    assert!(body.starts_with("<!doctype html>"));
    assert!(!body.contains("not-a-uuid-marker"));
    assert!(!body.to_ascii_lowercase().contains("parse"));
}

#[tokio::test]
async fn an_unreadable_callback_query_answers_the_refusal_page_without_parser_text() {
    let response = browser_answer("/mcp/oauth/callback?state=one-marker&state=two-marker").await;
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        header_of(&response, "x-ellmgate-error-code").as_deref(),
        Some("invalid_request")
    );
    assert_eq!(
        header_of(&response, "set-cookie"),
        Some(clear_cookie_header())
    );
    let body = body_of(response).await;
    assert!(body.starts_with("<!doctype html>"));
    assert!(!body.contains("marker"));
    assert!(!body.contains("duplicate field"));
}
