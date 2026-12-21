use std::cell::Cell;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;
use std::time::Duration;

use serde_json::Value;

use super::*;

fn header_end(buffer: &[u8]) -> Option<usize> {
    buffer
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .map(|index| index + 4)
}

fn stand_in(
    script: Vec<(u16, &'static str, &'static str)>,
) -> (String, thread::JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let address = listener.local_addr().expect("address");
    let handle = thread::spawn(move || {
        script
            .into_iter()
            .map(|(status, extra, body)| {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut buffer = Vec::new();
                let mut chunk = [0_u8; 4096];
                while header_end(&buffer).is_none() {
                    let read = stream.read(&mut chunk).expect("read");
                    assert!(read > 0);
                    buffer.extend_from_slice(&chunk[..read]);
                }
                let head = String::from_utf8_lossy(&buffer).into_owned();
                let response = format!(
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                stream.write_all(response.as_bytes()).expect("write");
                head
            })
            .collect()
    });
    (crate::gateway_device::fixture_url(address), handle)
}

fn read<'a>(query: &'a [(&'a str, &'a str)]) -> GatewayRead<'a> {
    GatewayRead {
        path: "/api/v1/wiki/retrieval",
        query,
        timeout: Duration::from_secs(5),
    }
}

fn run<T: serde::de::DeserializeOwned>(
    resolve: &dyn Fn() -> Option<Endpoint>,
    query: &[(&str, &str)],
) -> Result<T, GatewayReadError> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("runtime")
        .block_on(get_data_with(resolve, read(query)))
}

fn endpoint(base_url: &str, token: &str) -> Endpoint {
    Endpoint {
        base_url: base_url.to_string(),
        token: token.to_string(),
    }
}

#[test]
fn a_read_sends_a_get_with_the_query_and_bearer_and_unwraps_the_data_envelope() {
    let (base, handle) = stand_in(vec![(200, "", r#"{"data":{"text":"ok"}}"#)]);
    let reply: Value = run(
        &|| Some(endpoint(&base, "token-a")),
        &[("query", "release policy"), ("limit", "5")],
    )
    .expect("reply");
    assert_eq!(reply["text"], "ok");
    let heads = handle.join().expect("join");
    let head = heads[0].to_ascii_lowercase();
    assert!(head.starts_with("get /api/v1/wiki/retrieval?query=release+policy&limit=5 "));
    assert!(head.contains("authorization: bearer token-a"));
    assert!(head.contains("x-request-id:"));
}

#[test]
fn a_refusal_carries_the_status_and_the_house_error_code() {
    let (base, handle) = stand_in(vec![(
        403,
        "x-ellmgate-error-code: license_required\r\n",
        r#"{"error":{"code":"license_required","message":"m"}}"#,
    )]);
    let result: Result<Value, _> = run(&|| Some(endpoint(&base, "t")), &[("query", "q")]);
    assert_eq!(
        result,
        Err(GatewayReadError::Refused {
            status: 403,
            code: Some("license_required".into())
        })
    );
    handle.join().expect("join");
}

#[test]
fn an_unauthorised_read_is_retried_once_with_a_refreshed_token() {
    let (base, handle) = stand_in(vec![
        (
            401,
            "",
            r#"{"error":{"code":"unauthorized","message":"m"}}"#,
        ),
        (200, "", r#"{"data":1}"#),
    ]);
    let calls = Cell::new(0);
    let resolve = || {
        calls.set(calls.get() + 1);
        Some(endpoint(
            &base,
            if calls.get() == 1 { "old" } else { "new" },
        ))
    };
    let reply: u32 = run(&resolve, &[("query", "q")]).expect("reply");
    assert_eq!(reply, 1);
    let heads = handle.join().expect("join");
    assert!(
        heads[1]
            .to_ascii_lowercase()
            .contains("authorization: bearer new")
    );
}

#[test]
fn no_gateway_and_an_unrecognised_reply_are_distinct_errors() {
    let result: Result<Value, _> = run(&|| None, &[]);
    assert_eq!(result, Err(GatewayReadError::NoGateway));
    let (base, handle) = stand_in(vec![(200, "", r#"{"text":"no envelope"}"#)]);
    let result: Result<Value, _> = run(&|| Some(endpoint(&base, "t")), &[]);
    assert_eq!(result, Err(GatewayReadError::InvalidReply));
    handle.join().expect("join");
}
