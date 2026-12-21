use super::*;
use crate::ipc_error::{IpcError, IpcErrorCode};
use serde_json::json;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::atomic::{AtomicBool, Ordering};

fn read_request(stream: &mut std::net::TcpStream) -> String {
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("timeout");
    let mut received = Vec::new();
    let mut buffer = [0u8; 4096];
    loop {
        let read = stream.read(&mut buffer).unwrap_or(0);
        received.extend_from_slice(&buffer[..read]);
        let complete = String::from_utf8_lossy(&received).contains("\r\n\r\n");
        if read == 0 || complete {
            break;
        }
    }
    String::from_utf8_lossy(&received).to_string()
}

fn engine(status: u16, body: String) -> (String, std::thread::JoinHandle<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    let handle = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let raw = read_request(&mut stream);
        let response = format!(
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        stream.write_all(response.as_bytes()).expect("write");
        raw
    });
    (format!("http://{address}"), handle)
}

fn run(
    base: &str,
    request: EnrollmentRequest,
    contacted: &AtomicBool,
) -> Result<EngineReply, IpcError> {
    tauri::async_runtime::block_on(respond(request, || async {
        contacted.store(true, Ordering::SeqCst);
        engine_endpoint_for(base, Some("secret"), true)
    }))
}

fn parsed(value: serde_json::Value) -> EnrollmentRequest {
    serde_json::from_value::<EnrollmentRequest>(value).expect("request")
}

fn retired_requests() -> [serde_json::Value; 6] {
    [
        json!({ "kind": "prepare_link", "link": "ellmgate://enroll?console=x#token=egt_secret" }),
        json!({ "kind": "prepare_token", "consoleUrl": "https://c.example", "token": "egt_secret" }),
        json!({ "kind": "confirm", "pendingId": "fedcba9876543210fedcba9876543210" }),
        json!({ "kind": "cancel", "pendingId": "fedcba9876543210fedcba9876543210" }),
        json!({ "kind": "unenroll", "scope": "machine" }),
        json!({ "kind": "enroll" }),
    ]
}

#[test]
fn refuses_an_engine_without_the_per_launch_password() {
    for password in [None, Some("")] {
        assert_eq!(
            engine_endpoint("https://127.0.0.1:4096", password).err(),
            Some(IpcError::new(IpcErrorCode::EngineNotLocal))
        );
    }
    assert!(engine_endpoint("https://127.0.0.1:4096", Some("pw")).is_ok());
}

#[test]
fn privileged_engine_calls_require_loopback_tls_except_in_explicit_development() {
    for development in [true, false] {
        for host in ["127.0.0.1", "localhost", "[::1]"] {
            for (scheme, permitted) in [("https", true), ("http", development)] {
                let url = format!("{scheme}://{host}:4096");
                assert_eq!(
                    engine_endpoint_for(&url, Some("pw"), development).is_ok(),
                    permitted
                );
            }
        }
        for url in [
            "https://engine.example:4096",
            "https://user:pass@127.0.0.1:4096",
            "http://engine.example:4096",
            "ftp://127.0.0.1",
        ] {
            assert_eq!(
                engine_endpoint_for(url, Some("pw"), development).err(),
                Some(IpcError::new(IpcErrorCode::EngineNotLocal))
            );
        }
    }
}

#[test]
fn reads_the_status_with_the_engine_password_and_client_handshake() {
    let (base, server) = engine(
        200,
        json!({ "data": { "state": "enrolled", "consoleHost": "console.example.com" } })
            .to_string(),
    );
    let contacted = AtomicBool::new(false);
    let reply = run(&base, EnrollmentRequest::Status, &contacted).expect("reply");
    let raw = server.join().expect("server");
    assert!(matches!(
        reply,
        EngineReply::Status { ref enrollment } if enrollment.console_host.as_deref() == Some("console.example.com")
    ));
    let lower = raw.to_ascii_lowercase();
    assert!(lower.starts_with("get /api/v1/device-enrollment "));
    assert!(lower.contains(&format!(
        "x-ellmgate-client: {}",
        crate::engine_handshake::client_header().to_ascii_lowercase()
    )));
    assert!(lower.contains(&"authorization: basic ZWxsbWdhdGU6c2VjcmV0".to_ascii_lowercase()));
    assert!(!lower.contains("\norigin:"));
}

#[test]
fn every_other_request_kind_is_refused_with_a_fixed_error_before_the_engine_is_contacted() {
    for value in retired_requests() {
        let request = parsed(value.clone());
        assert_eq!(request, EnrollmentRequest::Unsupported, "{value}");
        let contacted = AtomicBool::new(false);
        assert_eq!(
            run("http://127.0.0.1:9", request, &contacted),
            Err(IpcError::new(IpcErrorCode::InvalidRequest)),
            "{value}"
        );
        assert!(!contacted.load(Ordering::SeqCst), "{value}");
    }
}

#[test]
fn a_refused_request_opens_no_connection_to_a_listening_engine() {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.set_nonblocking(true).expect("nonblocking");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let contacted = AtomicBool::new(false);
    let reply = run(
        &base,
        parsed(json!({ "kind": "unenroll", "scope": "user" })),
        &contacted,
    );
    let reached = listener.accept().is_ok();
    assert_eq!(reply, Err(IpcError::new(IpcErrorCode::InvalidRequest)));
    assert!(!reached);
    assert!(!contacted.load(Ordering::SeqCst));
}

#[test]
fn the_request_is_kind_tagged_and_only_status_is_named() {
    assert_eq!(
        parsed(json!({ "kind": "status" })),
        EnrollmentRequest::Status
    );
    for malformed in [
        json!({}),
        json!({ "kind": 1 }),
        json!("status"),
        json!(null),
    ] {
        assert!(
            serde_json::from_value::<EnrollmentRequest>(malformed.clone()).is_err(),
            "{malformed}"
        );
    }
}

#[test]
fn never_keeps_or_prints_a_token_or_link_from_a_refused_request() {
    let printed = retired_requests()
        .into_iter()
        .map(|value| format!("{:?}", parsed(value)))
        .collect::<Vec<_>>()
        .join(" ");
    assert!(!printed.contains("egt_secret"));
    assert!(!printed.contains("c.example"));
}
