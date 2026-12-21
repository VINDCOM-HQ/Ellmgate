use super::*;
use crate::auth::AuthedUser;
use crate::ids::{TenantId, UserId};
use crate::providers::{ChatMessage, MessageRole};

fn authed() -> AuthContext {
    AuthContext::oidc(AuthedUser::for_test_with_client(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
        "ellmgate-desktop",
    ))
}

fn model() -> ModelInfo {
    ModelInfo {
        provider_id: "openai".into(),
        model_id: "gpt-5-mini".into(),
    }
}

fn request() -> ChatRequest {
    ChatRequest {
        messages: vec![ChatMessage {
            reasoning: None,
            role: MessageRole::User,
            content: "x".repeat(200),
            tool_calls: None,
            tool_call_id: None,
            attachments: Vec::new(),
        }],
        ..ChatRequest::default()
    }
}

fn call<'a>(
    authed: &'a AuthContext,
    model: &'a ModelInfo,
    request: &'a ChatRequest,
    completion_chars: usize,
    failed: bool,
) -> AuxiliaryCall<'a> {
    AuxiliaryCall {
        authed,
        model,
        session_id: Some(uuid::Uuid::nil()),
        request,
        completion_chars,
        failed,
        duration_ms: 42,
    }
}

#[test]
fn observe_captures_the_provider_usage_frame() {
    let mut usage = MeteredUsage::default();
    usage.observe(&ChatEvent::Delta("hi".into()));
    assert!(!usage.reported);
    usage.observe(&ChatEvent::Usage {
        prompt_tokens: 30,
        completion_tokens: 9,
        reasoning_tokens: Some(4),
        cache_read_tokens: Some(10),
        cache_write_tokens: None,
    });
    assert!(usage.reported);
    assert_eq!(usage.prompt_tokens, 30);
    assert_eq!(usage.reasoning_tokens, 4);
    assert_eq!(usage.cache_read_tokens, 10);
}

#[test]
fn reported_usage_becomes_the_record_with_client_and_session() {
    let (authed, model, request) = (authed(), model(), request());
    let usage = MeteredUsage {
        prompt_tokens: 30,
        completion_tokens: 9,
        reported: true,
        ..MeteredUsage::default()
    };
    let record = auxiliary_usage_record(&call(&authed, &model, &request, 12, false), &usage)
        .expect("record");
    assert_eq!(record.input_tokens, 30);
    assert_eq!(record.output_tokens, 9);
    assert_eq!(record.client_id.as_deref(), Some("ellmgate-desktop"));
    assert_eq!(
        record.session_id.as_deref(),
        Some(uuid::Uuid::nil().to_string().as_str())
    );
    assert!(record.idempotency_key().is_some());
    assert_eq!(record.duration_ms, Some(42));
}

#[test]
fn a_missing_usage_frame_is_estimated_from_the_request_and_output() {
    let (authed, model, request) = (authed(), model(), request());
    let record = auxiliary_usage_record(
        &call(&authed, &model, &request, 40, false),
        &MeteredUsage::default(),
    )
    .expect("estimate");
    assert_eq!(record.input_tokens, 50);
    assert_eq!(record.output_tokens, 10);
}

#[test]
fn a_reported_all_zero_frame_is_treated_as_missing_and_estimated() {
    let (authed, model, request) = (authed(), model(), request());
    let zero = MeteredUsage {
        reported: true,
        ..MeteredUsage::default()
    };
    let record = auxiliary_usage_record(&call(&authed, &model, &request, 0, false), &zero)
        .expect("estimate");
    assert!(record.input_tokens > 0);
}

#[test]
fn a_failed_call_with_no_output_is_charged_the_prompt_estimate() {
    let (authed, model, request) = (authed(), model(), request());
    let record = auxiliary_usage_record(
        &call(&authed, &model, &request, 0, true),
        &MeteredUsage::default(),
    );
    assert!(record.is_some_and(|record| record.input_tokens >= 1
        && record.output_tokens == 0
        && record.measurement_source == crate::admin::UsageMeasurement::Estimated));
}

#[test]
fn a_service_principal_record_carries_the_evaluation_usage_source() {
    let authed = AuthContext::service(
        TenantId::new(uuid::Uuid::new_v4()),
        UserId::new(uuid::Uuid::new_v4()),
        crate::auth_context::ServicePrincipalKind::Evaluations,
    );
    let (model, request) = (model(), request());
    let usage = MeteredUsage {
        prompt_tokens: 7,
        completion_tokens: 3,
        reported: true,
        ..MeteredUsage::default()
    };
    let record = auxiliary_usage_record(&call(&authed, &model, &request, 3, false), &usage)
        .expect("a reported usage frame is recorded");
    assert_eq!(record.usage_source.as_deref(), Some("evaluation"));
    assert_eq!(record.user_id, authed.user());
    assert_eq!(record.agent_id, None);
    assert_eq!(record.client_type, None);
}

#[test]
fn an_interactive_record_carries_no_usage_source() {
    let (authed, model, request) = (authed(), model(), request());
    let usage = MeteredUsage {
        prompt_tokens: 7,
        completion_tokens: 3,
        reported: true,
        ..MeteredUsage::default()
    };
    let record = auxiliary_usage_record(&call(&authed, &model, &request, 3, false), &usage)
        .expect("a reported usage frame is recorded");
    assert_eq!(record.usage_source, None);
}
