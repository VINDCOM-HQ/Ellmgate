use super::*;

macro_rules! exchange {
    ($name:literal) => {
        response_body(include_str!(concat!(
            "../../../../sdk/contract/v1/exchanges/",
            $name
        )))
    };
}

fn response_body(text: &str) -> serde_json::Value {
    let exchange: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
    let body = exchange["response"]["body"].clone();
    match body.get("nextCursor") {
        Some(_) => body,
        None => body["data"].clone(),
    }
}

fn decode<T: DeserializeOwned>(body: serde_json::Value) -> T {
    serde_json::from_value(body).unwrap_or_else(|error| panic!("recorded body: {error}"))
}

#[test]
fn the_recorded_policy_reply_is_typed() {
    let reply: SessionExportPolicyStatus = decode(exchange!("getSessionExportPolicy.enabled.json"));
    assert!(reply.policy.enabled);
    assert_eq!(
        reply.policy.allowed_purposes,
        vec![ExportPurpose::Colleague, ExportPurpose::Support]
    );
}

#[test]
fn the_recorded_preview_is_typed() {
    let preview: SessionExportPreview = decode(exchange!("previewSessionExport.desktop.json"));
    assert_eq!(preview.preview_id.len(), 32);
    assert!(matches!(
        preview.tool_output,
        ToolOutputMode::Truncated | ToolOutputMode::None
    ));
}

#[test]
fn a_share_request_serialises_to_the_contract_shape() {
    let request = CreateSessionExportRequest {
        preview_id: String::from("0123456789abcdef0123456789abcdef"),
        purpose: Some(ExportPurpose::Colleague),
        ttl_days: Some(14),
        audience: Some(view_audience(
            vec![String::from("0f8fad5b-d9cb-469f-a165-70867728950e")],
            Vec::new(),
            vec![DepartmentAudience {
                id: String::from("c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f"),
                include_sub_departments: true,
            }],
        )),
    };
    assert_eq!(
        serde_json::to_value(&request).unwrap_or_default(),
        serde_json::json!({
            "previewId": "0123456789abcdef0123456789abcdef",
            "purpose": "colleague",
            "ttlDays": 14,
            "audience": {
                "users": ["0f8fad5b-d9cb-469f-a165-70867728950e"],
                "roles": [],
                "departments": [{ "id": "c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f", "includeSubDepartments": true }],
                "access": "view"
            }
        })
    );
}

#[test]
fn the_recorded_receipt_list_audience_and_revocation_are_typed() {
    let receipt: SessionExportReceipt = decode(exchange!("createSessionExport.colleague.json"));
    assert!(!receipt.replayed);
    let list: SessionExportList = decode(exchange!("listSessionExports.mine.json"));
    assert_eq!(list.next_cursor, None);
    let summary = list.data.first().unwrap_or_else(|| panic!("one export"));
    assert_eq!(summary.status, SessionExportStatus::Live);
    assert_eq!(summary.permissions.via, Some(SessionExportAccessVia::Owner));
    assert_eq!(
        summary.owner.as_ref().map(owner_label).as_deref(),
        Some("Alex Smith")
    );
    assert_eq!(display_title(summary), "Fix the parser");
    let audience: SessionExportAudienceCandidates =
        decode(exchange!("searchSessionExportAudience.query.json"));
    assert_eq!(audience.departments[0].code, "PLT");
    assert_eq!(audience_user_label(&audience.users[0]), "Alice Ng");
    let revocation: SessionExportRevocation = decode(exchange!("revokeSessionExport.basic.json"));
    assert!(revocation.revoked);
}

#[test]
fn a_list_that_breaks_the_contract_is_refused() {
    let list = exchange!("listSessionExports.mine.json");
    assert!(
        serde_json::from_value::<SessionExportList>(serde_json::json!({ "exports": [] })).is_err()
    );
    let mut unknown = list.clone();
    unknown["data"][0]["status"] = serde_json::json!("purged");
    assert!(serde_json::from_value::<SessionExportList>(unknown).is_err());
}

#[test]
fn labels_fall_back_when_names_are_blank() {
    let owner = SessionExportOwner {
        id: String::from("u1"),
        email: String::from("alex@example.com"),
        display_name: String::from("  "),
    };
    assert_eq!(owner_label(&owner), "alex@example.com");
    let list: SessionExportList = decode(exchange!("listSessionExports.mine.json"));
    let untitled = SessionExportSummary {
        title: String::new(),
        ..list.data[0].clone()
    };
    assert_eq!(display_title(&untitled), "Untitled session");
    assert_eq!(ExportPurpose::Support.as_str(), "support");
    assert_eq!(SessionExportStatus::Revoked.label(), "revoked");
}

#[test]
fn a_share_request_never_asks_for_import_access() {
    assert!(serde_json::from_value::<ExportAccess>(serde_json::json!("view_import")).is_err());
    let audience = view_audience(Vec::new(), Vec::new(), Vec::new());
    assert_eq!(
        serde_json::to_value(audience).unwrap_or_default()["access"],
        "view"
    );
}

#[test]
fn error_envelopes_map_to_user_messages() {
    let disabled = SessionExportError::from_body(
        403,
        br#"{"error":{"code":"session_exports_disabled","message":"disabled","status":403}}"#,
    );
    assert!(disabled.is_disabled());
    assert_eq!(disabled.user_message(), EXPORTS_DISABLED_MESSAGE);
    let blocked = SessionExportError::from_body(
        422,
        br#"{"error":{"code":"secret_blocked","message":"x","status":422}}"#,
    );
    assert!(blocked.user_message().contains("secrets"));
    let garbage = SessionExportError::from_body(500, b"not json");
    assert_eq!(garbage.user_message(), "Request failed (status 500)");
}

#[test]
fn audience_queries_are_clamped_to_one_hundred_chars() {
    let long = "a".repeat(150);
    assert_eq!(clamp_audience_query(&long).chars().count(), 100);
    assert_eq!(clamp_audience_query("  alex  "), "alex");
}

use crate::test_http::within;

async fn serve_once(status: u16, body: &'static str) -> (String, tokio::task::JoinHandle<String>) {
    crate::test_http::one_shot(status, "", body).await
}

#[tokio::test]
async fn the_list_reply_is_read_as_a_cursor_page() {
    let (base, request) = serve_once(200, r#"{"data":[],"nextCursor":null}"#).await;
    let listed = within(Client::new(base).list_session_exports(ExportScope::Mine)).await;
    let request = within(request).await.unwrap_or_default();
    assert!(listed.is_ok_and(|page| page.data.is_empty() && page.next_cursor.is_none()));
    assert!(
        request.starts_with("GET /api/v1/session-exports?scope=mine "),
        "{request}"
    );
}

#[tokio::test]
async fn an_engine_refusal_keeps_its_status_and_code() {
    let (base, request) = serve_once(
        404,
        r#"{"error":{"code":"not_found","message":"missing","status":404}}"#,
    )
    .await;
    let result = within(Client::new(base).revoke_session_export("x")).await;
    let _ = within(request).await;
    assert!(result.is_err_and(|error| error.status == 404 && error.code == "not_found"));
}
