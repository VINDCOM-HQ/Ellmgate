use super::OpenAiEmbeddingsReply;

#[test]
fn an_embeddings_body_of_the_wrong_shape_after_success_is_charged() {
    for body in [
        serde_json::json!({ "object": "list" }),
        serde_json::json!({ "data": [ { "index": 0 } ] }),
        serde_json::json!({ "data": [ { "embedding": [0.1, "oops"] } ] }),
    ] {
        assert!(
            serde_json::from_value::<OpenAiEmbeddingsReply>(body.clone()).is_err(),
            "{body}"
        );
    }
}

#[test]
fn openai_and_azure_embeddings_read_their_success_body_through_the_billing_aware_reader() {
    for source in [include_str!("openai.rs"), include_str!("azure.rs")] {
        let embeddings = source
            .split("async fn embeddings(")
            .nth(1)
            .unwrap_or_default();
        assert!(embeddings.contains("json_body(response)"));
        assert!(embeddings.contains("OpenAiEmbeddingsReply"));
        assert!(!embeddings.contains("embeddings parse:"));
    }
}
