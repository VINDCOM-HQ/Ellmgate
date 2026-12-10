use anyhow::Result;
use ellmgate_engine_api::errors::{ERROR_CODE_HEADER, ErrorResponse};
use ellmgate_engine_api::handshake::{ENGINE_UPDATE_MESSAGE, HandshakeRefusal};
use ellmgate_engine_api::{Data, JsonObject, Page};
use futures_util::StreamExt;
use serde::de::DeserializeOwned;

use super::Client;
use crate::transport::{ReqBuilder, Resp};

const MAX_ERROR_BODY_BYTES: usize = 64 * 1024;
const MAX_PAGES: usize = 200;
const MAX_CODE_CHARS: usize = 64;

#[derive(Debug, Clone, PartialEq)]
pub struct EngineError {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub details: Option<JsonObject>,
    pub retry_after_seconds: Option<u64>,
}

impl EngineError {
    pub fn detail(&self, name: &str) -> Option<&serde_json::Value> {
        self.details.as_ref()?.get(name)
    }

    pub(crate) fn transport(operation: &str) -> Self {
        Self {
            status: 0,
            code: String::from("engine_unreachable"),
            message: format!("{operation} could not reach the engine"),
            details: None,
            retry_after_seconds: None,
        }
    }
}

impl std::fmt::Display for EngineError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "the engine refused the request ({}, status {})",
            self.code, self.status
        )
    }
}

impl std::error::Error for EngineError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EngineIncompatible(pub HandshakeRefusal);

impl std::fmt::Display for EngineIncompatible {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(ENGINE_UPDATE_MESSAGE)
    }
}

impl std::error::Error for EngineIncompatible {}

fn safe_code(code: &str) -> bool {
    !code.is_empty()
        && code.len() <= MAX_CODE_CHARS
        && code
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
}

pub(crate) fn engine_error(status: u16, header: Option<&str>, body: &[u8]) -> EngineError {
    let fallback = header
        .map(str::trim)
        .filter(|code| safe_code(code))
        .unwrap_or("unexpected_reply")
        .to_string();
    match serde_json::from_slice::<ErrorResponse>(body) {
        Ok(envelope) if envelope.error.status == status && safe_code(&envelope.error.code) => {
            EngineError {
                status,
                code: envelope.error.code,
                message: envelope.error.message,
                details: envelope.error.details,
                retry_after_seconds: envelope.error.retry_after_seconds,
            }
        }
        _ => EngineError {
            status,
            code: fallback,
            message: String::new(),
            details: None,
            retry_after_seconds: None,
        },
    }
}

#[cfg(test)]
pub(crate) fn classify_reply(status: u16, header: Option<&str>, body: &[u8]) -> anyhow::Error {
    classify(engine_error(status, header, body))
}

pub(crate) fn classify(error: EngineError) -> anyhow::Error {
    if let Some(refusal) = HandshakeRefusal::from_code(&error.code) {
        return anyhow::Error::new(EngineIncompatible(refusal));
    }
    if let Some(expired) = crate::session_expiry::session_expired_from(&error) {
        return anyhow::Error::new(expired);
    }
    if let Some(refusal) = crate::turn_refusal::refusal_from_error(&error) {
        return anyhow::Error::new(crate::turn_refusal::TurnRefused(refusal));
    }
    anyhow::Error::new(error)
}

pub(crate) async fn bounded_bytes(response: Resp, limit: usize) -> Option<Vec<u8>> {
    let mut body = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        body.extend_from_slice(&chunk.ok()?);
        if body.len() > limit {
            return None;
        }
    }
    Some(body)
}

pub(crate) async fn refusal_of(response: Resp) -> EngineError {
    let status = response.status().as_u16();
    let header = response.header(ERROR_CODE_HEADER);
    let body = bounded_bytes(response, MAX_ERROR_BODY_BYTES)
        .await
        .unwrap_or_default();
    engine_error(status, header.as_deref(), &body)
}

pub(crate) async fn checked(builder: ReqBuilder, operation: &str) -> Result<Resp> {
    let response = builder
        .send()
        .await
        .map_err(|_| anyhow::Error::new(EngineError::transport(operation)))?;
    if response.status().is_success() {
        return Ok(response);
    }
    Err(classify(refusal_of(response).await))
}

async fn decode_body<T: DeserializeOwned>(builder: ReqBuilder, operation: &str) -> Result<T> {
    let response = checked(builder, operation).await?;
    let bytes = response.bytes().await?;
    serde_json::from_slice(&bytes).map_err(|_| {
        anyhow::anyhow!("{operation} returned a reply this client does not understand")
    })
}

pub(crate) async fn decode<T: DeserializeOwned>(builder: ReqBuilder, operation: &str) -> Result<T> {
    decode_body::<Data<T>>(builder, operation)
        .await
        .map(Data::into_inner)
}

pub(crate) async fn accept(builder: ReqBuilder, operation: &str) -> Result<()> {
    checked(builder, operation).await.map(|_| ())
}

impl Client {
    pub(crate) async fn list<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
        operation: &str,
    ) -> Result<Vec<T>> {
        decode(self.get(path).query(query), operation).await
    }

    pub(crate) async fn pages<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, &str)],
        operation: &str,
    ) -> Result<Vec<T>> {
        let mut items = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..MAX_PAGES {
            let mut params: Vec<(&str, &str)> = query.to_vec();
            if let Some(cursor) = cursor.as_deref() {
                params.push(("cursor", cursor));
            }
            let page: Page<T> = decode_body(self.get(path).query(&params), operation).await?;
            items.extend(page.data);
            match page.next_cursor {
                Some(next) if !next.is_empty() => cursor = Some(next),
                _ => return Ok(items),
            }
        }
        Ok(items)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_envelope_becomes_a_typed_error() {
        let body = br#"{"error":{"code":"not_found","message":"No session","status":404}}"#;
        let error = engine_error(404, None, body);
        assert_eq!(error.code, "not_found");
        assert_eq!(error.message, "No session");
    }

    #[test]
    fn a_body_whose_status_disagrees_is_an_unexpected_reply() {
        let body = br#"{"error":{"code":"not_found","message":"x","status":500}}"#;
        assert_eq!(engine_error(404, None, body).code, "unexpected_reply");
        assert_eq!(
            engine_error(404, Some("not_found"), b"plain").code,
            "not_found"
        );
        assert_eq!(
            engine_error(404, Some("bad\u{1b}[code"), b"plain").code,
            "unexpected_reply"
        );
    }

    #[test]
    fn a_handshake_refusal_asks_for_an_update() {
        let body = br#"{"error":{"code":"client_api_unsupported","message":"Update the Ellmgate extension","status":409}}"#;
        let error = classify(engine_error(409, None, body));
        let incompatible = error.downcast_ref::<EngineIncompatible>().expect("typed");
        assert_eq!(incompatible.0, HandshakeRefusal::ClientApiUnsupported);
        assert_eq!(error.to_string(), "Update Ellmgate on this device");
    }

    #[test]
    fn other_refusals_never_display_server_text() {
        let body = br#"{"error":{"code":"conflict","message":"\u001b[2J hostile","status":409}}"#;
        let error = classify(engine_error(409, None, body));
        assert!(!error.to_string().contains("hostile"));
        assert_eq!(
            error.downcast_ref::<EngineError>().map(|e| e.code.as_str()),
            Some("conflict")
        );
    }
}
