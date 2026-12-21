use super::*;
use ellmgate_platform_log::LogDest;

fn quiet_context() -> LogExportContext {
    LogExportContext {
        bearer: Arc::new(|| None),
        proof: Arc::new(|_bearer| Box::pin(async { None })),
        client_setup: Arc::new(|builder| builder),
        export_allowed: || false,
        console_url: || None,
        enrollment_blocked: Arc::new(|| Box::pin(async { false })),
        client: client_identity(),
    }
}

#[test]
fn community_hooks_return_the_logging_options_unchanged() {
    let options = CommunityLogExportHooks.attach(
        InitOpts::new(LogDest::StderrOnly).with_client_log_dir(None),
        &quiet_context(),
    );
    assert!(matches!(options.dest, LogDest::StderrOnly));
    assert!(options.level.is_none());
    assert!(options.client_log_dir.is_none());
}

#[tokio::test]
async fn community_hooks_start_nothing_and_flush_at_once() {
    CommunityLogExportHooks.start(&quiet_context());
    assert!(CommunityLogExportHooks.flush(Duration::ZERO).await);
}

#[test]
fn an_uninstalled_process_uses_the_community_hooks() {
    let installed: *const dyn LogExportHooks = hooks();
    let community: *const dyn LogExportHooks = &COMMUNITY;
    assert!(std::ptr::addr_eq(installed, community));
}

#[test]
fn the_engine_context_carries_no_bearer_before_sign_in() {
    let _signed_out = crate::runtime_auth::CredentialTestGuard::new();
    assert!((context().expect("TLS configuration").bearer)().is_none());
}

#[test]
fn the_engine_identifies_itself_in_the_house_client_grammar() {
    let identity = client_identity();
    assert_eq!(
        identity,
        format!(
            "engine/{}; api=1; rev={}",
            ellmgate_product_version::current(),
            ellmgate_product_version::API_REVISION
        )
    );
    assert_eq!(context().expect("TLS configuration").client, identity);
}

#[test]
fn revocations_stop_shipping_and_every_other_refusal_drops_the_batch() {
    assert_eq!(log_refusal(Refusal::Revoked), LogRefusal::Revoked);
    assert_eq!(log_refusal(Refusal::UserKeyRevoked), LogRefusal::Revoked);
    for refusal in [
        Refusal::Other,
        Refusal::UserKeyRejected,
        Refusal::EnrolledDeviceRequired,
    ] {
        assert_eq!(log_refusal(refusal), LogRefusal::Refused);
    }
}

async fn refused_response(status: u16, body: &'static str) -> reqwest::Response {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let address = listener.local_addr().expect("address");
    tokio::spawn(async move {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut buffer = [0u8; 4096];
            let _ = stream.read(&mut buffer).await;
            let reply = format!(
                "HTTP/1.1 {status} X
content-type: application/json
content-length: {}
connection: close

{body}",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes()).await;
        }
    });
    reqwest::Client::new()
        .post(format!("http://{address}/api/v1/device/observability/logs"))
        .send()
        .await
        .expect("response")
}

#[tokio::test]
async fn the_refusal_handler_runs_the_engine_refusal_handling() {
    let unsigned = refusal_handler(None);
    let response = refused_response(
        403,
        r#"{"error":{"code":"forbidden","message":"Forbidden","status":403}}"#,
    )
    .await;
    assert_eq!(unsigned(response).await, LogRefusal::Refused);
    let unauthorised = refusal_handler(None);
    let response = refused_response(
        401,
        r#"{"error":{"code":"unauthorized","message":"Unauthorized","status":401}}"#,
    )
    .await;
    assert_eq!(unauthorised(response).await, LogRefusal::Refused);
}

struct Preparing(std::sync::atomic::AtomicBool);

impl LogExportHooks for Preparing {
    fn prepare_client_log_folder(&self) {
        self.0.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn attach(&self, options: InitOpts, _context: &LogExportContext) -> InitOpts {
        options
    }

    fn start(&self, _context: &LogExportContext) {}

    fn flush(&self, _limit: Duration) -> FlushFuture {
        Box::pin(std::future::ready(true))
    }
}

#[test]
fn the_installed_hooks_prepare_the_log_folder_before_it_is_chosen() {
    let hooks = Preparing(std::sync::atomic::AtomicBool::new(false));
    let prepared_when_chosen =
        prepare_then(&hooks, || hooks.0.load(std::sync::atomic::Ordering::SeqCst));
    assert!(prepared_when_chosen);
}
