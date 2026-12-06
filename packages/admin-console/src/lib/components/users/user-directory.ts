export interface Department {
  id: string
  name: string
  code: string
  costCentre: string
}

export interface DepartmentMembership {
  id: string
  departmentId: string
  isPrimary: boolean
  effectiveFrom: string
  effectiveTo?: string | null
  source: string
}

export interface Role {
  id: string
  name: string
  entraGroupIds: string[]
  idpGroupIds: string[]
  isSystem: boolean
  permissions?: Record<string, unknown>
}

export interface User {
  id: string
  email: string
  displayName: string
  entraObjectId: string
  idpUserId: string
  enabled: boolean
  suspendedAt?: string | null
  suspendedBy?: string | null
  authSource?: string
  isOwner?: boolean
  lastLoginAt: string | null
  createdAt: string
  updatedAt: string
  accountKind?: "human" | "integration"
  matchedRoleIds?: string[]
  integrationKeys?: Array<{
    id: string
    label: string
    roleIds: string[]
    revoked: boolean
  }>
  integrationKey?: {
    id: string
    label: string
    roleIds: string[]
    revoked: boolean
  } | null
  primaryDepartment?: { id: string; name: string; code: string } | null
}

export function formatBgExpiry(expiresAt: string | null): string {
  if (!expiresAt) return ""
  return new Date(expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
}
export function getAssignedKeys(user: User): NonNullable<User["integrationKeys"]> {
  if (user.integrationKeys && user.integrationKeys.length > 0) {
    return user.integrationKeys
  }
  return user.integrationKey ? [user.integrationKey] : []
}
export function isServiceAccount(user: User): boolean {
  return user.accountKind === "integration"
}
export function matchedRoleIds(user: User): string[] {
  if (isServiceAccount(user)) return [...new Set(getAssignedKeys(user).flatMap((key) => key.roleIds))]
  return user.matchedRoleIds ?? []
}
export function matchedRoles(user: User, roles: readonly Role[]): Role[] {
  const ids = new Set(matchedRoleIds(user))
  return roles.filter((role) => ids.has(role.id))
}
export function usersPageDescription(isCommunityMode: boolean): string {
  return isCommunityMode
    ? "Manage local user accounts. Add people here and give them roles on the Roles page."
    : "Manage users from your identity provider. Accounts are created the first time someone signs in."
}
export function formatDate(dateStr: string | null): string {
  if (!dateStr) return "Never"
  const d = new Date(dateStr)
  return d.toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}
export function formatRelative(dateStr: string | null): string {
  if (!dateStr) return ""
  const d = new Date(dateStr)
  const now = new Date()
  const diffMs = now.getTime() - d.getTime()
  const diffMins = Math.floor(diffMs / 60000)
  if (diffMins < 1) return "just now"
  if (diffMins < 60) return `${diffMins}m ago`
  const diffHours = Math.floor(diffMins / 60)
  if (diffHours < 24) return `${diffHours}h ago`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 30) return `${diffDays}d ago`
  const diffMonths = Math.floor(diffDays / 30)
  return `${diffMonths}mo ago`
}
