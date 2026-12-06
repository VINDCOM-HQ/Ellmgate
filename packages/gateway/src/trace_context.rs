use std::future::Future;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use uuid::Uuid;

pub const TRACEPARENT_HEADER: &str = "traceparent";
const SAMPLED_FLAGS: &str = "01";
const ROOT_SPAN_NAME: &str = "chat.request";
const PROVIDER_SPAN_NAME: &str = "provider.stream";

tokio::task_local! {
    static OUTBOUND_TRACEPARENT: String;
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TraceParent {
    trace_id: String,
    parent_id: String,
    flags: String,
}

fn is_lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn all_zero(value: &str) -> bool {
    value.bytes().all(|byte| byte == b'0')
}

impl TraceParent {
    pub fn parse(raw: &str) -> Option<Self> {
        let value = raw.trim();
        if value.len() != 55 {
            return None;
        }
        let mut parts = value.split('-');
        let version = parts.next()?;
        let trace_id = parts.next()?;
        let parent_id = parts.next()?;
        let flags = parts.next()?;
        if parts.next().is_some() || version != "00" {
            return None;
        }
        if !is_lower_hex(trace_id, 32) || all_zero(trace_id) {
            return None;
        }
        if !is_lower_hex(parent_id, 16) || all_zero(parent_id) {
            return None;
        }
        if !is_lower_hex(flags, 2) {
            return None;
        }
        Some(Self {
            trace_id: trace_id.to_string(),
            parent_id: parent_id.to_string(),
            flags: flags.to_string(),
        })
    }

    pub fn from_headers(headers: &HeaderMap) -> Option<Self> {
        let mut values = headers.get_all(TRACEPARENT_HEADER).iter();
        let first = values.next()?;
        if values.next().is_some() {
            return None;
        }
        Self::parse(first.to_str().ok()?)
    }

    pub fn trace_id(&self) -> &str {
        &self.trace_id
    }

    pub fn parent_id(&self) -> &str {
        &self.parent_id
    }

    pub fn flags(&self) -> &str {
        &self.flags
    }
}

pub fn hex_as_uuid(hex: &str) -> String {
    match Uuid::try_parse(hex) {
        Ok(parsed) => parsed.hyphenated().to_string(),
        Err(_) => hex.to_string(),
    }
}

pub fn derived_span_id(request_id: Uuid, name: &str) -> String {
    let simple = Uuid::new_v5(&request_id, name.as_bytes())
        .simple()
        .to_string();
    let candidate: String = simple.chars().take(16).collect();
    if all_zero(&candidate) {
        String::from("0000000000000001")
    } else {
        candidate
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ChatTraceIds {
    pub trace_id: String,
    pub trace_hex: String,
    pub root_span_id: String,
    pub provider_span_id: String,
    pub root_parent_span_id: Option<String>,
}

impl ChatTraceIds {
    pub fn for_request(request_id: Uuid, incoming: Option<&TraceParent>) -> Self {
        let root_span_id = derived_span_id(request_id, ROOT_SPAN_NAME);
        let provider_span_id = derived_span_id(request_id, PROVIDER_SPAN_NAME);
        match incoming {
            Some(parent) => Self {
                trace_id: hex_as_uuid(parent.trace_id()),
                trace_hex: parent.trace_id().to_string(),
                root_span_id,
                provider_span_id,
                root_parent_span_id: Some(parent.parent_id().to_string()),
            },
            None => Self {
                trace_id: request_id.to_string(),
                trace_hex: request_id.simple().to_string(),
                root_span_id,
                provider_span_id,
                root_parent_span_id: None,
            },
        }
    }

    pub fn provider_traceparent(&self) -> String {
        format!(
            "00-{}-{}-{SAMPLED_FLAGS}",
            self.trace_hex, self.provider_span_id
        )
    }
}

pub async fn scope_outbound<F: Future>(traceparent: String, future: F) -> F::Output {
    OUTBOUND_TRACEPARENT.scope(traceparent, future).await
}

pub fn current_outbound() -> Option<String> {
    OUTBOUND_TRACEPARENT.try_with(Clone::clone).ok()
}

pub fn outbound_headers() -> HeaderMap {
    let mut headers = HeaderMap::new();
    if let Some(value) = current_outbound().and_then(|raw| HeaderValue::from_str(&raw).ok()) {
        headers.insert(HeaderName::from_static(TRACEPARENT_HEADER), value);
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    const VALID: &str = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";

    #[test]
    fn parses_a_valid_traceparent() {
        let parsed = TraceParent::parse(VALID).expect("valid");
        assert_eq!(parsed.trace_id(), "4bf92f3577b34da6a3ce929d0e0e4736");
        assert_eq!(parsed.parent_id(), "00f067aa0ba902b7");
        assert_eq!(parsed.flags(), "01");
        assert!(TraceParent::parse(&format!("  {VALID} ")).is_some());
        assert!(
            TraceParent::parse("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-00").is_some()
        );
    }

    #[test]
    fn rejects_malformed_traceparents() {
        let rejected = [
            "",
            "garbage",
            "01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            "ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
            "00-00000000000000000000000000000000-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01",
            "00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e473-00f067aa0ba902b7-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b-01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-1",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-0g",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01-extra",
            "00_4bf92f3577b34da6a3ce929d0e0e4736_00f067aa0ba902b7_01",
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01\r\nx: y",
        ];
        for raw in rejected {
            assert!(TraceParent::parse(raw).is_none(), "accepted {raw:?}");
        }
    }

    #[test]
    fn reads_a_single_header_and_ignores_tracestate() {
        let mut headers = HeaderMap::new();
        headers.insert(TRACEPARENT_HEADER, HeaderValue::from_static(VALID));
        headers.insert("tracestate", HeaderValue::from_static("vendor=opaque"));
        assert!(TraceParent::from_headers(&headers).is_some());
        headers.append(TRACEPARENT_HEADER, HeaderValue::from_static(VALID));
        assert!(TraceParent::from_headers(&headers).is_none());
        assert!(TraceParent::from_headers(&HeaderMap::new()).is_none());
    }

    #[test]
    fn honours_an_incoming_trace_for_span_ids() {
        let request_id = Uuid::now_v7();
        let incoming = TraceParent::parse(VALID).expect("valid");
        let ids = ChatTraceIds::for_request(request_id, Some(&incoming));
        assert_eq!(ids.trace_id, "4bf92f35-77b3-4da6-a3ce-929d0e0e4736");
        assert_eq!(ids.root_parent_span_id.as_deref(), Some("00f067aa0ba902b7"));
        assert_eq!(ids.root_span_id.len(), 16);
        assert_eq!(ids.provider_span_id.len(), 16);
        assert_ne!(ids.root_span_id, ids.provider_span_id);
        assert_eq!(
            ids.provider_traceparent(),
            format!(
                "00-4bf92f3577b34da6a3ce929d0e0e4736-{}-01",
                ids.provider_span_id
            )
        );
        assert!(TraceParent::parse(&ids.provider_traceparent()).is_some());
    }

    #[test]
    fn falls_back_to_the_request_id_without_an_incoming_trace() {
        let request_id = Uuid::now_v7();
        let ids = ChatTraceIds::for_request(request_id, None);
        assert_eq!(ids.trace_id, request_id.to_string());
        assert_eq!(ids.trace_hex, request_id.simple().to_string());
        assert!(ids.root_parent_span_id.is_none());
        assert_eq!(ids, ChatTraceIds::for_request(request_id, None));
        assert!(TraceParent::parse(&ids.provider_traceparent()).is_some());
    }

    #[tokio::test]
    async fn provider_request_carries_the_outbound_traceparent() {
        let client = reqwest::Client::new();
        let ids = ChatTraceIds::for_request(Uuid::now_v7(), TraceParent::parse(VALID).as_ref());
        let expected = ids.provider_traceparent();
        let request = scope_outbound(expected.clone(), async {
            client
                .post("http://127.0.0.1:9/v1/chat/completions")
                .headers(outbound_headers())
                .build()
        })
        .await
        .expect("request");
        assert_eq!(
            request
                .headers()
                .get(TRACEPARENT_HEADER)
                .and_then(|value| value.to_str().ok()),
            Some(expected.as_str())
        );
        let outside = client
            .post("http://127.0.0.1:9/v1/chat/completions")
            .headers(outbound_headers())
            .build()
            .expect("request");
        assert!(outside.headers().get(TRACEPARENT_HEADER).is_none());
    }

    #[tokio::test]
    async fn outbound_header_only_inside_scope() {
        assert!(outbound_headers().is_empty());
        let headers = scope_outbound(VALID.to_string(), async { outbound_headers() }).await;
        assert_eq!(
            headers
                .get(TRACEPARENT_HEADER)
                .and_then(|value| value.to_str().ok()),
            Some(VALID)
        );
    }
}
