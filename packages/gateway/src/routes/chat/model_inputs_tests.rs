use std::sync::Arc;

use axum::http::StatusCode;
use ellmgate_gateway_api::ModelInputModality;
use gateway_core::providers::{Attachment, AttachmentKind};
use uuid::Uuid;

use super::*;
use crate::admin::{AdminClient, ModelInfo, ModelInputSupport};
use crate::auth_context::AuthContext;
use crate::error::GatewayError;
use crate::ids::{TenantId, UserId};
use crate::routes::chat::request_log::RequestLogSurface;
use crate::routes::chat::streaming::gateway_failure_code;
use crate::test_support::fake_admin::FakeAdmin;
use ellmgate_gateway_api::turn_failure::TurnFailureCode;

fn glm() -> ModelInfo {
    ModelInfo {
        provider_id: "fireworks-ai".into(),
        model_id: "accounts/fireworks/models/glm-5p3".into(),
    }
}

fn attachment(kind: AttachmentKind) -> Attachment {
    let (filename, mime_type) = match kind {
        AttachmentKind::Image => ("photo.png", "image/png"),
        AttachmentKind::Pdf => ("report.pdf", "application/pdf"),
    };
    Attachment {
        filename: filename.into(),
        mime_type: mime_type.into(),
        data: vec![1, 2, 3],
        kind,
    }
}

fn declared(modalities: &[ModelInputModality]) -> ModelInputSupport {
    ModelInputSupport::Declared(modalities.to_vec())
}

fn admin_with(support: ModelInputSupport) -> Arc<dyn AdminClient> {
    Arc::new(FakeAdmin {
        model_inputs: support,
        ..FakeAdmin::default()
    })
}

async fn check(support: ModelInputSupport, attachments: &[Attachment]) -> crate::error::Result<()> {
    let admin = admin_with(support);
    let authed = AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()));
    let selected = glm();
    enforce_model_inputs(
        ModelInputCheck {
            admin: &admin,
            authed: &authed,
            selected: &selected,
            request_id: Uuid::now_v7(),
            surface: RequestLogSurface::NativeChat,
        },
        attachments,
    )
    .await
}

fn refused_code(outcome: crate::error::Result<()>) -> Option<&'static str> {
    match outcome {
        Err(GatewayError::Refused(refusal)) => Some(refusal.code()),
        _ => None,
    }
}

#[tokio::test]
async fn a_text_only_model_refuses_an_image_before_the_provider_is_called() {
    let outcome = check(
        declared(&[ModelInputModality::Text]),
        &[attachment(AttachmentKind::Image)],
    )
    .await;
    assert_eq!(refused_code(outcome), Some("model_image_input_unsupported"));
}

#[tokio::test]
async fn a_text_only_model_refuses_a_pdf() {
    let outcome = check(
        declared(&[ModelInputModality::Text, ModelInputModality::Image]),
        &[attachment(AttachmentKind::Pdf)],
    )
    .await;
    assert_eq!(refused_code(outcome), Some("model_pdf_input_unsupported"));
}

#[tokio::test]
async fn an_image_capable_model_takes_the_image() {
    let outcome = check(
        declared(&[ModelInputModality::Text, ModelInputModality::Image]),
        &[attachment(AttachmentKind::Image)],
    )
    .await;
    assert!(outcome.is_ok());
}

#[tokio::test]
async fn a_model_missing_from_the_catalogue_keeps_todays_behaviour() {
    let outcome = check(
        ModelInputSupport::Unknown,
        &[
            attachment(AttachmentKind::Image),
            attachment(AttachmentKind::Pdf),
        ],
    )
    .await;
    assert!(outcome.is_ok());
}

#[tokio::test]
async fn a_turn_without_binary_attachments_is_never_refused() {
    let outcome = check(declared(&[ModelInputModality::Text]), &[]).await;
    assert!(outcome.is_ok());
}

#[test]
fn the_image_refusal_is_reported_first_when_both_kinds_are_refused() {
    let refusal = unaccepted_input(
        &declared(&[ModelInputModality::Text]),
        &[
            attachment(AttachmentKind::Pdf),
            attachment(AttachmentKind::Image),
        ],
    );
    assert_eq!(refusal, Some(MODEL_IMAGE_INPUT_UNSUPPORTED));
}

#[test]
fn the_refusal_is_a_plain_closed_client_error() {
    let error = GatewayError::Refused(MODEL_IMAGE_INPUT_UNSUPPORTED);
    assert_eq!(error.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        error.ellmgate_error_code(),
        Some("model_image_input_unsupported")
    );
    assert_eq!(
        error.client_message(),
        "This model does not accept images. Choose a model that does, or remove the image."
    );
    assert_eq!(error.openai_error_type(), "invalid_request_error");
}

#[test]
fn a_model_input_refusal_reaches_turn_frames_as_an_attachment_refusal() {
    for refusal in [MODEL_IMAGE_INPUT_UNSUPPORTED, MODEL_PDF_INPUT_UNSUPPORTED] {
        assert_eq!(
            gateway_failure_code(&GatewayError::Refused(refusal)),
            TurnFailureCode::AttachmentRefused
        );
    }
}
