import type { Classification } from "./hivemind"
import type { TrustRationale } from "./hivemind-knowledge"

export type CourierMode = "disabled" | "shadow" | "enabled"

export type CourierMaturity =
  | "observed"
  | "emerging"
  | "established"
  | "canonical"
  | "deprecated"
  | "quarantined"
  | "rejected"
  | "superseded"

export type CourierTrustDecision =
  | "admit"
  | "reject"
  | "quarantine"
  | "escalate"
  | "auto_apply"
  | "promote"
  | "demote"
  | "supersede"
  | "skip"

export type CourierRevisionAuthorKind = "librarian" | "human"

export type CourierLibrarianMode = "deterministic" | "ellmgate_model"

export type CourierPageStrategy = "domain_hint" | "owner_group" | "model_suggested"

export type CourierSectionKeyStrategy = "slug_heading" | "domain_heading" | "model_suggested_validated"

export type CourierSemanticRetrievalMode = "off" | "shadow" | "enabled"

export type CourierWorkerState = "never_activated" | "stopped_or_stale" | "paused" | "active" | "active_degraded"

export type CourierWorkerStageActivity = {
  claimed: number
  completed: number
  reclaimed: number
  failed: number
  deadLetter: number
}

export type CourierWorkerQueueStage = {
  autonomousCandidatePending: number
  historicalParkedPending: number
  oldestAutonomousCandidateAgeSeconds: number | null
}

export interface CourierWorkerOps {
  state: CourierWorkerState
  activationAt: string | null
  lastHeartbeatAt: string | null
  lastHeartbeatAgeSeconds: number | null
  heartbeatFresh: boolean
  heartbeatStaleThresholdSeconds: number
  jobReclaimStaleThresholdSeconds: number
  processingReady: boolean
  live: boolean
  degradedReasons: Array<"redis" | "entitlement">
  lastReclaimAt: string | null
  queues: { ingest: CourierWorkerQueueStage; librarian: CourierWorkerQueueStage; embed: CourierWorkerQueueStage }
  activity: {
    ingest: CourierWorkerStageActivity
    librarian: CourierWorkerStageActivity
    embed: CourierWorkerStageActivity
    entitlementDeferred: number
    authorityDeferred: number
  }
  entitlement: {
    source: string
    entitled: boolean
    expiresAt: string | null
    lastRefreshAt: string | null
    lastErrorCategory: string | null
  }
}

export interface CourierOpsStatus {
  redis: {
    available: boolean
    degraded: boolean
    evidenceStream?: string
    librarianStream?: string
    consumerGroup?: string
    lastError?: string
  }
  evidencePickup: {
    active: boolean
    lastCursor?: string
    lagSeconds?: number
    pendingJobs: number
    processingJobs: number
    failedJobs: number
    deadLetterJobs: number
    completedLastHour: number
    lastError?: string
  }
  librarian: {
    mode: CourierLibrarianMode
    workerConcurrency: number
    pendingJobs: number
    processingJobs: number
    failedJobs: number
    deadLetterJobs: number
    p95LatencyMs?: number
    rateLimited?: boolean
  }
  courier: {
    retrieveP95Ms?: number
    queryEmbedP50Ms?: number
    timeoutRate?: number
    injectionSuccessRate?: number
    queryEmbedCacheHitRate?: number
    retrievalMethods: Record<string, number>
  }
  embeddings: {
    gatewayConfigured: boolean
    modelId: string
    pending: number
    failed: number
    deadLetter: number
    indexedWithEmbedding: number
    indexedMissingEmbedding: number
    semanticRetrievalMode: CourierSemanticRetrievalMode
    semanticReady: boolean
    percentageReady: number
    totalRetrievableSections: number
    sectionsWithCurrentEmbeddings: number
    oldestStaleAgeSeconds: number | null
    warning: string | null
  }
  review: { escalationBacklog: number; byReason: Record<string, number> }
  worker: CourierWorkerOps
  sessionRollups: { count: number }
}

export interface CourierStatus {
  entitled: true
  mode: CourierMode
  graphEnabled: boolean
  injectionActive: boolean
  evidencePickupActive: boolean
  sections: number
  graphNodes: number
  graphEdges: number
  escalations: number
  retrievals: number
  updatedAt: string | null
  ops?: CourierOpsStatus
}

export type CourierSectionBodyStyle = "policy" | "runbook" | "decision" | "standard"

export type CourierParticipationMode = "enabled" | "mandatory"

export interface CourierSettings {
  mode: CourierMode
  participationMode: CourierParticipationMode
  graphEnabled: boolean
  librarianMode: CourierLibrarianMode
  librarianModelId: string | null
  librarianPromptTemplate: string
  librarianPromptVersion: number
  librarianTemperature: number
  librarianMaxOutputTokens: number
  enableWikiLinks: boolean
  enableContradictionFlagging: boolean
  requireStructuredPatchJson: boolean
  preferUpdateExisting: boolean
  sectionBodyStyle: CourierSectionBodyStyle
  semanticRetrievalMode: CourierSemanticRetrievalMode
  defaultPageStrategy: CourierPageStrategy
  sectionKeyStrategy: CourierSectionKeyStrategy
  nearbySectionLimit: number
  updatedAt: string | null
  updatedBy: string | null
}

export interface CourierSection {
  sectionId: string
  sectionKey: string
  heading: string
  pageSlug: string
  pageDomain: string
  bodyMd: string
  classification: Classification
  maturity: CourierMaturity
  ownerGroup: string
  evidenceCount: number
  updatedAt: string
  revisionNo: number | null
  authorKind: CourierRevisionAuthorKind | null
  librarianMode: CourierLibrarianMode | null
  librarianModelId: string | null
  librarianPromptVersion: number | null
  trustDecision: CourierTrustDecision | null
  trustRationale: TrustRationale | null
  escalated: boolean
  relatedHeadings: string[]
}

export interface CourierSectionEvidence {
  id: string
  sourceKind: string
  sourceRef: string
  workSessionId: string | null
  classification: string
  createdAt: string
  role: string
  excerpt: string
  capturedContext?: {
    approximateCompleteness?: string
    hasUserTurn?: boolean
    hasAssistantTurn?: boolean
    hasPriorSummary?: boolean
    hasInjectedWikiContext?: boolean
    hasToolCalls?: boolean
    hasToolResults?: boolean
    hasFiles?: boolean
    hasOutcome?: boolean
    unavailable?: string[]
    rollingSummaryPresent?: boolean
    outcomePresent?: boolean
    sessionPackagePresent?: boolean
    turnCount?: number
    milestoneSnapshotCount?: number
    knowledgeCandidateCount?: number
    decisionsCount?: number
    actionItemsCount?: number
    openQuestionsCount?: number
    packageCompleteness?: string
    packageUnavailable?: string[]
  }
}

export interface CourierSectionRevision {
  revisionNo: number
  authorKind: string
  diffSummary: string
  createdAt: string
  librarianMode: string | null
  librarianModelId: string | null
  librarianPromptVersion: number | null
}

export interface CourierSectionDetail extends CourierSection {
  evidence: CourierSectionEvidence[]
  revisions: CourierSectionRevision[]
  embedding: {
    status: "missing" | "ready" | "stale" | "not_indexed"
    modelId: string | null
    embeddedRevisionId: string | null
    embeddedAt: string | null
    currentRevisionId: string | null
  }
}

export type CourierLibrarianWarning = "librarian_model_missing" | "librarian_gateway_unavailable"

export interface CourierEscalation {
  subjectKind: string
  subjectId: string
  reason: string
  fromMaturity: string | null
  toMaturity: string | null
  toClassification: string | null
  createdAt: string
}

export interface CourierDecision {
  decision: string
  subjectKind: string
  createdAt: string
  toMaturity: string | null
  toClassification: string | null
}

export interface CourierRetrieval {
  requestRef: string
  callerClearance: string
  candidateCount: number
  filteredCount: number
  injected: boolean
  retrievalMethod: string
  semanticRetrievalMode: string
  queryEmbedCacheHit: boolean
  semanticReady: boolean
  createdAt: string
}

export interface CourierAudit {
  decisions: CourierDecision[]
  retrievals: CourierRetrieval[]
}

export interface CourierAuditPage extends CourierAudit {
  limit: number
  offset: number
  hasMore: boolean
}

export interface CourierSettingsPatch {
  mode?: CourierMode
  participationMode?: CourierParticipationMode
  graphEnabled?: boolean
  librarianMode?: CourierLibrarianMode
  librarianModelId?: string | null
  librarianPromptTemplate?: string
  librarianTemperature?: number
  librarianMaxOutputTokens?: number
  enableWikiLinks?: boolean
  enableContradictionFlagging?: boolean
  requireStructuredPatchJson?: boolean
  preferUpdateExisting?: boolean
  sectionBodyStyle?: CourierSectionBodyStyle
  defaultPageStrategy?: CourierPageStrategy
  sectionKeyStrategy?: CourierSectionKeyStrategy
  nearbySectionLimit?: number
  semanticRetrievalMode?: CourierSemanticRetrievalMode
  resetLibrarianPrompt?: boolean
}

export type CourierGraphEdgeType = "link" | "related" | "shared_evidence" | "supersedes" | "contradicts"

export interface CourierGraphNode {
  sectionId: string
  sectionKey: string
  label: string
  domain: string
  ownerGroup: string
  maturity: string
  classification: string
  pageSlug: string
  contradicted: boolean
}

export interface CourierGraphEdge {
  source: string
  target: string
  type: CourierGraphEdgeType
}

export interface CourierGraph {
  enabled: boolean
  nodes: CourierGraphNode[]
  edges: CourierGraphEdge[]
}

export interface CourierLibrarianDryRunResult {
  dryRun: true
  applied: false
  librarianMode: CourierLibrarianMode
  librarianModelId: string | null
  promptVersion: number
  pageStrategy: CourierPageStrategy
  sectionKeyStrategy: CourierSectionKeyStrategy
  nearbySectionLimit: number
  warnings: CourierLibrarianWarning[]
  usedDeterministicFallback: boolean
  sampleEvidence: CourierDryRunEvidence[]
  nearbySectionsUsed: CourierDryRunNearbySection[]
  patch: CourierDryRunPatch | null
  structure: {
    operation: string
    pageKey: string
    sectionKey: string
    heading: string
    wikiLinks: string[]
    contradictionFlag: string | null
  } | null
  wikiLinks: string[]
  schemaValid: boolean
  trustPreview: {
    decision: "auto_apply" | "escalate" | "reject"
    rationale: string
    effectiveClassification: string | null
  } | null
  error: "librarian_dry_run_failed" | null
}

export interface CourierDryRunEvidence {
  id: string
  contentMd: string
  classification: string
  sourceKind: string
  sourceRef: string
}

export interface CourierDryRunNearbySection {
  sectionKey: string
  heading: string
  bodyMd: string
  classification: string
  maturity: string
}

export interface CourierDryRunPatch {
  operation: string
  pageSlug: string
  pageTitle: string
  pageDomain: string
  sectionKey: string
  heading: string
  bodyMd: string
  proposedClassification: string
  ownerGroup: string
  evidenceIds: string[]
  diffSummary: string
  contradictsSectionKey: string | null
  relatedSectionKeys: string[]
  skipReason?: string
  reusableValue?: string
  novelty?: string
  unresolvedWikiLinks: string[]
}

export type CourierFailureReason = "not_configured" | "unreachable" | "timeout" | "refused" | "invalid_reply"

export type CourierFailure = {
  ok: false
  reason: CourierFailureReason
  error: string
  status: number | null
  code: string
}

export type CourierResult<T> = { ok: true; data: T } | CourierFailure

export type CourierSessionRollupStatus = {
  sessionKey: string
  packageVersion: number
  updatedThroughTurn: number
  classification: string
  milestoneCount: number
  updatedAt: string
  lastGatewayEventId: string | null
}

export type CourierEmbedBackfillResult = {
  backfill: {
    modelId: string
    gatewayConfigured: boolean
    scanned: number
    enqueued: number
    skipped: number
    dryRun: boolean
  }
  processed: number
  status: {
    pending: number
    processing: number
    failed: number
    deadLetter: number
    completed: number
    indexedWithEmbedding: number
    indexedMissingEmbedding: number
    modelId: string
    gatewayConfigured: boolean
  }
}

export type CourierPilotGatewayUnavailableReason = "production" | "missing_config"

export type CourierPilotSimGatewayPath = {
  available: boolean
  unavailableReason: CourierPilotGatewayUnavailableReason | null
  missingConfig: string[]
}

export type CourierPilotSimRunResult = {
  runId: string
  path: string
  dryRun: boolean
  gatewaySkipped?: boolean
  gatewaySkipReason?: CourierPilotGatewayUnavailableReason
  gatewayMissingConfig?: string[]
  gatewayChatOk?: number
  gatewayChatFailed?: number
  librarian?: {
    librarianMode: "deterministic" | "ellmgate_model"
    librarianModelId: string | null
    promptVersion: number
    usedDeterministicFallback: boolean
    summary: string
    warnings: CourierLibrarianWarning[]
  } | null
  semanticReady: boolean
  percentageReady: number
  score: {
    verdict: "pass" | "warn" | "fail"
    programsRun: number
    sessionsRun: number
    evidenceCreated: number
    sectionsCreated: number
    expectedAssetsFound: number
    expectedAssetsMissing: number
    retrievalHits: number
    retrievalMisses: number
    underClearedLeaks: number
    warnings: string[]
  }
  probes: {
    query: string
    callerClearance: string
    shouldInject: boolean
    injected: boolean
    hit: boolean
    leak: boolean
    blockLength: number
  }[]
  programs: { programId: string; kind: string; title: string; steps: number }[]
  markdownReport: string
}

export type CourierPilotSimResetResult = {
  evidence: number
  sections: number
  pilotSimEvidence: number
  legacyDevlabEvidence: number
  retrievalAudits: number
  consents: number
  ingestJobs: number
}

export type CourierGraphRebuildResult = {
  sections: number
}

export type CourierJobError = {
  code: string
  message: string
}

type CourierJobOf<Kind extends string, Result> = { jobId: string; kind: Kind; createdAt: string } & (
  | { status: "running"; finishedAt: null; result: null; error: null }
  | { status: "succeeded"; finishedAt: string; result: Result; error: null }
  | { status: "failed"; finishedAt: string; result: null; error: CourierJobError }
)

export type CourierGraphRebuildJob = CourierJobOf<"graph_rebuild", CourierGraphRebuildResult>

export type CourierEmbedBackfillJob = CourierJobOf<"embedding_backfill", CourierEmbedBackfillResult>

export type CourierLibrarianDryRunJob = CourierJobOf<"librarian_dry_run", CourierLibrarianDryRunResult>

export type CourierPilotSimRunJob = CourierJobOf<"pilot_sim_run", CourierPilotSimRunResult>

export type CourierPilotSimResetJob = CourierJobOf<"pilot_sim_reset", CourierPilotSimResetResult>

export type CourierJob =
  | CourierGraphRebuildJob
  | CourierEmbedBackfillJob
  | CourierLibrarianDryRunJob
  | CourierPilotSimRunJob
  | CourierPilotSimResetJob

export type CourierJobKind = CourierJob["kind"]

export interface CourierSectionPage {
  sections: CourierSection[]
  limit: number
  offset: number
  hasMore: boolean
}

export interface CourierActivityPage {
  decisions: { decision: string; subjectKind: string; createdAt: string }[]
  retrievals: CourierRetrieval[]
  limit: number
  offset: number
  hasMore: boolean
  viewerClearance: string
}
