use std::time::Duration;

use ellmgate_web_category_pack::MAX_PACK_BYTES;

use super::{PACK_PATH, is_sha256_hex};

const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) struct Source {
    pub base_url: String,
    pub bearer: String,
}

impl Source {
    pub(crate) fn from_enrolment() -> Option<Self> {
        Some(Self {
            base_url: crate::enrollment::console::console_url_for(
                crate::enrollment::console::ConsoleConsumer::WebCategoryPacks,
            )?,
            bearer: crate::provision::read_bearer()?,
        })
    }
}

fn origin_allowed(url: &reqwest::Url) -> bool {
    url.username().is_empty()
        && url.password().is_none()
        && (url.scheme() == "https"
            || (url.scheme() == "http"
                && url
                    .host_str()
                    .is_some_and(crate::auth::is_loopback_authority)))
}

pub(crate) async fn download(
    client: &reqwest::Client,
    source: &Source,
    sha256: &str,
) -> Result<Vec<u8>, String> {
    if !is_sha256_hex(sha256) {
        return Err("the web category pack digest is not valid".to_string());
    }
    let base = reqwest::Url::parse(&source.base_url)
        .map_err(|_| "the admin console address is not valid".to_string())?;
    if !origin_allowed(&base) {
        return Err("web category packs are only downloaded over HTTPS".to_string());
    }
    let console = crate::enrollment::console::AdminConsole::parse(&source.base_url)
        .map_err(|_| "the admin console address is not valid".to_string())?;
    let request = client
        .get(format!("{}{PACK_PATH}/{sha256}", source.base_url))
        .bearer_auth(&source.bearer)
        .timeout(DOWNLOAD_TIMEOUT);
    let mut response = match crate::enrollment::proved::send_proved(
        &console,
        crate::enrollment::protocol::ProofPurpose::Packs,
        &source.bearer,
        request,
    )
    .await
    {
        Some(crate::enrollment::proved::ProvedReply::Answered(response)) => response,
        Some(crate::enrollment::proved::ProvedReply::Refused(status)) => {
            return Err(format!(
                "the admin console refused the web category pack request (HTTP {status})"
            ));
        }
        None => {
            return Err("could not reach the admin console for the web category pack".to_string());
        }
    };
    if response.url().origin() != base.origin() {
        return Err("the web category pack response changed origin".to_string());
    }
    if !response.status().is_success() {
        return Err(format!(
            "the admin console refused the web category pack request (HTTP {})",
            response.status().as_u16()
        ));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_PACK_BYTES as u64)
    {
        return Err("the web category pack is too large".to_string());
    }
    let mut bytes: Vec<u8> = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "the web category pack download was interrupted".to_string())?
    {
        if bytes.len() + chunk.len() > MAX_PACK_BYTES {
            return Err("the web category pack is too large".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}
