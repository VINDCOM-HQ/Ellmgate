use super::*;
use crate::config_signature::PublicKey;
use crate::enrollment::test_console::user_key::{REGISTERED_KEY_ID, SUBJECT, device_cert};
use crate::enrollment::test_console::{DEPLOYMENT, signing_public_key};
use crate::enrollment::user_key_headers::{parse_assertion_header, verify_assertion};

fn anchor() -> TrustAnchor {
    let (kid, public_key) = signing_public_key();
    TrustAnchor {
        deployment_id: Some(String::from(DEPLOYMENT)),
        ..TrustAnchor::from_key(PublicKey { kid, public_key })
    }
}

fn now() -> u64 {
    crate::clock::now_ms() / 1000
}

fn cert_for(key: &DeviceSigningKey, binding: &str) -> String {
    let (body, signature) = device_cert(REGISTERED_KEY_ID, &key.public_key(), binding);
    format!("{body}.{signature}")
}

#[test]
fn a_verified_certificate_is_attached_with_a_fresh_bearer_bound_assertion() {
    let _lock = cache_test_lock();
    forget();
    let key = DeviceSigningKey::from_test_seed([21; 32]);
    let anchor = anchor();
    let value = cert_for(&key, "machine_attested");
    assert!(accept(
        &value,
        &CertInputs {
            anchor: &anchor,
            subject: SUBJECT,
            user_key_id: REGISTERED_KEY_ID,
            key: &key,
            now_seconds: now(),
        }
    ));
    assert!(attested_at(REGISTERED_KEY_ID).is_some());
    assert!(attested_at("other").is_none());
    let url = "https://gateway.example.com:443/api/v1/chat?stream=1";
    let [(cert_name, cert), (assertion_name, assertion)] =
        assertion_headers("POST", url, "bearer-a", now()).expect("headers");
    assert_eq!(cert_name, DEVICE_CERT_HEADER);
    assert_eq!(assertion_name, DEVICE_ASSERTION_HEADER);
    assert_eq!(cert, value);
    let parsed = parse_assertion_header(&assertion).expect("assertion");
    let bearer_hash = ath("bearer-a").expect("ath");
    assert!(verify_assertion(
        &key.public_key(),
        &parsed,
        &AssertionInput {
            htm: "POST",
            htu: "https://gateway.example.com/api/v1/chat",
            ath: &bearer_hash,
        }
    ));
    let other_hash = ath("bearer-b").expect("ath");
    assert!(!verify_assertion(
        &key.public_key(),
        &parsed,
        &AssertionInput {
            htm: "POST",
            htu: "https://gateway.example.com/api/v1/chat",
            ath: &other_hash,
        }
    ));
    let (_, second) = assertion_headers("POST", url, "bearer-a", now())
        .map(|[_, assertion]| assertion)
        .expect("second");
    assert_ne!(second, assertion, "every request gets a fresh nonce");
    assert!(assertion_headers("POST", url, "bearer with space", now()).is_none());
    assert!(assertion_headers("POST", url, "bearer-a", now() + 7200).is_none());
    forget();
    assert!(assertion_headers("POST", url, "bearer-a", now()).is_none());
}

#[test]
fn a_certificate_for_another_subject_key_or_anchor_is_never_cached() {
    let _lock = cache_test_lock();
    forget();
    let key = DeviceSigningKey::from_test_seed([22; 32]);
    let other = DeviceSigningKey::from_test_seed([23; 32]);
    let anchor = anchor();
    let value = cert_for(&key, "asserted");
    let inputs = CertInputs {
        anchor: &anchor,
        subject: SUBJECT,
        user_key_id: REGISTERED_KEY_ID,
        key: &key,
        now_seconds: now(),
    };
    assert!(!accept(
        &value,
        &CertInputs {
            subject: "someone-else",
            ..inputs
        }
    ));
    assert!(!accept(
        &value,
        &CertInputs {
            key: &other,
            ..inputs
        }
    ));
    assert!(!accept(
        &value,
        &CertInputs {
            user_key_id: "0d9e8f7a-6b5c-4d3e-8f2a-1b0c9d8e7f6a",
            ..inputs
        }
    ));
    let unbound = TrustAnchor {
        deployment_id: None,
        ..anchor.clone()
    };
    assert!(!accept(
        &value,
        &CertInputs {
            anchor: &unbound,
            ..inputs
        }
    ));
    assert!(!accept(&"A".repeat(MAX_CERT_HEADER_LEN + 1), &inputs));
    assert!(assertion_headers("GET", "https://gateway.example.com/v1/x", "b", now()).is_none());
    assert!(accept(&value, &inputs));
    assert!(attested_at(REGISTERED_KEY_ID).is_none());
    forget();
}

#[test]
fn forgetting_only_the_certificate_keeps_the_session_and_a_held_certificate() {
    let _lock = cache_test_lock();
    forget();
    let key = DeviceSigningKey::from_test_seed([22; 32]);
    let anchor = anchor();
    let value = cert_for(&key, "machine_attested");
    let inputs = CertInputs {
        anchor: &anchor,
        subject: SUBJECT,
        user_key_id: REGISTERED_KEY_ID,
        key: &key,
        now_seconds: now(),
    };
    assert!(accept(&value, &inputs));
    hold(
        "https://console.example.com",
        REGISTERED_KEY_ID,
        value.clone(),
    );
    let session_before = session();
    forget_certificate();
    assert!(
        assertion_headers(
            "POST",
            "https://gateway.example.com/api/v1/chat",
            "bearer-a",
            now()
        )
        .is_none()
    );
    assert_eq!(session(), session_before);
    assert_eq!(
        take_held("https://console.example.com", REGISTERED_KEY_ID),
        Some(value)
    );
    forget();
}

#[test]
fn an_invalid_assertion_refusal_from_the_gateway_drops_the_cached_certificate() {
    let _lock = cache_test_lock();
    forget();
    let key = DeviceSigningKey::from_test_seed([23; 32]);
    let anchor = anchor();
    let value = cert_for(&key, "asserted");
    assert!(accept(
        &value,
        &CertInputs {
            anchor: &anchor,
            subject: SUBJECT,
            user_key_id: REGISTERED_KEY_ID,
            key: &key,
            now_seconds: now(),
        }
    ));
    let url = "https://gateway.example.com/api/v1/chat";
    crate::gateway_device::on_refusal(crate::gateway_device::DeviceRefusal::Revoked);
    assert!(assertion_headers("POST", url, "bearer-a", now()).is_some());
    crate::gateway_device::on_refusal(crate::gateway_device::DeviceRefusal::AssertionInvalid);
    assert!(assertion_headers("POST", url, "bearer-a", now()).is_none());
    forget();
}

#[test]
fn another_threads_sign_out_leaves_this_threads_certificate_and_session_alone() {
    let _lock = cache_test_lock();
    forget();
    let key = DeviceSigningKey::from_test_seed([24; 32]);
    let anchor = anchor();
    assert!(accept(
        &cert_for(&key, "asserted"),
        &CertInputs {
            anchor: &anchor,
            subject: SUBJECT,
            user_key_id: REGISTERED_KEY_ID,
            key: &key,
            now_seconds: now(),
        }
    ));
    let started = session();
    std::thread::spawn(forget).join().expect("other thread");
    assert_eq!(session(), started);
    assert!(
        assertion_headers(
            "POST",
            "https://gateway.example.com/api/v1/chat",
            "bearer-a",
            now()
        )
        .is_some()
    );
    forget();
}

#[tokio::test]
async fn blocking_work_shares_the_certificate_state_of_the_task_that_started_it() {
    forget();
    let started = session();
    crate::blocking::spawn_blocking(forget)
        .await
        .expect("blocking work");
    assert_eq!(session(), started.wrapping_add(1));
}
