use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

use ellmgate_gateway_api::openapi::{
    self, QUERY_SCHEMAS, REPLY_SCHEMAS, REQUEST_SCHEMAS, TURN_EVENT_SCHEMA,
};
use ellmgate_gateway_api::routes::{ROUTES, Reply, Request};
use ellmgate_gateway_api::turn_events::{TurnEvent, TurnEventDecodeError};
use serde_json::Value;

const WRITE_ENV: &str = "ELLMGATE_WRITE_GATEWAY_OPENAPI";

fn crate_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn contract_path() -> PathBuf {
    crate_dir().join("contract").join("openapi.v1.json")
}

fn read(path: &Path) -> String {
    std::fs::read_to_string(path)
        .unwrap_or_else(|error| panic!("{} is unreadable: {error}", path.display()))
}

#[test]
fn the_frozen_document_matches_the_dto_crate() {
    let generated = openapi::document_text();
    let path = contract_path();
    if std::env::var(WRITE_ENV).as_deref() == Ok("1") {
        std::fs::write(&path, &generated).expect("write the gateway OpenAPI document");
    }
    assert_eq!(
        read(&path),
        generated,
        "contract/openapi.v1.json is stale: run `{WRITE_ENV}=1 cargo test --test contract` in packages/gateway-api-rs"
    );
}

#[test]
fn every_route_names_a_registered_schema_in_the_right_direction() {
    let requests: BTreeSet<&str> = REQUEST_SCHEMAS.iter().copied().collect();
    let replies: BTreeSet<&str> = REPLY_SCHEMAS.iter().copied().collect();
    for route in ROUTES {
        if let Request::Json(name) | Request::OptionalJson(name) = route.request {
            assert!(
                requests.contains(name),
                "{} sends unregistered request {name}",
                route.operation_id
            );
        }
        if let Request::Query(name) = route.request {
            assert!(
                QUERY_SCHEMAS.contains(&name),
                "{} reads unregistered query {name}",
                route.operation_id
            );
        }
        let reply = match route.reply {
            Reply::Json(name)
            | Reply::List(name)
            | Reply::Page(name)
            | Reply::Created(name)
            | Reply::IdempotentCreated(name)
            | Reply::IdempotentCommand(name)
            | Reply::Accepted(name) => Some(name),
            Reply::TurnStream => Some(TURN_EVENT_SCHEMA),
            Reply::NoContent | Reply::Attachment => None,
        };
        if let Some(name) = reply {
            assert!(
                replies.contains(name),
                "{} answers unregistered reply {name}",
                route.operation_id
            );
        }
    }
}

#[test]
fn request_and_reply_schemas_never_disagree_on_a_shared_definition() {
    assert!(openapi::try_component_schemas().is_ok());
}

#[test]
fn routes_are_unique_and_operation_ids_are_unique() {
    let mut keys = BTreeSet::new();
    let mut ids = BTreeSet::new();
    for route in ROUTES {
        assert!(
            keys.insert((route.method.as_str(), route.path)),
            "{} {} listed twice",
            route.method.as_str(),
            route.path
        );
        assert!(
            ids.insert(route.operation_id),
            "{} listed twice",
            route.operation_id
        );
        assert!(
            route.path.starts_with("/api/v1/"),
            "{} is outside the native family",
            route.path
        );
    }
}

fn collect_refs(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(target)) = map.get("$ref")
                && let Some(name) = target.strip_prefix("#/components/schemas/")
            {
                out.push(name.to_string());
            }
            map.values().for_each(|child| collect_refs(child, out));
        }
        Value::Array(items) => items.iter().for_each(|child| collect_refs(child, out)),
        _ => {}
    }
}

#[test]
fn every_component_schema_is_reachable_from_a_route() {
    let document = openapi::document();
    let schemas = document["components"]["schemas"]
        .as_object()
        .expect("components.schemas");
    let mut pending = Vec::new();
    collect_refs(&document["paths"], &mut pending);
    let mut reachable = BTreeSet::new();
    while let Some(name) = pending.pop() {
        if reachable.insert(name.clone()) {
            let schema = schemas
                .get(&name)
                .unwrap_or_else(|| panic!("{name} is referenced but not defined"));
            collect_refs(schema, &mut pending);
        }
    }
    let all: BTreeSet<String> = schemas.keys().cloned().collect();
    assert_eq!(reachable, all);
}

fn turn_event_variants(document: &Value) -> BTreeSet<String> {
    document["components"]["schemas"][TURN_EVENT_SCHEMA]["oneOf"]
        .as_array()
        .unwrap_or_else(|| panic!("TurnEvent is a oneOf"))
        .iter()
        .map(|variant| {
            variant["properties"]["event"]["const"]
                .as_str()
                .unwrap_or_else(|| panic!("each TurnEvent variant has a constant event name"))
                .to_string()
        })
        .collect()
}

#[test]
fn the_turn_event_schema_lists_exactly_the_event_names() {
    let document = openapi::document();
    let names: BTreeSet<String> = TurnEvent::NAMES
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    assert_eq!(turn_event_variants(&document), names);
    let listed: BTreeSet<String> = document["x-ellmgate-turn-events"]
        .as_array()
        .expect("x-ellmgate-turn-events")
        .iter()
        .filter_map(Value::as_str)
        .map(str::to_string)
        .collect();
    assert_eq!(listed, names);
}

fn fixtures() -> Vec<(String, Value)> {
    let dir = crate_dir().join("contract").join("fixtures");
    let mut entries: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|error| panic!("contract/fixtures: {error}"))
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    entries.sort();
    entries
        .into_iter()
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or_else(|| panic!("fixture name"))
                .to_string();
            let value: Value = serde_json::from_str(&read(&path))
                .unwrap_or_else(|error| panic!("{}: {error}", path.display()));
            (name, value)
        })
        .collect()
}

#[test]
fn every_turn_event_has_a_round_trip_fixture() {
    let mut seen = BTreeSet::new();
    for (name, value) in fixtures() {
        if !name.starts_with("TurnEvent.") {
            continue;
        }
        let event = value["event"].as_str().expect("fixture event").to_string();
        let data = serde_json::to_string(&value["data"]).expect("fixture data");
        let decoded =
            TurnEvent::decode(&event, &data).unwrap_or_else(|error| panic!("{name}: {error}"));
        assert_eq!(decoded.name(), event, "{name}");
        let encoded: Value =
            serde_json::from_str(&decoded.data_json().expect("encode")).expect("json");
        assert_eq!(
            encoded, value["data"],
            "{name} does not survive a round trip"
        );
        seen.insert(event);
    }
    let names: BTreeSet<String> = TurnEvent::NAMES
        .iter()
        .map(|name| (*name).to_string())
        .collect();
    assert_eq!(seen, names, "every turn event needs a fixture");
}

#[test]
fn notice_events_are_named_warned_and_never_a_failure_or_terminal_event() {
    assert_eq!(TurnEvent::NOTICE_SUFFIX, ".warned");
    assert!(TurnEvent::is_notice("turn.budget.warned"));
    assert!(TurnEvent::is_notice("turn.quota.warned"));
    assert!(TurnEvent::is_notice("session.retention.warned"));
    for name in [
        "turn.failed",
        "turn.budget.failed",
        "subagent.failed",
        "turn.finished",
        "turn.text.appended",
        "warned",
        ".warned",
        "turn..warned",
        "turn.budget.warned.failed",
        "TURN.BUDGET.WARNED",
    ] {
        assert!(!TurnEvent::is_notice(name), "{name}");
    }
    let notices: Vec<&str> = TurnEvent::NAMES
        .iter()
        .copied()
        .filter(|name| TurnEvent::is_notice(name))
        .collect();
    assert_eq!(notices, vec!["turn.budget.warned"]);
    for name in TurnEvent::TERMINAL_NAMES {
        assert!(!TurnEvent::is_notice(name), "{name}");
    }
}

#[test]
fn a_budget_warning_decodes_its_closed_fields() {
    let warned = TurnEvent::decode(
        "turn.budget.warned",
        r#"{"scope":"tenant","period":"daily","limit":"tokens","periodStart":"2026-11-28T00:00:00.000Z"}"#,
    );
    assert!(matches!(warned, Ok(TurnEvent::BudgetWarning(_))));
    for bad in [
        r#"{"scope":"project","period":"daily","limit":"tokens","periodStart":"2026-11-28T00:00:00Z"}"#,
        r#"{"scope":"tenant","period":"weekly","limit":"tokens","periodStart":"2026-11-28T00:00:00Z"}"#,
        r#"{"scope":"tenant","period":"daily","limit":"seats","periodStart":"2026-11-28T00:00:00Z"}"#,
        r#"{"scope":"tenant","period":"daily","limit":"tokens","periodStart":"yesterday"}"#,
        r#"{"scope":"tenant","period":"daily","limit":"tokens"}"#,
        r#"{"scope":"tenant","period":"daily","limit":"tokens","periodStart":"2026-11-28T00:00:00Z","policyId":"x"}"#,
    ] {
        assert!(
            matches!(
                TurnEvent::decode("turn.budget.warned", bad),
                Err(TurnEventDecodeError::InvalidData(_))
            ),
            "{bad}"
        );
    }
}

#[test]
fn the_contract_names_the_notice_suffix() {
    let document = openapi::document();
    assert_eq!(
        document["x-ellmgate-turn-notice-suffix"].as_str(),
        Some(TurnEvent::NOTICE_SUFFIX)
    );
}

#[test]
fn the_terminal_events_are_the_finished_and_failed_events() {
    let finished = TurnEvent::decode("turn.finished", r#"{"finishReason":"stop"}"#);
    let failed = TurnEvent::decode("turn.failed", r#"{"code":"turn_failed","message":"x"}"#);
    assert!(matches!(finished, Ok(TurnEvent::Done(_))));
    assert!(
        TurnEvent::decode(
            "turn.finished",
            r#"{"finishReason":"stop","assistantMessageId":"not-an-id"}"#
        )
        .is_err()
    );
    assert!(matches!(failed, Ok(TurnEvent::Error(_))));
    assert!(TurnEvent::decode("turn.failed", r#"{"message":"x"}"#).is_err());
    assert!(
        TurnEvent::decode(
            "turn.failed",
            r#"{"code":"provider error: boom","message":"x"}"#
        )
        .is_err()
    );
    for name in TurnEvent::TERMINAL_NAMES {
        assert!(TurnEvent::is_known(name), "{name}");
        assert!(TurnEvent::is_terminal(name), "{name}");
    }
    assert!(!TurnEvent::is_terminal("turn.text.appended"));
}

#[test]
fn every_contract_object_is_closed() {
    let spec: serde_json::Value =
        serde_json::from_str(&read(&contract_path())).unwrap_or_else(|error| panic!("{error}"));
    let open: Vec<String> = spec["components"]["schemas"]
        .as_object()
        .map(|schemas| {
            schemas
                .iter()
                .flat_map(|(name, schema)| open_objects(name, schema))
                .collect()
        })
        .unwrap_or_default();
    assert!(
        open.is_empty(),
        "open objects in the gateway contract: {open:?}"
    );
}

fn open_objects(path: &str, schema: &serde_json::Value) -> Vec<String> {
    let own = (schema.get("type") == Some(&serde_json::json!("object"))
        && schema.get("properties").is_some()
        && schema.get("additionalProperties") != Some(&serde_json::json!(false)))
    .then(|| path.to_string());
    let nested = match schema {
        serde_json::Value::Object(map) => map
            .iter()
            .flat_map(|(key, value)| open_objects(&format!("{path}.{key}"), value))
            .collect(),
        serde_json::Value::Array(items) => items
            .iter()
            .enumerate()
            .flat_map(|(index, value)| open_objects(&format!("{path}[{index}]"), value))
            .collect(),
        _ => Vec::new(),
    };
    own.into_iter().chain(nested).collect()
}

#[test]
fn an_unknown_event_or_a_malformed_payload_is_refused() {
    assert!(matches!(
        TurnEvent::decode("message", "{}"),
        Err(TurnEventDecodeError::UnknownEvent(_))
    ));
    assert!(matches!(
        TurnEvent::decode("turn.text.appended", r#"{"content":1}"#),
        Err(TurnEventDecodeError::InvalidData(_))
    ));
    assert!(matches!(
        TurnEvent::decode("turn.text.appended", r#"{"content":"x","added":true}"#),
        Err(TurnEventDecodeError::InvalidData(_))
    ));
    assert!(matches!(
        TurnEvent::decode("turn.finished", "not json"),
        Err(TurnEventDecodeError::InvalidData(_))
    ));
    for retired in [
        "done",
        "error",
        "delta",
        "reasoning",
        "tool_call",
        "usage",
        "rate_limit",
        "compaction",
        "provider_retry",
        "tool_start",
        "tool_end",
        "subagent_start",
        "subagent_delta",
        "subagent_done",
        "subagent_error",
    ] {
        assert!(matches!(
            TurnEvent::decode(retired, "{}"),
            Err(TurnEventDecodeError::UnknownEvent(_))
        ));
    }
}

macro_rules! round_trip {
    ($($prefix:literal => $ty:ty),+ $(,)?) => {
        fn round_trip(name: &str, value: &Value) -> Option<Value> {
            $(
                if name.starts_with(concat!($prefix, ".")) {
                    let decoded: $ty = serde_json::from_value(value.clone())
                        .unwrap_or_else(|error| panic!("{name}: {error}"));
                    return Some(serde_json::to_value(decoded).expect("encode"));
                }
            )+
            None
        }
    };
}

round_trip! {
    "TurnRequest" => ellmgate_gateway_api::turn::TurnRequest,
    "RetryTurnRequest" => ellmgate_gateway_api::turn::RetryTurnRequest,
    "EditTurnRequest" => ellmgate_gateway_api::turn::EditTurnRequest,
    "SessionSummary" => ellmgate_gateway_api::sessions::SessionSummary,
    "MessageView" => ellmgate_gateway_api::sessions::MessageView,
    "SessionDownload" => ellmgate_gateway_api::sessions::SessionDownload,
    "FolderView" => ellmgate_gateway_api::folders::FolderView,
    "ChatProvider" => ellmgate_gateway_api::providers::ChatProvider,
    "SelectablePersona" => ellmgate_gateway_api::personas::SelectablePersona,
    "SealedContentReport" => ellmgate_gateway_api::sealed_content::SealedContentReport,
    "SealedTitle" => ellmgate_gateway_api::sealed_content::SealedTitle,
    "McpInventoryPayload" => ellmgate_gateway_api::mcp::McpInventoryPayload,
    "McpToolCallRequest" => ellmgate_gateway_api::mcp::McpToolCallRequest,
    "McpCallPayload" => ellmgate_gateway_api::mcp::McpCallPayload,
    "McpCredentialStatus" => ellmgate_gateway_api::mcp::McpCredentialStatus,
    "BeginAuthorizationResult" => ellmgate_gateway_api::mcp::BeginAuthorizationResult,
    "AuthorizationStatusPayload" => ellmgate_gateway_api::mcp::AuthorizationStatusPayload,
    "CreateShareRequest" => ellmgate_gateway_api::share::CreateShareRequest,
    "ShareInfo" => ellmgate_gateway_api::share::ShareInfo,
    "SharedView" => ellmgate_gateway_api::share::SharedView,
    "SharedMessage" => ellmgate_gateway_api::share::SharedMessage,
    "ShareAudienceResponse" => ellmgate_gateway_api::share::ShareAudienceResponse,
    "ShareAccess" => ellmgate_gateway_api::share::ShareAccess,
    "SharePolicyView" => ellmgate_gateway_api::share::SharePolicyView,
    "UpdateShareRequest" => ellmgate_gateway_api::share::UpdateShareRequest,
    "ClientEventsRequest" => ellmgate_gateway_api::client_events::ClientEventsRequest,
    "ClientEventsAccepted" => ellmgate_gateway_api::client_events::ClientEventsAccepted,
    "WebSearchRequest" => ellmgate_gateway_api::web::WebSearchRequest,
    "WebSearchResponse" => ellmgate_gateway_api::web::WebSearchResponse,
    "WebFetchRequest" => ellmgate_gateway_api::web::WebFetchRequest,
    "WebFetchResponse" => ellmgate_gateway_api::web::WebFetchResponse,
    "WebClientEventsRequest" => ellmgate_gateway_api::web::WebClientEventsRequest,
    "WebClientEventsAccepted" => ellmgate_gateway_api::web::WebClientEventsAccepted,
    "WikiSectionSummary" => ellmgate_gateway_api::wiki::WikiSectionSummary,
    "WikiRetrieval" => ellmgate_gateway_api::wiki::WikiRetrieval,
    "SessionMemoryConsentView" => ellmgate_gateway_api::wiki::SessionMemoryConsentView,
    "SetSessionMemoryConsentRequest" => ellmgate_gateway_api::wiki::SetSessionMemoryConsentRequest,
    "ToolApprovalDecision" => ellmgate_gateway_api::approvals::ToolApprovalDecision,
}

#[test]
fn every_dto_fixture_survives_a_round_trip() {
    let mut checked = 0;
    for (name, value) in fixtures() {
        if name.starts_with("TurnEvent.") {
            continue;
        }
        let encoded = round_trip(&name, &value).unwrap_or_else(|| panic!("{name} has no DTO"));
        assert_eq!(encoded, value, "{name} does not survive a round trip");
        checked += 1;
    }
    assert!(checked > 0);
}

#[test]
fn every_query_route_lists_its_query_parameters() {
    let document = openapi::document();
    for route in ROUTES {
        let Request::Query(name) = route.request else {
            continue;
        };
        let fields: BTreeSet<String> = openapi::query_schemas()[name]["properties"]
            .as_object()
            .unwrap_or_else(|| panic!("{name} has properties"))
            .keys()
            .cloned()
            .collect();
        let listed: BTreeSet<String> =
            document["paths"][route.path][route.method.as_str()]["parameters"]
                .as_array()
                .unwrap_or_else(|| panic!("{} lists parameters", route.operation_id))
                .iter()
                .filter(|parameter| parameter["in"] == "query")
                .filter_map(|parameter| parameter["name"].as_str().map(str::to_string))
                .collect();
        assert_eq!(listed, fields, "{}", route.operation_id);
        assert!(document["paths"][route.path][route.method.as_str()]["requestBody"].is_null());
    }
}

#[test]
fn each_mcp_server_path_parameter_names_what_it_carries() {
    let document = openapi::document();
    for (path, method, name) in [
        (
            "/api/v1/mcp-servers/{serverId}/credential",
            "delete",
            "serverId",
        ),
        (
            "/api/v1/mcp-servers/{serverName}/tool-calls",
            "post",
            "serverName",
        ),
        (
            "/api/v1/mcp-servers/{serverName}/authorizations",
            "post",
            "serverName",
        ),
    ] {
        let parameter = &document["paths"][path][method]["parameters"][0];
        assert_eq!(parameter["name"], name, "{path}");
        assert_eq!(
            parameter["schema"],
            serde_json::json!({ "type": "string" }),
            "{path}"
        );
    }
    assert!(
        document["paths"]["/api/v1/mcp-servers/{serverName}/credential"].is_null(),
        "the credential is named by the server id"
    );
}

#[test]
fn the_web_access_events_route_answers_accepted_and_replays_200() {
    let document = openapi::document();
    let responses = &document["paths"]["/api/v1/web-access-events"]["post"]["responses"];
    assert!(responses["202"].is_object());
    assert!(responses["200"].is_object());
    assert!(responses["409"].is_object());
}

#[test]
fn every_native_path_is_a_noun_and_no_literal_sits_beside_an_id() {
    let refused = [
        "summarize",
        "execute",
        "purge",
        "reseal-title",
        "search",
        "fetch",
        "call",
        "self",
        "share",
        "shared",
        "mcp",
        "web",
        "connections",
        "rotation-due",
    ];
    for route in ROUTES {
        for segment in route.path.split('/') {
            assert!(
                !refused.contains(&segment),
                "{} keeps the segment {segment}",
                route.path
            );
        }
    }
}

#[test]
fn creating_and_charging_posts_accept_an_optional_idempotency_key() {
    let document = openapi::document();
    for route in ROUTES
        .iter()
        .filter(|route| route.accepts_idempotency_key())
    {
        let operation = &document["paths"][route.path][route.method.as_str()];
        let parameter = operation["parameters"]
            .as_array()
            .and_then(|parameters| {
                parameters
                    .iter()
                    .find(|parameter| parameter["name"] == "Idempotency-Key")
            })
            .unwrap_or_else(|| panic!("{} declares Idempotency-Key", route.operation_id));
        assert_eq!(parameter["in"], "header");
        assert_eq!(
            parameter["required"],
            route.requires_idempotency_key(),
            "{}",
            route.operation_id
        );
        assert!(
            operation["responses"]["409"].is_object(),
            "{}",
            route.operation_id
        );
    }
    for operation in [
        "sessions.create",
        "turns.create",
        "sessions.shares.create",
        "webAccessEvents.create",
        "declarativePlugins.calls.create",
    ] {
        assert!(
            ROUTES
                .iter()
                .any(|route| route.operation_id == operation && route.accepts_idempotency_key()),
            "{operation}"
        );
    }
}

#[test]
fn request_bodies_refuse_unknown_fields() {
    let body = r#"{"model":"m","messages":[],"stream":true}"#;
    assert!(serde_json::from_str::<ellmgate_gateway_api::turn::TurnRequest>(body).is_err());
    let body = r#"{"model":"m","messages":[{"role":"user","content":"hi","name":"x"}]}"#;
    assert!(serde_json::from_str::<ellmgate_gateway_api::turn::TurnRequest>(body).is_err());
    let body = r#"{"model":"m","messages":[],"provider_id":"openai"}"#;
    assert!(serde_json::from_str::<ellmgate_gateway_api::turn::TurnRequest>(body).is_err());
}

#[test]
fn the_new_request_bodies_and_queries_refuse_unknown_fields() {
    use ellmgate_gateway_api::{mcp, share, web, wiki};
    assert!(
        serde_json::from_str::<mcp::McpToolCallRequest>(r#"{"tool":"t","tenant":"x"}"#).is_err()
    );
    assert!(
        serde_json::from_str::<mcp::McpToolCallRequest>(r#"{"server":"s","tool":"t"}"#).is_err()
    );
    assert!(serde_json::from_str::<mcp::McpInventoryQuery>(r#"{"user":"x"}"#).is_err());
    assert!(
        serde_json::from_str::<share::CreateShareRequest>(r#"{"grants":{},"everyone":true}"#)
            .is_err()
    );
    assert!(serde_json::from_str::<share::ShareGrants>(r#"{"users":[],"everyone":true}"#).is_err());
    assert!(serde_json::from_str::<share::ShareAudienceQuery>(r#"{"q":"a","limit":1}"#).is_err());
    assert!(
        serde_json::from_str::<web::WebSearchRequest>(r#"{"query":"q","engine":"x"}"#).is_err()
    );
    assert!(serde_json::from_str::<web::WebFetchRequest>(r#"{"url":"u","proxy":"x"}"#).is_err());
    assert!(
        serde_json::from_str::<web::WebClientEventsRequest>(r#"{"events":[],"all":true}"#).is_err()
    );
    assert!(serde_json::from_str::<wiki::WikiSectionsQuery>(r#"{"tenant":"x"}"#).is_err());
    assert!(
        serde_json::from_str::<wiki::WikiRetrievalQuery>(
            r#"{"query":"q","clearance":"restricted"}"#
        )
        .is_err()
    );
    assert!(
        serde_json::from_str::<wiki::SetSessionMemoryConsentRequest>(
            r#"{"memoryAllowed":true,"destination":"enterprise"}"#
        )
        .is_err()
    );
}

#[test]
fn the_share_dtos_are_camel_case() {
    let view: Value = serde_json::from_str(&read(
        &crate_dir()
            .join("contract")
            .join("fixtures")
            .join("SharedView.colleague.json"),
    ))
    .expect("fixture");
    assert!(view["provenance"]["ownerDisplayName"].is_string());
    assert!(view["provenance"]["sharedAt"].is_string());
    assert!(view.get("messages").is_none());
    let message: Value = serde_json::from_str(&read(
        &crate_dir()
            .join("contract")
            .join("fixtures")
            .join("SharedMessage.user.json"),
    ))
    .expect("fixture");
    assert!(message["createdAt"].is_string());
    let text = view.to_string();
    for snake in [
        "owner_display_name",
        "shared_at",
        "expires_at",
        "created_at",
        "share_id",
    ] {
        assert!(!text.contains(snake), "{snake}");
    }
}

#[test]
fn the_provider_catalogue_refuses_fields_outside_the_contract() {
    let provider = serde_json::json!({
        "id": "openai",
        "name": "OpenAI",
        "models": {
            "gpt-5": {
                "id": "gpt-5",
                "name": "GPT-5",
                "limit": { "context": 400000, "output": 128000 }
            }
        },
        "defaultModelId": "gpt-5",
        "authType": "api_key"
    });
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(provider.clone()).is_ok());
    let mut per_user = provider.clone();
    per_user["userConnected"] = serde_json::json!(false);
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(per_user).is_err());
    let mut retired_auth = provider.clone();
    retired_auth["authType"] = serde_json::json!("device_code");
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(retired_auth).is_err());
    let mut passthrough = provider.clone();
    passthrough["api"] = serde_json::json!("https://api.openai.com");
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(passthrough).is_err());
    let mut model_extra = provider.clone();
    model_extra["models"]["gpt-5"]["release_date"] = serde_json::json!("2025-08-07");
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(model_extra).is_err());
    let mut unknown_auth = provider.clone();
    unknown_auth["authType"] = serde_json::json!("subscription");
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(unknown_auth).is_err());
    let mut wrapped = serde_json::json!({ "all": [provider], "default": {}, "authTypes": {} });
    assert!(serde_json::from_value::<ellmgate_gateway_api::ChatProvider>(wrapped.take()).is_err());
}

#[test]
fn the_list_routes_answer_an_array_of_their_items() {
    for (operation, item) in [
        ("providers.list", "ChatProvider"),
        ("personas.list", "SelectablePersona"),
        ("mcpCredentials.list", "McpCredentialStatus"),
    ] {
        let route = ellmgate_gateway_api::routes::ROUTES
            .iter()
            .find(|route| route.operation_id == operation)
            .unwrap_or_else(|| panic!("{operation} is catalogued"));
        assert_eq!(
            route.reply,
            ellmgate_gateway_api::routes::Reply::List(item),
            "{operation}"
        );
    }
}

#[test]
fn turn_event_names_follow_the_house_event_grammar() {
    assert_eq!(
        TurnEvent::NAMES,
        &[
            "turn.text.appended",
            "turn.reasoning.appended",
            "turn.tool_call.requested",
            "turn.usage.reported",
            "turn.rate_limit.reported",
            "turn.finished",
            "turn.failed",
            "session.context.compacted",
            "turn.provider.retried",
            "turn.tool.started",
            "turn.tool.finished",
            "subagent.started",
            "subagent.text.appended",
            "subagent.finished",
            "subagent.failed",
            "turn.budget.warned",
            "turn.approval.requested",
            "turn.approval.resolved",
        ]
    );
}

#[test]
fn a_user_bearer_is_paired_with_the_device_proof_and_never_with_a_dpop_proof() {
    let document = openapi::document();
    let schemes = &document["components"]["securitySchemes"];
    assert_eq!(schemes["deviceProof"]["type"], "apiKey");
    assert_eq!(schemes["deviceProof"]["in"], "header");
    assert_eq!(schemes["deviceProof"]["name"], "x-ellmgate-device-proof");
    assert_eq!(schemes["dpop"]["scheme"], "dpop");
    let requirements = document["security"].as_array().cloned().unwrap_or_default();
    let names: Vec<BTreeSet<String>> = requirements
        .iter()
        .filter_map(Value::as_object)
        .map(|requirement| requirement.keys().cloned().collect())
        .collect();
    let user: BTreeSet<String> = ["bearer", "deviceProof"].map(String::from).into();
    assert!(names.contains(&user), "{names:?}");
    assert!(
        names
            .iter()
            .all(|requirement| !(requirement.contains("dpop") && requirement.contains("bearer"))),
        "{names:?}"
    );
}
