use std::sync::Arc;

use crate::admin::AttachmentPolicy;
use async_trait::async_trait;
use axum::http::StatusCode;
use gateway_core::service_refusal::ServiceRefusal;

use super::*;
use crate::attachment_hygiene::{AttachmentScanner, NoOpScanner};

const SCANNER_REJECTED: ServiceRefusal = ServiceRefusal::new(
    StatusCode::UNPROCESSABLE_ENTITY,
    "attachment_infected",
    "The attachment scanner rejected this attachment.",
);

struct RejectingScanner;

#[async_trait]
impl AttachmentScanner for RejectingScanner {
    async fn scan(&self, _mime: &str, _data: &[u8]) -> Result<()> {
        Err(GatewayError::Refused(SCANNER_REJECTED))
    }
}

const PNG_BASE64: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

fn policy(allowed: &[&str]) -> AttachmentPolicy {
    AttachmentPolicy {
        enabled: true,
        max_file_bytes: 1024 * 1024,
        max_total_bytes: 4 * 1024 * 1024,
        max_file_count: 4,
        allowed_mime_types: allowed.iter().map(|m| (*m).to_owned()).collect(),
    }
}

fn png() -> Vec<ClientAttachment> {
    vec![ClientAttachment {
        filename: "pixel.png".to_owned(),
        mime_type: "image/png".to_owned(),
        data_base64: PNG_BASE64.to_owned(),
    }]
}

#[tokio::test]
async fn a_type_the_tenant_policy_refuses_is_a_policy_refusal() {
    let scanner: Arc<dyn AttachmentScanner> = Arc::new(NoOpScanner);
    let mut inline = String::new();
    let refused = process_attachments(
        &png(),
        &mut inline,
        &policy(&["application/pdf"]),
        &scanner,
        false,
    )
    .await
    .err()
    .expect("refused");
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        refused.ellmgate_error_code(),
        Some("attachment_type_not_allowed")
    );
}

#[tokio::test]
async fn a_scanner_refusal_reaches_the_client_unchanged() {
    let scanner: Arc<dyn AttachmentScanner> = Arc::new(RejectingScanner);
    let mut inline = String::new();
    let refused = process_attachments(&png(), &mut inline, &policy(&[]), &scanner, true)
        .await
        .err()
        .expect("refused");
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(refused.ellmgate_error_code(), Some("attachment_infected"));
}

#[tokio::test]
async fn an_allowed_attachment_is_accepted_when_the_scanner_passes_it() {
    let scanner: Arc<dyn AttachmentScanner> = Arc::new(NoOpScanner);
    let mut inline = String::new();
    let processed =
        process_attachments(&png(), &mut inline, &policy(&["image/png"]), &scanner, true)
            .await
            .expect("accepted");
    assert_eq!(processed.count, 1);
}

fn limits(max_file_bytes: u64, max_total_bytes: u64, max_file_count: u32) -> AttachmentPolicy {
    AttachmentPolicy {
        enabled: true,
        max_file_bytes,
        max_total_bytes,
        max_file_count,
        allowed_mime_types: Vec::new(),
    }
}

fn pngs(count: usize) -> Vec<ClientAttachment> {
    (0..count).flat_map(|_| png()).collect()
}

async fn process(
    attachments: &[ClientAttachment],
    policy: &AttachmentPolicy,
) -> Result<ProcessedAttachments> {
    let scanner: Arc<dyn AttachmentScanner> = Arc::new(NoOpScanner);
    let mut inline = String::new();
    process_attachments(attachments, &mut inline, policy, &scanner, false).await
}

fn assert_limit_refusal(error: &GatewayError) {
    assert_eq!(error.status(), StatusCode::PAYLOAD_TOO_LARGE, "{error:?}");
    assert_eq!(
        error.ellmgate_error_code(),
        Some(ATTACHMENT_LIMIT_EXCEEDED_CODE)
    );
    assert_eq!(
        error.openai_error_code(),
        Some(ATTACHMENT_LIMIT_EXCEEDED_CODE)
    );
}

#[tokio::test]
async fn attachments_are_refused_when_the_policy_turns_them_off() {
    let off = AttachmentPolicy {
        enabled: false,
        ..policy(&[])
    };
    let refused = process(&png(), &off).await.err().expect("refused");
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    assert_eq!(refused.house_code(), "attachments_disabled");
    let none = process(&[], &off).await.expect("no attachments pass");
    assert_eq!(none.count, 0);
}

#[tokio::test]
async fn a_file_over_the_policy_per_file_limit_is_refused() {
    let refused = process(&png(), &limits(16, 4096, 4))
        .await
        .err()
        .expect("refused");
    assert_limit_refusal(&refused);
}

#[tokio::test]
async fn files_over_the_policy_total_limit_are_refused() {
    let one = process(&png(), &limits(1024, 1024, 4))
        .await
        .expect("one file fits");
    let refused = process(&pngs(2), &limits(1024, (one.total_bytes + 1) as u64, 4))
        .await
        .err()
        .expect("refused");
    assert_limit_refusal(&refused);
}

#[tokio::test]
async fn more_files_than_the_policy_count_are_refused() {
    let refused = process(&pngs(3), &limits(1024, 4096, 2))
        .await
        .err()
        .expect("refused");
    assert_limit_refusal(&refused);
    assert_eq!(
        process(&pngs(2), &limits(1024, 4096, 2))
            .await
            .expect("at the limit")
            .count,
        2
    );
}

#[tokio::test]
async fn policy_values_above_the_gateway_ceilings_are_capped() {
    let generous = limits(u64::MAX, u64::MAX, u32::MAX);
    let refused = process(&pngs(MAX_FILE_COUNT + 1), &generous)
        .await
        .err()
        .expect("refused");
    assert_limit_refusal(&refused);
}

#[tokio::test]
async fn the_mime_allowlist_matches_the_declared_type_case_insensitively() {
    let mut upper = png();
    upper[0].mime_type = "IMAGE/PNG; name=pixel".to_owned();
    assert_eq!(
        process(&upper, &policy(&["image/png"]))
            .await
            .expect("accepted")
            .count,
        1
    );
}

#[tokio::test]
async fn an_attachment_while_attachments_are_off_answers_attachments_disabled_on_every_wire() {
    let off = AttachmentPolicy {
        enabled: false,
        ..policy(&[])
    };
    let refused = process(&png(), &off).await.err().expect("refused");
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        refused.ellmgate_error_code(),
        Some(crate::error::ATTACHMENTS_DISABLED_CODE)
    );
    assert_eq!(
        refused.openai_error_code(),
        Some(crate::error::ATTACHMENTS_DISABLED_CODE)
    );
}

#[tokio::test]
async fn a_file_type_outside_the_allowlist_answers_attachment_type_not_allowed_on_every_wire() {
    let refused = process(&png(), &policy(&["application/pdf"]))
        .await
        .err()
        .expect("refused");
    assert_eq!(refused.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(
        refused.ellmgate_error_code(),
        Some("attachment_type_not_allowed")
    );
    assert_eq!(
        refused.openai_error_code(),
        Some("attachment_type_not_allowed")
    );
}
