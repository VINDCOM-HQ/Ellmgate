use axum::Router;
use axum::body::Body;
use axum::http::{HeaderValue, Request};
use axum::routing::get;
use tower::ServiceExt;

use super::*;

fn allowed() -> AllowedOrigins {
    AllowedOrigins::for_engine(
        Some(4096),
        Some("https://webui.example.com, http://localhost:4455"),
    )
    .expect("valid origins")
}

fn headers(pairs: &[(&str, &str)]) -> HeaderMap {
    let mut map = HeaderMap::new();
    for (name, value) in pairs {
        map.insert(
            axum::http::HeaderName::from_bytes(name.as_bytes()).expect("header name"),
            HeaderValue::from_str(value).expect("header value"),
        );
    }
    map
}

#[test]
fn the_engine_origin_webview_origins_and_configured_origins_are_allowed() {
    let allowed = allowed();
    for origin in [
        "http://127.0.0.1:4096",
        "http://localhost:4096",
        "HTTP://LocalHost:4096",
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "https://webui.example.com",
        "https://webui.example.com:443",
        "http://localhost:4455",
    ] {
        assert!(allowed.allows(origin), "expected allowed: {origin}");
    }
}

#[test]
fn other_origins_are_not_allowed() {
    let allowed = allowed();
    for origin in [
        "https://evil.example",
        "http://127.0.0.1:4097",
        "http://localhost",
        "null",
        "",
        "file://",
        "https://webui.example.com.evil.example",
        "http://tauri.localhost.evil.example",
    ] {
        assert!(!allowed.allows(origin), "expected refused: {origin}");
    }
}

#[test]
fn configured_origins_must_be_exact_scheme_host_and_port() {
    for invalid in [
        "*",
        "https://*.example.com",
        "example.com",
        "https://example.com/path",
        "https://user@example.com",
        "https://example.com?x=1",
        "https://",
        "1http://example.com",
    ] {
        assert!(
            AllowedOrigins::for_engine(None, Some(invalid)).is_err(),
            "expected invalid: {invalid}"
        );
    }
    assert!(AllowedOrigins::for_engine(None, Some(" , ")).is_ok());
    assert!(AllowedOrigins::for_engine(None, None).is_ok());
}

#[test]
fn a_socket_engine_has_no_loopback_origin_of_its_own() {
    let allowed = AllowedOrigins::for_engine(None, None).expect("origins");
    assert!(!allowed.allows("http://127.0.0.1:4096"));
    assert!(allowed.allows("tauri://localhost"));
}

#[test]
fn requests_without_browser_headers_pass() {
    assert_eq!(check(&HeaderMap::new(), &allowed()), None);
    assert_eq!(
        check(&headers(&[("sec-fetch-site", "none")]), &allowed()),
        None
    );
}

#[test]
fn a_foreign_origin_is_refused() {
    assert_eq!(
        check(&headers(&[("origin", "https://evil.example")]), &allowed()),
        Some(Refusal::Origin)
    );
    assert_eq!(
        check(&headers(&[("origin", "null")]), &allowed()),
        Some(Refusal::Origin)
    );
}

#[test]
fn cross_site_and_same_site_fetches_need_an_allowed_origin() {
    for site in ["cross-site", "same-site", "something-new"] {
        assert_eq!(
            check(&headers(&[("sec-fetch-site", site)]), &allowed()),
            Some(Refusal::FetchSite),
            "{site} without an origin"
        );
        assert_eq!(
            check(
                &headers(&[("sec-fetch-site", site), ("origin", "tauri://localhost")]),
                &allowed()
            ),
            None,
            "{site} from the desktop webview"
        );
    }
    assert_eq!(
        check(&headers(&[("sec-fetch-site", "same-origin")]), &allowed()),
        None
    );
}

#[test]
fn a_body_needs_a_json_content_type() {
    let text = headers(&[("content-length", "12"), ("content-type", "text/plain")]);
    assert_eq!(check(&text, &allowed()), Some(Refusal::MediaType));
    let missing = headers(&[("content-length", "2")]);
    assert_eq!(check(&missing, &allowed()), Some(Refusal::MediaType));
    let chunked = headers(&[("transfer-encoding", "chunked")]);
    assert_eq!(check(&chunked, &allowed()), Some(Refusal::MediaType));
    let json = headers(&[
        ("content-length", "2"),
        ("content-type", "Application/JSON; charset=utf-8"),
    ]);
    assert_eq!(check(&json, &allowed()), None);
    let empty = headers(&[("content-length", "0"), ("content-type", "text/plain")]);
    assert_eq!(check(&empty, &allowed()), None);
    let unreadable = headers(&[("content-length", "abc")]);
    assert_eq!(check(&unreadable, &allowed()), Some(Refusal::MediaType));
}

fn app() -> Router {
    Router::new()
        .route(
            "/api/v1/terminals",
            get(|| async { "ok" }).post(|| async { "created" }),
        )
        .layer(axum::middleware::from_fn_with_state(
            allowed().shared(),
            guard,
        ))
}

async fn status(request: Request<Body>) -> StatusCode {
    app().oneshot(request).await.expect("response").status()
}

#[tokio::test]
async fn the_middleware_refuses_before_the_handler_runs() {
    let simple_post = Request::post("/api/v1/terminals")
        .header("content-type", "text/plain")
        .header("content-length", "17")
        .body(Body::from("{\"command\":\"sh\"}"))
        .expect("request");
    assert_eq!(
        status(simple_post).await,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );

    let foreign = Request::get("/api/v1/terminals")
        .header("origin", "https://evil.example")
        .body(Body::empty())
        .expect("request");
    assert_eq!(status(foreign).await, StatusCode::FORBIDDEN);

    let cross_site = Request::get("/api/v1/terminals")
        .header("sec-fetch-site", "cross-site")
        .body(Body::empty())
        .expect("request");
    assert_eq!(status(cross_site).await, StatusCode::FORBIDDEN);

    let own = Request::post("/api/v1/terminals")
        .header("origin", "http://127.0.0.1:4096")
        .header("content-type", "application/json")
        .header("content-length", "2")
        .body(Body::from("{}"))
        .expect("request");
    assert_eq!(status(own).await, StatusCode::OK);
}
