use super::*;
use crate::routes::chat::provider_capability::GatewayCapabilitySurface;
use crate::routes::compat::WireMode;

#[test]
fn native_and_session_surfaces_have_stable_wire_values() {
    assert_eq!(
        RequestLogSurface::NativeChat.as_str(),
        "gateway_native_chat"
    );
    assert_eq!(
        RequestLogSurface::NativeRetry.as_str(),
        "gateway_native_retry"
    );
    assert_eq!(
        RequestLogSurface::NativeEdit.as_str(),
        "gateway_native_edit"
    );
    assert_eq!(
        RequestLogSurface::SessionSummarize.as_str(),
        "gateway_session_summarize"
    );
}

#[test]
fn every_wire_mode_has_a_request_log_surface() {
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Native, true),
        RequestLogSurface::NativeChat
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Native, false),
        RequestLogSurface::NativeChat
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::OpenAi, true),
        RequestLogSurface::ChatStream
    );
    assert_eq!(
        RequestLogSurface::for_wire(WireMode::Responses, false),
        RequestLogSurface::ResponsesNonstream
    );
}

#[test]
fn native_turn_surfaces_classify_tokens_as_streaming_chat() {
    for surface in [
        RequestLogSurface::NativeChat,
        RequestLogSurface::NativeRetry,
        RequestLogSurface::NativeEdit,
    ] {
        assert_eq!(
            surface.capability_surface(),
            GatewayCapabilitySurface::ChatCompletionsStream
        );
    }
    assert_eq!(
        RequestLogSurface::SessionSummarize.capability_surface(),
        GatewayCapabilitySurface::ChatCompletionsNonstream
    );
}

#[test]
fn the_allowlist_is_exactly_the_typed_surfaces() {
    assert_eq!(RequestLogSurface::ALL.len(), 9);
    assert_eq!(
        REQUEST_LOG_ALLOWLISTED_SOURCE_SURFACES.len(),
        RequestLogSurface::ALL.len()
    );
    for surface in RequestLogSurface::ALL {
        assert!(is_allowlisted_request_log_source_surface(surface.as_str()));
    }
}

#[test]
fn entitlement_denials_have_their_own_outcome_and_error_class() {
    assert_eq!(REQUEST_LOG_OUTCOME_POLICY_DENIED, "policy_denied");
    assert_eq!(REQUEST_LOG_ERROR_CLASS_ENTITLEMENT, "entitlement");
    assert_ne!(REQUEST_LOG_OUTCOME_POLICY_DENIED, "client_error");
    assert_ne!(REQUEST_LOG_ERROR_CLASS_ENTITLEMENT, "validation");
}
