use ellmgate_engine_api::terminal::{
    TERMINAL_CLOSE_NORMAL, TERMINAL_CLOSE_POLICY, TERMINAL_CLOSE_TRY_AGAIN_LATER,
    TERMINAL_CLOSE_UNSUPPORTED_DATA, TerminalServerMessage,
};
use serde_json::{Value, json};

const SPEC: &str = include_str!("../../sdk/openapi.v1.json");

fn spec() -> Value {
    serde_json::from_str(SPEC).unwrap_or_else(|error| panic!("the contract is not JSON: {error}"))
}

fn protocol() -> Value {
    spec()
        .pointer("/paths/~1api~1v1~1terminals~1{terminalId}~1stream/get/x-ellmgate-websocket")
        .cloned()
        .unwrap_or_else(|| panic!("attachTerminal does not document its frame protocol"))
}

#[test]
fn the_exited_message_is_a_tagged_camel_case_object() {
    let exited = TerminalServerMessage::Exited { exit_code: 3 };
    let value = serde_json::to_value(exited).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(value, json!({ "type": "exited", "exitCode": 3 }));
    let parsed: TerminalServerMessage =
        serde_json::from_value(value).unwrap_or_else(|error| panic!("{error}"));
    assert_eq!(parsed, exited);
}

#[test]
fn an_unknown_server_message_is_refused() {
    assert!(serde_json::from_str::<TerminalServerMessage>(r#"{"type":"resized"}"#).is_err());
    assert!(serde_json::from_str::<TerminalServerMessage>(r#"{"type":"exited"}"#).is_err());
}

#[test]
fn the_close_codes_are_the_registered_rfc_6455_codes() {
    assert_eq!(TERMINAL_CLOSE_NORMAL, 1000);
    assert_eq!(TERMINAL_CLOSE_UNSUPPORTED_DATA, 1003);
    assert_eq!(TERMINAL_CLOSE_POLICY, 1008);
    assert_eq!(TERMINAL_CLOSE_TRY_AGAIN_LATER, 1013);
}

#[test]
fn the_contract_documents_the_frame_protocol_the_crate_speaks() {
    let protocol = protocol();
    assert_eq!(
        protocol.pointer("/server/text/$ref"),
        Some(&json!("#/components/schemas/TerminalServerMessage"))
    );
    assert!(protocol.pointer("/server/binary").is_some());
    assert!(protocol.pointer("/client/binary").is_some());
    assert!(protocol.pointer("/client/text").is_some());
    for code in [
        TERMINAL_CLOSE_NORMAL,
        TERMINAL_CLOSE_UNSUPPORTED_DATA,
        TERMINAL_CLOSE_POLICY,
        TERMINAL_CLOSE_TRY_AGAIN_LATER,
    ] {
        assert!(
            protocol.pointer(&format!("/closeCodes/{code}")).is_some(),
            "close code {code} is not documented"
        );
    }
    let variants: Vec<String> = spec()
        .pointer("/components/schemas/TerminalServerMessage/discriminator/mapping")
        .and_then(Value::as_object)
        .map(|mapping| mapping.keys().cloned().collect())
        .unwrap_or_default();
    assert_eq!(variants, vec![String::from("exited")]);
}
