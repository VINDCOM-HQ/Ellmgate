const HANDLERS: &str = include_str!("mod.rs");
const ROUTER: &str = include_str!("../mod.rs");
const COMPAT: &str = include_str!("../compat.rs");
const OPENAI_COMPAT: &str = include_str!("../openai_compat.rs");
const AUTH_CONTEXT: &str = include_str!("../../auth_context.rs");
const ERROR_ENVELOPE: &str = include_str!("../../error_envelope.rs");

fn handler_body(name: &str) -> &'static str {
    let start = HANDLERS.find(name).expect("handler present");
    let rest = &HANDLERS[start..];
    let end = rest.find("\n}\n").map_or(rest.len(), |idx| idx + 2);
    &rest[..end]
}

#[test]
fn each_chat_route_pins_its_own_wire_mode() {
    assert!(
        ROUTER.contains(r#".route("/v1/chat/completions", post(chat::post_chat_completions))"#),
        "the OpenAI-compatible path must stay exactly where third parties expect it"
    );
    assert!(
        ROUTER.contains(
            r#""/api/v1/sessions/{sessionId}/turns",
            post(chat::post_chat_native),"#
        ),
        "the native protocol must have its own path"
    );
    assert!(handler_body("pub async fn post_chat_completions(").contains("ChatWire::OpenAi"));
    assert!(handler_body("pub async fn post_chat_native(").contains("ChatWire::Native"));
}

#[test]
fn no_chat_handler_infers_the_contract_from_the_caller() {
    for name in [
        "pub async fn post_chat_completions(",
        "pub async fn post_chat_native(",
    ] {
        let body = handler_body(name);
        assert!(
            !body.contains("is_integration"),
            "{name} must not vary its contract by credential type"
        );
        assert!(
            !body.contains("x-ellmgate-compat"),
            "{name} must not vary its contract by compat header"
        );
    }
}

#[test]
fn the_credential_sniffing_wire_detector_is_gone_for_good() {
    assert!(
        !COMPAT.contains("fn detect_wire_mode"),
        "reintroducing wire-mode detection would put the contract back under the caller's control"
    );
}

#[test]
fn the_native_route_keeps_the_house_error_envelope() {
    assert_eq!(
        super::compat::WireMode::Native.error_family(),
        gateway_core::error_family::ErrorFamily::House,
        "native clients read the house error envelope, not the OpenAI error object"
    );
}

#[test]
fn no_error_format_is_chosen_from_a_header_or_the_credential() {
    for (name, source) in [
        ("compat.rs", COMPAT),
        ("openai_compat.rs", OPENAI_COMPAT),
        ("auth_context.rs", AUTH_CONTEXT),
        ("error_envelope.rs", ERROR_ENVELOPE),
        ("routes/mod.rs", ROUTER),
    ] {
        let production = source.split("#[cfg(test)]").next().unwrap_or(source);
        assert!(
            !production.contains("x-ellmgate-compat"),
            "{name} must not read a compatibility header"
        );
        assert!(
            !production.contains("openai_compat: bool"),
            "{name} must not carry a per-caller format flag"
        );
    }
}
