use std::time::Duration;

use tokio::io::AsyncReadExt;
use tokio::net::TcpListener;

use super::map_send_error;
use crate::providers::ProviderError;

type TestResult = Result<(), Box<dyn std::error::Error>>;

async fn send_error(client: &reqwest::Client, url: &str) -> Result<reqwest::Error, &'static str> {
    match client.post(url).body("{}").send().await {
        Ok(_) => Err("the request unexpectedly succeeded"),
        Err(error) => Ok(error),
    }
}

#[tokio::test]
async fn a_refused_connection_is_never_billed() -> TestResult {
    let client = reqwest::Client::new();
    let error = send_error(&client, "http://127.0.0.1:1/v1/chat").await?;
    assert!(error.is_connect());
    assert!(matches!(map_send_error(error), ProviderError::Unavailable));
    Ok(())
}

#[tokio::test]
async fn a_connect_timeout_is_never_billed() -> TestResult {
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_millis(50))
        .build()?;
    let error = send_error(&client, "http://10.255.255.1:81/v1/chat").await?;
    assert!(error.is_connect());
    assert!(matches!(map_send_error(error), ProviderError::Unavailable));
    Ok(())
}

#[tokio::test]
async fn a_connection_reset_after_the_request_was_sent_may_have_billed() -> TestResult {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1/chat", listener.local_addr()?);
    tokio::spawn(async move {
        if let Ok((mut socket, _)) = listener.accept().await {
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer).await;
            drop(socket);
        }
    });
    let client = reqwest::Client::new();
    let error = send_error(&client, &url).await?;
    assert!(!error.is_connect());
    assert!(!error.is_timeout());
    assert!(matches!(map_send_error(error), ProviderError::Interrupted));
    Ok(())
}

#[tokio::test]
async fn a_response_that_stops_mid_headers_may_have_billed() -> TestResult {
    use tokio::io::AsyncWriteExt;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1/chat", listener.local_addr()?);
    tokio::spawn(async move {
        if let Ok((mut socket, _)) = listener.accept().await {
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer).await;
            let _ = socket.write_all(b"HTTP/1.1 200 OK\r\ncontent-le").await;
            drop(socket);
        }
    });
    let client = reqwest::Client::new();
    let error = send_error(&client, &url).await?;
    assert!(matches!(map_send_error(error), ProviderError::Interrupted));
    Ok(())
}

#[tokio::test]
async fn a_request_timeout_after_connecting_may_have_billed() -> TestResult {
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1/chat", listener.local_addr()?);
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((socket, _)) = listener.accept().await {
            held.push(socket);
        }
    });
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(200))
        .build()?;
    let error = send_error(&client, &url).await?;
    assert!(error.is_timeout());
    assert!(!error.is_connect());
    assert!(matches!(map_send_error(error), ProviderError::Timeout));
    Ok(())
}

#[tokio::test]
async fn a_request_that_could_not_be_built_is_never_billed() -> TestResult {
    let client = reqwest::Client::new();
    let error = match client
        .post("http://127.0.0.1:1/v1/chat")
        .header("x-bad", "line\nbreak")
        .send()
        .await
    {
        Ok(_) => return Err("the request unexpectedly succeeded".into()),
        Err(error) => error,
    };
    assert!(error.is_builder());
    assert!(matches!(map_send_error(error), ProviderError::Upstream(_)));
    Ok(())
}

async fn one_response(raw: &'static [u8]) -> Result<String, Box<dyn std::error::Error>> {
    use tokio::io::AsyncWriteExt;
    let listener = TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/v1/embed", listener.local_addr()?);
    tokio::spawn(async move {
        if let Ok((mut socket, _)) = listener.accept().await {
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer).await;
            let _ = socket.write_all(raw).await;
            let _ = socket.flush().await;
            drop(socket);
        }
    });
    Ok(url)
}

#[tokio::test]
async fn an_unparseable_body_after_a_success_status_is_charged() -> TestResult {
    let url =
        one_response(b"HTTP/1.1 200 OK\r\ncontent-length: 8\r\nconnection: close\r\n\r\nnot json")
            .await?;
    let response = reqwest::Client::new().post(&url).send().await?;
    let error = match response.json::<serde_json::Value>().await {
        Ok(_) => return Err("the body unexpectedly parsed".into()),
        Err(error) => error,
    };
    assert!(matches!(
        super::map_body_error(error),
        ProviderError::Parse(_)
    ));
    Ok(())
}

#[tokio::test]
async fn a_body_cut_short_after_a_success_status_may_have_billed() -> TestResult {
    let url =
        one_response(b"HTTP/1.1 200 OK\r\ncontent-length: 100\r\nconnection: close\r\n\r\n{\"emb")
            .await?;
    let response = reqwest::Client::new().post(&url).send().await?;
    let error = match response.json::<serde_json::Value>().await {
        Ok(_) => return Err("the body unexpectedly parsed".into()),
        Err(error) => error,
    };
    assert!(matches!(
        super::map_body_error(error),
        ProviderError::Interrupted
    ));
    Ok(())
}

#[tokio::test]
async fn the_shared_success_body_reader_follows_the_billing_rule() -> TestResult {
    let ok = one_response(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}")
        .await?;
    let response = reqwest::Client::new().post(&ok).send().await?;
    assert!(
        super::json_body::<std::collections::BTreeMap<String, u32>>(response)
            .await
            .is_ok()
    );

    let garbled =
        one_response(b"HTTP/1.1 200 OK\r\ncontent-length: 3\r\nconnection: close\r\n\r\nnot")
            .await?;
    let response = reqwest::Client::new().post(&garbled).send().await?;
    assert!(matches!(
        super::json_body::<std::collections::BTreeMap<String, u32>>(response).await,
        Err(ProviderError::Parse(_))
    ));

    let truncated =
        one_response(b"HTTP/1.1 200 OK\r\ncontent-length: 50\r\nconnection: close\r\n\r\n{\"da")
            .await?;
    let response = reqwest::Client::new().post(&truncated).send().await?;
    assert!(matches!(
        super::json_body::<std::collections::BTreeMap<String, u32>>(response).await,
        Err(ProviderError::Interrupted)
    ));
    Ok(())
}
