use super::provider_capability::GatewayCapabilitySurface;
use crate::routes::compat::WireMode;

pub(crate) const REQUEST_LOG_SOURCE_SURFACE: &str = "gateway_chat";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_CHAT_STREAM: &str = "gateway_chat_stream";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_RESPONSES: &str = "gateway_responses";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_RESPONSES_STREAM: &str = "gateway_responses_stream";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_EMBEDDINGS: &str = "gateway_embeddings";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_NATIVE_CHAT: &str = "gateway_native_chat";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_NATIVE_RETRY: &str = "gateway_native_retry";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_NATIVE_EDIT: &str = "gateway_native_edit";

pub(crate) const REQUEST_LOG_SOURCE_SURFACE_SESSION_SUMMARIZE: &str = "gateway_session_summarize";

pub(crate) const REQUEST_LOG_OUTCOME_POLICY_DENIED: &str = "policy_denied";

pub(crate) const REQUEST_LOG_ERROR_CLASS_ENTITLEMENT: &str = "entitlement";

pub(crate) const REQUEST_LOG_ERROR_CLASS_CONTENT_POLICY: &str = "content_policy";

pub(crate) const REQUEST_LOG_OUTCOME_RATE_LIMITED: &str = "rate_limited";

pub(crate) const REQUEST_LOG_ERROR_CLASS_RATE_LIMIT: &str = "rate_limit";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum RequestLogSurface {
    ChatNonstream,
    ChatStream,
    ResponsesNonstream,
    ResponsesStream,
    Embeddings,
    NativeChat,
    NativeRetry,
    NativeEdit,
    SessionSummarize,
}

impl RequestLogSurface {
    pub(crate) const ALL: [RequestLogSurface; 9] = [
        RequestLogSurface::ChatNonstream,
        RequestLogSurface::ChatStream,
        RequestLogSurface::ResponsesNonstream,
        RequestLogSurface::ResponsesStream,
        RequestLogSurface::Embeddings,
        RequestLogSurface::NativeChat,
        RequestLogSurface::NativeRetry,
        RequestLogSurface::NativeEdit,
        RequestLogSurface::SessionSummarize,
    ];

    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            RequestLogSurface::ChatNonstream => REQUEST_LOG_SOURCE_SURFACE,
            RequestLogSurface::ChatStream => REQUEST_LOG_SOURCE_SURFACE_CHAT_STREAM,
            RequestLogSurface::ResponsesNonstream => REQUEST_LOG_SOURCE_SURFACE_RESPONSES,
            RequestLogSurface::ResponsesStream => REQUEST_LOG_SOURCE_SURFACE_RESPONSES_STREAM,
            RequestLogSurface::Embeddings => REQUEST_LOG_SOURCE_SURFACE_EMBEDDINGS,
            RequestLogSurface::NativeChat => REQUEST_LOG_SOURCE_SURFACE_NATIVE_CHAT,
            RequestLogSurface::NativeRetry => REQUEST_LOG_SOURCE_SURFACE_NATIVE_RETRY,
            RequestLogSurface::NativeEdit => REQUEST_LOG_SOURCE_SURFACE_NATIVE_EDIT,
            RequestLogSurface::SessionSummarize => REQUEST_LOG_SOURCE_SURFACE_SESSION_SUMMARIZE,
        }
    }

    pub(crate) const fn for_wire(wire_mode: WireMode, stream: bool) -> Self {
        match (wire_mode, stream) {
            (WireMode::OpenAi, false) => RequestLogSurface::ChatNonstream,
            (WireMode::OpenAi, true) => RequestLogSurface::ChatStream,
            (WireMode::Responses, false) => RequestLogSurface::ResponsesNonstream,
            (WireMode::Responses, true) => RequestLogSurface::ResponsesStream,
            (WireMode::Native, _) => RequestLogSurface::NativeChat,
        }
    }

    pub(crate) const fn capability_surface(self) -> GatewayCapabilitySurface {
        match self {
            RequestLogSurface::ChatNonstream => GatewayCapabilitySurface::ChatCompletionsNonstream,
            RequestLogSurface::ChatStream => GatewayCapabilitySurface::ChatCompletionsStream,
            RequestLogSurface::ResponsesNonstream => GatewayCapabilitySurface::ResponsesNonstream,
            RequestLogSurface::ResponsesStream => GatewayCapabilitySurface::ResponsesStream,
            RequestLogSurface::Embeddings => GatewayCapabilitySurface::Embeddings,
            RequestLogSurface::NativeChat
            | RequestLogSurface::NativeRetry
            | RequestLogSurface::NativeEdit => GatewayCapabilitySurface::ChatCompletionsStream,
            RequestLogSurface::SessionSummarize => {
                GatewayCapabilitySurface::ChatCompletionsNonstream
            }
        }
    }
}

pub(crate) const REQUEST_LOG_ALLOWLISTED_SOURCE_SURFACES: [&str; 9] = [
    RequestLogSurface::ALL[0].as_str(),
    RequestLogSurface::ALL[1].as_str(),
    RequestLogSurface::ALL[2].as_str(),
    RequestLogSurface::ALL[3].as_str(),
    RequestLogSurface::ALL[4].as_str(),
    RequestLogSurface::ALL[5].as_str(),
    RequestLogSurface::ALL[6].as_str(),
    RequestLogSurface::ALL[7].as_str(),
    RequestLogSurface::ALL[8].as_str(),
];

pub(crate) fn is_allowlisted_request_log_source_surface(source_surface: &str) -> bool {
    REQUEST_LOG_ALLOWLISTED_SOURCE_SURFACES.contains(&source_surface)
}

#[cfg(test)]
#[path = "request_log_surface_tests.rs"]
mod tests;
