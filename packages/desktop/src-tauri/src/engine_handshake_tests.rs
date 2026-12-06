use super::*;
use ellmgate_engine_api::handshake::{
    CLIENT_UPDATE_MESSAGE, ENGINE_UPDATE_MESSAGE, evaluate_client,
};
use ellmgate_engine_api::version::{
    ApiLevel, BuildInfo, ClientApiRange, Edition, EngineVersionInfo, ReleaseChannel,
};

fn engine(revision: u32) -> EngineVersionInfo {
    EngineVersionInfo {
        product: String::from("ellmgate"),
        version: String::from(ellmgate_product_version::current()),
        edition: Edition::Community,
        build: BuildInfo {
            channel: ReleaseChannel::Dev,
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
fn the_client_header_names_desktop_and_the_product_version() {
    let header = client_header();
    assert_eq!(
        header,
        format!(
            "desktop/{}; api=1; rev={}",
            ellmgate_product_version::current(),
            ellmgate_product_version::API_REVISION
        )
    );
    assert_eq!(HEADER_NAME, "x-ellmgate-client");
}

#[test]
fn an_engine_at_the_same_revision_accepts_the_desktop_header() {
    let identity = evaluate_client(
        &engine(ellmgate_product_version::API_REVISION),
        Some(&client_header()),
    );
    assert!(identity.is_ok_and(|client| client.client_type == ClientType::Desktop));
}

#[test]
fn an_older_engine_refuses_the_desktop_header_with_update_ellmgate() {
    let refused = evaluate_client(
        &engine(ellmgate_product_version::API_REVISION - 1),
        Some(&client_header()),
    );
    assert_eq!(refused, Err(HandshakeRefusal::EngineUpdateRequired));
}

#[test]
fn a_handshake_refusal_becomes_a_refusal_with_the_engine_text() {
    let engine_update = HandshakeRefusal::EngineUpdateRequired.to_error_response();
    let body = serde_json::to_string(&engine_update).unwrap_or_default();
    assert_eq!(
        classify(409, &body),
        Probe::Refused(String::from(ENGINE_UPDATE_MESSAGE))
    );
    let client_update = HandshakeRefusal::ClientApiUnsupported.to_error_response();
    let body = serde_json::to_string(&client_update).unwrap_or_default();
    assert_eq!(
        classify(409, &body),
        Probe::Refused(String::from(CLIENT_UPDATE_MESSAGE))
    );
}

#[test]
fn a_refusal_is_recognised_by_its_code_never_by_the_status_alone() {
    assert_eq!(classify(409, "not json"), Probe::NotReady);
    let conflict = r#"{"error":{"code":"conflict","message":"Conflict","status":409}}"#;
    assert_eq!(classify(409, conflict), Probe::NotReady);
}

#[test]
fn success_is_ready_and_anything_else_is_not() {
    assert!(classify(200, "").is_ready());
    assert!(classify(204, "").is_ready());
    assert_eq!(classify(401, ""), Probe::NotReady);
    assert_eq!(classify(503, ""), Probe::NotReady);
}

#[test]
fn every_engine_call_carries_the_desktop_header_and_a_fresh_uuid_v7_request_id() {
    use ellmgate_engine_api::request_id::{REQUEST_ID_HEADER, is_uuid_v7};
    let client = reqwest::Client::new();
    let id_of = |request: &reqwest::Request| {
        request
            .headers()
            .get(REQUEST_ID_HEADER)
            .and_then(|value| value.to_str().ok())
            .unwrap_or_default()
            .to_string()
    };
    let first = house(client.get("http://127.0.0.1:9/"))
        .build()
        .expect("request");
    let second = house(client.get("http://127.0.0.1:9/"))
        .build()
        .expect("request");
    assert_eq!(
        first
            .headers()
            .get(HEADER_NAME)
            .and_then(|value| value.to_str().ok()),
        Some(client_header().as_str())
    );
    assert!(is_uuid_v7(&id_of(&first)), "{}", id_of(&first));
    assert_ne!(id_of(&first), id_of(&second));
}
