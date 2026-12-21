import { z } from "zod"
import { builtInRoleDescription } from "#lib/built-in-roles.ts"
import type { IdentityProviderGroupsAccess } from "#lib/identity-provider-groups.ts"
import { holdsConsoleOwnerGroup, roleGroupIdsOf, storedApplicability, type RoleRecord } from "#lib/role-form.ts"
import { PERMISSION_FLAGS, PERMISSION_GROUPS, type PermissionGroupId } from "#lib/role-permission-catalogue.ts"

export type RoleAccessKind = "admin" | "apps"
export type RoleWhoKind = "everyone" | "owner" | "people" | "groups" | "nobody"
export type RoleTypeFilter = "" | "system" | "custom"
export type RoleAssignmentFilter = "" | "assigned" | "unassigned"
export type RoleAccessFilter = "" | RoleAccessKind

export interface RoleHolder {
  readonly id: string
  readonly name: string
  readonly email: string
}

export interface RoleHolderSource {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly enabled: boolean
  readonly accountKind?: "human" | "integration"
  readonly matchedRoleIds?: readonly string[]
}

export const RoleHolderSourceSchema: z.ZodType<RoleHolderSource> = z.object({
  id: z.string(),
  email: z.string(),
  displayName: z.string(),
  enabled: z.boolean(),
  accountKind: z.enum(["human", "integration"]).optional(),
  matchedRoleIds: z.array(z.string()).optional(),
})

export function withHolderDetail(users: readonly RoleHolderSource[] | null): RoleHolderSource[] | null {
  return users && users.some((user) => user.matchedRoleIds !== undefined) ? [...users] : null
}

export function whoExplanation(who: RoleWho): string {
  if (who.kind === "everyone") return "Every person who signs in gets this role."
  if (who.kind === "owner") return "Held by the console owner account. This is built in and kept when you edit the role."
  if (who.kind === "groups") return `People in ${who.label} get this role when they sign in.`
  if (who.kind === "people") return "Given to the people listed here."
  return "Nobody holds this role yet. Choose who gets it under Role & membership."
}

export interface RoleWho {
  readonly kind: RoleWhoKind
  readonly label: string
  readonly holders: readonly RoleHolder[] | null
}

export interface RoleArea {
  readonly id: PermissionGroupId
  readonly label: string
  readonly granted: readonly string[]
}

export interface RoleOverview {
  readonly role: RoleRecord
  readonly access: RoleAccessKind
  readonly description: string | null
  readonly who: RoleWho
  readonly areas: readonly RoleArea[]
  readonly permissionCount: number
}

export interface RoleFilterState {
  readonly query: string
  readonly type: RoleTypeFilter
  readonly assignment: RoleAssignmentFilter
  readonly access: RoleAccessFilter
}

export const DEFAULT_ROLE_FILTERS: RoleFilterState = { query: "", type: "", assignment: "", access: "" }

function grantedKeys(role: RoleRecord): readonly string[] {
  return Object.entries(role.permissions ?? {})
    .filter(([, value]) => value === true)
    .map(([key]) => key)
}

export function roleAccess(role: RoleRecord): RoleAccessKind {
  return role.permissions?.console_access === true ? "admin" : "apps"
}

export function roleAreas(role: RoleRecord): RoleArea[] {
  const granted = new Set(grantedKeys(role))
  return PERMISSION_GROUPS.filter((group) => group.id !== "sign_in").flatMap((group) => {
    const labels = PERMISSION_FLAGS.filter((flag) => flag.group === group.id && granted.has(flag.key)).map((flag) => flag.label)
    return labels.length > 0 ? [{ id: group.id, label: group.label, granted: labels }] : []
  })
}

export function roleHolders(roleId: string, users: readonly RoleHolderSource[]): RoleHolder[] {
  return users
    .filter((user) => user.enabled && user.accountKind !== "integration" && (user.matchedRoleIds ?? []).includes(roleId))
    .map((user) => ({ id: user.id, name: user.displayName.trim() || user.email, email: user.email }))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`
}

export function roleWho(
  role: RoleRecord,
  users: readonly RoleHolderSource[] | null,
  groups: IdentityProviderGroupsAccess,
): RoleWho {
  const holders = users ? roleHolders(role.id, users) : null
  const applicability = storedApplicability(role)
  if (applicability === "tenant_default") return { kind: "everyone", label: "Everyone", holders }
  if (applicability === "explicit_subjects") {
    const count = holders?.length ?? role.assignedUserCount ?? 0
    return count > 0 ? { kind: "people", label: plural(count, "person"), holders } : { kind: "nobody", label: "Nobody yet", holders }
  }
  const groupIds = roleGroupIdsOf(role)
  if (groups === "unavailable") {
    return holdsConsoleOwnerGroup(groupIds)
      ? { kind: "owner", label: "Console owner", holders }
      : { kind: "nobody", label: "Nobody yet", holders }
  }
  return groupIds.length > 0
    ? { kind: "groups", label: plural(groupIds.length, "identity provider group"), holders }
    : { kind: "nobody", label: "Nobody yet", holders }
}

export function roleOverview(
  role: RoleRecord,
  users: readonly RoleHolderSource[] | null,
  groups: IdentityProviderGroupsAccess,
): RoleOverview {
  return {
    role,
    access: roleAccess(role),
    description: builtInRoleDescription(role),
    who: roleWho(role, users, groups),
    areas: roleAreas(role),
    permissionCount: grantedKeys(role).filter((key) => key !== "console_access").length,
  }
}

function matchesQuery(overview: RoleOverview, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  const haystack = [
    overview.role.name,
    overview.description ?? "",
    overview.who.label,
    ...(overview.who.holders ?? []).flatMap((holder) => [holder.name, holder.email]),
    ...overview.areas.flatMap((area) => area.granted),
  ]
  return haystack.some((text) => text.toLowerCase().includes(needle))
}

export function filterRoleOverviews(overviews: readonly RoleOverview[], filters: RoleFilterState): RoleOverview[] {
  return overviews.filter((overview) => {
    if (filters.type === "system" && !overview.role.isSystem) return false
    if (filters.type === "custom" && overview.role.isSystem) return false
    if (filters.assignment === "assigned" && overview.who.kind === "nobody") return false
    if (filters.assignment === "unassigned" && overview.who.kind !== "nobody") return false
    if (filters.access && overview.access !== filters.access) return false
    return matchesQuery(overview, filters.query)
  })
}

export function countActiveRoleFilters(filters: RoleFilterState): number {
  return [filters.query.trim(), filters.type, filters.assignment, filters.access].filter(Boolean).length
}
