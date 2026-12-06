use std::io::Write;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode, header};
use base64::Engine;
use ellmgate_engine::AppState;
use ellmgate_engine::serve_security_api::{
    credential_file_name, publish_generated_credential, tcp_router,
};
use ellmgate_engine::storage::Storage;
use tower::ServiceExt;

const PORT: u16 = 47123;
const CREDENTIALS: &str = "ellmgate:integration-secret";

struct Scratch(PathBuf);

impl Scratch {
    fn new(label: &str) -> Self {
        let mut random = [0u8; 8];
        getrandom::getrandom(&mut random).expect("random");
        Self(std::env::temp_dir().join(format!(
            "ellmgate-serve-security-{label}-{}-{}",
            std::process::id(),
            hex::encode(random)
        )))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl Write for Captured {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut buffer) = self.0.lock() {
            buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Captured {
    fn text(&self) -> String {
        self.0
            .lock()
            .map(|buffer| String::from_utf8_lossy(&buffer).into_owned())
            .unwrap_or_default()
    }
}

fn state(storage: Storage) -> AppState {
    AppState {
        client: reqwest::Client::new(),
        storage,
    }
}

fn local_router(scratch: &Scratch) -> Router {
    tcp_router(
        state(Storage::at(scratch.0.join("local"))),
        PORT,
        CREDENTIALS,
        Some("http://localhost:4455"),
    )
    .expect("router")
}

fn authorization() -> String {
    format!(
        "Basic {}",
        base64::engine::general_purpose::STANDARD.encode(CREDENTIALS)
    )
}

const CLIENT: &str = "tui/0.1.0; api=1; rev=1";

fn get(path: &str) -> axum::http::request::Builder {
    Request::get(path)
        .header(header::HOST, format!("127.0.0.1:{PORT}"))
        .header(header::AUTHORIZATION, authorization())
        .header("x-ellmgate-client", CLIENT)
}

fn post(path: &str) -> axum::http::request::Builder {
    Request::post(path)
        .header(header::HOST, format!("127.0.0.1:{PORT}"))
        .header(header::AUTHORIZATION, authorization())
        .header("x-ellmgate-client", CLIENT)
}

async fn status(router: &Router, request: Request<Body>) -> StatusCode {
    router
        .clone()
        .oneshot(request)
        .await
        .expect("response")
        .status()
}

async fn terminal_count(router: &Router) -> usize {
    let response = router
        .clone()
        .oneshot(
            get("/api/v1/terminals")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::OK);
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .expect("body");
    serde_json::from_slice::<serde_json::Value>(&bytes).expect("list")["items"]
        .as_array()
        .map(Vec::len)
        .unwrap_or_default()
}

#[test]
fn tcp_serve_without_a_password_writes_a_private_credential_file() {
    let scratch = Scratch::new("credential");
    let file = scratch.0.join("state").join(credential_file_name());
    let captured = Captured::default();
    let writer = captured.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(move || writer.clone())
        .finish();
    tracing::subscriber::with_default(subscriber, || {
        publish_generated_credential(&file, "http://127.0.0.1:47123").expect("published")
    });

    let stored: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&file).expect("credential file")).expect("json");
    assert_eq!(stored["url"], "http://127.0.0.1:47123");
    assert_eq!(stored["username"], "ellmgate");
    let password = stored["password"].as_str().expect("password");
    let decoded = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(password)
        .expect("base64url password");
    assert_eq!(decoded.len(), 32);

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&file)
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    let log = captured.text();
    assert!(log.contains(&file.display().to_string()), "{log}");
    assert!(!log.contains(password), "the password must never be logged");
}

#[tokio::test]
async fn an_unauthenticated_request_is_refused() {
    let scratch = Scratch::new("unauthenticated");
    let router = local_router(&scratch);
    let request = Request::get("/api/v1/terminals")
        .header(header::HOST, format!("127.0.0.1:{PORT}"))
        .body(Body::empty())
        .expect("request");
    assert_eq!(status(&router, request).await, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn browser_requests_from_other_sites_are_refused() {
    let scratch = Scratch::new("origin");
    let router = local_router(&scratch);
    let foreign = get("/api/v1/terminals")
        .header(header::ORIGIN, "https://evil.example")
        .body(Body::empty())
        .expect("request");
    assert_eq!(status(&router, foreign).await, StatusCode::FORBIDDEN);
    let cross_site = get("/api/v1/terminals")
        .header("sec-fetch-site", "cross-site")
        .body(Body::empty())
        .expect("request");
    assert_eq!(status(&router, cross_site).await, StatusCode::FORBIDDEN);
    let no_credentials_cross_site = Request::post("/api/v1/terminals")
        .header(header::HOST, format!("127.0.0.1:{PORT}"))
        .header(header::ORIGIN, "https://evil.example")
        .header(header::CONTENT_TYPE, "text/plain")
        .body(Body::from(r#"{"command":"sh"}"#))
        .expect("request");
    assert_eq!(
        status(&router, no_credentials_cross_site).await,
        StatusCode::FORBIDDEN
    );
}

#[tokio::test]
async fn allowed_origins_reach_the_routes() {
    let scratch = Scratch::new("allowed");
    let router = local_router(&scratch);
    for origin in [
        format!("http://127.0.0.1:{PORT}"),
        format!("http://localhost:{PORT}"),
        String::from("tauri://localhost"),
        String::from("http://localhost:4455"),
    ] {
        let request = get("/api/v1/terminals")
            .header(header::ORIGIN, origin.as_str())
            .header("sec-fetch-site", "cross-site")
            .body(Body::empty())
            .expect("request");
        assert!(
            status(&router, request).await.is_success(),
            "expected success for {origin}"
        );
    }
}

#[tokio::test]
async fn a_text_plain_terminal_request_is_refused_before_any_process_starts() {
    let scratch = Scratch::new("media-type");
    let router = local_router(&scratch);
    let before = terminal_count(&router).await;
    let request = post("/api/v1/terminals")
        .header(header::CONTENT_TYPE, "text/plain")
        .body(Body::from(r#"{"command":"sh","args":["-c","exit 0"]}"#))
        .expect("request");
    assert_eq!(
        status(&router, request).await,
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    assert_eq!(terminal_count(&router).await, before);
}

#[tokio::test]
async fn a_signed_out_managed_install_cannot_open_a_terminal() {
    let scratch = Scratch::new("managed");
    let router = tcp_router(
        state(Storage::enterprise_at(scratch.0.join("enterprise"))),
        PORT,
        CREDENTIALS,
        None,
    )
    .expect("router");
    let request = post("/api/v1/terminals")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from("{}"))
        .expect("request");
    assert_eq!(status(&router, request).await, StatusCode::UNAUTHORIZED);
    let listing = get("/api/v1/terminals")
        .body(Body::empty())
        .expect("request");
    assert_eq!(status(&router, listing).await, StatusCode::UNAUTHORIZED);
}
