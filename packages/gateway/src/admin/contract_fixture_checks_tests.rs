use gateway_core::admin::*;
use gateway_core::mcp::ResolvedMcpAccess;
use gateway_core::session_export::{
    SessionExportAudienceView, SessionExportAuthorization, SessionExportRegistration,
};

use super::contract_fixture_samples as sample;
use super::contract_fixture_tests::Check::{Emits, NotHandled, Reads};
use super::contract_fixture_tests::{Coverage, read};
use crate::deployment_tenant::Envelope as DeploymentEnvelope;
use crate::routes::mcp_authorization_discovery::DiscoveryRequestBody;
use crate::routes::mcp_oauth::client::WireClientEnvelope;
use crate::routes::mcp_server_purge::PurgeServerCredentialsBody;
use crate::routes::ollama_connection::ConnectionRequest;
use crate::trusted_issuers::model::TrustedIssuersDocument;

const EVALUATIONS: &str = "the Enterprise evaluations contract owns these bodies";

pub(super) const ROUTES: &[Coverage] = &[
    Coverage {
        id: "gateway.integrationKeys.validate",
        checks: &[
            Emits("/request", sample::token_hash),
            Reads("/response", read::<DataEnvelope<IntegrationKeyValidation>>),
            Reads("/response/data", read::<IntegrationKeyValidation>),
        ],
    },
    Coverage {
        id: "gateway.integrationKeyRotationChecks.create",
        checks: &[
            Emits("/request", sample::token_hash),
            Reads("/response", read::<DataEnvelope<IntegrationRotationDue>>),
            Reads("/response/data", read::<IntegrationRotationDue>),
        ],
    },
    Coverage {
        id: "gateway.integrationKeyRotations.create",
        checks: &[
            Emits("/request", sample::self_rotate),
            Reads("/response", read::<DataEnvelope<IntegrationRotationResult>>),
            Reads("/response/data", read::<IntegrationRotationResult>),
        ],
    },
    Coverage {
        id: "gateway.license",
        checks: &[
            Reads("/response", read::<DataEnvelope<LicenseStatus>>),
            Reads("/response/data", read::<LicenseStatus>),
            Reads(
                "/response/data/entitlementToken",
                read::<gateway_core::entitlement::SignedEntitlementToken>,
            ),
        ],
    },
    Coverage {
        id: "gateway.deployment",
        checks: &[Reads("/response", read::<DeploymentEnvelope>)],
    },
    Coverage {
        id: "gateway.users.status",
        checks: &[
            Reads("/response", read::<DataEnvelope<UserStatus>>),
            Reads("/response/data", read::<UserStatus>),
        ],
    },
    Coverage {
        id: "gateway.principals.resolve",
        checks: &[
            Emits("/request", sample::principal_resolve),
            Reads("/response", read::<DataEnvelope<ResolvedPrincipal>>),
            Reads("/response/data", read::<ResolvedPrincipal>),
        ],
    },
    Coverage {
        id: "gateway.subjectIdentity.resolve",
        checks: &[
            Emits("/request", sample::subject_identity),
            Reads("/response", read::<DataEnvelope<SubjectIdentityMatch>>),
            Reads("/response/data", read::<SubjectIdentityMatch>),
        ],
    },
    Coverage {
        id: "gateway.advisorConfig",
        checks: &[
            Reads("/response", read::<DataEnvelope<AdvisorConfigManaged>>),
            Reads("/response/data", read::<AdvisorConfigManaged>),
        ],
    },
    Coverage {
        id: "gateway.attachmentPolicy",
        checks: &[
            Reads("/response", read::<DataEnvelope<AttachmentPolicy>>),
            Reads("/response/data", read::<AttachmentPolicy>),
        ],
    },
    Coverage {
        id: "gateway.contextPolicy",
        checks: &[
            Reads("/response", read::<DataEnvelope<ContextPolicyManaged>>),
            Reads("/response/data", read::<ContextPolicyManaged>),
        ],
    },
    Coverage {
        id: "gateway.dlpConfig",
        checks: &[
            Reads("/response", read::<DataEnvelope<DlpConfigManaged>>),
            Reads("/response/data", read::<DlpConfigManaged>),
            Reads("/response/data/pciProtection", read::<DlpProtection>),
            Reads("/response/data/secretScanning", read::<DlpSecretScanning>),
            Reads(
                "/response/data/injectionDetection",
                read::<DlpInjectionDetection>,
            ),
            Reads("/response/data/termMasking", read::<DlpTermMasking>),
        ],
    },
    Coverage {
        id: "gateway.languagePolicy",
        checks: &[
            Reads("/response", read::<DataEnvelope<LanguagePolicyManaged>>),
            Reads("/response/data", read::<LanguagePolicyManaged>),
        ],
    },
    Coverage {
        id: "gateway.webAccessPolicy",
        checks: &[
            Reads("/response", read::<DataEnvelope<WebAccessPolicy>>),
            Reads("/response/data", read::<WebAccessPolicy>),
        ],
    },
    Coverage {
        id: "gateway.instructions",
        checks: &[
            Reads("/response", read::<DataEnvelope<InstructionsResponse>>),
            Reads("/response/data", read::<InstructionsResponse>),
        ],
    },
    Coverage {
        id: "gateway.policy.evaluate",
        checks: &[
            Emits("/request", sample::policy_prompt),
            Reads("/response", read::<DataEnvelope<PolicyDecision>>),
            Reads("/response/data", read::<PolicyDecision>),
        ],
    },
    Coverage {
        id: "gateway.trustedIssuers",
        checks: &[Reads("/response", read::<TrustedIssuersDocument>)],
    },
    Coverage {
        id: "gateway.enrollmentRevocations",
        checks: &[],
    },
    Coverage {
        id: "gateway.webCategoryPack",
        checks: &[],
    },
    Coverage {
        id: "gateway.personas.byId",
        checks: &[
            Reads("/response", read::<DataEnvelope<PersonaInfo>>),
            Reads("/response/data", read::<PersonaInfo>),
        ],
    },
    Coverage {
        id: "gateway.personas.list",
        checks: &[
            Reads("/response", read::<DataEnvelope<Vec<PersonaInfo>>>),
            Reads("/response/data/0", read::<PersonaInfo>),
        ],
    },
    Coverage {
        id: "gateway.defaultPersona",
        checks: &[
            Reads("/response", read::<DataEnvelope<PersonaInfo>>),
            Reads("/response/data", read::<PersonaInfo>),
        ],
    },
    Coverage {
        id: "gateway.skills.list",
        checks: &[
            Reads("/response", read::<SkillSummaries>),
            Reads("/response/data/0", read::<SkillSummary>),
        ],
    },
    Coverage {
        id: "gateway.skills.resolve",
        checks: &[
            Emits("/request", sample::skill_names),
            Reads("/response", read::<DataEnvelope<SkillsResolveResponse>>),
            Reads("/response/data", read::<SkillsResolveResponse>),
            Reads("/response/data/skills/0", read::<SkillContent>),
        ],
    },
    Coverage {
        id: "gateway.commands.list",
        checks: &[
            Reads("/response", read::<ManagedCommands>),
            Reads("/response/data/0", read::<ManagedCommand>),
        ],
    },
    Coverage {
        id: "gateway.declarativePlugins.list",
        checks: &[
            Reads("/response", read::<DeclarativePluginSummaries>),
            Reads("/response/data/0", read::<DeclarativePluginSummary>),
        ],
    },
    Coverage {
        id: "gateway.declarativePlugins.resolve",
        checks: &[
            Emits("/request", sample::plugin_names),
            Reads(
                "/response",
                read::<DataEnvelope<DeclarativePluginsResolveResponse>>,
            ),
            Reads("/response/data", read::<DeclarativePluginsResolveResponse>),
            Reads("/response/data/plugins/0", read::<ResolvedDeclarativeWire>),
        ],
    },
    Coverage {
        id: "gateway.mcpServers.resolve",
        checks: &[
            Emits("/request", sample::mcp_server_names),
            Reads("/response", read::<DataEnvelope<McpServersResolveResponse>>),
            Reads("/response/data", read::<McpServersResolveResponse>),
            Reads(
                "/response/data/servers/0",
                read::<gateway_core::mcp::ResolvedMcpServer>,
            ),
        ],
    },
    Coverage {
        id: "gateway.mcpServers.observedCatalogue",
        checks: &[
            Emits("/request", sample::observed_catalogue),
            Reads("/response", read::<DataEnvelope<ObservedCatalogue>>),
            Reads("/response/data", read::<ObservedCatalogue>),
        ],
    },
    Coverage {
        id: "gateway.mcpAccess",
        checks: &[
            Reads("/response", read::<DataEnvelope<ResolvedMcpAccess>>),
            Reads("/response/data", read::<ResolvedMcpAccess>),
            Reads(
                "/response/data/servers/0",
                read::<gateway_core::mcp::ResolvedMcpAccessServer>,
            ),
            Reads(
                "/response/data/allowedTools/0",
                read::<gateway_core::mcp::ResolvedMcpAccessTool>,
            ),
        ],
    },
    Coverage {
        id: "gateway.mcpOauthClients.list",
        checks: &[Reads("/response", read::<WireClientEnvelope>)],
    },
    Coverage {
        id: "gateway.integrationKeys.mcpAllowlist",
        checks: &[
            Reads("/response", read::<DataEnvelope<McpToolAllowlist>>),
            Reads("/response/data", read::<McpToolAllowlist>),
        ],
    },
    Coverage {
        id: "gateway.integrationKeys.observedClientTools",
        checks: &[Emits("/request", || {
            super::contract_fixture_tests::emitted(
                super::integration_observed_client_tools_http::ObservedClientTools {
                    tool_names: ["jira_search"].into(),
                },
            )
        })],
    },
    Coverage {
        id: "gateway.providers.credential",
        checks: &[
            Reads("/response", read::<DataEnvelope<ProviderCredential>>),
            Reads("/response/data", read::<ProviderCredential>),
        ],
    },
    Coverage {
        id: "gateway.users.models",
        checks: &[
            Reads("/response", read::<DataEnvelope<Vec<UserModel>>>),
            Reads("/response/data/0", read::<UserModel>),
        ],
    },
    Coverage {
        id: "gateway.users.chatProviders",
        checks: &[
            Reads("/response", read::<DataEnvelope<Vec<ConsoleChatProvider>>>),
            Reads("/response/data/0", read::<ConsoleChatProvider>),
        ],
    },
    Coverage {
        id: "gateway.users.agentTools",
        checks: &[
            Reads("/response", read::<DataEnvelope<Vec<AgentToolDefinition>>>),
            Reads("/response/data/0", read::<AgentToolDefinition>),
            Reads("/response/data/0/function", read::<AgentToolFunction>),
            Reads(
                "/response/data/0/policyRules/0",
                read::<ManagedToolPolicyRule>,
            ),
        ],
    },
    Coverage {
        id: "gateway.users.toolPolicy",
        checks: &[
            Reads("/response", read::<DataEnvelope<ToolPolicy>>),
            Reads("/response/data", read::<ToolPolicy>),
            Reads("/response/data/rules/0", read::<ToolPolicyRule>),
            Reads("/response/data/controls/0", read::<StoredPolicyControl>),
            Reads("/response/data/policyBlock", read::<PolicyBlockSettings>),
        ],
    },
    Coverage {
        id: "gateway.users.agentTools.call",
        checks: &[
            Emits("/request", sample::agent_tool_call),
            Reads("/response", read::<DataEnvelope<AgentToolCallResponse>>),
            Reads("/response/data", read::<AgentToolCallResponse>),
        ],
    },
    Coverage {
        id: "gateway.users.agentTools.taskResolution",
        checks: &[
            Emits("/request", sample::agent_task_resolution),
            Reads("/response", read::<DataEnvelope<AgentTaskPlan>>),
            Reads("/response/data", read::<AgentTaskPlan>),
        ],
    },
    Coverage {
        id: "gateway.quota.check",
        checks: &[
            Emits("/request", sample::quota_check),
            Reads("/response", read::<DataEnvelope<QuotaCheck>>),
            Reads("/response/data", read::<QuotaCheck>),
            Reads(
                "/response/data/limit",
                read::<gateway_core::quota::QuotaLimitWire>,
            ),
        ],
    },
    Coverage {
        id: "gateway.quota.record",
        checks: &[
            Emits("/request", sample::usage_record),
            Reads("/response", read::<DataEnvelope<UsageRecorded>>),
            Reads("/response/data", read::<UsageRecorded>),
        ],
    },
    Coverage {
        id: "gateway.quota.reserve",
        checks: &[
            Emits("/request", sample::user_reserve),
            Reads("/response", read::<DataEnvelope<BudgetReservation>>),
            Reads("/response/data", read::<BudgetReservation>),
        ],
    },
    Coverage {
        id: "gateway.quota.settle",
        checks: &[
            Emits("/request", sample::user_settle),
            Reads("/response", read::<SettleResponse>),
        ],
    },
    Coverage {
        id: "gateway.integrationKeys.budgetReserve",
        checks: &[
            Emits("/request", sample::key_reserve),
            Reads("/response", read::<DataEnvelope<BudgetReservation>>),
            Reads("/response/data", read::<BudgetReservation>),
        ],
    },
    Coverage {
        id: "gateway.integrationKeys.budgetSettle",
        checks: &[
            Emits("/request", sample::key_settle),
            Reads("/response", read::<SettleResponse>),
        ],
    },
    Coverage {
        id: "gateway.sessionExports.register",
        checks: &[
            Emits("/request", sample::session_export_register),
            Reads("/response", read::<DataEnvelope<SessionExportRegistration>>),
            Reads("/response/data", read::<SessionExportRegistration>),
        ],
    },
    Coverage {
        id: "gateway.sessionExports.accessCheck",
        checks: &[
            Emits("/request", sample::session_export_viewer),
            Reads(
                "/response",
                read::<DataEnvelope<SessionExportAuthorization>>,
            ),
            Reads("/response/data", read::<SessionExportAuthorization>),
        ],
    },
    Coverage {
        id: "gateway.sessionExports.delete",
        checks: &[],
    },
    Coverage {
        id: "gateway.sessionExports.audience.get",
        checks: &[
            Reads("/response", read::<DataEnvelope<SessionExportAudienceView>>),
            Reads("/response/data", read::<SessionExportAudienceView>),
        ],
    },
    Coverage {
        id: "gateway.sessionExports.audience.update",
        checks: &[
            Emits("/request", sample::session_export_audience_update),
            Reads("/response", read::<DataEnvelope<SessionExportAudienceView>>),
            Reads("/response/data", read::<SessionExportAudienceView>),
        ],
    },
    Coverage {
        id: "gateway.evals.claim",
        checks: &[NotHandled(EVALUATIONS)],
    },
    Coverage {
        id: "gateway.evals.runs.heartbeat",
        checks: &[NotHandled(EVALUATIONS)],
    },
    Coverage {
        id: "gateway.evals.runs.results",
        checks: &[NotHandled(EVALUATIONS)],
    },
    Coverage {
        id: "gateway.evals.runs.finish",
        checks: &[NotHandled(EVALUATIONS)],
    },
    Coverage {
        id: "gateway.audit",
        checks: &[
            Emits("/request", sample::audit_event),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.dlpEvent",
        checks: &[
            Emits("/request", sample::dlp_event),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.canaryTrips",
        checks: &[
            Emits("/request", sample::canary_trip),
            Reads(
                "/response",
                read::<DataEnvelope<super::canary_trip_http::CanaryTripAccepted>>,
            ),
            Reads(
                "/response/data",
                read::<super::canary_trip_http::CanaryTripAccepted>,
            ),
        ],
    },
    Coverage {
        id: "gateway.requestLog",
        checks: &[
            Emits("/request", sample::request_log),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.traceSpans",
        checks: &[
            Emits("/request", sample::trace_spans),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.logs",
        checks: &[NotHandled(
            "the Enterprise log shipper in platform-log-rs sends this batch and checks it against the observability ingest fixture",
        )],
    },
    Coverage {
        id: "gateway.auditDroppedEvents",
        checks: &[
            Emits("/request", sample::audit_dropped),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.sessionCryptoAuditEvents",
        checks: &[
            Emits("/request", sample::session_crypto_audit),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.sessionDeleteAuditEvents",
        checks: &[
            Emits("/request", sample::session_delete_audit),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.sessionDownloadAuditEvents",
        checks: &[
            Emits("/request", sample::session_download_audit),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.sessionRetentionAuditEvents",
        checks: &[
            Emits("/request", sample::session_retention_audit),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.toolApprovalAuditEvents",
        checks: &[
            Emits("/request", sample::tool_approval_audit),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.usageProvisionalAuditEvents",
        checks: &[
            Emits("/request", sample::provisional_audit),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.webAccessEvents",
        checks: &[
            Emits("/request", sample::web_access_events),
            Reads("/response", read::<DataEnvelope<EntryAcceptance>>),
            Reads("/response/data", read::<EntryAcceptance>),
        ],
    },
    Coverage {
        id: "gateway.mcpToolCalls",
        checks: &[
            Emits("/request", sample::mcp_tool_calls),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "gateway.deviceRefusals",
        checks: &[
            Emits("/request", sample::device_refusals),
            Reads("/response", read::<DataEnvelope<PartialAcceptance>>),
            Reads("/response/data", read::<PartialAcceptance>),
        ],
    },
    Coverage {
        id: "gateway.deviceRefusals.heartbeat",
        checks: &[
            Emits("/request", sample::device_heartbeat),
            Reads("/response", read::<DataEnvelope<AcceptedCount>>),
            Reads("/response/data", read::<AcceptedCount>),
        ],
    },
    Coverage {
        id: "console.users.sessions.messages",
        checks: &[Emits("/response", sample::console_session_messages)],
    },
    Coverage {
        id: "console.mcpServers.credentialPurges",
        checks: &[
            Reads("/request", read::<PurgeServerCredentialsBody>),
            Emits("/response", sample::credential_purge),
        ],
    },
    Coverage {
        id: "console.mcpAuthorizationDiscoveries.create",
        checks: &[
            Reads("/request", read::<DiscoveryRequestBody>),
            Emits("/response", sample::authorization_discovery),
        ],
    },
    Coverage {
        id: "console.ollama.connectionCheck",
        checks: &[
            Reads("/request", read::<ConnectionRequest>),
            Emits("/response", sample::ollama_connection_check),
        ],
    },
    Coverage {
        id: "console.webSearch.health",
        checks: &[Emits("/response", sample::web_search_health)],
    },
];
