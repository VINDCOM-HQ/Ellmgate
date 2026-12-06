export type WorkerDefaultHeartbeatStalenessSeconds = 90

export type Classification = "public" | "internal" | "confidential" | "restricted"

export type ClearanceGuidance = {
  clearance: Classification
  label: string
  reachesClassifications: Classification[]
  reaches: string
}

export type DisputeStatus = "open" | "resolved" | "rejected" | "withdrawn"

export type SharedScopeType = "team" | "project"

export type OperatorPowerDefinition = {
  powerId: string
  label: string
  derivedFrom: "admin_role_plus_enterprise_entitlement"
  grantableAsSubjectRight: false
  confersContentRead: false
}

export type SourceIntakeKind = "paste" | "upload"

export type SourceIntakeVisibility = "tenant" | "private" | "department"

export type SourceIntakeAuthority = "informational" | "authoritative" | "binding" | "external"

export type AbacPolicyLifecycleStatus = "draft" | "active" | "suspended" | "expired" | "revoked" | "deprecated"

export type AbacPolicyAuditOperation =
  | "create"
  | "update"
  | "suspend"
  | "revoke"
  | "expire"
  | "restore"
  | "delete_request"
  | "map_external_identity"
  | "unmap_external_identity"

export type AbacPolicyStoreWritableEntityType =
  | "abac_department"
  | "abac_group"
  | "abac_role"
  | "abac_subject_policy"
  | "abac_subject_department_membership"
  | "abac_subject_group_membership"
  | "abac_subject_role_assignment"
  | "abac_team"
  | "abac_project"
  | "abac_subject_team_membership"
  | "abac_subject_project_membership"
  | "abac_model_policy"
  | "abac_domain_owner"
  | "abac_delegated_approval"
  | "abac_cross_department_grant"

export type PolicyFormFieldKind = "text" | "classification" | "string_list" | "boolean"

export type PolicyFormField = {
  name: string
  label: string
  kind: PolicyFormFieldKind
  required: boolean
}

export type AbacPolicyKeyField =
  | "departmentKey"
  | "groupKey"
  | "roleKey"
  | "teamKey"
  | "projectKey"
  | "subjectId"
  | "modelId"
  | "domainKey"
  | "scopeType"
  | "scopeKey"
  | "targetScopeType"
  | "targetScopeKey"
  | "sourceScopeType"
  | "sourceScopeKey"
  | "delegatedSubjectId"
  | "delegatedGroupKey"

export type PolicyEntityFormDefinition = {
  entityType: AbacPolicyStoreWritableEntityType
  label: string
  fields: readonly PolicyFormField[]
  requiredAnyOf: readonly (readonly string[])[]
  keyFields: readonly AbacPolicyKeyField[]
}

export type AuditPaginationRejection =
  | "limit_duplicated"
  | "offset_duplicated"
  | "limit_not_canonical_integer"
  | "offset_not_canonical_integer"
  | "limit_out_of_range"
  | "offset_out_of_range"

export type AuditPaginationResolution =
  | { readonly ok: true; readonly value: { readonly limit: number; readonly offset: number } }
  | { readonly ok: false; readonly reasonCode: AuditPaginationRejection }
