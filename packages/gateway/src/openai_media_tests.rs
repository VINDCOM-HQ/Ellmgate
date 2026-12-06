use std::net::SocketAddr;
use std::sync::Arc;

use async_trait::async_trait;
use axum::Router;
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::get;

use super::*;
use crate::admin::{WebAccessEnforcement, WebAccessMode, WebAccessPolicy};
use crate::test_support::credentials::credential_url;
use crate::web::fetch::HostResolver;

const PNG: &[u8] = &[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
const WAIT: Duration = Duration::from_secs(5);

struct LoopbackResolver {
    port: u16,
}

#[async_trait]
impl HostResolver for LoopbackResolver {
    async fn resolve(&self, host: &str, port: u16) -> std::result::Result<Vec<SocketAddr>, String> {
        match host {
            "images.test" | "blocked.test" => {
                Ok(vec![SocketAddr::from(([127, 0, 0, 1], self.port))])
            }
            "internal.test" => Ok(vec![SocketAddr::from(([10, 0, 0, 7], port))]),
            _ => Err(String::from("unknown host")),
        }
    }
}

fn image(content_type: &'static str, body: Vec<u8>) -> Response {
    ([(header::CONTENT_TYPE, content_type)], body).into_response()
}

async fn serve() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    let app = Router::new()
        .route(
            "/cat.png",
            get(|| async { image("image/png", PNG.to_vec()) }),
        )
        .route(
            "/cat.svg",
            get(|| async { image("image/svg+xml", b"<svg/>".to_vec()) }),
        )
        .route(
            "/liar.png",
            get(|| async { image("image/png", b"<html></html>".to_vec()) }),
        )
        .route(
            "/huge.png",
            get(|| async {
                let mut body = PNG.to_vec();
                body.resize(64 * 1024, 0);
                image("image/png", body)
            }),
        )
        .route(
            "/to-blocked",
            get(move || async move {
                (
                    StatusCode::FOUND,
                    [(
                        header::LOCATION,
                        format!("http://blocked.test:{port}/cat.png"),
                    )],
                )
                    .into_response()
            }),
        );
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    port
}

fn web_policy(blocked: &[&str]) -> WebPolicy {
    WebAccessPolicy {
        enabled: true,
        mode: WebAccessMode::Blocklist,
        blocked_domains: blocked.iter().map(|entry| entry.to_string()).collect(),
        allowed_domains: Vec::new(),
        enforcement: WebAccessEnforcement::Enforce,
        record_search_terms: false,
        ..WebAccessPolicy::default()
    }
    .into()
}

async fn fetch_with(fetcher: &Fetcher, url: &str, max_bytes: usize) -> Result<ClientAttachment> {
    let policy = web_policy(&["blocked.test"]);
    fetch_remote_image(
        &ImageFetch {
            fetcher,
            policy: &policy,
            max_bytes,
            timeout: WAIT,
        },
        url,
    )
    .await
}

fn loopback_fetcher(port: u16) -> Fetcher {
    Fetcher::permitting_loopback_for_tests(Arc::new(LoopbackResolver { port }))
}

fn guarded_fetcher(port: u16) -> Fetcher {
    Fetcher::with_resolver(Arc::new(LoopbackResolver { port }))
}

fn assert_limit_refusal(error: &GatewayError) {
    assert_eq!(error.status(), StatusCode::PAYLOAD_TOO_LARGE, "{error:?}");
    assert_eq!(
        error.openai_error_code(),
        Some(crate::routes::chat::ATTACHMENT_LIMIT_EXCEEDED_CODE)
    );
}

fn assert_image_400(error: &GatewayError, needle: &str) {
    assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{error:?}");
    assert_eq!(error.openai_error_type(), "invalid_request_error");
    assert_eq!(error.openai_error_param(), Some(IMAGE_PARAM));
    match error {
        GatewayError::BadRequest(info) => assert!(info.detail.contains(needle), "{info:?}"),
        other => panic!("expected a bad request, got {other:?}"),
    }
}

fn policy(enabled: bool) -> AttachmentPolicy {
    AttachmentPolicy {
        enabled,
        max_file_bytes: 1024,
        max_total_bytes: 4096,
        max_file_count: 4,
        allowed_mime_types: Vec::new(),
    }
}

#[tokio::test]
async fn a_raster_image_is_fetched_through_the_web_fetcher() {
    let port = serve().await;
    let fetched = fetch_with(
        &loopback_fetcher(port),
        &format!("http://images.test:{port}/cat.png"),
        1024,
    )
    .await
    .expect("png fetched");
    assert_eq!(fetched.mime_type, "image/png");
    assert_eq!(fetched.filename, "remote.png");
}

#[tokio::test]
async fn a_non_raster_image_type_is_refused() {
    let port = serve().await;
    let error = fetch_with(
        &loopback_fetcher(port),
        &format!("http://images.test:{port}/cat.svg"),
        1024,
    )
    .await
    .expect_err("svg refused");
    assert_image_400(&error, "unsupported image mime type");
}

#[tokio::test]
async fn content_that_does_not_match_its_declared_type_is_refused() {
    let port = serve().await;
    let error = fetch_with(
        &loopback_fetcher(port),
        &format!("http://images.test:{port}/liar.png"),
        1024,
    )
    .await
    .expect_err("mismatch refused");
    assert_image_400(&error, "does not match");
}

#[tokio::test]
async fn an_image_larger_than_the_policy_limit_is_refused() {
    let port = serve().await;
    let error = fetch_with(
        &loopback_fetcher(port),
        &format!("http://images.test:{port}/huge.png"),
        1024,
    )
    .await
    .expect_err("too large");
    assert_limit_refusal(&error);
}

#[tokio::test]
async fn the_web_access_policy_is_checked_on_every_redirect_hop() {
    let port = serve().await;
    let error = fetch_with(
        &loopback_fetcher(port),
        &format!("http://images.test:{port}/to-blocked"),
        1024,
    )
    .await
    .expect_err("blocked by policy");
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert_eq!(error.ellmgate_error_code(), Some("web_access_denied"));
}

#[tokio::test]
async fn private_and_embedded_private_addresses_are_refused() {
    let port = serve().await;
    for url in [
        "http://internal.test/cat.png".to_string(),
        "http://10.0.0.1/cat.png".to_string(),
        "http://169.254.169.254/latest/meta-data".to_string(),
        "http://[64:ff9b::a00:1]/cat.png".to_string(),
        "http://198.18.0.1/cat.png".to_string(),
        format!("http://127.0.0.1:{port}/cat.png"),
    ] {
        let error = fetch_with(&guarded_fetcher(port), &url, 1024)
            .await
            .expect_err("private refused");
        assert_image_400(&error, "host not permitted");
    }
}

#[tokio::test]
async fn image_urls_with_credentials_or_other_schemes_are_refused() {
    let port = serve().await;
    let credentialled = credential_url("http", "user", "pass", "images.test/cat.png");
    for (url, needle) in [
        (credentialled.as_str(), "credentials"),
        ("ftp://images.test/cat.png", "http or https"),
        ("not a url", "invalid image url"),
    ] {
        let error = fetch_with(&loopback_fetcher(port), url, 1024)
            .await
            .expect_err("refused");
        assert_image_400(&error, needle);
    }
}

#[test]
fn image_inputs_answer_attachments_disabled_when_attachments_are_off() {
    let error = refuse_images_when_attachments_disabled(&policy(false), 1).expect_err("disabled");
    assert_eq!(error.status(), StatusCode::FORBIDDEN);
    assert_eq!(error.openai_error_type(), "invalid_request_error");
    assert_eq!(
        error.openai_error_code(),
        Some(crate::error::ATTACHMENTS_DISABLED_CODE)
    );
    assert_eq!(
        error.ellmgate_error_code(),
        Some(crate::error::ATTACHMENTS_DISABLED_CODE)
    );
    assert!(refuse_images_when_attachments_disabled(&policy(false), 0).is_ok());
    assert!(refuse_images_when_attachments_disabled(&policy(true), 3).is_ok());
}

#[tokio::test]
async fn remote_images_are_refused_before_any_fetch_when_attachments_are_off() {
    let admin = crate::test_support::fake_admin::FakeAdmin::default();
    let authed = AuthContext::for_test(
        crate::ids::TenantId::new(uuid::Uuid::now_v7()),
        crate::ids::UserId::new(uuid::Uuid::now_v7()),
    );
    let error = fetch_remote_images(
        &admin,
        &authed,
        &policy(false),
        0,
        &["http://unreachable.invalid/cat.png".to_string()],
    )
    .await
    .expect_err("disabled");
    assert_eq!(
        error.openai_error_code(),
        Some(crate::error::ATTACHMENTS_DISABLED_CODE)
    );
}

fn test_caller() -> AuthContext {
    AuthContext::for_test(
        crate::ids::TenantId::new(uuid::Uuid::now_v7()),
        crate::ids::UserId::new(uuid::Uuid::now_v7()),
    )
}

#[tokio::test]
async fn remote_images_beyond_the_policy_file_count_are_refused_before_any_fetch() {
    let admin = crate::test_support::fake_admin::FakeAdmin::default();
    let one_file = AttachmentPolicy {
        max_file_count: 1,
        ..policy(true)
    };
    let error = fetch_remote_images(
        &admin,
        &test_caller(),
        &one_file,
        1,
        &["http://unreachable.invalid/cat.png".to_string()],
    )
    .await
    .expect_err("over the count");
    assert_limit_refusal(&error);
}

#[tokio::test]
async fn remote_images_are_refused_before_any_fetch_when_no_image_type_is_allowed() {
    let admin = crate::test_support::fake_admin::FakeAdmin::default();
    let pdf_only = AttachmentPolicy {
        allowed_mime_types: vec!["application/pdf".to_string()],
        ..policy(true)
    };
    let error = fetch_remote_images(
        &admin,
        &test_caller(),
        &pdf_only,
        0,
        &["http://unreachable.invalid/cat.png".to_string()],
    )
    .await
    .expect_err("no image type allowed");
    assert_eq!(error.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        error.ellmgate_error_code(),
        Some("attachment_type_not_allowed")
    );
}

#[tokio::test]
async fn a_slow_dripping_image_is_cut_off_at_the_overall_deadline() {
    use crate::outbound::test_support::{Behaviour, ScratchFile, TestCa, TestProxy, TlsUpstream};
    use crate::outbound::{OutboundNetwork, OutboundSettings};

    let ca = TestCa::new("Bank Inspection Root");
    let upstream = TlsUpstream::start_with(&ca, "93.184.216.34", Behaviour::Drip).await;
    let proxy = TestProxy::start(std::collections::HashMap::from([(
        format!("93.184.216.34:{}", upstream.port),
        upstream.address(),
    )]))
    .await;
    let bundle = ScratchFile::with_contents("bundle.pem", ca.pem.as_bytes());
    let network = OutboundNetwork::from_settings(&OutboundSettings {
        proxy: Some(proxy.url()),
        no_proxy: None,
        extra_ca_file: Some(bundle.path_str()),
        proxy_resolves_names: None,
    })
    .expect("outbound settings");
    let fetcher = guarded_fetcher(0).with_outbound(network);
    let policy = web_policy(&[]);
    let started = std::time::Instant::now();

    let outcome = fetch_remote_image(
        &ImageFetch {
            fetcher: &fetcher,
            policy: &policy,
            max_bytes: 1024,
            timeout: Duration::from_millis(500),
        },
        &format!("https://93.184.216.34:{}/slow.png", upstream.port),
    )
    .await;

    assert!(outcome.is_err());
    assert!(started.elapsed() < Duration::from_secs(3));
    assert_eq!(proxy.requests().len(), 1);
}
