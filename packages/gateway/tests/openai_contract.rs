use ellmgate_gateway::admin::ModelInfo;
use ellmgate_gateway::error::{ForbiddenReason, GatewayError};
use ellmgate_gateway::ip_allowlist::enforce_ip_allowlist;
use ellmgate_gateway::routes::compat::{
    OpenAiChunkMeta, ResponsesEcho, ResponsesSseMeta, WireUsage, openai_chat_completion,
    openai_content_chunk, openai_model_object, openai_models_list, openai_responses_json,
};
use std::sync::Arc;

fn usage(prompt_tokens: u32, completion_tokens: u32) -> WireUsage {
    WireUsage {
        prompt_tokens,
        completion_tokens,
        ..WireUsage::default()
    }
}
use ellmgate_gateway::routes::openai_compat::is_unsupported_openai_path;
use uuid::Uuid;

#[test]
fn contract_chat_completion_non_stream_shape() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    let json = serde_json::to_value(openai_chat_completion(
        &meta,
        "answer",
        None,
        &[],
        &usage(10, 5),
        "stop",
    ))
    .expect("encode");
    assert_eq!(json["object"], "chat.completion");
    assert!(json.get("created").is_some());
    assert_eq!(json["choices"][0]["message"]["role"], "assistant");
    assert_eq!(json["usage"]["total_tokens"], 15);
}

#[test]
fn contract_models_list_carries_only_specification_fields() {
    let models = vec![ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-4o".into(),
    }];
    let json = serde_json::to_value(openai_models_list(&models)).expect("encode");
    assert!(json["data"][0].get("permission").is_none());
    assert_eq!(json["data"][0]["created"], 0);
    assert_eq!(json["data"][0]["owned_by"], "openai");
}

#[test]
fn contract_get_model_object_shape() {
    let json = serde_json::to_value(openai_model_object("openai", "gpt-4o")).expect("encode");
    assert_eq!(json["id"], "openai/gpt-4o");
    assert_eq!(json["object"], "model");
}

#[test]
fn contract_responses_completed_shape() {
    let echo = ResponsesEcho {
        instructions: Some("be helpful".into()),
        max_output_tokens: Some(256),
        ..ResponsesEcho::default()
    };
    let meta = ResponsesSseMeta::new(
        Uuid::now_v7(),
        Uuid::now_v7(),
        "openai/gpt-4o".into(),
        Arc::new(echo),
    );
    let json = serde_json::to_value(openai_responses_json(
        &meta,
        "done",
        &[],
        "stop",
        &usage(1, 2),
    ))
    .expect("response object");
    assert_eq!(json["status"], "completed");
    assert!(json.get("completed_at").is_some());
    assert_eq!(json["instructions"], "be helpful");
    assert_eq!(json["max_output_tokens"], 256);
}

#[test]
fn contract_unsupported_openai_paths_include_audio_and_completions() {
    assert!(is_unsupported_openai_path("/v1/audio/transcriptions"));
    assert!(is_unsupported_openai_path("/v1/completions"));
    assert!(!is_unsupported_openai_path("/v1/chat/completions"));
}

#[test]
fn contract_not_supported_maps_to_openai_code() {
    let err = GatewayError::NotSupported;
    assert_eq!(err.openai_error_code(), Some("not_supported"));
    assert_eq!(err.status(), axum::http::StatusCode::NOT_IMPLEMENTED);
}

#[test]
fn ip_allowlist_allows_empty() {
    enforce_ip_allowlist(
        Some(std::net::IpAddr::V4(std::net::Ipv4Addr::new(
            203, 0, 113, 1,
        ))),
        &[],
    )
    .expect("empty allowlist");
}

#[test]
fn ip_allowlist_denies_forbidden_ip() {
    let err = enforce_ip_allowlist(
        Some(std::net::IpAddr::V4(std::net::Ipv4Addr::new(
            203, 0, 113, 1,
        ))),
        &["10.0.0.0/8".into()],
    )
    .expect_err("deny");
    assert!(matches!(
        err,
        GatewayError::Forbidden(ForbiddenReason::IpNotAllowed)
    ));
}

#[test]
fn contract_json_omits_system_fingerprint() {
    let meta = OpenAiChunkMeta::new(Uuid::now_v7(), "openai/gpt-4o".into());
    assert!(
        serde_json::to_value(openai_content_chunk(&meta, "x"))
            .expect("encode")
            .get("system_fingerprint")
            .is_none()
    );
    assert!(
        serde_json::to_value(openai_chat_completion(
            &meta,
            "x",
            None,
            &[],
            &usage(1, 1),
            "stop"
        ))
        .expect("encode")
        .get("system_fingerprint")
        .is_none()
    );
}
