use std::time::Duration;

use base64::Engine;

use crate::admin::{AdminClient, AttachmentPolicy};
use crate::auth_context::AuthContext;
use crate::error::{BadRequestInfo, ForbiddenReason, GatewayError, Result};
use crate::routes::chat::{
    ATTACHMENT_LIMIT_EXCEEDED, ATTACHMENT_TYPE_NOT_ALLOWED, ClientAttachment, MAX_FILE_COUNT,
};
use crate::web::WebError;
use crate::web::error::{
    WEB_ACCESS_DENIED, WEB_PRIVATE_ADDRESS, WEB_RATE_LIMITED, WEB_SEARCH_UNAVAILABLE,
};
use crate::web::fetch::Fetcher;
use crate::web::policy::WebPolicy;

pub const MAX_REMOTE_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_REMOTE_IMAGE_URLS: usize = 10;
const REMOTE_FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const IMAGE_PARAM: &str = "messages[].content";
const RASTER_ACCEPT: &str = "image/png, image/jpeg, image/gif, image/webp";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RasterKind {
    Png,
    Jpeg,
    Gif,
    Webp,
}

impl RasterKind {
    fn declared(content_type: &str) -> Option<Self> {
        let media = content_type
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        match media.as_str() {
            "image/png" => Some(Self::Png),
            "image/jpeg" | "image/jpg" => Some(Self::Jpeg),
            "image/gif" => Some(Self::Gif),
            "image/webp" => Some(Self::Webp),
            _ => None,
        }
    }

    fn sniffed(bytes: &[u8]) -> Option<Self> {
        if bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
            return Some(Self::Png);
        }
        if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
            return Some(Self::Jpeg);
        }
        if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
            return Some(Self::Gif);
        }
        if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
            return Some(Self::Webp);
        }
        None
    }

    const fn mime_type(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
        }
    }

    const fn extension(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Gif => "gif",
            Self::Webp => "webp",
        }
    }
}

fn image_request_error(message: &str) -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::with_param(message, IMAGE_PARAM))
}

pub fn refuse_images_when_attachments_disabled(
    policy: &AttachmentPolicy,
    image_count: usize,
) -> Result<()> {
    if image_count > 0 && !policy.enabled {
        return Err(GatewayError::Forbidden(
            ForbiddenReason::AttachmentsDisabled,
        ));
    }
    Ok(())
}

fn refuse_images_over_the_file_count(policy: &AttachmentPolicy, file_count: usize) -> Result<()> {
    let max_files = usize::try_from(policy.max_file_count)
        .unwrap_or(usize::MAX)
        .min(MAX_FILE_COUNT);
    if file_count > max_files {
        return Err(GatewayError::Refused(ATTACHMENT_LIMIT_EXCEEDED));
    }
    Ok(())
}

fn refuse_images_when_no_image_type_is_allowed(policy: &AttachmentPolicy) -> Result<()> {
    let image_allowed = policy.allowed_mime_types.is_empty()
        || policy
            .allowed_mime_types
            .iter()
            .any(|mime| RasterKind::declared(mime).is_some());
    if image_allowed {
        Ok(())
    } else {
        Err(GatewayError::Refused(ATTACHMENT_TYPE_NOT_ALLOWED))
    }
}

fn gateway_error_for(error: &WebError) -> GatewayError {
    match error.code() {
        WEB_ACCESS_DENIED => match error.denial() {
            Some(denial) => {
                GatewayError::Forbidden(ForbiddenReason::WebAccessDenied(denial.clone()))
            }
            None => image_request_error("image url host not permitted"),
        },
        WEB_PRIVATE_ADDRESS => image_request_error("image url host not permitted"),
        WEB_RATE_LIMITED => GatewayError::RateLimited,
        WEB_SEARCH_UNAVAILABLE => GatewayError::AdminConsoleUnavailable,
        _ => image_request_error("image fetch failed"),
    }
}

fn parse_image_url(raw: &str) -> Result<reqwest::Url> {
    let parsed = reqwest::Url::parse(raw).map_err(|_| image_request_error("invalid image url"))?;
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return Err(image_request_error("image url must be http or https"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err(image_request_error("image url must not carry credentials"));
    }
    Ok(parsed)
}

pub(crate) struct ImageFetch<'a> {
    pub fetcher: &'a Fetcher,
    pub policy: &'a WebPolicy,
    pub max_bytes: usize,
    pub timeout: Duration,
}

pub(crate) async fn fetch_remote_image(
    fetch: &ImageFetch<'_>,
    raw: &str,
) -> Result<ClientAttachment> {
    let url = parse_image_url(raw)?;
    let page = fetch
        .fetcher
        .fetch_limited(
            fetch.policy,
            &url,
            RASTER_ACCEPT,
            fetch.timeout,
            fetch.max_bytes,
        )
        .await
        .map_err(|error| gateway_error_for(&error))?;
    if page.truncated {
        return Err(GatewayError::Refused(ATTACHMENT_LIMIT_EXCEEDED));
    }
    let declared = RasterKind::declared(&page.content_type)
        .ok_or_else(|| image_request_error("unsupported image mime type"))?;
    if RasterKind::sniffed(&page.bytes) != Some(declared) {
        return Err(image_request_error(
            "image content does not match its declared type",
        ));
    }
    Ok(ClientAttachment {
        filename: format!("remote.{}", declared.extension()),
        mime_type: declared.mime_type().to_string(),
        data_base64: base64::engine::general_purpose::STANDARD.encode(&page.bytes),
    })
}

pub async fn fetch_remote_images(
    admin: &dyn AdminClient,
    authed: &AuthContext,
    attachment_policy: &AttachmentPolicy,
    already_attached: usize,
    urls: &[String],
) -> Result<Vec<ClientAttachment>> {
    if urls.is_empty() {
        return Ok(Vec::new());
    }
    refuse_images_when_attachments_disabled(attachment_policy, urls.len())?;
    if urls.len() > MAX_REMOTE_IMAGE_URLS {
        return Err(GatewayError::Refused(ATTACHMENT_LIMIT_EXCEEDED));
    }
    refuse_images_over_the_file_count(
        attachment_policy,
        already_attached.saturating_add(urls.len()),
    )?;
    refuse_images_when_no_image_type_is_allowed(attachment_policy)?;
    let service = crate::web::service();
    let web_policy = service
        .policy_for(admin, authed.tenant())
        .await
        .map_err(|error| gateway_error_for(&error))?;
    let max_bytes = usize::try_from(attachment_policy.max_file_bytes)
        .unwrap_or(usize::MAX)
        .min(MAX_REMOTE_IMAGE_BYTES);
    let fetch = ImageFetch {
        fetcher: service.fetcher(),
        policy: &web_policy,
        max_bytes,
        timeout: REMOTE_FETCH_TIMEOUT,
    };
    let mut fetched = Vec::with_capacity(urls.len());
    for url in urls {
        fetched.push(fetch_remote_image(&fetch, url).await?);
    }
    Ok(fetched)
}

#[cfg(test)]
#[path = "openai_media_tests.rs"]
mod tests;
