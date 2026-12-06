use secrecy::SecretString;

use super::azure::AzureOpenAiProvider;
use super::bedrock::BedrockProvider;
use super::common::{EgressPolicy, validate_base_url};
use super::stubs::NotYetWiredProvider;
use super::vertex::VertexProvider;
use super::{ChatProvider, ChatRequest, Credential, EmbeddingsRequest, ProviderError};

const SERVICE_ACCOUNT_JSON: &str =
    r#"{"client_email":"vertex-test@example.com","private_key":"not-a-key","project_id":"proj"}"#;

fn credential(secret: &str, base_url: Option<&str>) -> Credential {
    let key = Credential::new(SecretString::from(secret.to_string()));
    match base_url {
        Some(url) => key.with_base_url(url),
        None => key,
    }
}

fn embeddings(model: &str, inputs: usize) -> EmbeddingsRequest {
    EmbeddingsRequest {
        model: model.to_string(),
        input: vec![String::from("text"); inputs],
        dimensions: None,
    }
}

fn not_configured_reason<T>(result: Result<T, ProviderError>) -> &'static str {
    match result {
        Err(ProviderError::NotConfigured(reason)) => reason,
        Err(other) => panic!("expected NotConfigured, got {other:?}"),
        Ok(_) => panic!("expected NotConfigured, got success"),
    }
}

fn is_bad_request<T>(result: &Result<T, ProviderError>) -> bool {
    matches!(result, Err(ProviderError::BadRequest(_)))
}

#[test]
fn the_display_text_never_carries_the_configuration_reason() {
    let error = ProviderError::NotConfigured("bedrock credential is empty");
    assert_eq!(error.to_string(), "provider not configured");
    assert_eq!(
        error.not_configured_reason(),
        Some("bedrock credential is empty")
    );
    assert_eq!(ProviderError::Timeout.not_configured_reason(), None);
}

#[tokio::test]
async fn an_empty_bedrock_credential_is_not_configured() {
    let result = BedrockProvider::new()
        .chat_stream(
            &credential("   ", Some("us-east-1")),
            ChatRequest::default(),
        )
        .await;
    assert_eq!(not_configured_reason(result), "bedrock credential is empty");
}

#[tokio::test]
async fn a_bedrock_json_credential_without_keys_is_not_configured() {
    let result = BedrockProvider::new()
        .chat_stream(
            &credential(r#"{"region":"us-east-1"}"#, Some("us-east-1")),
            ChatRequest::default(),
        )
        .await;
    assert!(not_configured_reason(result).contains("access_key_id"));
}

#[tokio::test]
async fn a_bedrock_credential_without_a_region_is_not_configured() {
    let provider = BedrockProvider::new();
    let missing = provider
        .chat_stream(&credential("key", None), ChatRequest::default())
        .await;
    not_configured_reason(missing);
    let invalid = provider
        .chat_stream(
            &credential("key", Some("https://bedrock.example")),
            ChatRequest::default(),
        )
        .await;
    not_configured_reason(invalid);
}

#[tokio::test]
async fn bedrock_embeddings_configuration_failures_are_not_configured() {
    let provider = BedrockProvider::new();
    not_configured_reason(
        provider
            .embeddings(
                &credential("", Some("us-east-1")),
                embeddings("amazon.titan-embed-text-v2:0", 1),
            )
            .await,
    );
    not_configured_reason(
        provider
            .embeddings(
                &credential("key", None),
                embeddings("amazon.titan-embed-text-v2:0", 1),
            )
            .await,
    );
}

#[tokio::test]
async fn bedrock_embeddings_caller_mistakes_stay_bad_requests() {
    let provider = BedrockProvider::new();
    let unknown_model = provider
        .embeddings(
            &credential("key", Some("us-east-1")),
            embeddings("anthropic.claude-3-haiku", 1),
        )
        .await;
    assert!(is_bad_request(&unknown_model));
    let oversized_batch = provider
        .embeddings(
            &credential("key", Some("us-east-1")),
            embeddings("amazon.titan-embed-text-v2:0", 257),
        )
        .await;
    assert!(is_bad_request(&oversized_batch));
}

#[tokio::test]
async fn a_vertex_credential_that_is_not_service_account_json_is_not_configured() {
    let result = VertexProvider::new()
        .expect("provider")
        .chat_stream(
            &credential(
                "plain-api-key",
                Some("https://us-central1-aiplatform.googleapis.com"),
            ),
            ChatRequest::default(),
        )
        .await;
    assert_eq!(
        not_configured_reason(result),
        "vertex credential must be service-account JSON"
    );
}

#[tokio::test]
async fn a_vertex_credential_without_a_base_url_is_not_configured() {
    let result = VertexProvider::new()
        .expect("provider")
        .chat_stream(
            &credential(SERVICE_ACCOUNT_JSON, None),
            ChatRequest::default(),
        )
        .await;
    not_configured_reason(result);
}

#[tokio::test]
async fn an_azure_credential_without_a_base_url_is_not_configured() {
    let provider = AzureOpenAiProvider::new().expect("provider");
    not_configured_reason(
        provider
            .chat_stream(&credential("key", None), ChatRequest::default())
            .await,
    );
    not_configured_reason(
        provider
            .embeddings(
                &credential("key", None),
                embeddings("text-embedding-3-small", 1),
            )
            .await,
    );
}

#[tokio::test]
async fn an_azure_base_url_outside_its_vendor_hosts_is_not_configured() {
    let result = AzureOpenAiProvider::new()
        .expect("provider")
        .chat_stream(
            &credential("key", Some("https://attacker.example")),
            ChatRequest::default(),
        )
        .await;
    assert_eq!(
        not_configured_reason(result),
        "provider base_url host not permitted"
    );
}

#[tokio::test]
async fn an_adapter_missing_from_this_build_is_not_configured() {
    let result = NotYetWiredProvider::new("example")
        .chat_stream(&credential("key", None), ChatRequest::default())
        .await;
    not_configured_reason(result);
}

#[tokio::test]
async fn every_base_url_refusal_is_not_configured() {
    let policy = EgressPolicy::new(&[".openai.com"], &[], false);
    for base in [
        "not a url",
        "ftp://api.openai.com",
        "https://metadata.google.internal",
        "https://evil.attacker.com",
        "https://169.254.169.254",
    ] {
        not_configured_reason(validate_base_url(base, &policy).await);
    }
}
