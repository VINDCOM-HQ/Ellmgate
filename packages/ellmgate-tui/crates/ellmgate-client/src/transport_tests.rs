use super::*;
use crate::test_http::{one_shot, read_request, within};
use ellmgate_engine_api::request_id::is_uuid_v7;
use tokio::io::AsyncWriteExt;
use tokio::net::TcpListener;

fn builder(base: &str) -> ReqBuilder {
    ReqBuilder::new(
        Transport::Tcp(local_http_client()),
        base.to_string(),
        Method::GET,
        String::from("/api/v1/system/health"),
        Vec::new(),
    )
}

fn header_of(request: &str, name: &str) -> Option<String> {
    request.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        key.trim()
            .eq_ignore_ascii_case(name)
            .then(|| value.trim().to_string())
    })
}

#[tokio::test]
async fn every_request_carries_a_fresh_uuid_v7_request_id() {
    let (first_url, first) = one_shot(200, "", "{}").await;
    let (second_url, second) = one_shot(200, "", "{}").await;
    within(builder(&first_url).send()).await.expect("first");
    within(builder(&second_url).send()).await.expect("second");
    let first_id = header_of(&first.await.expect("server"), REQUEST_ID_HEADER).expect("id");
    let second_id = header_of(&second.await.expect("server"), REQUEST_ID_HEADER).expect("id");
    assert!(is_uuid_v7(&first_id), "{first_id}");
    assert!(is_uuid_v7(&second_id), "{second_id}");
    assert_ne!(first_id, second_id);
}

#[tokio::test]
async fn a_unary_call_that_never_answers_times_out() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    let server = tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let _ = read_request(&mut stream).await;
        tokio::time::sleep(Duration::from_secs(30)).await;
    });
    let outcome = within(
        builder(&url)
            .with_timeout(Duration::from_millis(200))
            .send(),
    )
    .await;
    assert!(outcome.is_err());
    server.abort();
}

#[test]
fn unary_streaming_and_long_running_calls_have_their_own_limits() {
    let unary = builder("http://127.0.0.1:9");
    assert_eq!(unary.timeout, Some(UNARY_TIMEOUT));
    assert_eq!(builder("http://127.0.0.1:9").streaming().timeout, None);
    assert_eq!(
        builder("http://127.0.0.1:9").long_running().timeout,
        Some(LONG_RUNNING_TIMEOUT)
    );
}

#[tokio::test]
async fn a_reply_larger_than_the_cap_is_refused() {
    let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
    let url = format!("http://{}", listener.local_addr().expect("address"));
    let server = tokio::spawn(async move {
        let Ok((mut stream, _)) = listener.accept().await else {
            return;
        };
        let _ = read_request(&mut stream).await;
        let size = MAX_RESPONSE_BYTES + 1;
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {size}\r\nConnection: close\r\n\r\n"
        );
        let _ = stream.write_all(head.as_bytes()).await;
        let chunk = vec![b'a'; 1024 * 1024];
        let mut sent = 0;
        while sent < size {
            let take = (size - sent).min(chunk.len());
            if stream.write_all(&chunk[..take]).await.is_err() {
                return;
            }
            sent += take;
        }
    });
    let response = within(builder(&url).send()).await.expect("response");
    assert!(within(response.bytes()).await.is_err());
    server.abort();
}

#[tokio::test]
async fn a_reply_within_the_cap_is_read_whole() {
    let (url, server) = one_shot(200, "", r#"{"status":"ok"}"#).await;
    let response = within(builder(&url).send()).await.expect("response");
    let body = within(response.bytes()).await.expect("body");
    assert_eq!(&body[..], br#"{"status":"ok"}"#);
    let _ = server.await;
}

#[test]
fn engine_base_requires_https_or_an_allowed_numeric_loopback() {
    let remote = "https://engine.example.test:9443/engine";
    assert_eq!(
        engine_base_url(remote, false, false).unwrap().as_str(),
        remote
    );
    for target in [
        "http://engine.example.test",
        "http://localhost:4096",
        "http://127.1:4096",
        "http://0x7f000001:4096",
        "http://127.0.0.1@engine.example.test",
        "https://engine.example.test?x=y",
        "https://engine.example.test#fragment",
        "ftp://engine.example.test",
    ] {
        assert!(engine_base_url(target, true, false).is_none(), "{target}");
    }
    for target in ["http://127.0.0.1:4096", "http://[::1]:4096"] {
        assert!(engine_base_url(target, false, false).is_none(), "{target}");
        assert!(engine_base_url(target, true, false).is_some(), "{target}");
    }
    assert_eq!(
        engine_base_url("http://localhost:4096", true, true)
            .unwrap()
            .as_str(),
        "http://127.0.0.1:4096/"
    );
}

#[tokio::test]
async fn engine_requests_do_not_follow_redirects() {
    let (url, server) = one_shot(307, "Location: http://127.0.0.1:1/elsewhere\r\n", "").await;
    let response = within(builder(&url).send()).await.expect("response");
    assert_eq!(response.status(), StatusCode::TEMPORARY_REDIRECT);
    server.await.expect("fixture finished");
}
