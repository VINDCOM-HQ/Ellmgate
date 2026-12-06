use super::*;
use serde_json::json;

#[test]
fn input_single_normalizes_to_one_element_vec() {
    let body: EmbeddingsBody =
        serde_json::from_value(json!({ "model": "m", "input": "hello" })).unwrap();
    assert_eq!(body.input.into_vec(), vec!["hello".to_string()]);
}

#[test]
fn input_array_normalizes_to_vec_in_order() {
    let body: EmbeddingsBody =
        serde_json::from_value(json!({ "model": "m", "input": ["a", "b", "c"] })).unwrap();
    assert_eq!(
        body.input.into_vec(),
        vec!["a".to_string(), "b".to_string(), "c".to_string()]
    );
}

#[test]
fn input_empty_array_normalizes_to_empty_vec() {
    let empty: Vec<String> = Vec::new();
    let body: EmbeddingsBody =
        serde_json::from_value(json!({ "model": "m", "input": empty })).unwrap();
    assert!(body.input.into_vec().is_empty());
}

#[test]
fn optional_fields_default_to_none() {
    let body: EmbeddingsBody =
        serde_json::from_value(json!({ "model": "m", "input": "x" })).unwrap();
    assert!(body.encoding_format.is_none());
    assert!(body.dimensions.is_none());
}

#[test]
fn dimensions_and_encoding_format_parse() {
    let body: EmbeddingsBody = serde_json::from_value(json!({
        "model": "m",
        "input": "x",
        "encoding_format": "float",
        "dimensions": 512
    }))
    .unwrap();
    assert_eq!(body.dimensions, Some(512));
    assert_eq!(body.encoding_format.as_deref(), Some("float"));
}

#[test]
fn encoding_format_base64_helper_produces_ascii() {
    let encoded = compat::floats_to_base64_embedding(&[1.0_f32, 0.5]);
    assert!(!encoded.is_empty());
}

#[test]
fn a_provider_id_field_is_refused_and_named() {
    let refused = parse_embeddings_body(json!({ "model": "m", "input": "x", "provider_id": "p" }));
    match refused {
        Err(GatewayError::BadRequest(info)) => {
            assert_eq!(info.param.as_deref(), Some("provider_id"))
        }
        other => panic!("expected a 400 naming provider_id, got {other:?}"),
    }
}

#[test]
fn an_unknown_field_is_refused_with_its_param() {
    let refused = parse_embeddings_body(json!({ "model": "m", "input": "x", "extra": true }));
    match refused {
        Err(GatewayError::BadRequest(info)) => assert_eq!(info.param.as_deref(), Some("extra")),
        other => panic!("expected a 400 naming extra, got {other:?}"),
    }
}

#[test]
fn a_missing_required_field_names_its_param() {
    let refused = parse_embeddings_body(json!({ "input": "x" }));
    match refused {
        Err(GatewayError::BadRequest(info)) => assert_eq!(info.param.as_deref(), Some("model")),
        other => panic!("expected a 400 naming model, got {other:?}"),
    }
}

#[test]
fn the_spec_fields_parse() {
    let body = parse_embeddings_body(json!({
        "model": "provider/m",
        "input": ["a"],
        "encoding_format": "base64",
        "dimensions": 8,
        "user": "u"
    }))
    .unwrap();
    assert_eq!(body.model, "provider/m");
    assert_eq!(body.dimensions, Some(8));
}

#[test]
fn the_refusal_is_an_openai_invalid_request_error() {
    let refused = parse_embeddings_body(json!({ "model": "m", "input": "x", "provider_id": "p" }))
        .unwrap_err();
    assert_eq!(refused.status(), axum::http::StatusCode::BAD_REQUEST);
}
