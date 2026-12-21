import z from "zod"

export const AttachmentView = z.strictObject({
  filename: z.string(),
  id: z.uuid(),
  mime: z.string(),
  sealedContentUnavailable: z.boolean().optional(),
  sizeBytes: z.number().int(),
})

export type AttachmentView = z.infer<typeof AttachmentView>

export const AudienceDepartment = z.strictObject({ code: z.string().nullable(), id: z.uuid(), name: z.string() })

export type AudienceDepartment = z.infer<typeof AudienceDepartment>

export const AudienceKinds = z.strictObject({
  departments: z.boolean(),
  includeSubDepartments: z.boolean(),
  roles: z.boolean(),
  users: z.boolean(),
})

export type AudienceKinds = z.infer<typeof AudienceKinds>

export const AudienceRole = z.strictObject({ id: z.uuid(), name: z.string() })

export type AudienceRole = z.infer<typeof AudienceRole>

export const AudienceUser = z.strictObject({
  displayName: z.string().nullable(),
  email: z.string().nullable(),
  id: z.uuid(),
})

export type AudienceUser = z.infer<typeof AudienceUser>

export const AuthorizationStatus = z.enum(["initiated", "launched", "completed", "failed"])

export type AuthorizationStatus = z.infer<typeof AuthorizationStatus>

export const AuthorizationStatusPayload = z.strictObject({ authorizationId: z.uuid(), status: AuthorizationStatus })

export type AuthorizationStatusPayload = z.infer<typeof AuthorizationStatusPayload>

export const BeginAuthorizationResult = z.strictObject({
  authorizationId: z.uuid(),
  expiresAt: z.iso.datetime(),
  launchUrl: z.string(),
  server: z.string(),
})

export type BeginAuthorizationResult = z.infer<typeof BeginAuthorizationResult>

export const BudgetLimitKind = z.enum(["requests", "tokens", "cost"])

export type BudgetLimitKind = z.infer<typeof BudgetLimitKind>

export const BudgetPeriod = z.enum(["daily", "monthly"])

export type BudgetPeriod = z.infer<typeof BudgetPeriod>

export const BudgetScope = z.enum(["tenant", "integration_key", "user", "role", "department"])

export type BudgetScope = z.infer<typeof BudgetScope>

export const BudgetWarned = z.strictObject({
  limit: BudgetLimitKind,
  period: BudgetPeriod,
  periodStart: z.iso.datetime(),
  scope: BudgetScope,
})

export type BudgetWarned = z.infer<typeof BudgetWarned>

export const ProviderAuthType = z.enum(["api_key", "local"])

export type ProviderAuthType = z.infer<typeof ProviderAuthType>

export const ModelInputModality = z.enum(["text", "image", "pdf", "audio", "video"])

export type ModelInputModality = z.infer<typeof ModelInputModality>

export const ModelLimit = z.strictObject({ context: z.number().int().min(0), output: z.number().int().min(0) })

export type ModelLimit = z.infer<typeof ModelLimit>

export const ChatProviderModel = z.strictObject({
  id: z.string(),
  inputModalities: z.array(ModelInputModality).nullable().optional(),
  limit: ModelLimit,
  name: z.string(),
})

export type ChatProviderModel = z.infer<typeof ChatProviderModel>

export const ChatProvider = z.strictObject({
  authType: z.union([ProviderAuthType, z.null()]),
  defaultModelId: z.string(),
  id: z.string(),
  models: z.record(z.string(), ChatProviderModel),
  name: z.string(),
})

export type ChatProvider = z.infer<typeof ChatProvider>

export const ClientEventCode = z.enum([
  "sign_in_failed_client",
  "gateway_unreachable",
  "provider_refused",
  "boundary_error",
  "bootstrap_failed",
  "fetch_failed",
])

export type ClientEventCode = z.infer<typeof ClientEventCode>

export const ClientEventRoute = z
  .string()
  .max(64)
  .regex(new RegExp("^(?:other|/|(?:/(?:[a-z]+(?:-[a-z]+)*|:[a-z][A-Za-z]*))+)$"))

export type ClientEventRoute = z.infer<typeof ClientEventRoute>

export const ClientEvent = z.strictObject({
  clientVersion: z.string().regex(new RegExp("^[A-Za-z0-9.+-]{1,64}$")),
  code: ClientEventCode,
  errorCode: z.string().regex(new RegExp("^[a-z_]{1,64}$")).nullable().optional(),
  occurredAt: z.iso.datetime(),
  requestId: z.uuid().nullable().optional(),
  route: ClientEventRoute,
})

export type ClientEvent = z.infer<typeof ClientEvent>

export const ClientEventsAccepted = z.strictObject({ accepted: z.number().int().min(0) })

export type ClientEventsAccepted = z.infer<typeof ClientEventsAccepted>

export const ClientEventsRequest = z.strictObject({ events: z.array(ClientEvent).min(1).max(20) })

export type ClientEventsRequest = z.infer<typeof ClientEventsRequest>

export const ContextCompacted = z.strictObject({ message: z.string() })

export type ContextCompacted = z.infer<typeof ContextCompacted>

export const CreateSessionRequest = z.strictObject({
  modelId: z.string().nullable().optional(),
  personaId: z.uuid().nullable().optional(),
  providerId: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
})

export type CreateSessionRequest = z.infer<typeof CreateSessionRequest>

export const DepartmentGrant = z.strictObject({ id: z.uuid(), includeSubDepartments: z.boolean().optional() })

export type DepartmentGrant = z.infer<typeof DepartmentGrant>

export const ShareGrants = z.strictObject({
  departments: z.array(DepartmentGrant).max(100).optional(),
  roles: z.array(z.uuid()).max(100).optional(),
  users: z.array(z.uuid()).max(200).optional(),
})

export type ShareGrants = z.infer<typeof ShareGrants>

export const SharePurpose = z.enum(["colleague", "support", "archive"])

export type SharePurpose = z.infer<typeof SharePurpose>

export const CreateShareRequest = z.strictObject({
  grants: ShareGrants,
  purpose: z.union([SharePurpose, z.null()]).optional(),
  ttlDays: z.number().int().min(1).max(3650).nullable().optional(),
})

export type CreateShareRequest = z.infer<typeof CreateShareRequest>

export const DeclarativePluginTool = z.strictObject({ description: z.string(), name: z.string() })

export type DeclarativePluginTool = z.infer<typeof DeclarativePluginTool>

export const DeclarativePluginSummary = z.strictObject({
  description: z.string().nullable(),
  enabled: z.boolean(),
  id: z.uuid(),
  name: z.string(),
  tools: z.array(DeclarativePluginTool),
})

export type DeclarativePluginSummary = z.infer<typeof DeclarativePluginSummary>

export const DeclarativeToolCallRequest = z.strictObject({ arguments: z.string().optional(), tool: z.string() })

export type DeclarativeToolCallRequest = z.infer<typeof DeclarativeToolCallRequest>

export const DeclarativeToolCallResult = z.strictObject({ result: z.string() })

export type DeclarativeToolCallResult = z.infer<typeof DeclarativeToolCallResult>

export const EditTurnRequest = z.strictObject({ content: z.string(), model: z.string().nullable().optional() })

export type EditTurnRequest = z.infer<typeof EditTurnRequest>

export const EligibleDepartmentView = z.strictObject({ departmentId: z.string(), displayName: z.string() })

export type EligibleDepartmentView = z.infer<typeof EligibleDepartmentView>

export const EligibleProjectView = z.strictObject({ displayName: z.string(), projectId: z.string() })

export type EligibleProjectView = z.infer<typeof EligibleProjectView>

export const EligibleTeamView = z.strictObject({ displayName: z.string(), teamId: z.string() })

export type EligibleTeamView = z.infer<typeof EligibleTeamView>

export const FetchFormat = z.enum(["markdown", "text", "html"])

export type FetchFormat = z.infer<typeof FetchFormat>

export const FolderRequest = z.strictObject({ name: z.string() })

export type FolderRequest = z.infer<typeof FolderRequest>

export const FolderView = z.strictObject({
  createdAt: z.iso.datetime(),
  id: z.uuid(),
  name: z.string(),
  sealedContentUnavailable: z.boolean().optional(),
})

export type FolderView = z.infer<typeof FolderView>

export const IntegrationKeyRotationDue = z.strictObject({ due: z.boolean(), dueAt: z.iso.datetime().nullable() })

export type IntegrationKeyRotationDue = z.infer<typeof IntegrationKeyRotationDue>

export const ManagedCommand = z.strictObject({
  agent: z.string().nullable(),
  description: z.string().nullable(),
  id: z.uuid(),
  model: z.string().nullable(),
  name: z.string(),
  template: z.string(),
})

export type ManagedCommand = z.infer<typeof ManagedCommand>

export const McpAudienceBinding = z.enum(["provider_asserted", "gateway_only"])

export type McpAudienceBinding = z.infer<typeof McpAudienceBinding>

export const McpCallPayload = z.strictObject({
  gate: z.string(),
  generation: z.string(),
  generationStale: z.boolean(),
  isError: z.boolean(),
  policyName: z.string(),
  result: z.string(),
  tool: z.string(),
})

export type McpCallPayload = z.infer<typeof McpCallPayload>

export const McpCredentialMode = z.enum(["none", "tenant_shared", "per_user_oauth", "ema", "identity_forward"])

export type McpCredentialMode = z.infer<typeof McpCredentialMode>

export const McpCredentialState = z.enum(["active", "reauthentication_required", "revoked"])

export type McpCredentialState = z.infer<typeof McpCredentialState>

export const McpTokenType = z.enum(["bearer"])

export type McpTokenType = z.infer<typeof McpTokenType>

export const McpCredentialStatus = z.strictObject({
  accessTokenExpiresAt: z.iso.datetime().nullable(),
  audience: z.string(),
  audienceBinding: McpAudienceBinding,
  connectedAt: z.iso.datetime(),
  issuer: z.string().nullable(),
  mcpServerId: z.string(),
  purpose: z.string(),
  refreshable: z.boolean(),
  revokedAt: z.iso.datetime().nullable(),
  rotationGeneration: z.number().int(),
  scope: z.string().nullable(),
  state: McpCredentialState,
  tokenType: McpTokenType,
  updatedAt: z.iso.datetime(),
})

export type McpCredentialStatus = z.infer<typeof McpCredentialStatus>

export const McpGateRequirementValue = z.enum(["none", "human_gate"])

export type McpGateRequirementValue = z.infer<typeof McpGateRequirementValue>

export const McpGovernanceMode = z.enum(["observe", "enforce"])

export type McpGovernanceMode = z.infer<typeof McpGovernanceMode>

export const McpInventoryFunction = z.strictObject({
  description: z.string().nullable(),
  name: z.string(),
  parameters: z.record(z.string(), z.json()),
})

export type McpInventoryFunction = z.infer<typeof McpInventoryFunction>

export const McpInventoryServer = z.strictObject({
  gateRequirement: McpGateRequirementValue,
  generation: z.string(),
  serverName: z.string(),
  toolCount: z.number().int().min(0),
})

export type McpInventoryServer = z.infer<typeof McpInventoryServer>

export const McpUnavailableReason = z.enum([
  "user_authorization_required",
  "credential_unavailable",
  "server_misconfigured",
  "server_unreachable",
  "excluded_by_governance",
])

export type McpUnavailableReason = z.infer<typeof McpUnavailableReason>

export const McpPendingServer = z.strictObject({
  credentialMode: McpCredentialMode,
  reason: McpUnavailableReason,
  serverName: z.string(),
})

export type McpPendingServer = z.infer<typeof McpPendingServer>

export const McpToolSeverity = z.enum(["read", "unknown", "destructive", "forced"])

export type McpToolSeverity = z.infer<typeof McpToolSeverity>

export const McpInventoryTool = z.strictObject({
  definitionHash: z.string(),
  function: McpInventoryFunction,
  gateRequirement: McpGateRequirementValue,
  policyName: z.string(),
  serverName: z.string(),
  severity: McpToolSeverity,
  wireName: z.string(),
})

export type McpInventoryTool = z.infer<typeof McpInventoryTool>

export const McpInventoryPayload = z.strictObject({
  generation: z.string(),
  governanceMode: McpGovernanceMode,
  policyVersion: z.string(),
  servers: z.array(McpInventoryServer),
  serversPendingAuthorization: z.array(McpPendingServer),
  tools: z.array(McpInventoryTool),
})

export type McpInventoryPayload = z.infer<typeof McpInventoryPayload>

export const McpToolCallRequest = z.strictObject({
  arguments: z.string().optional(),
  gate: z.string().nullable().optional(),
  generation: z.string().nullable().optional(),
  persona: z.string().nullable().optional(),
  tool: z.string(),
})

export type McpToolCallRequest = z.infer<typeof McpToolCallRequest>

export const MemoryDestination = z.enum(["user", "team", "department", "project", "enterprise"])

export type MemoryDestination = z.infer<typeof MemoryDestination>

export const MessageRole = z.enum(["user", "assistant", "system"])

export type MessageRole = z.infer<typeof MessageRole>

export const ToolEventStatus = z.enum(["done", "error"])

export type ToolEventStatus = z.infer<typeof ToolEventStatus>

export const ToolEventView = z.strictObject({
  content: z.string(),
  createdAt: z.iso.datetime(),
  description: z.string().nullable().optional(),
  id: z.uuid(),
  prompt: z.string().nullable().optional(),
  sealedContentUnavailable: z.boolean().optional(),
  status: ToolEventStatus,
  subagentType: z.string().nullable().optional(),
  toolCallId: z.string(),
  toolName: z.string(),
})

export type ToolEventView = z.infer<typeof ToolEventView>

export const MessageView = z.strictObject({
  attachments: z.array(AttachmentView).optional(),
  content: z.string(),
  createdAt: z.iso.datetime(),
  id: z.uuid(),
  modelId: z.string().nullable(),
  parentId: z.uuid().nullable(),
  personaName: z.string().nullable().optional(),
  providerId: z.string().nullable(),
  role: MessageRole,
  sealedContentUnavailable: z.boolean().optional(),
  tokensCompletion: z.number().int(),
  tokensPrompt: z.number().int(),
  toolEvents: z.array(ToolEventView).optional(),
})

export type MessageView = z.infer<typeof MessageView>

export const PersonaPermissionRule = z.union([z.string(), z.record(z.string(), z.string())])

export type PersonaPermissionRule = z.infer<typeof PersonaPermissionRule>

export const PolicyHoldReason = z.enum(["policy_blocked", "policy_block_limit", "session_limit"])

export type PolicyHoldReason = z.infer<typeof PolicyHoldReason>

export const PolicyHold = z.strictObject({
  acknowledgementRequired: z.boolean(),
  class: z.string(),
  heldAt: z.iso.datetime(),
  reason: PolicyHoldReason,
})

export type PolicyHold = z.infer<typeof PolicyHold>

export const ProviderRetryStage = z.enum(["waiting", "reopened"])

export type ProviderRetryStage = z.infer<typeof ProviderRetryStage>

export const ProviderRetried = z.strictObject({ stage: ProviderRetryStage })

export type ProviderRetried = z.infer<typeof ProviderRetried>

export const PurgeUnavailableRequest = z.strictObject({
  purgeAllUnavailable: z.boolean().optional(),
  reason: z.string().nullable().optional(),
  sessionIds: z.array(z.uuid()).optional(),
})

export type PurgeUnavailableRequest = z.infer<typeof PurgeUnavailableRequest>

export const QuotaLimitKind = z.enum(["tokens", "cost"])

export type QuotaLimitKind = z.infer<typeof QuotaLimitKind>

export const QuotaLimit = z.strictObject({
  blockedUntil: z.iso.datetime().nullable(),
  kind: QuotaLimitKind,
  name: z.string().nullable(),
})

export type QuotaLimit = z.infer<typeof QuotaLimit>

export const RateLimitSnapshot = z.strictObject({
  limitTokens: z.number().int().min(0).nullable(),
  remainingTokens: z.number().int().min(0).nullable(),
  resetTokensMs: z.number().int().min(0).nullable(),
})

export type RateLimitSnapshot = z.infer<typeof RateLimitSnapshot>

export const ReasoningDelta = z.strictObject({ thinking: z.string() })

export type ReasoningDelta = z.infer<typeof ReasoningDelta>

export const ReasoningEffort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh"])

export type ReasoningEffort = z.infer<typeof ReasoningEffort>

export const ResealTitleRequest = z.strictObject({ title: z.string() })

export type ResealTitleRequest = z.infer<typeof ResealTitleRequest>

export const RetryTurnRequest = z.strictObject({ model: z.string().nullable().optional() })

export type RetryTurnRequest = z.infer<typeof RetryTurnRequest>

export const RotateIntegrationKeyRequest = z.strictObject({ overlapSeconds: z.number().int().min(0).optional() })

export type RotateIntegrationKeyRequest = z.infer<typeof RotateIntegrationKeyRequest>

export const RotatedIntegrationKey = z.strictObject({ plaintextToken: z.string() })

export type RotatedIntegrationKey = z.infer<typeof RotatedIntegrationKey>

export const SealedContentPurgeResult = z.strictObject({
  purgedSessionIds: z.array(z.uuid()),
  sessionIdsTruncated: z.boolean(),
  sessionsPurged: z.number().int().min(0),
})

export type SealedContentPurgeResult = z.infer<typeof SealedContentPurgeResult>

export const SealedContentSessionStatus = z.strictObject({
  sessionId: z.uuid(),
  tagsUnavailable: z.boolean(),
  titleUnavailable: z.boolean(),
  unavailableAttachmentCount: z.number().int().min(0),
  unavailableMessageCount: z.number().int().min(0),
})

export type SealedContentSessionStatus = z.infer<typeof SealedContentSessionStatus>

export const SealedContentReport = z.strictObject({
  affectedSessionIds: z.array(z.uuid()),
  attachmentsUnavailable: z.number().int().min(0),
  foldersAffected: z.number().int().min(0),
  foldersScanned: z.number().int().min(0),
  messagesUnavailable: z.number().int().min(0),
  scannedAt: z.iso.datetime(),
  sessionIdsTruncated: z.boolean(),
  sessions: z.array(SealedContentSessionStatus),
  sessionsAffected: z.number().int().min(0),
  sessionsScanned: z.number().int().min(0),
})

export type SealedContentReport = z.infer<typeof SealedContentReport>

export const SealedTitle = z.strictObject({ title: z.string() })

export type SealedTitle = z.infer<typeof SealedTitle>

export const SearchCategory = z.enum(["general", "news", "science", "it"])

export type SearchCategory = z.infer<typeof SearchCategory>

export const SelectablePersona = z.strictObject({
  color: z.string().nullable(),
  description: z.string().nullable(),
  enabled: z.boolean(),
  hidden: z.boolean(),
  mode: z.string().nullable(),
  name: z.string(),
  permission: z.record(z.string(), PersonaPermissionRule),
})

export type SelectablePersona = z.infer<typeof SelectablePersona>

export const SessionDownloadFormat = z.enum(["markdown"])

export type SessionDownloadFormat = z.infer<typeof SessionDownloadFormat>

export const SessionDownload = z.strictObject({
  content: z.string(),
  exportedAt: z.iso.datetime(),
  format: SessionDownloadFormat,
  mediaType: z.string(),
  messageCount: z.number().int().min(0),
  sealedContentUnavailable: z.boolean().optional(),
  sessionId: z.uuid(),
  title: z.string(),
})

export type SessionDownload = z.infer<typeof SessionDownload>

export const SessionMemoryConsentView = z.strictObject({
  destination: z.union([MemoryDestination, z.null()]).optional(),
  destinationDepartmentId: z.string().nullable().optional(),
  destinationProjectId: z.string().nullable().optional(),
  destinationTeamId: z.string().nullable().optional(),
  eligibleDepartments: z.array(EligibleDepartmentView),
  eligibleProjects: z.array(EligibleProjectView),
  eligibleTeams: z.array(EligibleTeamView),
  memoryAllowed: z.boolean(),
})

export type SessionMemoryConsentView = z.infer<typeof SessionMemoryConsentView>

export const SessionSummary = z.strictObject({
  activeLeafId: z.uuid().nullable(),
  archivedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  folderId: z.uuid().nullable(),
  id: z.uuid(),
  modelId: z.string().nullable(),
  policyHold: z.union([PolicyHold, z.null()]),
  providerId: z.string().nullable(),
  sealedContentUnavailable: z.boolean().optional(),
  shared: z.boolean().optional(),
  tags: z.array(z.string()),
  title: z.string(),
  updatedAt: z.iso.datetime(),
})

export type SessionSummary = z.infer<typeof SessionSummary>

export const SetSessionMemoryConsentRequest = z.strictObject({
  destinationDepartmentId: z.string().nullable().optional(),
  destinationProjectId: z.string().nullable().optional(),
  destinationTeamId: z.string().nullable().optional(),
  memoryAllowed: z.boolean(),
})

export type SetSessionMemoryConsentRequest = z.infer<typeof SetSessionMemoryConsentRequest>

export const ShareAudienceKind = z.enum(["user", "role", "department"])

export type ShareAudienceKind = z.infer<typeof ShareAudienceKind>

export const ShareAudienceEntry = z.strictObject({
  email: z.string().nullable(),
  id: z.uuid(),
  includeSubDepartments: z.boolean().optional(),
  kind: ShareAudienceKind,
  name: z.string().nullable(),
})

export type ShareAudienceEntry = z.infer<typeof ShareAudienceEntry>

export const ShareAccess = z.strictObject({
  audience: z.array(ShareAudienceEntry),
  expiresAt: z.iso.datetime(),
  exportId: z.uuid(),
  legalHold: z.boolean().optional(),
  purpose: SharePurpose,
  shareId: z.uuid(),
  sharedAt: z.iso.datetime(),
})

export type ShareAccess = z.infer<typeof ShareAccess>

export const SharePolicySummary = z.strictObject({
  allowedPurposes: z.array(SharePurpose),
  audience: AudienceKinds,
  defaultTtlDays: z.number().int().min(0),
  enabled: z.boolean(),
  maxTtlDays: z.number().int().min(0),
  ownerCanDownload: z.boolean(),
  supportRoleIds: z.array(z.uuid()),
})

export type SharePolicySummary = z.infer<typeof SharePolicySummary>

export const ShareAudienceResponse = z.strictObject({
  departments: z.array(AudienceDepartment),
  policy: SharePolicySummary,
  roles: z.array(AudienceRole),
  supportRoles: z.array(AudienceRole),
  users: z.array(AudienceUser),
})

export type ShareAudienceResponse = z.infer<typeof ShareAudienceResponse>

export const ShareInfo = z.strictObject({
  expiresAt: z.iso.datetime(),
  exportId: z.uuid(),
  purpose: SharePurpose,
  shareId: z.uuid(),
})

export type ShareInfo = z.infer<typeof ShareInfo>

export const SharePolicyView = z.strictObject({
  downloadAllowed: z.boolean(),
  policy: SharePolicySummary,
  sharingAllowed: z.boolean(),
})

export type SharePolicyView = z.infer<typeof SharePolicyView>

export const ShareProvenance = z.strictObject({
  expiresAt: z.iso.datetime(),
  ownerDisplayName: z.string().nullable(),
  purpose: SharePurpose,
  sharedAt: z.iso.datetime(),
  via: z.string(),
})

export type ShareProvenance = z.infer<typeof ShareProvenance>

export const SharedMessage = z.strictObject({
  content: z.string(),
  createdAt: z.iso.datetime(),
  role: MessageRole,
  sealedContentUnavailable: z.boolean().optional(),
})

export type SharedMessage = z.infer<typeof SharedMessage>

export const SharedView = z.strictObject({
  provenance: ShareProvenance,
  sealedContentUnavailable: z.boolean().optional(),
  shared: z.boolean(),
  title: z.string(),
})

export type SharedView = z.infer<typeof SharedView>

export const SkillSummary = z.strictObject({
  description: z.string().nullable(),
  disabled: z.boolean(),
  name: z.string(),
})

export type SkillSummary = z.infer<typeof SkillSummary>

export const SubagentDelta = z.strictObject({ content: z.string(), id: z.string() })

export type SubagentDelta = z.infer<typeof SubagentDelta>

export const ToolRunStatus = z.enum(["done", "error"])

export type ToolRunStatus = z.infer<typeof ToolRunStatus>

export const SubagentDone = z.strictObject({ id: z.string(), status: ToolRunStatus })

export type SubagentDone = z.infer<typeof SubagentDone>

export const SubagentFailureCode = z.enum(["invalid_arguments", "subagent_failed", "console_unavailable"])

export type SubagentFailureCode = z.infer<typeof SubagentFailureCode>

export const TaskArgumentField = z.enum(["description", "subagent_type", "prompt"])

export type TaskArgumentField = z.infer<typeof TaskArgumentField>

export const SubagentFailed = z.strictObject({
  code: SubagentFailureCode,
  id: z.string(),
  message: z.string(),
  missingFields: z.array(TaskArgumentField).optional(),
})

export type SubagentFailed = z.infer<typeof SubagentFailed>

export const SubagentStarted = z.strictObject({
  description: z.string(),
  id: z.string(),
  prompt: z.string(),
  subagentType: z.string(),
})

export type SubagentStarted = z.infer<typeof SubagentStarted>

export const SummarizeResult = z.strictObject({
  compacted: z.boolean(),
  promptTokensAfter: z.number().int().min(0).nullable().optional(),
})

export type SummarizeResult = z.infer<typeof SummarizeResult>

export const SummarizeSessionRequest = z.strictObject({
  auto: z.boolean().optional(),
  modelId: z.string(),
  providerId: z.string(),
})

export type SummarizeSessionRequest = z.infer<typeof SummarizeSessionRequest>

export const TextDelta = z.strictObject({ content: z.string() })

export type TextDelta = z.infer<typeof TextDelta>

export const TimeRange = z.enum(["day", "week", "month", "year"])

export type TimeRange = z.infer<typeof TimeRange>

export const ToolApprovalDecisionKind = z.enum(["allow_once", "allow_always", "deny"])

export type ToolApprovalDecisionKind = z.infer<typeof ToolApprovalDecisionKind>

export const ToolApprovalDecision = z.strictObject({ decision: ToolApprovalDecisionKind })

export type ToolApprovalDecision = z.infer<typeof ToolApprovalDecision>

export const ToolApprovalOutcome = z.enum(["allowed_once", "allowed_for_session", "denied", "timed_out"])

export type ToolApprovalOutcome = z.infer<typeof ToolApprovalOutcome>

export const ToolApprovalRequested = z.strictObject({
  argumentsSummary: z.string(),
  expiresAt: z.iso.datetime(),
  id: z.string(),
  serverName: z.string(),
  sessionApproval: z.boolean(),
  toolName: z.string(),
})

export type ToolApprovalRequested = z.infer<typeof ToolApprovalRequested>

export const ToolApprovalResolved = z.strictObject({ id: z.string(), outcome: ToolApprovalOutcome })

export type ToolApprovalResolved = z.infer<typeof ToolApprovalResolved>

export const ToolCallRequested = z.strictObject({ arguments: z.string(), id: z.string(), name: z.string() })

export type ToolCallRequested = z.infer<typeof ToolCallRequested>

export const ToolEnded = z.strictObject({ id: z.string(), status: ToolRunStatus, toolName: z.string() })

export type ToolEnded = z.infer<typeof ToolEnded>

export const ToolStarted = z.strictObject({ id: z.string(), toolName: z.string() })

export type ToolStarted = z.infer<typeof ToolStarted>

export const TurnAttachment = z.strictObject({ dataBase64: z.string(), filename: z.string(), mimeType: z.string() })

export type TurnAttachment = z.infer<typeof TurnAttachment>

export const TurnCompaction = z.enum(["gateway", "client"])

export type TurnCompaction = z.infer<typeof TurnCompaction>

export const TurnUsage = z.strictObject({
  cacheReadTokens: z.number().int().min(0).nullable().optional(),
  cacheWriteTokens: z.number().int().min(0).nullable().optional(),
  completionTokens: z.number().int().min(0),
  promptTokens: z.number().int().min(0),
  reasoningTokens: z.number().int().min(0).nullable().optional(),
})

export type TurnUsage = z.infer<typeof TurnUsage>

export const TurnFinishReason = z.enum([
  "stop",
  "length",
  "tool_calls",
  "content_filter",
  "policy_blocked",
  "policy_block_limit",
])

export type TurnFinishReason = z.infer<typeof TurnFinishReason>

export const TurnFinished = z.strictObject({
  assistantMessageId: z.uuid().nullable().optional(),
  finishReason: TurnFinishReason,
  policyHold: z.union([PolicyHold, z.null()]),
  refusalClass: z.string().nullable(),
})

export type TurnFinished = z.infer<typeof TurnFinished>

export const TurnFailureCode = z.enum([
  "provider_rejected",
  "provider_unauthorized",
  "provider_rate_limited",
  "provider_unavailable",
  "provider_timeout",
  "provider_not_configured",
  "provider_credential_required",
  "upstream_failed",
  "context_length_exceeded",
  "model_not_available",
  "prompt_too_large_for_policy",
  "content_policy_blocked",
  "dlp_blocked",
  "dlp_reply_withheld",
  "attachment_refused",
  "quota_exceeded",
  "budget_exceeded",
  "rate_limited",
  "account_suspended",
  "license_required",
  "forbidden",
  "device_refused",
  "mandatory_retrieval_unavailable",
  "tool_denied",
  "tool_not_allowed",
  "advisor_blocked",
  "advisor_unavailable",
  "mcp_authorization_required",
  "mcp_server_unavailable",
  "mcp_tool_timeout",
  "approval_required",
  "console_unavailable",
  "accounting_unavailable",
  "unauthorized",
  "turn_failed",
])

export type TurnFailureCode = z.infer<typeof TurnFailureCode>

export const TurnFailed = z.strictObject({
  code: TurnFailureCode,
  limit: z.union([QuotaLimit, z.null()]).optional(),
  message: z.string(),
})

export type TurnFailed = z.infer<typeof TurnFailed>

export const TurnEvent = z.discriminatedUnion("event", [
  z.strictObject({ data: TextDelta, event: z.literal("turn.text.appended") }),
  z.strictObject({ data: ReasoningDelta, event: z.literal("turn.reasoning.appended") }),
  z.strictObject({ data: ToolCallRequested, event: z.literal("turn.tool_call.requested") }),
  z.strictObject({ data: TurnUsage, event: z.literal("turn.usage.reported") }),
  z.strictObject({ data: RateLimitSnapshot, event: z.literal("turn.rate_limit.reported") }),
  z.strictObject({ data: TurnFinished, event: z.literal("turn.finished") }),
  z.strictObject({ data: TurnFailed, event: z.literal("turn.failed") }),
  z.strictObject({ data: ContextCompacted, event: z.literal("session.context.compacted") }),
  z.strictObject({ data: ProviderRetried, event: z.literal("turn.provider.retried") }),
  z.strictObject({ data: ToolStarted, event: z.literal("turn.tool.started") }),
  z.strictObject({ data: ToolEnded, event: z.literal("turn.tool.finished") }),
  z.strictObject({ data: SubagentStarted, event: z.literal("subagent.started") }),
  z.strictObject({ data: SubagentDelta, event: z.literal("subagent.text.appended") }),
  z.strictObject({ data: SubagentDone, event: z.literal("subagent.finished") }),
  z.strictObject({ data: SubagentFailed, event: z.literal("subagent.failed") }),
  z.strictObject({ data: BudgetWarned, event: z.literal("turn.budget.warned") }),
  z.strictObject({ data: ToolApprovalRequested, event: z.literal("turn.approval.requested") }),
  z.strictObject({ data: ToolApprovalResolved, event: z.literal("turn.approval.resolved") }),
])

export type TurnEvent = z.infer<typeof TurnEvent>

export const TurnRole = z.enum(["user", "assistant", "system", "tool"])

export type TurnRole = z.infer<typeof TurnRole>

export const TurnToolCallFunction = z.strictObject({ arguments: z.string(), name: z.string() })

export type TurnToolCallFunction = z.infer<typeof TurnToolCallFunction>

export const TurnToolKind = z.enum(["function"])

export type TurnToolKind = z.infer<typeof TurnToolKind>

export const TurnToolCall = z.strictObject({ function: TurnToolCallFunction, id: z.string(), type: TurnToolKind })

export type TurnToolCall = z.infer<typeof TurnToolCall>

export const TurnMessage = z.strictObject({
  attachments: z.array(TurnAttachment).optional(),
  content: z.string().nullable().optional(),
  role: TurnRole,
  toolCallId: z.string().nullable().optional(),
  toolCalls: z.array(TurnToolCall).nullable().optional(),
})

export type TurnMessage = z.infer<typeof TurnMessage>

export const TurnToolChoice = z.enum(["auto", "none", "required"])

export type TurnToolChoice = z.infer<typeof TurnToolChoice>

export const TurnToolFunction = z.strictObject({
  description: z.string().nullable().optional(),
  name: z.string(),
  parameters: z.record(z.string(), z.json()),
})

export type TurnToolFunction = z.infer<typeof TurnToolFunction>

export const TurnToolDefinition = z.strictObject({ function: TurnToolFunction, type: TurnToolKind })

export type TurnToolDefinition = z.infer<typeof TurnToolDefinition>

export const TurnRequest = z.strictObject({
  attachments: z.array(TurnAttachment).optional(),
  compaction: TurnCompaction.optional(),
  declarativePluginNames: z.array(z.string()).optional(),
  maxTokens: z.number().int().min(0).nullable().optional(),
  mcpNames: z.array(z.string()).optional(),
  messages: z.array(TurnMessage),
  model: z.string(),
  omittedAttachments: z.number().int().min(0).optional(),
  personaId: z.uuid().nullable().optional(),
  personaName: z.string().nullable().optional(),
  providerId: z.string().nullable().optional(),
  reasoningEffort: z.union([ReasoningEffort, z.null()]).optional(),
  skillNames: z.array(z.string()).optional(),
  systemOverride: z.string().nullable().optional(),
  temperature: z.number().nullable().optional(),
  toolChoice: z.union([TurnToolChoice, z.null()]).optional(),
  toolPreferences: z.record(z.string(), z.boolean()).optional(),
  tools: z.array(TurnToolDefinition).nullable().optional(),
  topP: z.number().nullable().optional(),
})

export type TurnRequest = z.infer<typeof TurnRequest>

export const UpdateSessionRequest = z.strictObject({
  activeLeafId: z.uuid().nullable().optional(),
  archived: z.boolean().nullable().optional(),
  folderId: z.uuid().nullable().optional(),
  tags: z.array(z.string()).nullable().optional(),
  title: z.string().nullable().optional(),
})

export type UpdateSessionRequest = z.infer<typeof UpdateSessionRequest>

export const UpdateShareRequest = z.strictObject({ grants: ShareGrants })

export type UpdateShareRequest = z.infer<typeof UpdateShareRequest>

export const WebEgressDetail = z.enum([
  "policy",
  "category",
  "threat_feed",
  "unrecognised_host",
  "categories_unavailable",
  "threat_feed_unavailable",
])

export type WebEgressDetail = z.infer<typeof WebEgressDetail>

export const WebClientEventKind = z.enum(["shell_egress"])

export type WebClientEventKind = z.infer<typeof WebClientEventKind>

export const WebClientEventOutcome = z.enum(["blocked", "would_block"])

export type WebClientEventOutcome = z.infer<typeof WebClientEventOutcome>

export const WebClientEvent = z.strictObject({
  categoryId: z.string().nullable().optional(),
  detail: z.union([WebEgressDetail, z.null()]).optional(),
  host: z.string(),
  kind: WebClientEventKind,
  outcome: WebClientEventOutcome,
})

export type WebClientEvent = z.infer<typeof WebClientEvent>

export const WebClientEventsAccepted = z.strictObject({ accepted: z.number().int().min(0) })

export type WebClientEventsAccepted = z.infer<typeof WebClientEventsAccepted>

export const WebClientEventsRequest = z.strictObject({ events: z.array(WebClientEvent) })

export type WebClientEventsRequest = z.infer<typeof WebClientEventsRequest>

export const WebFetchRequest = z.strictObject({
  format: z.union([FetchFormat, z.null()]).optional(),
  maxChars: z.number().int().min(0).nullable().optional(),
  timeoutSeconds: z.number().int().min(0).nullable().optional(),
  url: z.string(),
})

export type WebFetchRequest = z.infer<typeof WebFetchRequest>

export const WebFetchResponse = z.strictObject({
  content: z.string(),
  contentType: z.string(),
  title: z.string().nullable().optional(),
  truncated: z.boolean(),
  url: z.string(),
})

export type WebFetchResponse = z.infer<typeof WebFetchResponse>

export const WebSearchRequest = z.strictObject({
  category: z.union([SearchCategory, z.null()]).optional(),
  includeContent: z.boolean().nullable().optional(),
  language: z.string().nullable().optional(),
  numResults: z.number().int().min(0).nullable().optional(),
  page: z.number().int().min(0).nullable().optional(),
  query: z.string(),
  timeRange: z.union([TimeRange, z.null()]).optional(),
})

export type WebSearchRequest = z.infer<typeof WebSearchRequest>

export const WebSearchResult = z.strictObject({
  content: z.string().nullable().optional(),
  engines: z.array(z.string()),
  publishedDate: z.string().nullable().optional(),
  snippet: z.string(),
  title: z.string(),
  url: z.string(),
})

export type WebSearchResult = z.infer<typeof WebSearchResult>

export const WebSearchResponse = z.strictObject({
  query: z.string(),
  results: z.array(WebSearchResult),
  text: z.string(),
  withheld: z.number().int().min(0),
})

export type WebSearchResponse = z.infer<typeof WebSearchResponse>

export const WikiClassification = z.enum(["public", "internal", "confidential", "restricted"])

export type WikiClassification = z.infer<typeof WikiClassification>

export const WikiLibrarianMode = z.enum(["deterministic", "ellmgate_model"])

export type WikiLibrarianMode = z.infer<typeof WikiLibrarianMode>

export const WikiMaturity = z.enum([
  "observed",
  "emerging",
  "established",
  "canonical",
  "deprecated",
  "quarantined",
  "rejected",
  "superseded",
])

export type WikiMaturity = z.infer<typeof WikiMaturity>

export const WikiRetrievedSection = z.strictObject({
  classification: WikiClassification,
  heading: z.string(),
  maturity: WikiMaturity,
  sectionKey: z.string(),
})

export type WikiRetrievedSection = z.infer<typeof WikiRetrievedSection>

export const WikiRetrieval = z.strictObject({ sections: z.array(WikiRetrievedSection), text: z.string() })

export type WikiRetrieval = z.infer<typeof WikiRetrieval>

export const WikiRevisionAuthorKind = z.enum(["librarian", "human"])

export type WikiRevisionAuthorKind = z.infer<typeof WikiRevisionAuthorKind>

export const WikiTrustDecision = z.enum([
  "admit",
  "reject",
  "quarantine",
  "escalate",
  "auto_apply",
  "promote",
  "demote",
  "supersede",
  "skip",
])

export type WikiTrustDecision = z.infer<typeof WikiTrustDecision>

export const WikiTrustRationale = z.enum([
  "secret_material",
  "no_secret_material",
  "already_admitted",
  "ambiguous_intake_metadata",
  "ambiguous_authority_metadata",
  "visibility_mismatch",
  "department_mismatch",
  "empty_source_body",
  "external_authority",
  "restricted_source",
  "trusted_source",
  "missing_classification_context",
  "untrusted_maturity",
  "classification_downgrade",
  "contradiction",
  "low_reusable_value",
  "canonical_section",
  "low_confidence",
  "uncorroborated_sensitive",
  "policy_satisfied",
  "no_further_promotion",
  "below_corroboration_threshold",
  "canonical_promotion",
  "promoted",
  "human_approved",
  "proposal_pending_approval",
  "proposal_skipped",
  "librarian_proposal_failed",
  "wiki_conflict",
  "raw_conversation_heading",
  "transcript_like_wiki_body",
  "non_reusable_chatter",
  "unsafe_transcript_content",
  "destination_target_mismatch",
  "promotion_review_required",
])

export type WikiTrustRationale = z.infer<typeof WikiTrustRationale>

export const WikiSectionSummary = z.strictObject({
  authorKind: z.union([WikiRevisionAuthorKind, z.null()]),
  bodyMd: z.string(),
  classification: WikiClassification,
  escalated: z.boolean(),
  evidenceCount: z.number().int().min(0),
  heading: z.string(),
  librarianMode: z.union([WikiLibrarianMode, z.null()]),
  librarianModelId: z.string().nullable(),
  librarianPromptVersion: z.number().int().nullable(),
  maturity: WikiMaturity,
  ownerGroup: z.string(),
  pageDomain: z.string(),
  pageSlug: z.string(),
  relatedHeadings: z.array(z.string()),
  revisionNo: z.number().int().nullable(),
  sectionId: z.string(),
  sectionKey: z.string(),
  trustDecision: z.union([WikiTrustDecision, z.null()]),
  trustRationale: z.union([WikiTrustRationale, z.null()]),
  updatedAt: z.iso.datetime(),
})

export type WikiSectionSummary = z.infer<typeof WikiSectionSummary>

export const TURN_EVENT_NAMES = [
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
] as const

export const TURN_NOTICE_SUFFIX = ".warned"
