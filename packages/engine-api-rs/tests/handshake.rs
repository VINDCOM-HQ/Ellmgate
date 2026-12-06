use ellmgate_engine_api::handshake::{
    CLIENT_API_UNSUPPORTED, ClientIdentity, ClientType, ENGINE_UPDATE_REQUIRED, HandshakeRefusal,
    evaluate_client,
};
use ellmgate_engine_api::version::{
    ApiLevel, BuildInfo, ClientApiRange, Edition, EngineVersionInfo, ReleaseChannel,
};

fn engine(revision: u32) -> EngineVersionInfo {
    EngineVersionInfo {
        product: "ellmgate".to_string(),
        version: "0.1.0".to_string(),
        edition: Edition::Community,
        build: BuildInfo {
            channel: ReleaseChannel::Stable,
            commit: None,
            date: None,
        },
        api: ApiLevel {
            version: 1,
            revision,
        },
        client_api: ClientApiRange { min: 1, max: 1 },
    }
}

#[test]
fn header_formats_and_parses_for_every_client_type() {
    for client_type in ClientType::ALL {
        let identity = ClientIdentity::new(client_type, "0.1.0-dev+abc", 2);
        let header = identity.header_value();
        assert_eq!(
            header,
            format!("{}/0.1.0-dev+abc; api=1; rev=2", client_type.as_str())
        );
        assert_eq!(ClientIdentity::parse(&header), Some(identity));
    }
}

#[test]
fn header_parsing_tolerates_spacing() {
    let parsed = ClientIdentity::parse("vscode/0.2.0;api=1 ;  rev=7");
    assert_eq!(
        parsed,
        Some(ClientIdentity {
            client_type: ClientType::Vscode,
            version: "0.2.0".to_string(),
            api: 1,
            revision: 7,
        })
    );
}

#[test]
fn malformed_headers_are_rejected() {
    let long = format!("tui/{}; api=1; rev=1", "1".repeat(300));
    let cases = [
        "",
        "tui",
        "tui/",
        "web/0.1.0; api=1; rev=1",
        "tui/0.1.0; api=1",
        "tui/0.1.0; rev=1",
        "tui/0.1.0; api=x; rev=1",
        "tui/0.1.0; api=-1; rev=1",
        "tui/0.1.0; api=1; rev=1; extra=2",
        "tui/0.1.0; api=1; api=1; rev=1",
        "tui/0 1; api=1; rev=1",
        "tui/0.1.0\r\n; api=1; rev=1",
        "tui/0.1.0; api=99999999999; rev=1",
        long.as_str(),
    ];
    for case in cases {
        assert_eq!(ClientIdentity::parse(case), None, "{case:?}");
    }
}

#[test]
fn compatible_client_is_accepted() {
    let accepted = evaluate_client(&engine(3), Some("desktop/0.1.0; api=1; rev=3"));
    assert_eq!(
        accepted.map(|client| client.client_type),
        Ok(ClientType::Desktop)
    );
    assert!(evaluate_client(&engine(3), Some("bot/0.1.0; api=1; rev=1")).is_ok());
}

#[test]
fn missing_or_malformed_header_is_client_api_unsupported() {
    assert_eq!(
        evaluate_client(&engine(1), None),
        Err(HandshakeRefusal::ClientApiUnsupported)
    );
    assert_eq!(
        evaluate_client(&engine(1), Some("garbage")),
        Err(HandshakeRefusal::ClientApiUnsupported)
    );
}

#[test]
fn api_outside_client_range_is_client_api_unsupported() {
    assert_eq!(
        evaluate_client(&engine(1), Some("vscode/9.0.0; api=2; rev=1")),
        Err(HandshakeRefusal::ClientApiUnsupported)
    );
    assert_eq!(
        evaluate_client(&engine(1), Some("vscode/0.0.1; api=0; rev=1")),
        Err(HandshakeRefusal::ClientApiUnsupported)
    );
}

#[test]
fn revision_above_engine_is_engine_update_required() {
    assert_eq!(
        evaluate_client(&engine(1), Some("vscode/0.2.0; api=1; rev=2")),
        Err(HandshakeRefusal::EngineUpdateRequired)
    );
}

#[test]
fn refusals_render_the_fixed_envelope() {
    let engine_refusal = HandshakeRefusal::EngineUpdateRequired.to_error_response();
    assert_eq!(engine_refusal.error.status, 409);
    assert_eq!(engine_refusal.code(), ENGINE_UPDATE_REQUIRED);
    assert_eq!(
        engine_refusal.error.message,
        "Update Ellmgate on this device"
    );
    let client_refusal = HandshakeRefusal::ClientApiUnsupported.to_error_response();
    assert_eq!(client_refusal.code(), CLIENT_API_UNSUPPORTED);
    assert_eq!(
        client_refusal.error.message,
        "Update the Ellmgate extension"
    );
    for refusal in [
        HandshakeRefusal::EngineUpdateRequired,
        HandshakeRefusal::ClientApiUnsupported,
    ] {
        assert_eq!(HandshakeRefusal::from_code(refusal.code()), Some(refusal));
    }
    assert_eq!(HandshakeRefusal::from_code("not_found"), None);
}
