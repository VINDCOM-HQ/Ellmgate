use super::GeminiEmbeddingsReply;

#[test]
fn an_embeddings_body_of_the_wrong_shape_after_success_is_charged() {
    for body in [
        serde_json::json!({ "foo": 1 }),
        serde_json::json!({ "embeddings": [ { "other": 1 } ] }),
        serde_json::json!({ "embeddings": [ { "values": ["x"] } ] }),
    ] {
        assert!(
            serde_json::from_value::<GeminiEmbeddingsReply>(body.clone()).is_err(),
            "{body}"
        );
    }
}

#[test]
fn gemini_embeddings_read_their_success_body_through_the_billing_aware_reader() {
    let embeddings = include_str!("google.rs")
        .split("async fn embeddings(")
        .nth(1)
        .unwrap_or_default();
    assert!(embeddings.contains("json_body(response)"));
    assert!(embeddings.contains("GeminiEmbeddingsReply"));
    assert!(!embeddings.contains("embeddings parse:"));
}
