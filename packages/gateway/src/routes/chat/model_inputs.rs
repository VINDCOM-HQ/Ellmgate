use std::sync::Arc;

use ellmgate_gateway_api::ModelInputModality;
use gateway_core::providers::{Attachment, AttachmentKind};
use gateway_core::service_refusal::ServiceRefusal;
use tracing::{info, warn};
use uuid::Uuid;

use super::request_log::{self, PreDispatchDenial, RequestLogSurface};
use crate::admin::{AdminClient, ModelInfo, ModelInputSupport};
use crate::auth_context::AuthContext;
use crate::error::{GatewayError, Result};

pub(crate) const MODEL_INPUT_ERROR_CLASS: &str = "capability";

pub(crate) const MODEL_IMAGE_INPUT_UNSUPPORTED: ServiceRefusal = ServiceRefusal::new(
    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
    "model_image_input_unsupported",
    "This model does not accept images. Choose a model that does, or remove the image.",
);

pub(crate) const MODEL_PDF_INPUT_UNSUPPORTED: ServiceRefusal = ServiceRefusal::new(
    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
    "model_pdf_input_unsupported",
    "This model does not accept PDF files. Choose a model that does, or remove the PDF.",
);

pub(crate) const MODEL_INPUT_REFUSAL_CODES: [&str; 2] = [
    MODEL_IMAGE_INPUT_UNSUPPORTED.code(),
    MODEL_PDF_INPUT_UNSUPPORTED.code(),
];

const fn modality_of(kind: AttachmentKind) -> ModelInputModality {
    match kind {
        AttachmentKind::Image => ModelInputModality::Image,
        AttachmentKind::Pdf => ModelInputModality::Pdf,
    }
}

const fn refusal_for_kind(kind: AttachmentKind) -> ServiceRefusal {
    match kind {
        AttachmentKind::Image => MODEL_IMAGE_INPUT_UNSUPPORTED,
        AttachmentKind::Pdf => MODEL_PDF_INPUT_UNSUPPORTED,
    }
}

pub(crate) fn unaccepted_input(
    support: &ModelInputSupport,
    attachments: &[Attachment],
) -> Option<ServiceRefusal> {
    [AttachmentKind::Image, AttachmentKind::Pdf]
        .into_iter()
        .filter(|kind| {
            attachments
                .iter()
                .any(|attachment| attachment.kind == *kind)
        })
        .find(|kind| support.refuses(modality_of(*kind)))
        .map(refusal_for_kind)
}

pub(crate) struct ModelInputCheck<'a> {
    pub admin: &'a Arc<dyn AdminClient>,
    pub authed: &'a AuthContext,
    pub selected: &'a ModelInfo,
    pub request_id: Uuid,
    pub surface: RequestLogSurface,
}

async fn support_for(check: &ModelInputCheck<'_>) -> ModelInputSupport {
    match check
        .admin
        .model_input_support(check.authed, check.selected)
        .await
    {
        Ok(support) => support,
        Err(error) => {
            warn!(
                request_id = %check.request_id,
                error = %error,
                "chat: model input modalities unavailable, treating them as unknown"
            );
            ModelInputSupport::Unknown
        }
    }
}

pub(crate) async fn leave_out_unaccepted(
    check: ModelInputCheck<'_>,
    messages: &mut [gateway_core::providers::ChatMessage],
) -> u32 {
    if messages
        .iter()
        .all(|message| message.attachments.is_empty())
    {
        return 0;
    }
    let support = support_for(&check).await;
    let left_out: usize = messages
        .iter_mut()
        .map(|message| {
            let before = message.attachments.len();
            message
                .attachments
                .retain(|attachment| !support.refuses(modality_of(attachment.kind)));
            before - message.attachments.len()
        })
        .sum();
    u32::try_from(left_out).unwrap_or(u32::MAX)
}

pub(crate) async fn enforce_model_inputs(
    check: ModelInputCheck<'_>,
    attachments: &[Attachment],
) -> Result<()> {
    if attachments.is_empty() {
        return Ok(());
    }
    let support = support_for(&check).await;
    let Some(refusal) = unaccepted_input(&support, attachments) else {
        return Ok(());
    };
    info!(
        request_id = %check.request_id,
        provider = %check.selected.provider_id,
        model = %check.selected.model_id,
        code = refusal.code(),
        "chat: refused attachments the selected model does not accept"
    );
    request_log::enqueue_pre_dispatch_deny_request_log(
        check.admin.clone(),
        check.authed,
        &PreDispatchDenial {
            selected: check.selected,
            request_id: check.request_id,
            surface: check.surface,
            outcome: "client_error",
            error_class: MODEL_INPUT_ERROR_CLASS,
            safe_code: refusal.code(),
            latency_ms: None,
        },
    );
    Err(GatewayError::Refused(refusal))
}

#[cfg(test)]
#[path = "model_inputs_tests.rs"]
mod tests;
