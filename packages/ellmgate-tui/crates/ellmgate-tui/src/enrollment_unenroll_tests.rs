use std::sync::{Arc, Mutex};

use ellmgate_local_storage::recovery_notice::NOTICE_DIR;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

use super::*;

const STATUS_READ: &str = "GET /api/v1/device-enrollment ";
const UNENROL_CALL: &str = "DELETE /api/v1/device-enrollment/credential?scope=user ";

fn scratch(name: &str) -> std::path::PathBuf {
    let root = std::env::temp_dir().join(format!(
        "ellmgate-tui-unenroll-{name}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|elapsed| elapsed.as_nanos())
            .unwrap_or_default()
    ));
    std::fs::create_dir_all(&root).expect("scratch");
    root
}

struct FakeEngine {
    url: String,
    requests: Arc<Mutex<Vec<String>>>,
}

fn unenrolled_reply() -> (u16, String) {
    let body = serde_json::json!({ "data": {
        "enrollment": { "state": "unenrolled" },
        "consoleNotified": false
    } })
    .to_string();
    (200, body)
}

fn administrator_refusal() -> (u16, String) {
    let body = serde_json::json!({ "error": {
        "code": "unenroll_forbidden",
        "status": 403,
        "message": "Unenrolling this device needs administrator rights. Ask your IT administrator."
    } })
    .to_string();
    (403, body)
}

fn reply_for(
    request: &str,
    state: &str,
    status_code: u16,
    unenrol: &(u16, String),
) -> (u16, String) {
    if request.starts_with(STATUS_READ) {
        let body = serde_json::json!({ "data": { "state": state } }).to_string();
        (status_code, body)
    } else if request.starts_with(UNENROL_CALL) {
        unenrol.clone()
    } else {
        (404, String::new())
    }
}

impl FakeEngine {
    async fn start(state: &'static str, status_code: u16) -> Self {
        Self::answering(state, status_code, unenrolled_reply()).await
    }

    async fn answering(state: &'static str, status_code: u16, unenrol: (u16, String)) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let url = format!("http://{}", listener.local_addr().expect("address"));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buffer = vec![0u8; 8192];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let request = String::from_utf8_lossy(&buffer[..read]).to_string();
                let (status, body) = reply_for(&request, state, status_code, &unenrol);
                seen.lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner)
                    .push(request);
                let reply = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nCache-Control: no-store\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });
        Self { url, requests }
    }

    fn client(&self) -> Client {
        Client::new(self.url.clone())
    }

    fn sent(&self, prefix: &str) -> bool {
        self.requests
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .iter()
            .any(|request| request.starts_with(prefix))
    }
}

#[tokio::test]
async fn a_device_already_not_enrolled_still_has_its_leftovers_cleared() {
    let engine = FakeEngine::start("unenrolled", 200).await;
    let root = scratch("leftovers");
    let code = unenroll_in(&engine.client(), true, Some(&root)).await;
    assert_eq!(code, EXIT_OK);
    assert!(engine.sent(STATUS_READ));
    assert!(engine.sent(UNENROL_CALL));
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn an_enrolled_device_is_unenrolled() {
    let engine = FakeEngine::start("enrolled", 200).await;
    let code = unenroll_in(&engine.client(), true, None).await;
    assert_eq!(code, EXIT_OK);
    assert!(engine.sent(UNENROL_CALL));
}

#[tokio::test]
async fn an_unenrolment_the_engine_refuses_for_a_standard_user_fails_with_its_guidance() {
    let engine = FakeEngine::answering("enrolled", 200, administrator_refusal()).await;
    let code = unenroll_in(&engine.client(), true, None).await;
    assert_ne!(code, EXIT_OK);
    assert!(engine.sent(UNENROL_CALL));
    let refusal = engine
        .client()
        .enrollment_unenroll()
        .await
        .expect_err("refused");
    assert_eq!(refusal.code, "unenroll_forbidden");
    assert_eq!(
        refusal.message(),
        "Unenrolling this device needs administrator rights. Ask your IT administrator."
    );
}

#[tokio::test]
async fn a_refused_status_read_unenrols_nothing() {
    let engine = FakeEngine::start("enrolled", 403).await;
    let code = unenroll_in(&engine.client(), true, None).await;
    assert_ne!(code, EXIT_OK);
    assert!(!engine.sent(UNENROL_CALL));
}

#[test]
fn a_trust_store_that_was_set_aside_explains_why_the_device_is_not_enrolled() {
    let root = scratch("set-aside");
    std::fs::create_dir_all(root.join("config-trust.unreadable-20261123T041209Z"))
        .expect("set-aside copy");
    assert_eq!(
        reason_in(Some(&root)),
        NotEnrolledReason::LocalTrustSetAside
    );
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_device_that_never_lost_its_trust_store_has_nothing_recorded() {
    let root = scratch("never");
    std::fs::create_dir_all(root.join("config-trust")).expect("live store");
    std::fs::create_dir_all(root.join(NOTICE_DIR)).expect("notices");
    assert_eq!(reason_in(Some(&root)), NotEnrolledReason::NothingRecorded);
    assert_eq!(reason_in(None), NotEnrolledReason::NothingRecorded);
    let _ = std::fs::remove_dir_all(root);
}
