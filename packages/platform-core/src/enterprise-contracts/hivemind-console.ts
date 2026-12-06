import type { AgentConfigSectionProvider, PersonaDefaultsContribution } from "./agent-config-sections"
import type {
  AbacPolicyLifecycleStatus,
  AbacPolicyStoreWritableEntityType,
  Classification,
  ClearanceGuidance,
  DisputeStatus,
  OperatorPowerDefinition,
  PolicyEntityFormDefinition,
  SharedScopeType,
  SourceIntakeAuthority,
  SourceIntakeKind,
} from "./hivemind"
import type {
  CourierActivityPage,
  CourierAuditPage,
  CourierEmbedBackfillJob,
  CourierGraph,
  CourierGraphRebuildJob,
  CourierJob,
  CourierLibrarianDryRunJob,
  CourierPilotSimGatewayPath,
  CourierPilotSimResetJob,
  CourierPilotSimRunJob,
  CourierResult,
  CourierSection,
  CourierSectionDetail,
  CourierSessionRollupStatus,
  CourierSettings,
  CourierStatus,
} from "./hivemind-courier"
import type {
  AccessDirectoryEntry,
  AccessPolicyView,
  DepartmentAccessView,
  DepartmentSummary,
  DirectoryAccessRow,
  DisputeQueue,
  GovernanceCapabilitiesView,
  KnowledgeDispute,
  PersonAccessSummary,
  PersonKnowledgeAccess,
  PolicyCatalogueLoad,
  PolicyHistoryLoad,
  PromotionReviewDecisionResult,
  PromotionReviewQueue,
  PromotionReviewStatus,
  SharedScopeAccessView,
  SharedScopeSummary,
  SourceCandidateDetail,
  SourceCandidateQueue,
  SourceIntakeClassificationOption,
  SourceIntakeVisibilityOption,
  TrustIntegrityLoad,
  WikiSectionAccessDiagnosticUiModel,
} from "./hivemind-knowledge"

export type HiveMindHostAuth = {
  readonly tenantId: string
  readonly userId: string
  readonly email: string
  readonly sessionId?: string
}

export type HiveMindHostOperator = {
  readonly tenantId: string
  readonly actorId: string
  readonly email: string
  readonly auth: HiveMindHostAuth
}

export type HiveMindDirectoryName = {
  readonly id: string
  readonly displayName: string
  readonly email: string
}

export type HiveMindChatModelOption = {
  id: string
  providerId: string
  modelId: string
  enabled: boolean
  label: string
}

export type HiveMindAuditEntry = {
  resource?: string
  resourceId?: string
  action?: string
  details?: Record<string, unknown>
}

export type HiveMindAuditDiff = {
  readonly before: Record<string, unknown> | null
  readonly after: Record<string, unknown> | null
  readonly changed: readonly string[]
}

export type HiveMindUserDirectory = {
  search(tenantId: string, input: { query?: string | null; limit?: number }): Promise<AccessDirectoryEntry[]>
  get(tenantId: string, userId: string): Promise<AccessDirectoryEntry | null>
  getMany(tenantId: string, userIds: readonly string[]): Promise<HiveMindDirectoryName[]>
}

export type HiveMindConsoleHost = {
  requireAuth(request: Request): Promise<HiveMindHostAuth>
  requireRole(request: Request, role: string | readonly string[]): Promise<HiveMindHostAuth>
  requireOperator(request: Request): Promise<HiveMindHostOperator>
  resolveUserId(auth: HiveMindHostAuth): Promise<string>
  auditLog(auth: HiveMindHostAuth, request: Request, status: number, entry?: HiveMindAuditEntry): Promise<void>
  auditDiff(before: object | null, after: object | null, keys: readonly string[]): HiveMindAuditDiff
  auditSnapshot(source: object | null, keys: readonly string[]): Record<string, unknown> | null
  readonly users: HiveMindUserDirectory
  listChatModels(tenantId: string): Promise<HiveMindChatModelOption[]>
  isDevelopment(): boolean
  httpError(status: number, message: string): never
}

export type HiveMindWikiLayoutData = {
  tenantId: string
  isAdmin: boolean
  hiveMindEntitled: boolean
  courierConfigured: boolean
}

export type HiveMindPageEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
  parent(): Promise<HiveMindWikiLayoutData>
}

export type HiveMindActionEvent = {
  readonly request: Request
  readonly url: URL
  readonly params: Readonly<Record<string, string>>
}

export type HiveMindActionResult<Success, Failure> =
  | { readonly kind: "success"; readonly data: Success }
  | { readonly kind: "failure"; readonly status: number; readonly data: Failure }
  | { readonly kind: "redirect"; readonly status: 303; readonly location: string }

export type HiveMindAction<Success, Failure> = (
  event: HiveMindActionEvent,
) => Promise<HiveMindActionResult<Success, Failure>>

export type HiveMindPagination = {
  limit: number
  offset: number
  total: number
}

export type HiveMindPageWindow = {
  limit: number
  offset: number
}

export type HiveMindCursorWindow = {
  limit: number
  offset: number
  total: number | null
  hasMore: boolean
}

export type WikiSectionsPageData = {
  publishedSectionCount: number | null
  viewerAccessSummary: PersonAccessSummary | null
  viewerManageAccessHref: string
  sections: CourierSection[] | null
  selectedSectionKey: string | null
  detail: CourierSectionDetail | null
  accessDiagnostic: WikiSectionAccessDiagnosticUiModel | null
  pagination: HiveMindCursorWindow
}

export type WikiActivityPageData = {
  activity: CourierActivityPage | null
  courierConfigured: boolean
  pagination: HiveMindPageWindow
}

export type WikiAuditPageData = {
  audit: CourierAuditPage | null
  auditConfigured: boolean
  trustIntegrity: TrustIntegrityLoad
  pagination: HiveMindPageWindow
}

export type WikiGraphPageData = {
  graph: CourierGraph | null
  graphEnabled: boolean
  isAdmin: boolean
  courierConfigured: boolean
  wikiSectionCount: number | null
  projectedNodeCount: number | null
  viewerAccessSummary: PersonAccessSummary | null
  viewerManageAccessHref: string
}

export type WikiGraphRebuildSuccess = {
  success: true
  job: CourierGraphRebuildJob
}

export type WikiGraphRebuildFailure = {
  error: string
}

export type WikiOverviewPageData = {
  status: CourierStatus | null
  courierConfigured: boolean
}

export type WikiPageDetailPageData = {
  pageSlug: string
  sections: CourierSection[] | null
  linkCatalog: CourierSection[] | null
  pagination: HiveMindCursorWindow
}

export type HiveMindPilotSimData = {
  programs: string[]
  gatewayPath: CourierPilotSimGatewayPath | null
}

export type WikiOperationsPageData = {
  status: CourierStatus | null
  settings: CourierSettings | null
  defaultLibrarianPromptTemplate: string
  pilotSim: HiveMindPilotSimData | null
  isAdmin: boolean
  isDevelopment: boolean
  ellmgateModels: HiveMindChatModelOption[]
  selectedModelMissing: boolean
  showLibrarianSettings: boolean
}

export type WikiOperationsActionSuccess = {
  success: true
  settings?: CourierSettings
  embeddingBackfillJob?: CourierEmbedBackfillJob
  librarianDryRunJob?: CourierLibrarianDryRunJob
  pilotSimRunJob?: CourierPilotSimRunJob
  pilotSimResetJob?: CourierPilotSimResetJob
}

export type HiveMindErrorFailure = {
  error: string
}

export type WikiOperationsActionName =
  | "setMode"
  | "setParticipation"
  | "runEmbeddingsBackfill"
  | "setGraph"
  | "setSemanticRetrieval"
  | "setLibrarian"
  | "testLibrarianPrompt"
  | "runPilotSim"
  | "resetPilotSim"

export type WikiPolicyActionName =
  | "provisionSubject"
  | "departmentMembership"
  | "departmentContribution"
  | "crossDepartmentRead"
  | "createDepartment"
  | "createScope"
  | "scopeMembership"
  | "scopeContribution"
  | "governanceCapability"

export type WikiPolicyActionSuccess = {
  action: WikiPolicyActionName
  ok: true
  revisionId: string | null
}

export type WikiPolicyActionFailure = {
  action: WikiPolicyActionName
  reason: string
}

export type WikiPolicyPageData = {
  view: AccessPolicyView
  directory: DirectoryAccessRow[]
  directoryQuery: string | null
  selectedPersonId: string | null
  selectedPerson: PersonKnowledgeAccess | null
  selectedPersonSummary: PersonAccessSummary | null
  clearanceGuidance: ClearanceGuidance[]
  signedInUserId: string
  departments: DepartmentSummary[]
  selectedDepartmentKey: string | null
  selectedDepartment: DepartmentAccessView | null
  departmentDirectory: AccessDirectoryEntry[]
  scopeType: SharedScopeType
  selectedScopeKey: string | null
  scopes: SharedScopeSummary[]
  selectedScope: SharedScopeAccessView | null
  scopeDirectory: AccessDirectoryEntry[]
  governance: GovernanceCapabilitiesView | null
  operatorPowers: readonly OperatorPowerDefinition[]
  policyFormRequested: boolean
  catalogue: PolicyCatalogueLoad | null
  history: PolicyHistoryLoad | null
  historyFilters: { operation: string | null; limit: number; offset: number }
  policyEntityForms: readonly PolicyEntityFormDefinition[]
  classificationLevels: readonly Classification[]
  catalogueEntityTypes: readonly AbacPolicyStoreWritableEntityType[]
  catalogueLifecycleStatuses: readonly AbacPolicyLifecycleStatus[]
  catalogueFilters: { entityType: string | null; lifecycleStatus: string | null; limit: number; offset: number }
  isAdmin: boolean
  hiveMindEntitled: boolean
}

export type WikiReviewPageData = {
  queue: PromotionReviewQueue
  disputes: DisputeQueue
  disputeStatusFilter: DisputeStatus | null
  disputeStatusFilters: readonly DisputeStatus[]
  statusFilter: PromotionReviewStatus | null
  statusFilters: readonly PromotionReviewStatus[]
  pagination: HiveMindPagination
}

export type WikiReviewDecideSuccess = {
  success: true
  decision: PromotionReviewDecisionResult
}

export type WikiReviewDecideFailure = {
  error: string
  decision?: PromotionReviewDecisionResult
}

export type WikiReviewDisputeSuccess = {
  disputeSuccess: true
  dispute: KnowledgeDispute
}

export type WikiReviewDisputeFailure = {
  disputeError: string
}

export type WikiSourceCompilerPageData = {
  queue: SourceCandidateQueue
  stateFilter: "admitted" | "pending" | null
}

export type WikiSourceCandidatePageData = {
  candidate: SourceCandidateDetail
}

export type WikiSourceCandidateTrustSuccess = {
  trusted: true
  decision: string
  admitted: boolean
}

export type WikiSourceCandidateProposeSuccess = {
  proposed: true
  patchOperation: string
}

export type WikiSourceCandidatePromoteSuccess = {
  promoted: true
  revisionNo: number
  patchOperation: string
}

export type WikiSourceIntakePageData = {
  intakeKinds: readonly SourceIntakeKind[]
  visibilityOptions: readonly SourceIntakeVisibilityOption[]
  authorityLevels: readonly SourceIntakeAuthority[]
  classifications: readonly SourceIntakeClassificationOption[]
}

export type HiveMindAbacPolicy = {
  readonly id: string
  readonly entityType: AbacPolicyStoreWritableEntityType
  readonly status: AbacPolicyLifecycleStatus
  readonly policyVersion: string
}

export type HiveMindAbacPolicyMetadata = {
  readonly entityKey?: string
  readonly subjectId?: string
  readonly modelId?: string
  readonly modelClass?: string
  readonly departmentKey?: string
  readonly groupKey?: string
  readonly roleKey?: string
  readonly teamKey?: string
  readonly projectKey?: string
  readonly domainKey?: string
  readonly targetScopeType?: string
  readonly targetScopeKey?: string
}

export type HiveMindAbacPolicyWarning =
  | "unsupported_entity"
  | "hivemind_database_unavailable"
  | "schema_invalid"
  | "payload_required"
  | "subject_id_required"
  | "membership_fields_required"
  | "department_fields_required"
  | "group_fields_required"
  | "role_fields_required"
  | "team_fields_required"
  | "project_fields_required"
  | "model_fields_required"
  | "domain_owner_fields_required"
  | "delegated_approval_fields_required"
  | "grant_fields_required"

export type HiveMindAbacPolicyChange = HiveMindAbacPolicy & {
  readonly auditEventId: string
  readonly revisionId: string
  readonly metadata: HiveMindAbacPolicyMetadata
  readonly warnings: readonly HiveMindAbacPolicyWarning[]
}

export type HiveMindAbacPolicyCreation = {
  readonly created: boolean
  readonly policy: HiveMindAbacPolicyChange
}

export type HiveMindJobApi = {
  get(jobId: string): Promise<CourierResult<CourierJob>>
  awaitSettled(jobId: string, signal: AbortSignal): Promise<CourierResult<CourierJob>>
}

export type HiveMindAbacPolicyApi = {
  find(operator: HiveMindHostOperator, query: unknown): Promise<readonly HiveMindAbacPolicy[]>
  get(operator: HiveMindHostOperator, policyId: string): Promise<HiveMindAbacPolicy>
  create(operator: HiveMindHostOperator, body: unknown): Promise<HiveMindAbacPolicyCreation>
  update(operator: HiveMindHostOperator, policyId: string, body: unknown): Promise<HiveMindAbacPolicyChange>
  suspend(operator: HiveMindHostOperator, policyId: string, body: unknown): Promise<HiveMindAbacPolicyChange>
  revoke(operator: HiveMindHostOperator, policyId: string, body: unknown): Promise<HiveMindAbacPolicyChange>
}

export type HiveMindConsoleModule = {
  readonly agentConfig: AgentConfigSectionProvider
  readonly personaDefaults: PersonaDefaultsContribution
  readonly courier: {
    isConfigured(): boolean
  }
  readonly wiki: {
    readonly sections: { load(event: HiveMindPageEvent): Promise<WikiSectionsPageData> }
    readonly activity: { load(event: HiveMindPageEvent): Promise<WikiActivityPageData> }
    readonly audit: { load(event: HiveMindPageEvent): Promise<WikiAuditPageData> }
    readonly graph: {
      load(event: HiveMindPageEvent): Promise<WikiGraphPageData>
      readonly rebuild: HiveMindAction<WikiGraphRebuildSuccess, WikiGraphRebuildFailure>
    }
    readonly overview: { load(event: HiveMindPageEvent): Promise<WikiOverviewPageData> }
    readonly pageDetail: { load(event: HiveMindPageEvent): Promise<WikiPageDetailPageData> }
    readonly sessions: {
      loadRollup(event: HiveMindPageEvent, sessionKey: string): Promise<CourierSessionRollupStatus | null>
    }
    readonly operations: {
      load(event: HiveMindPageEvent): Promise<WikiOperationsPageData>
      readonly actions: Readonly<
        Record<WikiOperationsActionName, HiveMindAction<WikiOperationsActionSuccess, HiveMindErrorFailure>>
      >
    }
    readonly policy: {
      load(event: HiveMindPageEvent): Promise<WikiPolicyPageData>
      readonly actions: Readonly<
        Record<WikiPolicyActionName, HiveMindAction<WikiPolicyActionSuccess, WikiPolicyActionFailure>>
      >
    }
    readonly review: {
      load(event: HiveMindPageEvent): Promise<WikiReviewPageData>
      readonly decide: HiveMindAction<WikiReviewDecideSuccess, WikiReviewDecideFailure>
      readonly resolveDispute: HiveMindAction<WikiReviewDisputeSuccess, WikiReviewDisputeFailure>
    }
    readonly sourceCompiler: { load(event: HiveMindPageEvent): Promise<WikiSourceCompilerPageData> }
    readonly sourceCandidate: {
      load(event: HiveMindPageEvent): Promise<WikiSourceCandidatePageData>
      readonly trust: HiveMindAction<WikiSourceCandidateTrustSuccess, HiveMindErrorFailure>
      readonly propose: HiveMindAction<WikiSourceCandidateProposeSuccess, HiveMindErrorFailure>
      readonly promote: HiveMindAction<WikiSourceCandidatePromoteSuccess, HiveMindErrorFailure>
    }
    readonly sourceIntake: {
      load(event: HiveMindPageEvent): Promise<WikiSourceIntakePageData>
      readonly submit: HiveMindAction<never, HiveMindErrorFailure>
    }
  }
  readonly api: {
    readonly abacPolicies: HiveMindAbacPolicyApi
    readonly jobs: HiveMindJobApi
  }
  readonly maintenance: {
    backfillIdentitySources(tenantId: string): Promise<HiveMindIdentitySourceBackfillSummary>
  }
}

export type HiveMindIdentitySourceBackfillSummary = {
  readonly examined: number
  readonly backfilled: number
  readonly unresolved: number
}

export type CreateHiveMindConsole = (host: HiveMindConsoleHost) => HiveMindConsoleModule

export type ValidateHiveMindConsoleEnv = (env: Readonly<Record<string, string | undefined>>) => void

export type WikiSessionsPageData = {
  sessionKey: string
  invalidReason: string | null
  rollup: CourierSessionRollupStatus | null
  searched: boolean
  courierConfigured: boolean
}

type UnionKeys<U> = U extends unknown ? keyof U : never

type OptionalUnion<U extends object, A extends PropertyKey = UnionKeys<U>> = U extends unknown
  ? { [P in Exclude<A, keyof U>]?: never } & U
  : never

export type WikiActionForm<U extends object> = OptionalUnion<U> | null

export type WikiViewData<D> = HiveMindWikiLayoutData & D

type WikiActionView<D, Success extends object, Failure extends object> = {
  data: WikiViewData<D>
  form: WikiActionForm<Success | Failure>
}

type WikiReadView<D> = { data: WikiViewData<D> }

type WikiOperationsView = WikiActionView<WikiOperationsPageData, WikiOperationsActionSuccess, HiveMindErrorFailure>

export type WikiViewPropsMap = {
  home: WikiReadView<WikiSectionsPageData>
  activity: WikiReadView<WikiActivityPageData>
  audit: WikiReadView<WikiAuditPageData>
  graph: WikiActionView<WikiGraphPageData, WikiGraphRebuildSuccess, WikiGraphRebuildFailure>
  overview: WikiReadView<WikiOverviewPageData>
  page: WikiReadView<WikiPageDetailPageData>
  policy: WikiActionView<WikiPolicyPageData, WikiPolicyActionSuccess, WikiPolicyActionFailure>
  review: WikiActionView<
    WikiReviewPageData,
    WikiReviewDecideSuccess | WikiReviewDisputeSuccess,
    WikiReviewDecideFailure | WikiReviewDisputeFailure
  >
  sourceCompiler: WikiReadView<WikiSourceCompilerPageData>
  sourceCandidate: WikiActionView<
    WikiSourceCandidatePageData,
    WikiSourceCandidateTrustSuccess | WikiSourceCandidateProposeSuccess | WikiSourceCandidatePromoteSuccess,
    HiveMindErrorFailure
  >
  sourceIntake: WikiActionView<WikiSourceIntakePageData, HiveMindErrorFailure, HiveMindErrorFailure>
  opsRuntime: WikiOperationsView
  opsLibrarian: WikiOperationsView
  opsRetrieval: WikiOperationsView
  opsSessions: WikiReadView<WikiSessionsPageData>
  opsLab: WikiOperationsView
}

export type WikiViewKey = keyof WikiViewPropsMap

export type WikiViewProps<K extends WikiViewKey> = WikiViewPropsMap[K]
