use uuid::Uuid;

use super::*;
use crate::ids::{TenantId, UserId};
use crate::routes::chat::persona_model::gateway_chooses_persona_model;

fn declaring(client: Option<&str>) -> AuthContext {
    AuthContext::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
        .with_client_type(client)
}

#[test]
fn an_enrolled_device_keeps_its_engine_client_claim_and_its_own_persona_model() {
    for client in ["tui", "desktop", "vscode"] {
        let settled = settle(declaring(Some(client)), DeviceStanding::EnrolledDevice);
        assert_eq!(settled.client_type(), Some(client));
        assert!(
            !gateway_chooses_persona_model(&settled),
            "{client} on an enrolled device renders its persona itself"
        );
    }
}

#[test]
fn an_engine_claim_without_an_enrolled_device_is_treated_as_the_webui() {
    for client in ["tui", "desktop", "vscode"] {
        let declared = declaring(Some(client));
        assert!(!gateway_chooses_persona_model(&declared));
        let settled = settle(declared, DeviceStanding::NotProven);
        assert_eq!(settled.client_type(), Some(WEBUI_CLIENT_TYPE));
        assert!(
            gateway_chooses_persona_model(&settled),
            "a {client} header alone cannot skip persona model selection"
        );
    }
}

#[test]
fn callers_that_claim_no_engine_client_are_left_as_they_are() {
    for client in [Some(WEBUI_CLIENT_TYPE), None] {
        for standing in [DeviceStanding::EnrolledDevice, DeviceStanding::NotProven] {
            assert_eq!(settle(declaring(client), standing).client_type(), client);
        }
    }
}

#[test]
fn the_gate_settles_the_claim_before_it_publishes_the_context_and_handlers_reuse_it() {
    let gate = include_str!("routes/mod.rs");
    let body = gate
        .split("async fn enforce_enterprise_inner(")
        .nth(1)
        .unwrap_or_default();
    let device = body
        .find("device_assertion::enforce(")
        .unwrap_or(usize::MAX);
    let settle = body
        .find("crate::client_claim::settle(authed, standing)")
        .unwrap_or(usize::MAX);
    let publish = body
        .find("request.extensions_mut().insert(authed)")
        .unwrap_or(0);
    assert!(device < settle && settle < publish);
    let extractor = include_str!("auth_context.rs");
    let extract = extractor
        .split("async fn from_request_parts(")
        .nth(1)
        .unwrap_or_default();
    let cached = extract.find("return Ok(cached);").unwrap_or(usize::MAX);
    let declared = extract.find("declared_client_type(parts)").unwrap_or(0);
    assert!(
        cached < declared,
        "a handler must not re-read the client header over the settled claim"
    );
}
