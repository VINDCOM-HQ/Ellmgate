use axum::http::StatusCode;
use axum::response::IntoResponse;

use super::*;
use crate::ids::{TenantId, UserId};

fn authed() -> AuthedUser {
    AuthedUser::for_test(TenantId::new(Uuid::new_v4()), UserId::new(Uuid::new_v4()))
}

fn db() -> Db {
    Db::connect_lazy_for_tests("postgres://unused@127.0.0.1:1/unused_test")
        .unwrap_or_else(|error| panic!("lazy db: {error}"))
}

fn admin() -> Arc<dyn AdminClient> {
    Arc::new(crate::test_support::fake_admin::FakeAdmin::default())
}

async fn refusal(response: axum::response::Response) -> (StatusCode, serde_json::Value) {
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 64 * 1024)
        .await
        .unwrap_or_else(|error| panic!("body: {error}"));
    let body = serde_json::from_slice(&bytes).unwrap_or_else(|error| panic!("json: {error}"));
    (status, body)
}

fn body(raw: serde_json::Value) -> SetSessionMemoryConsentRequest {
    serde_json::from_value(raw).unwrap_or_else(|error| panic!("consent body: {error}"))
}

#[test]
fn the_community_edition_installs_no_wiki_extension() {
    assert!(crate::extensions::community().wiki.is_none());
    assert!(crate::extensions::current().wiki.is_none());
}

#[tokio::test]
async fn setting_memory_consent_in_community_needs_the_enterprise_edition() {
    let response = set_memory_consent(
        authed(),
        State(db()),
        State(admin()),
        Path(Uuid::new_v4()),
        Json(body(serde_json::json!({ "memoryAllowed": true }))),
    )
    .await
    .into_response();
    let (status, body) = refusal(response).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "license_required");
}

#[tokio::test]
async fn a_named_destination_never_reaches_past_the_community_refusal() {
    let response = set_memory_consent(
        authed(),
        State(db()),
        State(admin()),
        Path(Uuid::new_v4()),
        Json(body(serde_json::json!({
            "memoryAllowed": true,
            "destinationDepartmentId": "finance",
            "destinationTeamId": "platform",
        }))),
    )
    .await
    .into_response();
    let (status, body) = refusal(response).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "license_required");
}

#[tokio::test]
async fn reading_memory_consent_in_community_needs_the_enterprise_edition() {
    let response = get_memory_consent(authed(), State(db()), State(admin()), Path(Uuid::new_v4()))
        .await
        .into_response();
    let (status, body) = refusal(response).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["error"]["code"], "license_required");
}

#[test]
fn the_community_refusal_names_the_enterprise_edition_before_any_extension_call() {
    match installed_wiki() {
        Err(GatewayError::Forbidden(ForbiddenReason::EnterpriseEditionRequired)) => {}
        Err(other) => panic!("unexpected refusal: {other:?}"),
        Ok(_) => panic!("the Community edition must not install a wiki extension"),
    }
}
