use axum::http::StatusCode;
use ellmgate_engine_api::session_export::{
    SessionExportAudienceCandidates, SessionExportReceipt, SessionExportRevocation,
    SessionExportSummary,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::console::decode_reply;
use super::routes::list_from_reply;

fn exchange(text: &str) -> Value {
    let parsed: Value = serde_json::from_str(text).expect("exchange is JSON");
    parsed["response"]["body"].clone()
}

fn console_reply(data: &Value) -> Vec<u8> {
    serde_json::to_vec(&json!({ "data": data })).expect("reply encodes")
}

fn relayed<T: DeserializeOwned + Serialize>(enveloped: &Value) -> Value {
    let reply = decode_reply::<T>(StatusCode::OK, &console_reply(&enveloped["data"]))
        .expect("reply decodes");
    json!({ "data": serde_json::to_value(reply.data).expect("relay encodes") })
}

#[test]
fn the_console_list_is_relayed_as_a_typed_page() {
    let expected = exchange(include_str!(
        "../../../../../sdk/contract/v1/exchanges/listSessionExports.mine.json"
    ));
    let reply = decode_reply::<Vec<SessionExportSummary>>(
        StatusCode::OK,
        &console_reply(&expected["data"]),
    )
    .expect("list decodes");
    let page = serde_json::to_value(list_from_reply(reply)).expect("page encodes");
    assert_eq!(page, expected);
    assert_eq!(page["nextCursor"], Value::Null);
}

#[test]
fn a_console_cursor_is_passed_on() {
    let raw = serde_json::to_vec(&json!({ "data": [], "nextCursor": "b3BhcXVl" })).expect("raw");
    let reply = decode_reply::<Vec<SessionExportSummary>>(StatusCode::OK, &raw).expect("list");
    let page = serde_json::to_value(list_from_reply(reply)).expect("page encodes");
    assert_eq!(page, json!({ "data": [], "nextCursor": "b3BhcXVl" }));
}

#[test]
fn receipts_audiences_and_revocations_are_relayed_unchanged() {
    let receipt = exchange(include_str!(
        "../../../../../sdk/contract/v1/exchanges/createSessionExport.colleague.json"
    ));
    assert_eq!(relayed::<SessionExportReceipt>(&receipt), receipt);
    let audience = exchange(include_str!(
        "../../../../../sdk/contract/v1/exchanges/searchSessionExportAudience.query.json"
    ));
    assert_eq!(
        relayed::<SessionExportAudienceCandidates>(&audience),
        audience
    );
    let revocation = exchange(include_str!(
        "../../../../../sdk/contract/v1/exchanges/revokeSessionExport.basic.json"
    ));
    assert_eq!(relayed::<SessionExportRevocation>(&revocation), revocation);
}

#[test]
fn a_console_reply_that_breaks_the_contract_is_a_bad_gateway() {
    let untyped = [
        json!({ "exports": [] }),
        json!({ "data": { "revoked": true } }),
        json!({ "data": [{ "id": "7d1f2e3c-4b5a-4c6d-8e9f-0a1b2c3d4e5f" }] }),
    ];
    for body in untyped {
        let raw = serde_json::to_vec(&body).expect("raw");
        let error = decode_reply::<Vec<SessionExportSummary>>(StatusCode::OK, &raw)
            .expect_err("reply is refused");
        assert_eq!(error.status(), StatusCode::BAD_GATEWAY, "{body}");
        assert_eq!(
            error.code(),
            crate::api_errors::ErrorCode::ConsoleInvalidResponse,
            "{body}"
        );
    }
    let error = decode_reply::<SessionExportRevocation>(StatusCode::OK, b"not json")
        .expect_err("garbage is refused");
    assert_eq!(
        error.code(),
        crate::api_errors::ErrorCode::ConsoleInvalidResponse
    );
}

#[test]
fn a_console_refusal_keeps_its_code() {
    let raw =
        serde_json::to_vec(&json!({ "error": { "code": "not_found", "message": "Session export not found", "status": 404 } }))
            .expect("raw");
    let error =
        decode_reply::<SessionExportRevocation>(StatusCode::NOT_FOUND, &raw).expect_err("refusal");
    assert_eq!(error.status(), StatusCode::NOT_FOUND);
    assert_eq!(error.code(), crate::api_errors::ErrorCode::NotFound);
    assert_eq!(
        error.body()["error"]["details"]["resource"],
        "session_export"
    );
}
