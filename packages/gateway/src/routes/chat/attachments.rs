use super::*;
use gateway_core::service_refusal::ServiceRefusal;

pub(crate) const ATTACHMENT_TYPE_NOT_ALLOWED: ServiceRefusal = ServiceRefusal::new(
    axum::http::StatusCode::UNPROCESSABLE_ENTITY,
    "attachment_type_not_allowed",
    "The organisation's attachment policy does not allow this file type.",
);

pub(crate) const ATTACHMENT_LIMIT_EXCEEDED_CODE: &str = "attachment_limit_exceeded";

pub(crate) const ATTACHMENT_LIMIT_EXCEEDED: ServiceRefusal = ServiceRefusal::new(
    axum::http::StatusCode::PAYLOAD_TOO_LARGE,
    ATTACHMENT_LIMIT_EXCEEDED_CODE,
    "The attachments are larger, or more numerous, than the organisation's attachment policy allows.",
);

fn over_the_limit(detail: &str) -> GatewayError {
    tracing::debug!(detail, "attachment refused by the attachment policy limits");
    GatewayError::Refused(ATTACHMENT_LIMIT_EXCEEDED)
}

pub(super) const MAX_FILE_BYTES: usize = 10 * 1024 * 1024;
pub(super) const MAX_TOTAL_BYTES: usize = 30 * 1024 * 1024;
pub(super) const MAX_INLINE_TEXT_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const MAX_FILE_COUNT: usize = 10;

pub(super) fn sanitize_filename(raw: &str) -> Result<String> {
    if raw.is_empty() || raw.len() > 256 {
        return Err(GatewayError::BadRequest(
            "invalid attachment filename".into(),
        ));
    }
    for ch in raw.chars() {
        if ch == '\0' || ch.is_control() {
            return Err(GatewayError::BadRequest(
                "attachment filename contains control characters".into(),
            ));
        }
        if ch == '/' || ch == '\\' {
            return Err(GatewayError::BadRequest(
                "attachment filename must not contain path separators".into(),
            ));
        }
    }
    if raw == "." || raw == ".." {
        return Err(GatewayError::BadRequest(
            "invalid attachment filename".into(),
        ));
    }
    Ok(raw.chars().filter(|c| *c != '`').collect())
}

pub(super) fn normalize_mime(raw: &str) -> String {
    let base = raw.split(';').next().unwrap_or("").trim();
    base.to_ascii_lowercase()
}

pub(super) fn verify_magic_bytes(mime: &str, data: &[u8]) -> Result<()> {
    let ok = match mime {
        "image/png" => data.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        "image/jpeg" | "image/jpg" => data.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/gif" => data.starts_with(b"GIF87a") || data.starts_with(b"GIF89a"),
        "image/webp" => data.len() >= 12 && data.starts_with(b"RIFF") && &data[8..12] == b"WEBP",
        "application/pdf" => data.starts_with(b"%PDF-"),
        _ => false,
    };
    if !ok {
        return Err(GatewayError::BadRequest(
            "attachment content does not match declared MIME type".into(),
        ));
    }
    Ok(())
}

pub(crate) struct ProcessedAttachments {
    pub binaries: Vec<Attachment>,
    pub count: usize,
    pub total_bytes: usize,
    pub inline_bytes: usize,
}

pub(super) async fn process_attachments(
    client: &[ClientAttachment],
    inline_text: &mut String,
    policy: &AttachmentPolicy,
    scanner: &Arc<dyn AttachmentScanner>,
    scanning_entitled: bool,
) -> Result<ProcessedAttachments> {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;

    if !policy.enabled && !client.is_empty() {
        return Err(GatewayError::Forbidden(
            ForbiddenReason::AttachmentsDisabled,
        ));
    }

    let effective_max_file = (policy.max_file_bytes as usize).min(MAX_FILE_BYTES);
    let effective_max_total = (policy.max_total_bytes as usize).min(MAX_TOTAL_BYTES);
    let effective_max_count = (policy.max_file_count as usize).min(MAX_FILE_COUNT);

    if client.len() > effective_max_count {
        return Err(over_the_limit("too many attachments"));
    }

    let mut binaries: Vec<Attachment> = Vec::new();
    let mut total_bytes: usize = 0;
    let mut inline_bytes_used: usize = 0;

    for (idx, ca) in client.iter().enumerate() {
        let filename = sanitize_filename(&ca.filename).map_err(|_| {
            GatewayError::BadRequest(format!("attachment #{} has invalid filename", idx + 1).into())
        })?;

        let data = b64.decode(&ca.data_base64).map_err(|_| {
            GatewayError::BadRequest(format!("attachment #{} is not valid base64", idx + 1).into())
        })?;
        if data.len() > effective_max_file {
            return Err(over_the_limit("attachment exceeds the per-file limit"));
        }
        total_bytes = total_bytes.saturating_add(data.len());
        if total_bytes > effective_max_total {
            return Err(over_the_limit("total attachment payload exceeds the limit"));
        }

        let mime = normalize_mime(&ca.mime_type);

        if !policy.allowed_mime_types.is_empty()
            && !policy.allowed_mime_types.iter().any(|m| m == &mime)
        {
            return Err(GatewayError::Refused(ATTACHMENT_TYPE_NOT_ALLOWED));
        }

        if is_inline_text_mime(&mime) {
            let text = std::str::from_utf8(&data).map_err(|_| {
                GatewayError::BadRequest(
                    format!(
                        "attachment #{} is not valid UTF-8 despite text MIME",
                        idx + 1
                    )
                    .into(),
                )
            })?;

            inline_bytes_used = inline_bytes_used.saturating_add(text.len());
            if inline_bytes_used > MAX_INLINE_TEXT_BYTES {
                return Err(over_the_limit("inlined text attachments exceed 2 MB"));
            }

            append_block(inline_text, &fenced_text(&filename, text));
            continue;
        }

        let kind = Attachment::classify(&mime).ok_or_else(|| {
            GatewayError::BadRequest(
                format!("attachment #{} has unsupported MIME type", idx + 1).into(),
            )
        })?;

        verify_magic_bytes(&mime, &data).map_err(|_| {
            GatewayError::BadRequest(
                format!(
                    "attachment #{} content does not match declared MIME",
                    idx + 1
                )
                .into(),
            )
        })?;

        if scanning_entitled {
            scanner.scan(&mime, &data).await?;
        }

        let clean_data = match kind {
            AttachmentKind::Image => strip_image_metadata(&mime, &data),
            AttachmentKind::Pdf => data,
        };

        binaries.push(Attachment {
            filename,
            mime_type: mime,
            data: clean_data,
            kind,
        });
    }

    Ok(ProcessedAttachments {
        binaries,
        count: client.len(),
        total_bytes,
        inline_bytes: inline_bytes_used,
    })
}

pub(super) fn is_inline_text_mime(mime: &str) -> bool {
    mime.starts_with("text/")
        || matches!(
            mime,
            "application/json"
                | "application/xml"
                | "application/yaml"
                | "application/x-yaml"
                | "application/toml"
                | "application/x-sh"
        )
}

pub(super) fn fenced_text(filename: &str, text: &str) -> String {
    let fence = pick_fence(text);
    format!(
        "{fence} {filename}\n{content}\n{fence}",
        content = text.trim_end_matches('\n'),
    )
}

pub(super) fn append_block(content: &mut String, block: &str) {
    if !content.is_empty() {
        content.push_str("\n\n");
    }
    content.push_str(block);
}

pub(super) fn pick_fence(content: &str) -> String {
    let mut longest = 0;
    for line in content.lines() {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix("```") {
            let ticks = 3 + rest.chars().take_while(|c| *c == '`').count();
            if ticks > longest {
                longest = ticks;
            }
        }
    }
    "`".repeat(longest.max(3) + (if longest >= 3 { 1 } else { 0 }))
}

#[cfg(test)]
#[path = "attachments_tests.rs"]
mod tests;
