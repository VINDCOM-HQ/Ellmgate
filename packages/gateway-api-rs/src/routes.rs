#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    Get,
    Post,
    Put,
    Patch,
    Delete,
}

impl Method {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Get => "get",
            Self::Post => "post",
            Self::Put => "put",
            Self::Patch => "patch",
            Self::Delete => "delete",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Request {
    None,
    Query(&'static str),
    Json(&'static str),
    OptionalJson(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Reply {
    NoContent,
    Json(&'static str),
    List(&'static str),
    Page(&'static str),
    Created(&'static str),
    IdempotentCreated(&'static str),
    IdempotentCommand(&'static str),
    Accepted(&'static str),
    TurnStream,
    Attachment,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Route {
    pub operation_id: &'static str,
    pub method: Method,
    pub path: &'static str,
    pub request: Request,
    pub reply: Reply,
}

const fn route(
    operation_id: &'static str,
    method: Method,
    path: &'static str,
    request: Request,
    reply: Reply,
) -> Route {
    Route {
        operation_id,
        method,
        path,
        request,
        reply,
    }
}

const SESSIONS: &str = "/api/v1/sessions";
const SESSION: &str = "/api/v1/sessions/{sessionId}";
const TURNS: &str = "/api/v1/sessions/{sessionId}/turns";
const MESSAGE: &str = "/api/v1/sessions/{sessionId}/messages/{messageId}";

pub const ROUTES: &[Route] = &[
    route(
        "turns.create",
        Method::Post,
        TURNS,
        Request::Json("TurnRequest"),
        Reply::TurnStream,
    ),
    route(
        "turns.retry",
        Method::Post,
        "/api/v1/sessions/{sessionId}/messages/{messageId}/retries",
        Request::OptionalJson("RetryTurnRequest"),
        Reply::TurnStream,
    ),
    route(
        "turns.edit",
        Method::Post,
        "/api/v1/sessions/{sessionId}/messages/{messageId}/edits",
        Request::Json("EditTurnRequest"),
        Reply::TurnStream,
    ),
    route(
        "sessions.list",
        Method::Get,
        SESSIONS,
        Request::Query("SessionListQuery"),
        Reply::Page("SessionSummary"),
    ),
    route(
        "sessions.create",
        Method::Post,
        SESSIONS,
        Request::Json("CreateSessionRequest"),
        Reply::Created("SessionSummary"),
    ),
    route(
        "sessions.deleteAll",
        Method::Delete,
        SESSIONS,
        Request::None,
        Reply::NoContent,
    ),
    route(
        "sessions.get",
        Method::Get,
        SESSION,
        Request::None,
        Reply::Json("SessionSummary"),
    ),
    route(
        "sessions.update",
        Method::Patch,
        SESSION,
        Request::Json("UpdateSessionRequest"),
        Reply::Json("SessionSummary"),
    ),
    route(
        "sessions.delete",
        Method::Delete,
        SESSION,
        Request::None,
        Reply::NoContent,
    ),
    route(
        "sessions.policyHold.acknowledge",
        Method::Post,
        "/api/v1/sessions/{sessionId}/policy-hold/acknowledgement",
        Request::None,
        Reply::NoContent,
    ),
    route(
        "sessions.messages.list",
        Method::Get,
        "/api/v1/sessions/{sessionId}/messages",
        Request::Query("MessageListQuery"),
        Reply::Page("MessageView"),
    ),
    route(
        "sessions.download.get",
        Method::Get,
        "/api/v1/sessions/{sessionId}/download",
        Request::None,
        Reply::Json("SessionDownload"),
    ),
    route(
        "sessions.summaries.create",
        Method::Post,
        "/api/v1/sessions/{sessionId}/summaries",
        Request::Json("SummarizeSessionRequest"),
        Reply::Json("SummarizeResult"),
    ),
    route(
        "sessions.messages.delete",
        Method::Delete,
        MESSAGE,
        Request::None,
        Reply::NoContent,
    ),
    route(
        "sessions.messages.attachments.get",
        Method::Get,
        "/api/v1/sessions/{sessionId}/messages/{messageId}/attachments/{attachmentId}",
        Request::None,
        Reply::Attachment,
    ),
    route(
        "sessions.sealedTitle.replace",
        Method::Put,
        "/api/v1/sessions/{sessionId}/sealed-title",
        Request::Json("ResealTitleRequest"),
        Reply::Json("SealedTitle"),
    ),
    route(
        "folders.list",
        Method::Get,
        "/api/v1/folders",
        Request::Query("FolderListQuery"),
        Reply::Page("FolderView"),
    ),
    route(
        "folders.create",
        Method::Post,
        "/api/v1/folders",
        Request::Json("FolderRequest"),
        Reply::Created("FolderView"),
    ),
    route(
        "folders.rename",
        Method::Patch,
        "/api/v1/folders/{folderId}",
        Request::Json("FolderRequest"),
        Reply::Json("FolderView"),
    ),
    route(
        "folders.delete",
        Method::Delete,
        "/api/v1/folders/{folderId}",
        Request::None,
        Reply::NoContent,
    ),
    route(
        "providers.list",
        Method::Get,
        "/api/v1/providers",
        Request::None,
        Reply::List("ChatProvider"),
    ),
    route(
        "personas.list",
        Method::Get,
        "/api/v1/personas",
        Request::None,
        Reply::List("SelectablePersona"),
    ),
    route(
        "skills.list",
        Method::Get,
        "/api/v1/skills",
        Request::None,
        Reply::List("SkillSummary"),
    ),
    route(
        "commands.list",
        Method::Get,
        "/api/v1/commands",
        Request::None,
        Reply::List("ManagedCommand"),
    ),
    route(
        "declarativePlugins.list",
        Method::Get,
        "/api/v1/declarative-plugins",
        Request::None,
        Reply::List("DeclarativePluginSummary"),
    ),
    route(
        "declarativePlugins.calls.create",
        Method::Post,
        "/api/v1/declarative-plugins/{pluginName}/calls",
        Request::Json("DeclarativeToolCallRequest"),
        Reply::Json("DeclarativeToolCallResult"),
    ),
    route(
        "sealedContent.report",
        Method::Get,
        "/api/v1/sealed-content/report",
        Request::None,
        Reply::Json("SealedContentReport"),
    ),
    route(
        "sealedContent.purges.create",
        Method::Post,
        "/api/v1/sealed-content/purges",
        Request::Json("PurgeUnavailableRequest"),
        Reply::Json("SealedContentPurgeResult"),
    ),
    route(
        "integrationAccessKeys.current.rotationStatus",
        Method::Get,
        "/api/v1/integration-access-keys/current/rotation-status",
        Request::None,
        Reply::Json("IntegrationKeyRotationDue"),
    ),
    route(
        "integrationAccessKeys.current.rotations.create",
        Method::Post,
        "/api/v1/integration-access-keys/current/rotations",
        Request::Json("RotateIntegrationKeyRequest"),
        Reply::IdempotentCommand("RotatedIntegrationKey"),
    ),
    route(
        "mcpInventory.get",
        Method::Get,
        "/api/v1/mcp-inventory",
        Request::Query("McpInventoryQuery"),
        Reply::Json("McpInventoryPayload"),
    ),
    route(
        "mcpServers.toolCalls.create",
        Method::Post,
        "/api/v1/mcp-servers/{serverName}/tool-calls",
        Request::Json("McpToolCallRequest"),
        Reply::Json("McpCallPayload"),
    ),
    route(
        "mcpCredentials.list",
        Method::Get,
        "/api/v1/mcp-credentials",
        Request::None,
        Reply::List("McpCredentialStatus"),
    ),
    route(
        "mcpServers.credential.delete",
        Method::Delete,
        "/api/v1/mcp-servers/{serverId}/credential",
        Request::None,
        Reply::NoContent,
    ),
    route(
        "mcpServers.authorizations.create",
        Method::Post,
        "/api/v1/mcp-servers/{serverName}/authorizations",
        Request::None,
        Reply::Created("BeginAuthorizationResult"),
    ),
    route(
        "mcpServers.authorizations.get",
        Method::Get,
        "/api/v1/mcp-servers/{serverName}/authorizations/{authorizationId}",
        Request::None,
        Reply::Json("AuthorizationStatusPayload"),
    ),
    route(
        "sessions.shares.create",
        Method::Post,
        "/api/v1/sessions/{sessionId}/shares",
        Request::Json("CreateShareRequest"),
        Reply::Created("ShareInfo"),
    ),
    route(
        "sessions.shares.get",
        Method::Get,
        "/api/v1/sessions/{sessionId}/shares",
        Request::None,
        Reply::Json("ShareAccess"),
    ),
    route(
        "sessions.shares.update",
        Method::Patch,
        "/api/v1/sessions/{sessionId}/shares",
        Request::Json("UpdateShareRequest"),
        Reply::Json("ShareAccess"),
    ),
    route(
        "sessions.shares.delete",
        Method::Delete,
        "/api/v1/sessions/{sessionId}/shares",
        Request::None,
        Reply::NoContent,
    ),
    route(
        "shares.get",
        Method::Get,
        "/api/v1/shares/{shareId}",
        Request::None,
        Reply::Json("SharedView"),
    ),
    route(
        "shares.messages.list",
        Method::Get,
        "/api/v1/shares/{shareId}/messages",
        Request::Query("MessageListQuery"),
        Reply::Page("SharedMessage"),
    ),
    route(
        "shareAudience.list",
        Method::Get,
        "/api/v1/share-audience",
        Request::Query("ShareAudienceQuery"),
        Reply::Json("ShareAudienceResponse"),
    ),
    route(
        "sharePolicy.get",
        Method::Get,
        "/api/v1/share-policy",
        Request::None,
        Reply::Json("SharePolicyView"),
    ),
    route(
        "webSearches.create",
        Method::Post,
        "/api/v1/web-searches",
        Request::Json("WebSearchRequest"),
        Reply::Json("WebSearchResponse"),
    ),
    route(
        "webFetches.create",
        Method::Post,
        "/api/v1/web-fetches",
        Request::Json("WebFetchRequest"),
        Reply::Json("WebFetchResponse"),
    ),
    route(
        "webAccessEvents.create",
        Method::Post,
        "/api/v1/web-access-events",
        Request::Json("WebClientEventsRequest"),
        Reply::Accepted("WebClientEventsAccepted"),
    ),
    route(
        "clientEvents.create",
        Method::Post,
        "/api/v1/client-events",
        Request::Json("ClientEventsRequest"),
        Reply::Accepted("ClientEventsAccepted"),
    ),
    route(
        "wiki.sections.list",
        Method::Get,
        "/api/v1/wiki/sections",
        Request::Query("WikiSectionsQuery"),
        Reply::Page("WikiSectionSummary"),
    ),
    route(
        "wiki.retrieval.get",
        Method::Get,
        "/api/v1/wiki/retrieval",
        Request::Query("WikiRetrievalQuery"),
        Reply::Json("WikiRetrieval"),
    ),
    route(
        "sessions.approvals.decide",
        Method::Post,
        "/api/v1/sessions/{sessionId}/approvals/{approvalId}/decision",
        Request::Json("ToolApprovalDecision"),
        Reply::NoContent,
    ),
    route(
        "sessions.memoryConsent.get",
        Method::Get,
        "/api/v1/sessions/{sessionId}/memory-consent",
        Request::None,
        Reply::Json("SessionMemoryConsentView"),
    ),
    route(
        "sessions.memoryConsent.set",
        Method::Put,
        "/api/v1/sessions/{sessionId}/memory-consent",
        Request::Json("SetSessionMemoryConsentRequest"),
        Reply::Json("SessionMemoryConsentView"),
    ),
];

pub const IDEMPOTENT_OPERATIONS: &[&str] = &[
    "turns.create",
    "turns.retry",
    "turns.edit",
    "sessions.create",
    "sessions.summaries.create",
    "sessions.shares.create",
    "folders.create",
    "declarativePlugins.calls.create",
    "mcpServers.toolCalls.create",
    "webSearches.create",
    "webFetches.create",
    "webAccessEvents.create",
];

impl Route {
    #[must_use]
    pub fn requires_idempotency_key(&self) -> bool {
        matches!(
            self.reply,
            Reply::IdempotentCreated(_) | Reply::IdempotentCommand(_)
        )
    }

    #[must_use]
    pub fn accepts_idempotency_key(&self) -> bool {
        self.requires_idempotency_key() || IDEMPOTENT_OPERATIONS.contains(&self.operation_id)
    }
}

#[must_use]
pub fn find(method: Method, path: &str) -> Option<&'static Route> {
    ROUTES
        .iter()
        .find(|route| route.method == method && route.path == path)
}
