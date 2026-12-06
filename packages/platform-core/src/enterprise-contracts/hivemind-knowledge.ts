import type {
  AbacPolicyStoreWritableEntityType,
  Classification,
  DisputeStatus,
  OperatorPowerDefinition,
  SharedScopeType,
} from "./hivemind"

export type BoundedPromotionReviewPayload = {
  targetDestination: string
  targetKey: string
  proposedHeading: string
  proposedBodyMd: string
  classification: Classification
  sourceDestinationKind: string
  sourceSectionKey: string
  proposerKind: string
}

export type EffectiveAccessRow = {
  label: string
  allowed: boolean
  statusLabel: string
  detail: string
}

export type AccessStatus = "not_entitled" | "not_set_up" | "no_clearance" | "active"

export type PersonAccessSummary = {
  entitled: boolean
  entitlementLabel: string
  accessStatus: AccessStatus
  accessStatusLabel: string
  clearanceLabel: string
  wikiAccessLabel: string
  wikiAccessAvailable: boolean
  headline: string
  nextAction: string | null
  primaryActionLabel: string
  accessibleSections: number | null
  configuration: Array<{ label: string; value: string }>
  effectiveAccess: EffectiveAccessRow[]
  gates: Array<KnowledgeAccessGate & { operatorLabel: string; statusLabel: string }>
}

export type EffectiveAccessRuntimeExplanationLevel =
  | "none"
  | "safe_denied"
  | "subject_summary"
  | "policy_summary"
  | "admin_diagnostic"

export type WikiSectionAccessDiagnosticUiModel = {
  title: "Access diagnostic"
  objectType: "wiki_section"
  placement: "/wiki"
  diagnosticOnly: true
  grantsAccess: false
  overridesDenial: false
  downgradesClassification: false
  explanationLevel: EffectiveAccessRuntimeExplanationLevel
  statusLabel: string
  primaryMessage: string
  secondaryMessages: string[]
  visibilityAllowed: boolean
  summary?: string
  gateMessages: string[]
  subjectSideNotes: string[]
  policySideNotes: string[]
  errors: string[]
  warnings: string[]
  noLeak: true
  redactionsApplied: string[]
  adminDiagnosticShown: boolean
}

export type TrustChainIntegrity = {
  linkageVerified: boolean
  brokenLinkAtDecisionId: string | null
  contentVerified: boolean
  alteredContentAtDecisionId: string | null
  decisionCount: number
  firstDecisionAt: string | null
  latestDecisionAt: string | null
  countsByDecision: Record<string, number>
}

export type TrustIntegrityLoad = { ok: true; integrity: TrustChainIntegrity } | { ok: false; reason: "unavailable" }

export type DirectoryAccessRow = AccessDirectoryEntry & {
  provisioned: boolean
  clearance: Classification | null
  accessStatusLabel: string
  clearanceLabel: string
}

export type TenantKnowledgeSurface = {
  retrievableSections: number
  byClassification: Record<Classification, number>
  byVisibilityScope: Record<string, number>
}

export type SubjectKnowledgeAccessReason =
  | "subject_not_provisioned"
  | "clearance_not_provisioned"
  | "clearance_allows"
  | "clearance_too_low"
  | "membership_grants_read"
  | "membership_missing"
  | "cross_department_grant_reads"
  | "cross_department_grant_confers_no_contribution"
  | "contribute_right_granted"
  | "contribute_right_missing"
  | "own_destination_intrinsic"

export type ScopeAccess = {
  scopeKey: string
  member: boolean
  crossDepartmentGrant: boolean
  read: { allowed: boolean; reason: SubjectKnowledgeAccessReason }
  contribute: { allowed: boolean; right: string; reason: SubjectKnowledgeAccessReason }
}

export type SubjectKnowledgeAccess = {
  subjectId: string
  subjectProvisioned: boolean
  clearance: Classification | null
  privateRead: { allowed: boolean; reason: SubjectKnowledgeAccessReason }
  privateContribute: { allowed: boolean; reason: SubjectKnowledgeAccessReason }
  tenantRead: { allowed: boolean; reason: SubjectKnowledgeAccessReason }
  departments: ScopeAccess[]
  teams: ScopeAccess[]
  projects: ScopeAccess[]
  authorisedSectionCount: number
}

export type KnowledgeAccessGateStatus = "pass" | "blocked" | "not_reached"

export type KnowledgeAccessGate = {
  gate: KnowledgeAccessGateId
  label: string
  status: KnowledgeAccessGateStatus
  detail: string
}

export type KnowledgeAccessGateId =
  | "enterprise_entitlement"
  | "subject_provisioning"
  | "clearance"
  | "classification_reach"
  | "scope_authority"

export type KnowledgeAccessExplanation = {
  gates: KnowledgeAccessGate[]
  blockedAt: KnowledgeAccessGateId | null
  headline: string
  readableTenantSections: number
}

export type PersonKnowledgeAccess = {
  person: AccessDirectoryEntry
  hiveMindEntitled: boolean
  access: SubjectKnowledgeAccess
  surface: TenantKnowledgeSurface
  explanation: KnowledgeAccessExplanation
  departmentExplanations: DepartmentReadExplanation[]
  clearanceLevels: readonly Classification[]
}

export type DepartmentSummary = {
  departmentKey: string
  displayName: string
  status: string
  memberCount: number
  crossDepartmentGrantCount: number
}

export type DepartmentReadReason = {
  satisfied: boolean
  text: string
}

export type DepartmentReadExplanation = {
  departmentKey: string
  allowed: boolean
  reasons: DepartmentReadReason[]
  sectionDenyCaveat: string
}

export type DepartmentMemberRow = {
  subjectId: string
  displayName: string
  email: string
  known: boolean
  member: boolean
  crossDepartmentGrant: boolean
  subjectProvisioned: boolean
  clearance: Classification | null
  effectiveRead: boolean
  contribute: boolean
  explanation: DepartmentReadExplanation
}

export type DepartmentSubjectAccess = {
  subjectId: string
  member: boolean
  crossDepartmentGrant: boolean
  clearance: Classification | null
  subjectProvisioned: boolean
  effectiveRead: boolean
  contribute: boolean
}

export type DepartmentAccess = {
  departmentKey: string
  displayName: string
  status: string
  subjects: DepartmentSubjectAccess[]
  contributeRight: string
  sectionCount: number
}

export type DepartmentAccessView = {
  department: Omit<DepartmentAccess, "subjects">
  rows: DepartmentMemberRow[]
}

export type AccessDirectoryIdentitySource = "local" | "idp"

export type AccessDirectoryEntry = {
  userId: string
  displayName: string
  email: string
  enabled: boolean
  isOwner: boolean
  identitySource: AccessDirectoryIdentitySource
}

export type GovernanceScopePrecondition = "none" | "department_membership" | "team_membership" | "project_membership"

export type GovernanceCapabilityStatus = {
  capabilityId: string
  right: string
  label: string
  description?: string
  enforcedAt: string
  scopePrecondition: GovernanceScopePrecondition
  held: boolean
  scopeSatisfied: boolean
  scopeKeys: string[]
  effective: boolean
  reason:
    | "subject_not_provisioned"
    | "right_not_granted"
    | "scope_membership_missing"
    | "granted_and_scoped"
    | "granted"
}

export type SubjectGovernanceCapabilities = {
  subjectId: string
  subjectProvisioned: boolean
  capabilities: GovernanceCapabilityStatus[]
}

export type GovernanceCapabilitiesView = {
  capabilities: SubjectGovernanceCapabilities
  operatorPowers: readonly OperatorPowerDefinition[]
}

export type SharedScopeSummary = {
  scopeType: SharedScopeType
  scopeKey: string
  displayName: string
  status: string
  memberCount: number
}

export type SharedScopeSubjectAccess = {
  subjectId: string
  member: boolean
  subjectProvisioned: boolean
  clearance: Classification | null
  effectiveRead: boolean
  contribute: boolean
}

export type SharedScopeAccess = {
  scopeType: SharedScopeType
  scopeKey: string
  displayName: string
  status: string
  contributeRight: string
  crossScopeGrantsSupported: false
  denyListSupported: false
  subjects: SharedScopeSubjectAccess[]
}

export type SharedScopeMemberRow = {
  subjectId: string
  displayName: string
  email: string
  known: boolean
  subjectProvisioned: boolean
  clearance: Classification | null
  effectiveRead: boolean
  contribute: boolean
}

export type SharedScopeAccessView = {
  scope: Omit<SharedScopeAccess, "subjects">
  rows: SharedScopeMemberRow[]
}

export type AbacPolicyCatalogueEntry = {
  entityType: AbacPolicyStoreWritableEntityType
  entityId: string
  displayName: string
  lifecycleStatus: string
  createdAt: string
  updatedAt: string
}

export type AbacPolicyCatalogueResult = {
  entries: AbacPolicyCatalogueEntry[]
  total: number
  limit: number
  offset: number
  countsByEntityType: Record<string, number>
  countsByLifecycleStatus: Record<string, number>
}

export type PolicyCatalogueLoad =
  | { ok: false; reason: "invalid_entity_type" | "invalid_lifecycle_status" }
  | { ok: true; catalogue: AbacPolicyCatalogueResult }

export type AbacPolicyAuditHistoryEntry = {
  auditEventId: string
  revisionId: string | null
  createdAt: string
  operation: string
  entityType: string
  entityId: string
  actorId: string
  actorType: string
  reason: string
  source: string
  policyVersion: string | null
}

export type AbacPolicyAuditHistoryResult = {
  entries: AbacPolicyAuditHistoryEntry[]
  total: number
  limit: number
  offset: number
  countsByOperation: Record<string, number>
}

export type PolicyHistoryLoad =
  | { ok: false; reason: "invalid_operation" }
  | { ok: true; history: AbacPolicyAuditHistoryResult }

export type AccessPolicyView = "people" | "departments" | "scopes" | "governance" | "advanced" | "history"

export type EscalationReason =
  | "contradiction"
  | "maturity_promotion"
  | "canonical_promotion"
  | "low_confidence"
  | "policy_sensitive"
  | "unresolved_link"
  | "classification_downgrade"
  | "low_reusable_value"
  | "non_reusable_chatter"
  | "transcript_like_wiki_body"
  | "raw_conversation_heading"
  | "other"

export type TrustRationale =
  | "secret_material"
  | "no_secret_material"
  | "already_admitted"
  | "ambiguous_intake_metadata"
  | "ambiguous_authority_metadata"
  | "visibility_mismatch"
  | "department_mismatch"
  | "empty_source_body"
  | "external_authority"
  | "restricted_source"
  | "trusted_source"
  | "missing_classification_context"
  | "untrusted_maturity"
  | "classification_downgrade"
  | "contradiction"
  | "low_reusable_value"
  | "canonical_section"
  | "low_confidence"
  | "uncorroborated_sensitive"
  | "policy_satisfied"
  | "no_further_promotion"
  | "below_corroboration_threshold"
  | "canonical_promotion"
  | "promoted"
  | "human_approved"
  | "proposal_pending_approval"
  | "proposal_skipped"
  | "librarian_proposal_failed"
  | "wiki_conflict"
  | "raw_conversation_heading"
  | "transcript_like_wiki_body"
  | "non_reusable_chatter"
  | "unsafe_transcript_content"
  | "destination_target_mismatch"
  | "promotion_review_required"

export type BoundedSessionCompilationReviewPayload = {
  destinationType: "user" | "department"
  destinationLabel: string
  proposedHeading: string
  operation: string
  diffSummary: string
  classification: Classification
  escalationCategory: EscalationReason
  provenanceType: "consented_session"
  trustRationale: TrustRationale
  proposedBodyMd: string | null
}

export type PromotionReviewListEntry =
  | {
      id: string
      status: PromotionReviewStatus
      reviewKind: "memory_promotion"
      createdAt: string
      reviewedAt: string | null
      reviewReason: string | null
      payload: BoundedPromotionReviewPayload
    }
  | {
      id: string
      status: PromotionReviewStatus
      reviewKind: "session_compilation"
      createdAt: string
      reviewedAt: string | null
      reviewReason: string | null
      payload: BoundedSessionCompilationReviewPayload
    }

export type PromotionReviewQueue =
  | { allowed: false; reason: string }
  | { allowed: true; reviews: PromotionReviewListEntry[]; total: number }

export type KnowledgeDisputeListEntry = KnowledgeDispute & {
  sectionKey: string
  sectionHeading: string
  createdAt: string
}

export type DisputeQueue =
  | { allowed: false; reason: string }
  | { allowed: true; disputes: KnowledgeDisputeListEntry[]; total: number; limit: number; offset: number }

export type SourceCandidateQueue = {
  candidates: SourceCandidate[]
  total: number
  limit: number
  offset: number
  countsByDestinationType: Record<string, number>
  withheldWithoutDestination: number
}

export type SourceCandidateIntakeDeclaration = {
  intakeKind: string
  title: string
  ownerGroup: string
  domain: string
  authorityLevel: string
  visibilityScope: string
  provenance: string
  departmentId: string | null
  mimeType: string | null
}

export type SourceCandidateTrustEvent = {
  decisionId: string
  decision: string
  decidedAt: string
}

export type MemoryDestinationType = "user" | "team" | "department" | "project" | "enterprise"

export type SourceCandidate = {
  evidenceId: string
  sourceKind: string
  sourceRef: string
  classification: Classification
  admitted: boolean
  capturedAt: string
  destinationType: MemoryDestinationType
  destinationScopeKey: string | null
  trustDecision: string | null
  trustDecidedAt: string | null
}

export type SourceCandidateDetail = SourceCandidate & {
  isSourceCompilerCandidate: boolean
  intakeDeclaration: SourceCandidateIntakeDeclaration | null
  stage: SourceCandidateStage
  pendingProposalDecisionId: string | null
  appliedSectionId: string | null
  appliedRevisionNo: number | null
  appliedPageSlug: string | null
  appliedSectionKey: string | null
  trustHistory: SourceCandidateTrustEvent[]
  sourceContentAvailable: false
}

export type SourceTrustActionResult =
  | { ok: true; decision: string; admitted: boolean; stage: SourceCandidateStage }
  | { ok: false; reason: SourceCandidateActionDenial | string }

export type SourceProposeActionResult =
  | { ok: true; patchOperation: string; proposalRecorded: true; stage: SourceCandidateStage }
  | { ok: false; reason: SourceCandidateActionDenial | string }

export type SourceCandidateActionDenial =
  | "not_visible"
  | "not_source_candidate"
  | "destination_authority_missing"
  | "not_admitted"
  | "action_failed"

export type SourceCandidateStage = "intake" | "trust_decided" | "proposal_pending" | "applied"

export type SourceApplyActionResult =
  | {
      ok: true
      sectionId: string
      revisionNo: number
      patchOperation: string
      stage: SourceCandidateStage
    }
  | { ok: false; reason: SourceCandidateActionDenial | string }

export type PromotionReviewStatus = "pending" | "approved" | "rejected" | "approval_denied"

export type PromotionReviewDecisionResult = {
  status: PromotionReviewStatus
  applied: boolean
  reason?: string
}

export type SubmitDecisionOutcome =
  | { ok: false; reason: "invalid_review_id" | "invalid_decision" }
  | { ok: true; result: PromotionReviewDecisionResult }

export type DisputeReasonCategory = "factual_error" | "stale" | "contradictory" | "incomplete" | "other"

export type KnowledgeDispute = {
  id: string
  tenantId: string
  sectionId: string
  raisedBySubjectId: string
  reasonCategory: DisputeReasonCategory
  reason: string | null
  status: DisputeStatus
  resolution: string | null
  resolvedBySubjectId: string | null
  resolvedAt: string | null
  resolutionSectionId: string | null
}

export type SubmitDisputeOutcome =
  | { ok: false; reason: "invalid_dispute_id" | "invalid_outcome" | string }
  | { ok: true; dispute: KnowledgeDispute }

export type AbacPolicyOverviewUiState =
  | "safe_summary"
  | "redacted_summary"
  | "empty"
  | "safe_denied"
  | "unauthorised"
  | "unavailable_malformed"
  | "partial_data"

export type AbacPolicyOverviewUiAggregateRow = {
  objectType: string
  countLabel: string
  authorised: boolean
  exact: boolean
}

export type AbacPolicyOverviewUiObjectRow = {
  objectType: string
  objectRefLabel: string
  lifecycleLabel: string
  visibilityLabel: string
}

export type AdminPolicyReadonlyOverviewStatus =
  | "readonly_overview"
  | "safe_denied"
  | "unauthorised"
  | "redacted"
  | "invalid"
  | "not_implemented"

export type AbacPolicyOverviewUiModel = {
  title: "ABAC Policy Overview"
  placement: "/wiki/policy"
  readonlyOverviewOnly: true
  diagnosticSummary: true
  grantsAccess: false
  overridesDenial: false
  downgradesClassification: false
  editsPolicy: false
  performsWrites: false
  uiState: AbacPolicyOverviewUiState
  status: AdminPolicyReadonlyOverviewStatus
  statusLabel: string
  primaryMessage: string
  secondaryMessages: string[]
  objects: AbacPolicyOverviewUiObjectRow[]
  aggregates: AbacPolicyOverviewUiAggregateRow[]
  redactions: string[]
  omissions: string[]
  warnings: string[]
  sourceTraceEntries: string[]
  safeMessage?: string
  noLeak: true
}

export type EllmgateModelOption = {
  id: string
  providerId: string
  modelId: string
  enabled: boolean
  label: string
}

export type SourceIntakeVisibilityOption = "private" | "department"

export type SourceIntakeClassificationOption = "public" | "internal" | "confidential" | "restricted"

export type ProvisionSubjectResult =
  | { ok: true; entityId?: string; auditEventId?: string; revisionId?: string }
  | { ok: false; reason: string }

export type DepartmentWriteResult = { ok: true; revisionId?: string } | { ok: false; reason: string }

export type SharedScopeWriteResult = { ok: true; revisionId?: string } | { ok: false; reason: string }

export type GovernanceWriteResult = { ok: true; revisionId?: string } | { ok: false; reason: string }

export type SourceIntakeOutcome =
  | { ok: true; evidenceId: string; created: boolean; destinationType: string }
  | { ok: false; reason: string }
