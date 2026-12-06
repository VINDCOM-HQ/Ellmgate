use axum::Json;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{DateTime, Utc};
use ellmgate_gateway_api::common::{Data, Page, PageSizeOutOfRange};
use serde::Serialize;
use uuid::Uuid;

use crate::error::{BadRequestInfo, GatewayError, Result};

pub const fn data<T>(value: T) -> Json<Data<T>> {
    Json(Data::of(value))
}

#[must_use]
pub fn created<T: Serialize>(location: &str, value: T) -> Response {
    let mut response = (StatusCode::CREATED, data(value)).into_response();
    if let Ok(location) = HeaderValue::from_str(location) {
        response.headers_mut().insert(header::LOCATION, location);
    }
    response
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cursor {
    pub at: DateTime<Utc>,
    pub id: Uuid,
}

impl Cursor {
    #[must_use]
    pub fn encode(self) -> String {
        let mut bytes = Vec::with_capacity(24);
        bytes.extend_from_slice(&self.at.timestamp_micros().to_be_bytes());
        bytes.extend_from_slice(self.id.as_bytes());
        URL_SAFE_NO_PAD.encode(bytes)
    }

    pub fn decode(raw: &str) -> Result<Self> {
        let bytes = URL_SAFE_NO_PAD
            .decode(raw.as_bytes())
            .map_err(|_| invalid_cursor())?;
        let (micros, id) = bytes.split_at_checked(8).ok_or_else(invalid_cursor)?;
        let micros = <[u8; 8]>::try_from(micros).map_err(|_| invalid_cursor())?;
        let id = Uuid::from_slice(id).map_err(|_| invalid_cursor())?;
        let at = DateTime::from_timestamp_micros(i64::from_be_bytes(micros))
            .ok_or_else(invalid_cursor)?;
        Ok(Self { at, id })
    }

    pub fn parse(raw: Option<&str>) -> Result<Option<Self>> {
        raw.map(Self::decode).transpose()
    }
}

fn invalid_cursor() -> GatewayError {
    GatewayError::BadRequest(BadRequestInfo::with_param("invalid cursor", "cursor"))
}

pub fn page_size(size: std::result::Result<u32, PageSizeOutOfRange>) -> Result<u32> {
    size.map_err(|_| {
        GatewayError::BadRequest(BadRequestInfo::with_param("limit out of range", "limit"))
    })
}

#[must_use]
pub fn page_of<R, T>(
    rows: Vec<R>,
    size: u32,
    cursor_of: impl Fn(&R) -> Cursor,
    view: impl FnMut(R) -> T,
) -> Page<T> {
    let size = usize::try_from(size).unwrap_or(usize::MAX);
    let more = rows.len() > size;
    let kept: Vec<R> = rows.into_iter().take(size).collect();
    let next_cursor = if more {
        kept.last().map(|row| cursor_of(row).encode())
    } else {
        None
    };
    Page::new(kept.into_iter().map(view).collect(), next_cursor)
}

#[cfg(test)]
#[path = "house_reply_tests.rs"]
mod tests;
