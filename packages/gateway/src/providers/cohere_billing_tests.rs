use super::CohereEmbeddingsReply;

#[test]
fn an_embeddings_body_of_the_wrong_shape_after_success_is_charged() {
    for body in [
        serde_json::json!({ "embeddings": { "int8": [[1]] } }),
        serde_json::json!({ "embeddings": { "float": [["x"]] } }),
    ] {
        assert!(
            serde_json::from_value::<CohereEmbeddingsReply>(body.clone()).is_err(),
            "{body}"
        );
    }
}

#[test]
fn cohere_embeddings_read_their_success_body_through_the_billing_aware_reader() {
    let embeddings = include_str!("cohere.rs")
        .split("async fn embeddings(")
        .nth(1)
        .unwrap_or_default();
    assert!(embeddings.contains("json_body(response)"));
    assert!(embeddings.contains("CohereEmbeddingsReply"));
}
