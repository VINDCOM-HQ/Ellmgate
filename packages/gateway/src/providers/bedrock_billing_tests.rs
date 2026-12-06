use aws_smithy_runtime_api::client::result::{ConnectorError, SdkError};

use super::{CohereEmbedReply, TitanEmbedReply, decode_invoke_body, map_sdk_send_error};
use crate::providers::upstream_error::UpstreamError;
use crate::providers::{ProviderError, UpstreamFault};

type Sdk = SdkError<std::io::Error, ()>;

fn io(message: &str) -> std::io::Error {
    std::io::Error::other(message.to_string())
}

#[test]
fn a_request_that_could_not_be_constructed_is_never_billed() {
    let error: Sdk = SdkError::construction_failure(io("signing failed"));
    let mapped = map_sdk_send_error(&error, None, "converse_stream");
    assert!(matches!(
        mapped,
        ProviderError::Upstream(UpstreamFault::RequestNotBuilt)
    ));
}

async fn reqwest_error(url: String) -> Result<reqwest::Error, Box<dyn std::error::Error>> {
    match reqwest::Client::new().post(url).body("{}").send().await {
        Ok(_) => Err("the request unexpectedly succeeded".into()),
        Err(error) => Ok(error),
    }
}

#[tokio::test]
async fn a_dispatch_failure_before_anything_was_sent_is_never_billed()
-> Result<(), Box<dyn std::error::Error>> {
    let refused = reqwest_error("http://127.0.0.1:1/model".into()).await?;
    let error: Sdk = SdkError::dispatch_failure(ConnectorError::io(Box::new(refused)));
    assert!(matches!(
        map_sdk_send_error(&error, None, "converse_stream"),
        ProviderError::Unavailable
    ));
    let user: Sdk = SdkError::dispatch_failure(ConnectorError::user(Box::new(io("bad uri"))));
    assert!(matches!(
        map_sdk_send_error(&user, None, "converse_stream"),
        ProviderError::Unavailable
    ));
    Ok(())
}

#[tokio::test]
async fn a_dispatch_failure_after_the_request_was_sent_may_have_billed()
-> Result<(), Box<dyn std::error::Error>> {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let url = format!("http://{}/model", listener.local_addr()?);
    tokio::spawn(async move {
        if let Ok((mut socket, _)) = listener.accept().await {
            let mut buffer = [0u8; 4096];
            let _ = socket.read(&mut buffer).await;
            drop(socket);
        }
    });
    let reset = reqwest_error(url).await?;
    let error: Sdk = SdkError::dispatch_failure(ConnectorError::io(Box::new(reset)));
    assert!(matches!(
        map_sdk_send_error(&error, None, "converse_stream"),
        ProviderError::Interrupted
    ));
    let timed_out: Sdk =
        SdkError::dispatch_failure(ConnectorError::timeout(Box::new(io("read timeout"))));
    assert!(matches!(
        map_sdk_send_error(&timed_out, None, "converse_stream"),
        ProviderError::Timeout
    ));
    Ok(())
}

#[test]
fn an_attempt_timeout_after_dispatch_may_have_billed() {
    let error: Sdk = SdkError::timeout_error(io("attempt timeout"));
    assert!(matches!(
        map_sdk_send_error(&error, None, "converse_stream"),
        ProviderError::Timeout
    ));
}

#[test]
fn a_response_that_could_not_be_read_may_have_billed() {
    let error: Sdk = SdkError::response_error(io("connection reset"), ());
    assert!(matches!(
        map_sdk_send_error(&error, None, "converse_stream"),
        ProviderError::Interrupted
    ));
}

#[test]
fn a_service_error_status_is_never_billed_unless_it_is_an_overflow() {
    let throttled: Sdk = SdkError::service_error(io("throttled"), ());
    let fault = UpstreamError::from_service(Some("ThrottlingException"), Some("slow down"));
    assert!(matches!(
        map_sdk_send_error(&throttled, Some(&fault), "converse_stream"),
        ProviderError::Upstream(UpstreamFault::ReportedFailure)
    ));
    let overflow: Sdk = SdkError::service_error(io("too long"), ());
    let fault = UpstreamError::from_service(
        Some("ValidationException"),
        Some("Input is too long for requested model"),
    );
    assert!(matches!(
        map_sdk_send_error(&overflow, Some(&fault), "converse_stream"),
        ProviderError::ContextWindowExceeded
    ));
}

#[test]
fn an_unparseable_embeddings_body_after_success_is_charged() {
    assert!(matches!(
        decode_invoke_body::<TitanEmbedReply>(b"not json"),
        Err(ProviderError::Parse(_))
    ));
    assert!(decode_invoke_body::<TitanEmbedReply>(b"{\"embedding\":[0.5]}").is_ok());
}

#[test]
fn an_embeddings_body_of_the_wrong_shape_after_success_is_charged() {
    for body in [
        br#"{ "inputTextTokenCount": 3 }"#.as_slice(),
        br#"{ "embedding": ["x"] }"#.as_slice(),
    ] {
        assert!(matches!(
            decode_invoke_body::<TitanEmbedReply>(body),
            Err(ProviderError::Parse(_))
        ));
    }
    for body in [
        br#"{ "id": "x" }"#.as_slice(),
        br#"{ "embeddings": [["x"]] }"#.as_slice(),
    ] {
        assert!(matches!(
            decode_invoke_body::<CohereEmbedReply>(body),
            Err(ProviderError::Parse(_))
        ));
    }
}
