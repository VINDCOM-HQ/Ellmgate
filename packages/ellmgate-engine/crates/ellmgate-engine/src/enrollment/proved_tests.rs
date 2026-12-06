use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use super::*;
use crate::enrollment::local_state::save_device_key;
use crate::enrollment::protocol::DeviceSigningKey;
use crate::enrollment::test_console::ENROLLMENT;

type Seen = Arc<Mutex<Vec<HashMap<String, String>>>>;

fn console_answering(status: u16) -> (AdminConsole, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let base = format!("http://{}", listener.local_addr().expect("address"));
    let seen: Seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { break };
            let mut head = Vec::new();
            let mut byte = [0u8; 1];
            while !head.ends_with(b"\r\n\r\n") {
                match stream.read(&mut byte) {
                    Ok(1) => head.push(byte[0]),
                    _ => break,
                }
            }
            let headers = String::from_utf8_lossy(&head)
                .lines()
                .skip(1)
                .filter_map(|line| line.split_once(':'))
                .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_string()))
                .collect();
            if let Ok(mut entries) = log.lock() {
                entries.push(headers);
            }
            let reply = format!(
                "HTTP/1.1 {status} X\r\nContent-Length: 2\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{{}}"
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    (AdminConsole::parse(&base).expect("console"), seen)
}

fn clean_trust_store() {
    let store = crate::config_trust::trust_store().expect("store");
    for entry in store.list_all().expect("list") {
        let key: Vec<&str> = entry.iter().map(String::as_str).collect();
        store.remove(&key).expect("remove");
    }
}

fn request(console: &AdminConsole) -> reqwest::RequestBuilder {
    reqwest::Client::new().post(format!("{}/api/v1/device/audit-events", console.url()))
}

fn signed_message(headers: &HashMap<String, String>, purpose: ProofPurpose) -> String {
    [
        "ellmgate-device-proof-v1",
        purpose.as_str(),
        &headers["x-ellmgate-enrollment-id"],
        &headers["x-ellmgate-device-timestamp"],
        &headers["x-ellmgate-device-nonce"],
    ]
    .join("\n")
}

#[tokio::test]
async fn an_unenrolled_device_sends_the_request_without_proof_headers() {
    clean_trust_store();
    let (console, seen) = console_answering(200);
    let reply = send_proved(&console, ProofPurpose::Audit, "bearer", request(&console)).await;
    assert!(matches!(reply, Some(ProvedReply::Answered(_))));
    let headers = seen.lock().expect("seen")[0].clone();
    assert!(!headers.contains_key("x-ellmgate-device-signature"));
}

#[tokio::test]
async fn an_enrolled_device_signs_the_request_for_its_own_purpose() {
    clean_trust_store();
    let (console, seen) = console_answering(200);
    let device = DeviceSigningKey::from_test_seed([7; 32]);
    let store = crate::config_trust::trust_store().expect("store");
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");

    let reply = send_proved(&console, ProofPurpose::Packs, "bearer", request(&console)).await;
    assert!(matches!(reply, Some(ProvedReply::Answered(_))));
    let headers = seen.lock().expect("seen")[0].clone();
    assert_eq!(headers["x-ellmgate-enrollment-id"], ENROLLMENT);
    let signature = &headers["x-ellmgate-device-signature"];
    let public_key = device.public_key();
    assert!(crate::enrollment::envelope::verify_ed25519(
        &public_key,
        signature,
        signed_message(&headers, ProofPurpose::Packs).as_bytes()
    ));
    assert!(!crate::enrollment::envelope::verify_ed25519(
        &public_key,
        signature,
        signed_message(&headers, ProofPurpose::Config).as_bytes()
    ));
    clean_trust_store();
}

#[tokio::test]
async fn a_refusal_is_reported_by_status_after_the_refusal_handling_ran() {
    clean_trust_store();
    let (console, _seen) = console_answering(403);
    let reply = send_proved(&console, ProofPurpose::Audit, "bearer", request(&console)).await;
    assert!(matches!(reply, Some(ProvedReply::Refused(403))));
}

#[tokio::test]
async fn the_log_proof_headers_are_empty_for_an_unenrolled_device_and_signed_once_enrolled() {
    clean_trust_store();
    let (console, _seen) = console_answering(200);
    assert_eq!(
        shipping_proof(&console, ProofPurpose::Logs, "bearer")
            .await
            .map(|proof| (proof.headers, proof.attached.is_none())),
        Some((Vec::new(), true))
    );
    let device = DeviceSigningKey::from_test_seed([9; 32]);
    let store = crate::config_trust::trust_store().expect("store");
    save_device_key(&store, &console, ENROLLMENT, &device).expect("save");
    let proof = shipping_proof(&console, ProofPurpose::Logs, "bearer")
        .await
        .expect("proof");
    assert!(proof.attached.is_some());
    let headers: HashMap<String, String> = proof.headers.into_iter().collect();
    assert!(crate::enrollment::envelope::verify_ed25519(
        &device.public_key(),
        &headers["x-ellmgate-device-signature"],
        signed_message(&headers, ProofPurpose::Logs).as_bytes()
    ));
    clean_trust_store();
}
