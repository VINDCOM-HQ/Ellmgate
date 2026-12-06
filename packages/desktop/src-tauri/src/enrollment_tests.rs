use super::*;
use crate::ipc_error::{IpcError, IpcErrorCode};
use serde_json::json;
use std::io::{Read, Write};
use std::net::TcpListener;

const FINGERPRINT: &str = "0123456789abcdef0123456789abcdef";
const PENDING: &str = "fedcba9876543210fedcba9876543210";

fn prepared_body() -> String {
    json!({ "data": {
        "flowId": PENDING,
        "expiresInSeconds": 600,
        "enrollment": { "state": "pending", "consoleHost": "console.example.com", "deploymentFingerprint": FINGERPRINT }
    } })
    .to_string()
}

fn prepared(body: &str) -> EnrollmentPrepared {
    serde_json::from_str::<ellmgate_engine_api::Data<EnrollmentPrepared>>(body)
        .map(ellmgate_engine_api::Data::into_inner)
        .expect("prepared body")
}

fn pending_from_prepare(body: &str) -> Option<PendingConfirmation> {
    pending_from_prepared(&prepared(body))
}

fn read_request(stream: &mut std::net::TcpStream) -> String {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("timeout");
    let mut received = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        let read = stream.read(&mut buffer).unwrap_or(0);
        received.extend_from_slice(&buffer[..read]);
        let text = String::from_utf8_lossy(&received).to_string();
        let complete = text.find("\r\n\r\n").is_some_and(|end| {
            let length = text
                .lines()
                .find_map(|line| {
                    line.to_ascii_lowercase()
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse::<usize>().unwrap_or(0))
                })
                .unwrap_or(0);
            received.len() >= end + 4 + length
        });
        if read == 0 || complete {
            break;
        }
    }
    String::from_utf8_lossy(&received).to_string()
}

fn engine(replies: Vec<(u16, String)>) -> (String, std::thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    let handle = std::thread::spawn(move || {
        replies
            .into_iter()
            .map(|(status, body)| {
                let (mut stream, _) = listener.accept().expect("accept");
                let raw = read_request(&mut stream);
                let response = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).expect("write");
                raw
            })
            .collect()
    });
    (format!("http://{address}"), handle)
}

fn run<F, Fut>(
    base: &str,
    slot: &PendingSlot,
    request: EnrollmentRequest,
    approve: F,
) -> Result<EngineReply, IpcError>
where
    F: FnOnce(PendingConfirmation) -> Fut,
    Fut: Future<Output = bool>,
{
    tauri::async_runtime::block_on(async {
        let endpoint = engine_endpoint(base, Some("secret"))?;
        handle(&engine_client()?, &endpoint, slot, &request, approve).await
    })
}

#[test]
fn refuses_an_engine_without_the_per_launch_password() {
    assert_eq!(
        engine_endpoint("http://127.0.0.1:4096", None).err(),
        Some(IpcError::new(IpcErrorCode::EngineNotLocal))
    );
    assert_eq!(
        engine_endpoint("http://127.0.0.1:4096", Some("")).err(),
        Some(IpcError::new(IpcErrorCode::EngineNotLocal))
    );
    assert!(engine_endpoint("http://127.0.0.1:4096", Some("pw")).is_ok());
}

#[test]
fn only_talks_to_a_loopback_engine_over_plain_http() {
    assert!(engine_endpoint("http://localhost:4096", Some("pw")).is_ok());
    assert!(engine_endpoint("http://[::1]:4096", Some("pw")).is_ok());
    assert_eq!(
        engine_endpoint("http://engine.example.com:4096", Some("pw")).err(),
        Some(IpcError::new(IpcErrorCode::EngineNotLocal))
    );
    assert_eq!(
        engine_endpoint("https://127.0.0.1:4096", Some("pw")).err(),
        Some(IpcError::new(IpcErrorCode::EngineNotLocal))
    );
}

#[test]
fn refuses_malformed_values_before_contacting_the_engine() {
    for request in [
        EnrollmentRequest::PrepareLink {
            link: String::new(),
        },
        EnrollmentRequest::PrepareLink {
            link: "x".repeat(MAX_LINK_LEN + 1),
        },
        EnrollmentRequest::PrepareToken {
            console_url: String::from("https://c.example\n"),
            token: String::from("egt_x"),
        },
        EnrollmentRequest::Cancel {
            pending_id: String::from("not a token"),
        },
        EnrollmentRequest::Cancel {
            pending_id: "p".repeat(MAX_PENDING_ID_LEN + 1),
        },
    ] {
        assert_eq!(
            plan(&request),
            Err(IpcError::new(IpcErrorCode::InvalidRequest))
        );
    }
}

#[test]
fn never_prints_a_token_or_link() {
    let printed = format!(
        "{:?} {:?}",
        EnrollmentRequest::PrepareLink {
            link: String::from("ellmgate://enroll?console=x#token=egt_secret")
        },
        EnrollmentRequest::PrepareToken {
            console_url: String::from("https://c.example"),
            token: String::from("egt_secret"),
        }
    );
    assert!(!printed.contains("egt_secret"));
    assert!(printed.contains("https://c.example"));
}

#[test]
fn remembers_the_pending_enrolment_the_engine_prepared() {
    let (base, server) = engine(vec![(201, prepared_body())]);
    let slot = PendingSlot::default();
    let reply = run(
        &base,
        &slot,
        EnrollmentRequest::PrepareToken {
            console_url: String::from("https://console.example.com"),
            token: String::from("egt_x"),
        },
        |_| async { true },
    )
    .expect("reply");
    let raw = server.join().expect("server");
    assert!(matches!(reply, EngineReply::Prepared { ref prepared } if prepared.flow_id == PENDING));
    assert_eq!(
        slot.current(),
        Some(PendingConfirmation {
            pending_id: String::from(PENDING),
            console_host: String::from("console.example.com"),
            fingerprint: String::from(FINGERPRINT),
        })
    );
    let lower = raw[0].to_ascii_lowercase();
    assert!(lower.starts_with("post /api/v1/device-enrollment/authorizations "));
    assert!(!lower.contains("\"action\""));
    assert!(lower.contains(&format!(
        "x-ellmgate-client: {}",
        crate::engine_handshake::client_header().to_ascii_lowercase()
    )));
    assert!(lower.contains(&"authorization: basic ZWxsbWdhdGU6c2VjcmV0".to_ascii_lowercase()));
    assert!(!lower.contains("\norigin:"));
}

#[test]
fn accepts_the_engine_pending_token_format() {
    assert!(is_pending_id("p1"));
    assert!(is_pending_id("enr_01HZX-abc"));
    assert!(is_pending_id(PENDING));
    assert!(!is_pending_id(""));
    assert!(!is_pending_id("a/b"));
    assert_eq!(
        plan(&EnrollmentRequest::Unenroll {
            scope: UnenrollScope::User
        })
        .map(|planned| planned.path),
        Ok(String::from(
            "/api/v1/device-enrollment/credential?scope=user"
        ))
    );
    assert_eq!(
        plan(&EnrollmentRequest::Cancel {
            pending_id: String::from(PENDING)
        })
        .map(|planned| (planned.verb, planned.path)),
        Ok((
            Verb::Delete,
            format!("/api/v1/device-enrollment/authorizations/{PENDING}")
        ))
    );
}

#[test]
fn confirms_with_the_fingerprint_rust_saw_only_after_native_approval() {
    let (base, server) = engine(vec![(
        200,
        json!({ "data": { "enrollment": { "state": "enrolled" }, "restartRequired": true } })
            .to_string(),
    )]);
    let slot = PendingSlot::default();
    slot.put(pending_from_prepare(&prepared_body()));
    let shown = std::sync::Arc::new(Mutex::new(String::new()));
    let seen = shown.clone();
    let reply = run(
        &base,
        &slot,
        EnrollmentRequest::Confirm {
            pending_id: String::from(PENDING),
        },
        move |pending| {
            let prompt = pending.prompt();
            async move {
                if let Ok(mut text) = seen.lock() {
                    *text = prompt;
                }
                true
            }
        },
    )
    .expect("reply");
    let raw = server.join().expect("server");
    assert!(
        matches!(reply, EngineReply::Confirmed { ref confirmed } if confirmed.restart_required)
    );
    assert!(raw[0].contains(&format!(r#""deploymentFingerprint":"{FINGERPRINT}""#)));
    assert!(raw[0].starts_with(&format!(
        "POST /api/v1/device-enrollment/authorizations/{PENDING}/completion "
    )));
    assert!(!raw[0].contains("flowId"));
    let text = shown.lock().map(|text| text.clone()).unwrap_or_default();
    assert!(text.contains("console.example.com"));
    assert!(text.contains("0123 4567 89ab cdef 0123 4567 89ab cdef"));
    assert_eq!(slot.current(), None);
}

#[test]
fn a_declined_native_prompt_cancels_at_the_engine_and_never_confirms() {
    let (base, server) = engine(vec![(204, String::new())]);
    let slot = PendingSlot::default();
    slot.put(pending_from_prepare(&prepared_body()));
    let reply = run(
        &base,
        &slot,
        EnrollmentRequest::Confirm {
            pending_id: String::from(PENDING),
        },
        |_| async { false },
    )
    .expect("reply");
    let raw = server.join().expect("server");
    assert_eq!(reply, EngineReply::Declined);
    assert!(raw[0].starts_with(&format!(
        "DELETE /api/v1/device-enrollment/authorizations/{PENDING} "
    )));
    assert!(!raw[0].contains("completion"));
    assert_eq!(slot.current(), None);
}

#[test]
fn the_pending_enrolment_is_taken_before_the_prompt_so_a_second_confirm_cannot_prompt_again() {
    let (base, server) = engine(vec![(
        200,
        json!({ "data": { "enrollment": { "state": "enrolled" }, "restartRequired": false } })
            .to_string(),
    )]);
    let slot = std::sync::Arc::new(PendingSlot::default());
    slot.put(pending_from_prepare(&prepared_body()));
    let during = slot.clone();
    let observed = std::sync::Arc::new(Mutex::new(None));
    let record = observed.clone();
    let reply = run(
        &base,
        &slot,
        EnrollmentRequest::Confirm {
            pending_id: String::from(PENDING),
        },
        move |_| async move {
            if let Ok(mut seen) = record.lock() {
                *seen = Some(during.current());
            }
            true
        },
    )
    .expect("reply");
    server.join().expect("server");
    assert!(matches!(reply, EngineReply::Confirmed { .. }));
    assert_eq!(
        observed.lock().ok().and_then(|seen| seen.clone()),
        Some(None)
    );
}

#[test]
fn a_confirmation_for_an_unknown_pending_enrolment_never_reaches_the_engine() {
    let slot = PendingSlot::default();
    let reply = run(
        "http://127.0.0.1:9",
        &slot,
        EnrollmentRequest::Confirm {
            pending_id: String::from(PENDING),
        },
        |_| async { true },
    )
    .expect("reply");
    assert_eq!(
        reply,
        EngineReply::Refused {
            refusal: crate::enrollment_reply::EnrollmentRefusal {
                status: 409,
                code: String::from("no_pending_enrollment"),
                retry_after_seconds: None,
            }
        }
    );
}

#[test]
fn ignores_a_prepare_reply_with_a_malformed_fingerprint_or_host() {
    assert_eq!(
        pending_from_prepare(
            &json!({ "data": { "flowId": PENDING, "expiresInSeconds": 600, "enrollment": { "state": "pending", "consoleHost": "Evil Host", "deploymentFingerprint": FINGERPRINT } } })
                .to_string()
        ),
        None
    );
    assert_eq!(
        pending_from_prepare(
            &json!({ "data": { "flowId": PENDING, "expiresInSeconds": 600, "enrollment": { "state": "pending", "consoleHost": "c.example", "deploymentFingerprint": "ABC" } } })
                .to_string()
        ),
        None
    );
}

#[test]
fn the_ipc_request_fields_are_camel_case_on_the_wire() {
    let confirm = serde_json::from_value::<EnrollmentRequest>(serde_json::json!({
        "kind": "confirm",
        "pendingId": "p1"
    }));
    assert!(matches!(confirm, Ok(EnrollmentRequest::Confirm { pending_id }) if pending_id == "p1"));
    let prepared = serde_json::from_value::<EnrollmentRequest>(serde_json::json!({
        "kind": "prepare_token",
        "consoleUrl": "https://console.example.com",
        "token": "t"
    }));
    assert!(matches!(
        prepared,
        Ok(EnrollmentRequest::PrepareToken { .. })
    ));
    for snake in [
        serde_json::json!({ "kind": "cancel", "pending_id": "p1" }),
        serde_json::json!({ "kind": "prepare_token", "console_url": "https://c.example", "token": "t" }),
    ] {
        assert!(serde_json::from_value::<EnrollmentRequest>(snake).is_err());
    }
}
