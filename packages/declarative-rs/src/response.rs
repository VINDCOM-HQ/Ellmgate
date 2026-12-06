use crate::fields::ResponseHeaders;
use crate::manifest::ResponseMapping;
use crate::template::{RenderMode, render_string};
use serde_json::{Value, json};

const DEFAULT_ERROR_BODY_LIMIT: usize = 500;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawResponse {
    pub status: u16,
    pub field_lines: Vec<(String, String)>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct UpstreamResponse {
    pub status: u16,
    pub headers: ResponseHeaders,
    pub body: Value,
}

impl UpstreamResponse {
    pub fn from_raw(raw: RawResponse) -> Self {
        let headers = ResponseHeaders::from_field_lines(raw.field_lines);
        let body = parse_body(&raw.body, headers.get("content-type"));
        Self {
            status: raw.status,
            headers,
            body,
        }
    }

    pub fn is_success(&self) -> bool {
        (200..300).contains(&self.status)
    }

    pub fn to_value(&self) -> Value {
        json!({
            "status": self.status,
            "headers": self.headers.to_value(),
            "body": self.body,
        })
    }
}

fn is_json_media_type(content_type: &str) -> bool {
    let essence = content_type
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    essence == "application/json"
        || (essence.starts_with("application/") && essence.ends_with("+json"))
}

fn parse_body(bytes: &[u8], content_type: Option<&str>) -> Value {
    let text = || Value::String(String::from_utf8_lossy(bytes).into_owned());
    if content_type.is_some_and(is_json_media_type) {
        serde_json::from_slice(bytes).unwrap_or_else(|_| text())
    } else {
        text()
    }
}

fn body_text(body: &Value) -> String {
    match body {
        Value::String(text) => text.clone(),
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

fn default_error(response: &UpstreamResponse) -> String {
    let body = body_text(&response.body);
    let snippet = if body.chars().count() > DEFAULT_ERROR_BODY_LIMIT {
        let truncated: String = body.chars().take(DEFAULT_ERROR_BODY_LIMIT).collect();
        format!("{truncated}...")
    } else {
        body
    };
    format!("Request failed with status {}: {snippet}", response.status)
}

pub fn map_response(
    mapping: Option<&ResponseMapping>,
    response: &UpstreamResponse,
    context: &Value,
) -> String {
    let mut response_context = context.as_object().cloned().unwrap_or_default();
    response_context.insert("response".into(), response.to_value());
    let response_context = Value::Object(response_context);
    let template = if response.is_success() {
        mapping.and_then(|mapping| mapping.when_ok.as_ref())
    } else {
        mapping.and_then(|mapping| mapping.when_error.as_ref())
    };
    match template {
        Some(template) => {
            render_string(template, &response_context, RenderMode::Text).unwrap_or_default()
        }
        None if response.is_success() => body_text(&response.body),
        None => default_error(response),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn raw(field_lines: &[(&str, &str)], body: &str) -> RawResponse {
        RawResponse {
            status: 200,
            field_lines: field_lines
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect(),
            body: body.as_bytes().to_vec(),
        }
    }

    #[test]
    fn a_json_media_type_body_is_parsed_and_anything_else_stays_text() {
        let parsed = UpstreamResponse::from_raw(raw(
            &[("Content-Type", "application/problem+json; charset=utf-8")],
            r#"{"id":"T-1"}"#,
        ));
        assert_eq!(parsed.body, json!({ "id": "T-1" }));
        let plain =
            UpstreamResponse::from_raw(raw(&[("content-type", "text/plain")], r#"{"id":1}"#));
        assert_eq!(plain.body, json!(r#"{"id":1}"#));
        let broken = UpstreamResponse::from_raw(raw(&[("content-type", "application/json")], "{"));
        assert_eq!(broken.body, json!("{"));
    }

    #[test]
    fn repeated_response_headers_reach_templates_combined() {
        let response = UpstreamResponse::from_raw(raw(&[("x-tag", "a"), ("X-Tag", "b")], ""));
        let mapping = ResponseMapping {
            when_ok: Some(String::from("tags={{response.headers.x_tag}}|{{steps}}")),
            when_error: None,
        };
        assert_eq!(response.headers.get("x-tag"), Some("a, b"));
        assert_eq!(response.to_value()["headers"]["x-tag"], json!("a, b"));
        assert_eq!(
            map_response(Some(&mapping), &response, &json!({ "steps": "s" })),
            "tags=|s"
        );
    }

    #[test]
    fn the_default_error_snippet_truncates_on_a_character_boundary() {
        let response = UpstreamResponse {
            status: 502,
            headers: ResponseHeaders::default(),
            body: Value::String("é".repeat(600)),
        };
        let output = map_response(None, &response, &json!({}));
        assert!(output.starts_with("Request failed with status 502: "));
        assert!(output.ends_with("..."));
        assert_eq!(output.matches('é').count(), DEFAULT_ERROR_BODY_LIMIT);
    }
}
