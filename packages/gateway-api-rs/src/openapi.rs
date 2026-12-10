use schemars::generate::{Contract, SchemaGenerator, SchemaSettings};
use serde_json::{Map, Value, json};

use crate::approvals::ToolApprovalDecision;
use crate::catalogue::{
    DeclarativePluginSummary, DeclarativeToolCallRequest, DeclarativeToolCallResult,
    ManagedCommand, SkillSummary,
};
use crate::client_events::{ClientEventsAccepted, ClientEventsRequest};
use crate::folders::{FolderListQuery, FolderRequest, FolderView};
use crate::integration_keys::{
    IDEMPOTENCY_KEY_PATTERN, IntegrationKeyRotationDue, RotateIntegrationKeyRequest,
    RotatedIntegrationKey,
};
use crate::mcp::{
    AuthorizationStatusPayload, BeginAuthorizationResult, McpCallPayload, McpCredentialStatus,
    McpInventoryPayload, McpInventoryQuery, McpToolCallRequest,
};
use crate::personas::SelectablePersona;
use crate::providers::ChatProvider;
use crate::routes::{self, Reply, Request, Route};
use crate::sealed_content::{
    PurgeUnavailableRequest, ResealTitleRequest, SealedContentPurgeResult, SealedContentReport,
    SealedTitle,
};
use crate::sessions::{
    CreateSessionRequest, MessageListQuery, MessageView, SessionDownload, SessionListQuery,
    SessionSummary, SummarizeResult, SummarizeSessionRequest, UpdateSessionRequest,
};
use crate::share::{
    CreateShareRequest, ShareAccess, ShareAudienceQuery, ShareAudienceResponse, ShareInfo,
    SharePolicyView, SharedMessage, SharedView, UpdateShareRequest,
};
use crate::turn::{EditTurnRequest, RetryTurnRequest, TurnRequest};
use crate::turn_events::TurnEvent;
use crate::web::{
    WebClientEventsAccepted, WebClientEventsRequest, WebFetchRequest, WebFetchResponse,
    WebSearchRequest, WebSearchResponse,
};
use crate::wiki::{
    SessionMemoryConsentView, SetSessionMemoryConsentRequest, WikiRetrieval, WikiRetrievalQuery,
    WikiSectionSummary, WikiSectionsQuery,
};

pub const API_TITLE: &str = "Ellmgate gateway native API";
pub const API_VERSION: &str = "1";
pub const TURN_EVENT_SCHEMA: &str = "TurnEvent";
const SCHEMA_PREFIX: &str = "#/components/schemas/";

const STRING_PATH_PARAMETERS: &[&str] = &["serverName", "serverId", "pluginName", "providerId"];

macro_rules! schema_registry {
    (
        queries: [$($query:ident),+ $(,)?],
        requests: [$($request:ident),+ $(,)?],
        replies: [$($reply:ident),+ $(,)?] $(,)?
    ) => {
        pub const QUERY_SCHEMAS: &[&str] = &[$(stringify!($query)),+];
        pub const REQUEST_SCHEMAS: &[&str] = &[$(stringify!($request)),+];
        pub const REPLY_SCHEMAS: &[&str] = &[$(stringify!($reply)),+];

        fn register_queries(generator: &mut SchemaGenerator) {
            $(let _ = generator.subschema_for::<$query>();)+
        }

        fn register_requests(generator: &mut SchemaGenerator) {
            $(let _ = generator.subschema_for::<$request>();)+
        }

        fn register_replies(generator: &mut SchemaGenerator) {
            $(let _ = generator.subschema_for::<$reply>();)+
        }
    };
}

schema_registry! {
    queries: [
        SessionListQuery,
        MessageListQuery,
        FolderListQuery,
        McpInventoryQuery,
        ShareAudienceQuery,
        WikiSectionsQuery,
        WikiRetrievalQuery,
    ],
    requests: [
        TurnRequest,
        RetryTurnRequest,
        EditTurnRequest,
        CreateSessionRequest,
        UpdateSessionRequest,
        SummarizeSessionRequest,
        FolderRequest,
        DeclarativeToolCallRequest,
        PurgeUnavailableRequest,
        ResealTitleRequest,
        RotateIntegrationKeyRequest,
        McpToolCallRequest,
        CreateShareRequest,
        UpdateShareRequest,
        WebSearchRequest,
        WebFetchRequest,
        WebClientEventsRequest,
        ClientEventsRequest,
        SetSessionMemoryConsentRequest,
        ToolApprovalDecision,
    ],
    replies: [
        TurnEvent,
        SessionSummary,
        MessageView,
        SummarizeResult,
        FolderView,
        ChatProvider,
        SelectablePersona,
        SkillSummary,
        ManagedCommand,
        DeclarativePluginSummary,
        DeclarativeToolCallResult,
        SealedContentReport,
        SealedContentPurgeResult,
        SealedTitle,
        IntegrationKeyRotationDue,
        RotatedIntegrationKey,
        McpInventoryPayload,
        McpCallPayload,
        McpCredentialStatus,
        BeginAuthorizationResult,
        AuthorizationStatusPayload,
        ShareInfo,
        SharedView,
        SharedMessage,
        ShareAudienceResponse,
        ShareAccess,
        SharePolicyView,
        SessionDownload,
        WebSearchResponse,
        WebFetchResponse,
        WebClientEventsAccepted,
        ClientEventsAccepted,
        WikiSectionSummary,
        WikiRetrieval,
        SessionMemoryConsentView,
    ],
}

fn generator(contract: Contract) -> SchemaGenerator {
    SchemaSettings::draft2020_12()
        .with(|settings| {
            settings.definitions_path = "/components/schemas".into();
            settings.meta_schema = None;
            settings.contract = contract;
        })
        .into_generator()
}

fn definitions(contract: Contract, register: fn(&mut SchemaGenerator)) -> Map<String, Value> {
    let mut generator = generator(contract);
    register(&mut generator);
    generator
        .take_definitions(true)
        .into_iter()
        .map(|(name, schema)| {
            let schema = if name == TURN_EVENT_SCHEMA {
                closed_variants(schema)
            } else {
                schema
            };
            (name, schema)
        })
        .collect()
}

fn closed_variants(schema: Value) -> Value {
    match schema {
        Value::Object(mut map) => {
            if let Some(Value::Array(variants)) = map.remove("oneOf") {
                let closed = variants
                    .into_iter()
                    .map(|variant| match variant {
                        Value::Object(mut fields) => {
                            fields.insert("additionalProperties".into(), Value::Bool(false));
                            Value::Object(fields)
                        }
                        other => other,
                    })
                    .collect();
                map.insert("oneOf".into(), Value::Array(closed));
            }
            Value::Object(map)
        }
        other => other,
    }
}

#[derive(Debug)]
pub struct SchemaConflict(pub String);

pub fn try_component_schemas() -> Result<Map<String, Value>, SchemaConflict> {
    let mut schemas = definitions(Contract::Deserialize, register_requests);
    for (name, schema) in definitions(Contract::Serialize, register_replies) {
        match schemas.get(&name) {
            Some(existing) if existing != &schema => return Err(SchemaConflict(name)),
            _ => {
                schemas.insert(name, schema);
            }
        }
    }
    Ok(schemas)
}

#[must_use]
pub fn component_schemas() -> Map<String, Value> {
    try_component_schemas().unwrap_or_default()
}

fn reference(name: &str) -> Value {
    json!({ "$ref": format!("{SCHEMA_PREFIX}{name}") })
}

fn path_parameter_schema(name: &str) -> Value {
    if STRING_PATH_PARAMETERS.contains(&name) {
        json!({ "type": "string" })
    } else {
        json!({ "type": "string", "format": "uuid" })
    }
}

fn path_parameters(path: &str) -> Vec<Value> {
    path.split('/')
        .filter_map(|segment| segment.strip_prefix('{')?.strip_suffix('}'))
        .map(|name| {
            json!({
                "name": name,
                "in": "path",
                "required": true,
                "schema": path_parameter_schema(name),
            })
        })
        .collect()
}

#[must_use]
pub fn query_schemas() -> Map<String, Value> {
    definitions(Contract::Deserialize, register_queries)
}

fn non_null(schema: &Value) -> Value {
    match schema["type"].as_array() {
        Some(types) => {
            let kept: Vec<&Value> = types.iter().filter(|kind| *kind != "null").collect();
            let mut narrowed = schema.clone();
            if let (Value::Object(map), [only]) = (&mut narrowed, kept.as_slice()) {
                map.insert("type".into(), (*only).clone());
            }
            narrowed
        }
        None => schema.clone(),
    }
}

fn query_parameters(request: Request) -> Vec<Value> {
    let Request::Query(name) = request else {
        return Vec::new();
    };
    let schemas = query_schemas();
    let Some(schema) = schemas.get(name) else {
        return Vec::new();
    };
    let required: Vec<&str> = schema["required"]
        .as_array()
        .map(|names| names.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    schema["properties"]
        .as_object()
        .map(|properties| {
            properties
                .iter()
                .map(|(field, property)| {
                    json!({
                        "name": field,
                        "in": "query",
                        "required": required.contains(&field.as_str()),
                        "schema": non_null(property),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn request_body(request: Request) -> Option<Value> {
    let (name, required) = match request {
        Request::None | Request::Query(_) => return None,
        Request::Json(name) => (name, true),
        Request::OptionalJson(name) => (name, false),
    };
    Some(json!({
        "required": required,
        "content": { "application/json": { "schema": reference(name) } },
    }))
}

fn json_content(schema: Value) -> Value {
    json!({ "application/json": { "schema": schema } })
}

fn envelope(data: Value, paged: bool) -> Value {
    let mut properties = Map::new();
    properties.insert("data".into(), data);
    if paged {
        properties.insert("nextCursor".into(), json!({ "type": ["string", "null"] }));
    }
    let required: Vec<&str> = if paged {
        vec!["data", "nextCursor"]
    } else {
        vec!["data"]
    };
    json!({
        "type": "object",
        "properties": properties,
        "required": required,
        "additionalProperties": false,
    })
}

fn data_of(name: &str) -> Value {
    json_content(envelope(reference(name), false))
}

fn list_of(name: &str, paged: bool) -> Value {
    json_content(envelope(
        json!({ "type": "array", "items": reference(name) }),
        paged,
    ))
}

fn responses(reply: Reply) -> Value {
    match reply {
        Reply::NoContent => json!({ "204": { "description": "No content" } }),
        Reply::Json(name) => json!({ "200": { "description": "OK", "content": data_of(name) } }),
        Reply::List(name) => json!({
            "200": { "description": "OK, the whole collection", "content": list_of(name, false) },
        }),
        Reply::Page(name) => json!({
            "200": { "description": "OK, one page; nextCursor is null on the last page", "content": list_of(name, true) },
        }),
        Reply::Created(name) => json!({
            "201": {
                "description": "Created",
                "headers": { "Location": { "schema": { "type": "string" } } },
                "content": data_of(name),
            },
        }),
        Reply::IdempotentCreated(name) => json!({
            "201": {
                "description": "Created",
                "headers": { "Location": { "schema": { "type": "string" } } },
                "content": data_of(name),
            },
            "200": {
                "description": "A replay of an earlier request with the same Idempotency-Key and body; the original response",
                "content": data_of(name),
            },
            "409": {
                "description": "The Idempotency-Key was already used with a different body (idempotency_key_reused)",
            },
        }),
        Reply::IdempotentCommand(name) => json!({
            "200": {
                "description": "Done; a replay with the same Idempotency-Key and body answers the original response",
                "content": data_of(name),
            },
            "409": {
                "description": "The Idempotency-Key was already used with a different body (idempotency_key_reused)",
            },
        }),
        Reply::Accepted(name) => json!({
            "202": { "description": "Accepted", "content": data_of(name) },
        }),
        Reply::TurnStream => json!({
            "200": {
                "description": "Turn events, one TurnEvent per SSE frame: the frame's event field is the variant's event name and its data field is the variant's data",
                "content": { "text/event-stream": { "schema": reference(TURN_EVENT_SCHEMA) } },
            },
        }),
        Reply::Attachment => json!({
            "200": {
                "description": "The attachment bytes with their stored media type",
                "content": { "application/octet-stream": { "schema": { "type": "string", "contentMediaType": "application/octet-stream" } } },
            },
        }),
    }
}

fn idempotency_parameter(route: &Route) -> Option<Value> {
    route.accepts_idempotency_key().then(|| {
        json!({
            "name": "Idempotency-Key",
            "in": "header",
            "required": route.requires_idempotency_key(),
            "schema": { "type": "string", "pattern": IDEMPOTENCY_KEY_PATTERN },
        })
    })
}

fn with_idempotent_replies(route: &Route, responses: Value) -> Value {
    let Value::Object(mut responses) = responses else {
        return responses;
    };
    if !route.accepts_idempotency_key() || route.requires_idempotency_key() {
        return Value::Object(responses);
    }
    if let Some(created) = responses
        .get("201")
        .or_else(|| responses.get("202"))
        .cloned()
    {
        let mut replay = created;
        if let Value::Object(replay) = &mut replay {
            replay.insert(
                "description".into(),
                json!("A replay of an earlier request with the same Idempotency-Key and body; the original response"),
            );
            replay.remove("headers");
        }
        responses.entry("200").or_insert(replay);
    }
    responses.insert(
        "409".into(),
        json!({ "description": "The Idempotency-Key was already used with a different body (idempotency_key_reused), or its first request is still running (idempotency_key_in_progress, with Retry-After)" }),
    );
    Value::Object(responses)
}

fn operation(route: &Route) -> Value {
    let mut operation = Map::new();
    operation.insert("operationId".into(), json!(route.operation_id));
    let parameters: Vec<Value> = path_parameters(route.path)
        .into_iter()
        .chain(query_parameters(route.request))
        .chain(idempotency_parameter(route))
        .collect();
    if !parameters.is_empty() {
        operation.insert("parameters".into(), Value::Array(parameters));
    }
    if let Some(body) = request_body(route.request) {
        operation.insert("requestBody".into(), body);
    }
    operation.insert(
        "responses".into(),
        with_idempotent_replies(route, responses(route.reply)),
    );
    Value::Object(operation)
}

fn paths() -> Map<String, Value> {
    let mut paths = Map::new();
    for route in routes::ROUTES {
        let item = paths
            .entry(route.path.to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if let Value::Object(item) = item {
            item.insert(route.method.as_str().to_string(), operation(route));
        }
    }
    paths
}

#[must_use]
pub fn document() -> Value {
    json!({
        "openapi": "3.1.0",
        "info": {
            "title": API_TITLE,
            "version": API_VERSION,
        },
        "security": [
            { "bearer": [], "deviceProof": [] },
            { "integrationKey": [] },
            { "dpop": [] },
        ],
        "paths": paths(),
        "components": {
            "schemas": component_schemas(),
            "securitySchemes": {
                "bearer": { "type": "http", "scheme": "bearer" },
                "deviceProof": { "type": "apiKey", "in": "header", "name": "x-ellmgate-device-proof" },
                "integrationKey": { "type": "http", "scheme": "bearer" },
                "dpop": { "type": "http", "scheme": "dpop" },
            },
        },
        "x-ellmgate-turn-events": TurnEvent::NAMES,
        "x-ellmgate-turn-notice-suffix": TurnEvent::NOTICE_SUFFIX,
    })
}

#[must_use]
pub fn document_text() -> String {
    let mut text = serde_json::to_string_pretty(&document()).unwrap_or_default();
    text.push('\n');
    text
}
