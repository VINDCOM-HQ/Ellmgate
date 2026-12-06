use ellmgate_gateway_api::client_events::{
    CLIENT_EVENT_ROUTE_PATTERN, COMMUNITY_CLIENT_EVENT_ROUTES, ClientEventCode, ClientEventRoute,
    ClientEventsRequest, MAX_CLIENT_EVENT_ROUTE_CHARS, is_route_template,
};
use serde_json::{Value, json};

fn event(overrides: Value) -> Value {
    let mut base = json!({
        "code": "fetch_failed",
        "route": "/",
        "clientVersion": "0.1.0",
        "occurredAt": "2026-11-24T10:00:00Z",
    });
    if let (Some(target), Some(source)) = (base.as_object_mut(), overrides.as_object()) {
        for (key, value) in source {
            target.insert(key.clone(), value.clone());
        }
    }
    base
}

fn decodes(body: Value) -> bool {
    serde_json::from_value::<ClientEventsRequest>(body).is_ok()
}

#[test]
fn a_minimal_event_decodes() {
    assert!(decodes(json!({ "events": [event(json!({}))] })));
}

#[test]
fn the_batch_refuses_unknown_fields() {
    assert!(!decodes(
        json!({ "events": [event(json!({}))], "user": "x" })
    ));
}

#[test]
fn an_event_refuses_every_free_text_field() {
    for field in [
        "message", "stack", "url", "email", "prompt", "fileName", "token",
    ] {
        assert!(
            !decodes(json!({ "events": [event(json!({ field: "free text" }))] })),
            "{field} must be refused"
        );
    }
}

#[test]
fn the_code_is_a_closed_set() {
    assert!(!decodes(
        json!({ "events": [event(json!({ "code": "anything" }))] })
    ));
    for code in [
        ClientEventCode::SignInFailedClient,
        ClientEventCode::GatewayUnreachable,
        ClientEventCode::ProviderRefused,
        ClientEventCode::BoundaryError,
        ClientEventCode::BootstrapFailed,
        ClientEventCode::FetchFailed,
    ] {
        let wire = serde_json::to_value(code).unwrap_or(Value::Null);
        assert_eq!(wire, json!(code.as_str()));
    }
}

#[test]
fn the_route_is_a_template_never_a_raw_path() {
    for refused in [
        "/shared/0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e",
        "/?returnUrl=/x",
        "/login?email=a@b.c",
        "https://webui.example/",
        "/#token=abc",
        "/sessions/42",
        "/Login",
        "/login/",
        "//login",
        "/wiki/finance--roadmap",
        "/:",
        "/:1d",
        "/:page_slug",
        "login",
        "",
        "Other",
    ] {
        assert!(
            !decodes(json!({ "events": [event(json!({ "route": refused }))] })),
            "{refused} must be refused"
        );
        assert!(!is_route_template(refused), "{refused}");
    }
    let long = format!("/{}", "a".repeat(MAX_CLIENT_EVENT_ROUTE_CHARS));
    assert!(!is_route_template(&long));
    let longest = format!("/{}", "a".repeat(MAX_CLIENT_EVENT_ROUTE_CHARS - 1));
    assert!(is_route_template(&longest));
}

#[test]
fn every_community_route_and_other_round_trip_unchanged() {
    for route in COMMUNITY_CLIENT_EVENT_ROUTES
        .iter()
        .copied()
        .chain([ClientEventRoute::OTHER])
    {
        let parsed = ClientEventRoute::parse(route)
            .unwrap_or_else(|_| panic!("{route} is a route template"));
        assert_eq!(parsed.as_str(), route);
        assert_eq!(
            serde_json::to_value(&parsed).unwrap_or(Value::Null),
            json!(route)
        );
        assert!(decodes(
            json!({ "events": [event(json!({ "route": route }))] })
        ));
    }
    assert!(ClientEventRoute::other().is_other());
}

#[test]
fn the_community_routes_name_no_enterprise_page() {
    assert_eq!(
        COMMUNITY_CLIENT_EVENT_ROUTES,
        ["/", "/login", "/auth/callback", "/shared/:id"]
    );
}

#[test]
fn the_frozen_contract_names_the_route_shape_and_no_route_list() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("contract")
        .join("openapi.v1.json");
    let text = std::fs::read_to_string(&path).unwrap_or_default();
    let document: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    assert_eq!(
        document["components"]["schemas"]["ClientEventRoute"],
        json!({
            "type": "string",
            "maxLength": MAX_CLIENT_EVENT_ROUTE_CHARS,
            "pattern": CLIENT_EVENT_ROUTE_PATTERN,
        })
    );
}

#[test]
fn an_edition_route_template_has_the_shape_the_contract_accepts() {
    for template in ["/reports", "/reports/:reportId", "/team-reports"] {
        assert!(ClientEventRoute::parse(template).is_ok(), "{template}");
    }
}

#[test]
fn the_request_id_must_be_a_uuid() {
    assert!(!decodes(
        json!({ "events": [event(json!({ "requestId": "not-a-uuid" }))] })
    ));
    assert!(decodes(json!({ "events": [event(json!({
        "requestId": "0193a4f2-7c1e-7b3a-9d4e-5f6a7b8c9d0e"
    }))] })));
}

#[test]
fn the_occurrence_must_be_a_timestamp() {
    assert!(!decodes(
        json!({ "events": [event(json!({ "occurredAt": "yesterday" }))] })
    ));
}
