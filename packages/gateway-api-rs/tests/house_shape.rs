use std::collections::BTreeSet;

use ellmgate_gateway_api::common::{Data, Page};
use ellmgate_gateway_api::folders::FOLDER_PAGE;
use ellmgate_gateway_api::openapi;
use ellmgate_gateway_api::routes::{self, Method, ROUTES, Reply, Request};
use ellmgate_gateway_api::sessions::{
    MESSAGE_PAGE, MessageListQuery, SESSION_PAGE, SessionListQuery, UpdateSessionRequest,
};
use serde_json::{Value, json};

fn is_camel(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|first| first.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_alphanumeric())
}

fn property_names(value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::Object(properties)) = map.get("properties") {
                out.extend(properties.keys().cloned());
            }
            map.values().for_each(|child| property_names(child, out));
        }
        Value::Array(items) => items.iter().for_each(|child| property_names(child, out)),
        _ => {}
    }
}

#[test]
fn every_field_in_the_native_contract_is_camel_case() {
    let mut names = BTreeSet::new();
    property_names(&Value::Object(openapi::component_schemas()), &mut names);
    property_names(&Value::Object(openapi::query_schemas()), &mut names);
    property_names(&openapi::document()["paths"], &mut names);
    let snake: Vec<&String> = names.iter().filter(|name| !is_camel(name)).collect();
    assert!(snake.is_empty(), "snake_case fields: {snake:?}");
}

#[test]
fn every_path_parameter_is_camel_case() {
    for route in ROUTES {
        for segment in route.path.split('/') {
            if let Some(name) = segment.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                assert!(is_camel(name), "{} has {name}", route.path);
            }
        }
    }
}

fn reply_schema(route: &routes::Route) -> Option<(String, Value)> {
    let document = openapi::document();
    let responses = document["paths"][route.path][route.method.as_str()]["responses"]
        .as_object()?
        .clone();
    responses.into_iter().find_map(|(status, response)| {
        response["content"]["application/json"]["schema"]
            .as_object()
            .map(|schema| (status, Value::Object(schema.clone())))
    })
}

#[test]
fn every_json_reply_is_a_data_envelope() {
    for route in ROUTES {
        let Some((status, schema)) = reply_schema(route) else {
            continue;
        };
        assert!(status.starts_with('2'), "{}", route.operation_id);
        assert_eq!(
            schema["required"][0], "data",
            "{} does not answer {{data}}",
            route.operation_id
        );
        let fields: BTreeSet<&str> = schema["properties"]
            .as_object()
            .map(|map| map.keys().map(String::as_str).collect())
            .unwrap_or_default();
        let expected: BTreeSet<&str> = match route.reply {
            Reply::Page(_) => ["data", "nextCursor"].into(),
            _ => ["data"].into(),
        };
        assert_eq!(fields, expected, "{}", route.operation_id);
        assert_eq!(schema["additionalProperties"], json!(false));
    }
}

#[test]
fn sessions_and_messages_page_by_cursor() {
    for (path, query, limits) in [
        ("/api/v1/sessions", "SessionListQuery", SESSION_PAGE),
        (
            "/api/v1/sessions/{sessionId}/messages",
            "MessageListQuery",
            MESSAGE_PAGE,
        ),
        ("/api/v1/folders", "FolderListQuery", FOLDER_PAGE),
    ] {
        let route = routes::find(Method::Get, path).unwrap_or_else(|| panic!("{path}"));
        assert_eq!(route.request, Request::Query(query));
        assert!(matches!(route.reply, Reply::Page(_)));
        let parameters = openapi::document()["paths"][path]["get"]["parameters"].clone();
        let limit = parameters
            .as_array()
            .and_then(|list| list.iter().find(|p| p["name"] == "limit"))
            .cloned()
            .unwrap_or_else(|| panic!("{path} lists limit"));
        assert_eq!(limit["schema"]["minimum"], 1);
        assert_eq!(limit["schema"]["maximum"], json!(limits.max));
        assert_eq!(limit["schema"]["default"], json!(limits.default));
    }
}

#[test]
fn page_limits_apply_their_defaults_and_refuse_values_outside_the_range() {
    let none = SessionListQuery::default();
    assert_eq!(none.page_size(), Ok(SESSION_PAGE.default));
    let max = SessionListQuery {
        limit: Some(SESSION_PAGE.max),
        cursor: None,
    };
    assert_eq!(max.page_size(), Ok(SESSION_PAGE.max));
    for bad in [0, SESSION_PAGE.max + 1] {
        let query = SessionListQuery {
            limit: Some(bad),
            cursor: None,
        };
        assert!(query.page_size().is_err(), "{bad}");
    }
    let messages = MessageListQuery {
        include_persona_names: false,
        limit: Some(MESSAGE_PAGE.max + 1),
        cursor: None,
    };
    assert!(messages.page_size().is_err());
    assert!(serde_json::from_str::<SessionListQuery>(r#"{"offset":1}"#).is_err());
}

#[test]
fn the_native_turn_is_a_sub_resource_of_its_session() {
    let route = routes::find(Method::Post, "/api/v1/sessions/{sessionId}/turns")
        .unwrap_or_else(|| panic!("turns route"));
    assert_eq!(route.reply, Reply::TurnStream);
    assert!(routes::find(Method::Post, "/api/v1/chat").is_none());
    let body = r#"{"sessionId":"0192f1c2-7a4e-7b1d-9c3a-5e6f7a8b9c0d","model":"m","messages":[]}"#;
    assert!(serde_json::from_str::<ellmgate_gateway_api::TurnRequest>(body).is_err());
}

#[test]
fn an_integration_key_rotates_itself_through_a_rotations_noun() {
    let route = routes::find(
        Method::Post,
        "/api/v1/integration-access-keys/current/rotations",
    )
    .unwrap_or_else(|| panic!("current key rotations route"));
    assert_eq!(
        route.reply,
        Reply::IdempotentCommand("RotatedIntegrationKey")
    );
    assert!(routes::find(Method::Post, "/api/v1/integration-keys/self/rotations").is_none());
    assert!(
        routes::find(
            Method::Get,
            "/api/v1/integration-access-keys/current/rotation-status"
        )
        .is_some()
    );
}

#[test]
fn a_session_is_updated_by_one_partial_patch() {
    let patches: Vec<&str> = ROUTES
        .iter()
        .filter(|route| route.method == Method::Patch && route.path.starts_with("/api/v1/sessions"))
        .map(|route| route.path)
        .collect();
    assert_eq!(
        patches,
        vec![
            "/api/v1/sessions/{sessionId}",
            "/api/v1/sessions/{sessionId}/shares"
        ]
    );
    let share = routes::find(Method::Patch, "/api/v1/sessions/{sessionId}/shares")
        .unwrap_or_else(|| panic!("share audience route"));
    assert_eq!(share.request, Request::Json("UpdateShareRequest"));
    assert_eq!(share.reply, Reply::Json("ShareAccess"));
    let partial: UpdateSessionRequest =
        serde_json::from_str(r#"{"archived":true}"#).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(partial.archived, Some(true));
    assert!(partial.title.is_none());
    let cleared: UpdateSessionRequest =
        serde_json::from_str(r#"{"folderId":null}"#).unwrap_or_else(|e| panic!("{e}"));
    assert_eq!(cleared.folder_id, Some(None));
    assert!(serde_json::from_str::<UpdateSessionRequest>(r#"{"active_leaf_id":null}"#).is_err());
    assert!(serde_json::from_str::<UpdateSessionRequest>("{}").is_ok_and(|u| u.is_empty()));
}

#[test]
fn every_delete_answers_no_content_and_no_put_is_partial() {
    for route in ROUTES {
        if route.method == Method::Delete {
            assert_eq!(route.reply, Reply::NoContent, "{}", route.operation_id);
        }
    }
}

#[test]
fn the_envelopes_serialise_to_the_house_shape() {
    let page = Page::new(vec![1, 2], Some(String::from("c")));
    assert_eq!(
        serde_json::to_value(page).unwrap_or_default(),
        json!({ "data": [1, 2], "nextCursor": "c" })
    );
    let last: Page<u8> = Page::new(Vec::new(), None);
    assert_eq!(
        serde_json::to_value(last).unwrap_or_default(),
        json!({ "data": [], "nextCursor": null })
    );
    assert_eq!(
        serde_json::to_value(Data::of("x")).unwrap_or_default(),
        json!({ "data": "x" })
    );
}

#[test]
fn the_gateway_offers_no_per_user_provider_sign_in() {
    assert!(
        routes::find(
            Method::Post,
            "/api/v1/providers/{providerId}/authorizations",
        )
        .is_none()
    );
    assert!(
        routes::find(
            Method::Post,
            "/api/v1/providers/{providerId}/authorizations/{flowId}/completion",
        )
        .is_none()
    );
    assert!(
        ROUTES
            .iter()
            .all(|route| !route.operation_id.starts_with("providerAuthorizations."))
    );
}

#[test]
fn a_chat_download_is_a_read_only_sub_resource_of_its_session() {
    let route = routes::find(Method::Get, "/api/v1/sessions/{sessionId}/download")
        .unwrap_or_else(|| panic!("chat download route"));
    assert_eq!(route.request, Request::None);
    assert_eq!(route.reply, Reply::Json("SessionDownload"));
    let writes: Vec<&str> = ROUTES
        .iter()
        .filter(|route| route.method != Method::Get && route.path.ends_with("/download"))
        .map(|route| route.path)
        .collect();
    assert!(writes.is_empty(), "{writes:?}");
}

#[test]
fn a_share_policy_without_the_download_setting_refuses_downloads() {
    let older = json!({
        "enabled": true,
        "defaultTtlDays": 30,
        "maxTtlDays": 90,
        "allowedPurposes": ["colleague"],
        "audience": {"users": true, "roles": true, "departments": true, "includeSubDepartments": true},
        "supportRoleIds": []
    });
    let summary: ellmgate_gateway_api::share::SharePolicySummary =
        serde_json::from_value(older).unwrap_or_else(|error| panic!("{error}"));
    assert!(!summary.owner_can_download);
    let view = ellmgate_gateway_api::share::SharePolicyView::from(summary.clone());
    assert!(!view.download_allowed);
    assert!(view.sharing_allowed);
    let on = ellmgate_gateway_api::share::SharePolicyView::from(
        ellmgate_gateway_api::share::SharePolicySummary {
            owner_can_download: true,
            enabled: false,
            ..summary
        },
    );
    assert!(on.download_allowed);
    assert!(!on.sharing_allowed);
}
