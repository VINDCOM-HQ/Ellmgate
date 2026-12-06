import { z } from "zod"
import { policyTypes } from "./permission-rules"

export interface PolicySummary {
  readonly id: string
  readonly name: string
  readonly type: string
  readonly roleIds?: readonly string[] | null
  readonly userIds?: readonly string[] | null
  readonly enabled: boolean
}

export interface ModelSummary {
  readonly id: string
  readonly modelId: string
  readonly providerId?: string | null
  readonly enabled: boolean
  readonly allowedRoleIds?: readonly string[] | null
}

export interface DirectoryUser {
  readonly id: string
  readonly displayName: string
  readonly email: string
  readonly accountKind?: string
  readonly enabled?: boolean
  readonly suspendedAt?: string | null
}

const OptionalIds = z.array(z.string()).nullable().optional()

export const PolicySummarySchema: z.ZodType<PolicySummary> = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  roleIds: OptionalIds,
  userIds: OptionalIds,
  enabled: z.boolean(),
})

export const ScopeDepartmentSchema = z.object({ id: z.string(), name: z.string(), code: z.string() })
export type ScopeDepartment = z.infer<typeof ScopeDepartmentSchema>

export const ModelSummarySchema: z.ZodType<ModelSummary> = z.object({
  id: z.string(),
  modelId: z.string(),
  providerId: z.string().nullable().optional(),
  enabled: z.boolean(),
  allowedRoleIds: OptionalIds,
})

export const DirectoryUserSchema: z.ZodType<DirectoryUser> = z.object({
  id: z.string(),
  displayName: z.string(),
  email: z.string(),
  accountKind: z.string().optional(),
  enabled: z.boolean().optional(),
  suspendedAt: z.string().nullable().optional(),
})

export const RoleAssigneeSchema = z.object({ id: z.string() })

export const RoleAssignmentSummarySchema = z.object({
  visibleUserCount: z.number().int().min(0),
  hiddenUserCount: z.number().int().min(0),
  unmatchedSubjectCount: z.number().int().min(0),
})

export interface RolePolicies {
  readonly scoped: PolicySummary[]
  readonly everyone: PolicySummary[]
}

export interface RoleModel {
  readonly id: string
  readonly modelId: string
  readonly providerId: string
}

export function policyTypeLabel(type: string): string {
  return policyTypes.find((policyType) => policyType.value === type)?.label ?? type.replaceAll("_", " ")
}

function byName<T extends { readonly name: string }>(a: T, b: T): number {
  return a.name.localeCompare(b.name)
}

export function policiesForRole(policies: readonly PolicySummary[], roleId: string): RolePolicies {
  const enabled = policies.filter((policy) => policy.enabled)
  return {
    scoped: enabled.filter((policy) => (policy.roleIds ?? []).includes(roleId)).sort(byName),
    everyone: enabled
      .filter((policy) => (policy.roleIds ?? []).length === 0 && (policy.userIds ?? []).length === 0)
      .sort(byName),
  }
}

export function modelsForRole(models: readonly ModelSummary[], roleId: string): RoleModel[] {
  return models
    .filter((model) => model.enabled)
    .filter((model) => {
      const allowed = model.allowedRoleIds ?? []
      return allowed.length === 0 || allowed.includes(roleId)
    })
    .map((model) => ({ id: model.id, modelId: model.modelId, providerId: model.providerId ?? "" }))
    .sort((a, b) => a.modelId.localeCompare(b.modelId))
}

export function assignableUsers(users: readonly DirectoryUser[]): DirectoryUser[] {
  return users
    .filter((user) => user.accountKind !== "integration" && user.enabled !== false && !user.suspendedAt)
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
}

export function searchUsers(users: readonly DirectoryUser[], query: string): DirectoryUser[] {
  const needle = query.trim().toLowerCase()
  if (needle.length === 0) return [...users]
  return users.filter(
    (user) => user.displayName.toLowerCase().includes(needle) || user.email.toLowerCase().includes(needle),
  )
}

export interface ReconciledAssignees {
  readonly userIds: string[]
  readonly droppedCount: number
}

export function reconcileAssignees(
  assignees: readonly { readonly id: string }[],
  assignable: readonly DirectoryUser[],
  unmatchedSubjectCount: number,
): ReconciledAssignees {
  const assignableIds = new Set(assignable.map((user) => user.id))
  const userIds = assignees.map((user) => user.id).filter((userId) => assignableIds.has(userId))
  return { userIds, droppedCount: assignees.length - userIds.length + unmatchedSubjectCount }
}
