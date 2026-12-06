export type IntegrationKeyStatusFilter = "" | "active" | "expired" | "revoked"
export type IntegrationKeyModelsFilter = "" | "restricted" | "all"
export type IntegrationKeyIpFilter = "" | "with" | "without"
export type IntegrationKeySortFilter = "platform" | "user" | "status" | "created" | "expires"

export type IntegrationKeyLifecycleStatus = "active" | "expired" | "revoked"

export interface IntegrationKeyFilterState {
  searchQuery: string
  statusFilter: IntegrationKeyStatusFilter
  roleFilter: string
  assignedUserFilter: string
  modelsFilter: IntegrationKeyModelsFilter
  ipAllowlistFilter: IntegrationKeyIpFilter
  sortBy: IntegrationKeySortFilter
}

export interface IntegrationKeyFilterItem {
  id: string
  label: string
  assignedUserId: string | null
  assignedUser: { id: string; email: string; displayName: string } | null
  roleIds: string[]
  allowedModelIds: string[]
  ipAllowlist: string[]
  expiresAt: string | null
  revoked: boolean
  createdByEmail: string | null
  createdAt: string
}

export interface IntegrationKeyFilterContext {
  roleNameById: Record<string, string>
}

export const defaultIntegrationKeyFilterState = (): IntegrationKeyFilterState => ({
  searchQuery: "",
  statusFilter: "",
  roleFilter: "",
  assignedUserFilter: "",
  modelsFilter: "",
  ipAllowlistFilter: "",
  sortBy: "platform",
})

export function resolveIntegrationKeyStatus(
  key: IntegrationKeyFilterItem,
  nowMs = Date.now(),
): IntegrationKeyLifecycleStatus {
  if (key.revoked) return "revoked"
  if (key.expiresAt && new Date(key.expiresAt).getTime() < nowMs) return "expired"
  return "active"
}

export function countActiveIntegrationKeyFilters(state: IntegrationKeyFilterState): number {
  let count = 0
  if (state.searchQuery.trim()) count += 1
  if (state.statusFilter) count += 1
  if (state.roleFilter) count += 1
  if (state.assignedUserFilter) count += 1
  if (state.modelsFilter) count += 1
  if (state.ipAllowlistFilter) count += 1
  if (state.sortBy !== "platform") count += 1
  return count
}

function roleNamesForKey(key: IntegrationKeyFilterItem, context: IntegrationKeyFilterContext): string[] {
  return key.roleIds.map((roleId) => context.roleNameById[roleId] ?? roleId)
}

function matchesSearch(key: IntegrationKeyFilterItem, query: string, context: IntegrationKeyFilterContext): boolean {
  const q = query.toLowerCase()
  if (key.label.toLowerCase().includes(q)) return true
  if (key.id.toLowerCase().includes(q)) return true
  if (key.assignedUser?.displayName.toLowerCase().includes(q)) return true
  if (key.assignedUser?.email.toLowerCase().includes(q)) return true
  if (key.createdByEmail?.toLowerCase().includes(q)) return true
  if (roleNamesForKey(key, context).some((name) => name.toLowerCase().includes(q))) return true
  if (key.allowedModelIds.some((modelId) => modelId.toLowerCase().includes(q))) return true
  if ((key.ipAllowlist ?? []).some((entry) => entry.toLowerCase().includes(q))) return true
  return resolveIntegrationKeyStatus(key).includes(q)
}

function statusRank(status: IntegrationKeyLifecycleStatus): number {
  if (status === "active") return 0
  if (status === "expired") return 1
  return 2
}

function compareKeys(
  a: IntegrationKeyFilterItem,
  b: IntegrationKeyFilterItem,
  sortBy: IntegrationKeySortFilter,
  nowMs: number,
): number {
  switch (sortBy) {
    case "user": {
      const aName = a.assignedUser?.displayName ?? a.assignedUser?.email ?? ""
      const bName = b.assignedUser?.displayName ?? b.assignedUser?.email ?? ""
      return aName.localeCompare(bName, undefined, { sensitivity: "base" })
    }
    case "status": {
      const aStatus = statusRank(resolveIntegrationKeyStatus(a, nowMs))
      const bStatus = statusRank(resolveIntegrationKeyStatus(b, nowMs))
      if (aStatus !== bStatus) return aStatus - bStatus
      return a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
    }
    case "created":
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    case "expires": {
      const aExpires = a.expiresAt ? new Date(a.expiresAt).getTime() : Number.POSITIVE_INFINITY
      const bExpires = b.expiresAt ? new Date(b.expiresAt).getTime() : Number.POSITIVE_INFINITY
      return aExpires - bExpires
    }
    case "platform":
    default:
      return a.label.localeCompare(b.label, undefined, { sensitivity: "base" })
  }
}

export function filterAndSortIntegrationKeys<T extends IntegrationKeyFilterItem>(
  keys: T[],
  state: IntegrationKeyFilterState,
  context: IntegrationKeyFilterContext,
  nowMs = Date.now(),
): T[] {
  const search = state.searchQuery.trim()
  const filtered = keys.filter((key) => {
    if (search && !matchesSearch(key, search, context)) {
      return false
    }
    if (state.statusFilter && resolveIntegrationKeyStatus(key, nowMs) !== state.statusFilter) {
      return false
    }
    if (state.roleFilter && !key.roleIds.includes(state.roleFilter)) {
      return false
    }
    if (state.assignedUserFilter === "unassigned") {
      if (key.assignedUser) return false
    } else if (state.assignedUserFilter && key.assignedUserId !== state.assignedUserFilter) {
      return false
    }
    const hasModelRestrictions = key.allowedModelIds.length > 0
    if (state.modelsFilter === "restricted" && !hasModelRestrictions) {
      return false
    }
    if (state.modelsFilter === "all" && hasModelRestrictions) {
      return false
    }
    const hasIpAllowlist = (key.ipAllowlist ?? []).length > 0
    if (state.ipAllowlistFilter === "with" && !hasIpAllowlist) {
      return false
    }
    if (state.ipAllowlistFilter === "without" && hasIpAllowlist) {
      return false
    }
    return true
  })

  return [...filtered].sort((a, b) => compareKeys(a, b, state.sortBy, nowMs))
}

export type IntegrationKeyActions = {
  readonly create: boolean
  readonly edit: boolean
  readonly rotate: boolean
  readonly revoke: boolean
}

export function canManageIntegrationKeys(flags: Readonly<Record<string, boolean>> | undefined): boolean {
  return flags?.manage_ai === true
}

export function integrationKeyActions(
  status: IntegrationKeyLifecycleStatus,
  canManage: boolean,
): IntegrationKeyActions {
  const live = canManage && status !== "revoked"
  return { create: canManage, edit: live, rotate: live && status === "active", revoke: live }
}
