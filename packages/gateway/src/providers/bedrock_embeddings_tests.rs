use super::*;

#[test]
fn classify_recognises_titan_and_cohere_embed_models() {
    assert_eq!(
        BedrockEmbedFamily::classify("amazon.titan-embed-text-v2:0"),
        Some(BedrockEmbedFamily::Titan)
    );
    assert_eq!(
        BedrockEmbedFamily::classify("amazon.titan-embed-text-v1"),
        Some(BedrockEmbedFamily::Titan)
    );
    assert_eq!(
        BedrockEmbedFamily::classify("cohere.embed-english-v3"),
        Some(BedrockEmbedFamily::Cohere)
    );
    assert_eq!(
        BedrockEmbedFamily::classify("cohere.embed-multilingual-v3"),
        Some(BedrockEmbedFamily::Cohere)
    );
    assert_eq!(
        BedrockEmbedFamily::classify("us.amazon.titan-embed-text-v2:0"),
        Some(BedrockEmbedFamily::Titan)
    );
}

#[test]
fn classify_rejects_non_embedding_models() {
    assert_eq!(
        BedrockEmbedFamily::classify("anthropic.claude-sonnet-4-5-20250929-v1:0"),
        None
    );
    assert_eq!(
        BedrockEmbedFamily::classify("amazon.titan-text-express-v1"),
        None
    );
    assert_eq!(
        BedrockEmbedFamily::classify("meta.llama3-8b-instruct-v1:0"),
        None
    );
}

#[test]
fn titan_input_cap_boundary() {
    assert!(!titan_inputs_over_cap(0));
    assert!(!titan_inputs_over_cap(MAX_TITAN_EMBED_INPUTS - 1));
    assert!(!titan_inputs_over_cap(MAX_TITAN_EMBED_INPUTS));
    assert!(titan_inputs_over_cap(MAX_TITAN_EMBED_INPUTS + 1));
    assert!(titan_inputs_over_cap(2048));
}

#[test]
fn build_titan_embed_body_adds_dimensions_and_normalize_when_set() {
    let body = build_titan_embed_body("hello", Some(512));
    assert_eq!(body["inputText"], "hello");
    assert_eq!(body["dimensions"], 512);
    assert_eq!(body["normalize"], true);
}

#[test]
fn build_titan_embed_body_omits_dimensions_when_absent() {
    let body = build_titan_embed_body("hello", None);
    assert_eq!(body["inputText"], "hello");
    assert!(body.get("dimensions").is_none());
    assert!(body.get("normalize").is_none());
}

#[test]
fn parse_titan_embed_response_extracts_vector_and_tokens() {
    let json = serde_json::json!({
        "embedding": [0.1, 0.2, 0.3],
        "inputTextTokenCount": 5
    });
    let (vector, tokens) = parse_titan_embed_response(serde_json::from_value(json).unwrap());
    assert_eq!(vector, vec![0.1f32, 0.2, 0.3]);
    assert_eq!(tokens, 5);
}

#[test]
fn parse_titan_embed_response_rejects_missing_embedding() {
    let json = serde_json::json!({ "inputTextTokenCount": 1 });
    assert!(serde_json::from_value::<TitanEmbedReply>(json).is_err());
}

#[test]
fn build_cohere_embed_body_sets_required_fields() {
    let body = build_cohere_embed_body(&["a".to_string(), "b".to_string()]);
    assert_eq!(body["texts"][0], "a");
    assert_eq!(body["texts"][1], "b");
    assert_eq!(body["input_type"], "search_document");
    assert_eq!(body["embedding_types"][0], "float");
}

#[test]
fn parse_cohere_embed_response_accepts_typed_float_shape() {
    let json = serde_json::json!({
        "embeddings": { "float": [[0.1, 0.2], [0.3, 0.4]] }
    });
    let resp = parse_cohere_embed_response(serde_json::from_value(json).unwrap());
    assert_eq!(resp.embeddings.len(), 2);
    assert_eq!(resp.embeddings[0].index, 0);
    assert_eq!(resp.embeddings[0].vector, vec![0.1f32, 0.2]);
    assert_eq!(resp.embeddings[1].index, 1);
    assert_eq!(resp.prompt_tokens, 0);
}

#[test]
fn parse_cohere_embed_response_accepts_bare_array_shape() {
    let json = serde_json::json!({ "embeddings": [[1.0, 2.0]] });
    let resp = parse_cohere_embed_response(serde_json::from_value(json).unwrap());
    assert_eq!(resp.embeddings.len(), 1);
    assert_eq!(resp.embeddings[0].vector, vec![1.0f32, 2.0]);
}

#[test]
fn parse_cohere_embed_response_rejects_missing_embeddings() {
    let json = serde_json::json!({ "id": "x" });
    assert!(serde_json::from_value::<CohereEmbedReply>(json).is_err());
}
