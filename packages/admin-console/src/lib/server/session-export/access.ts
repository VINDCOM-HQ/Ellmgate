import { tenantUserIdForSubject, type SubjectCaller } from "#lib/server/subject-user.ts"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, or } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { departmentTable, userDepartmentMembershipTable, userTable } from "#schema"
import type { SessionExport } from "@vindcom/platform-core/schemas/session-export"
import { ApiError } from "#lib/server/api-utils.ts"
import type { AuthContext } from "#lib/server/auth.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { selectPrimaryMembershipAt } from "#lib/server/department-logic.ts"
import { isUuidString } from "#lib/server/idp-directory.ts"
import { loadTenantRolesForSubject } from "#lib/server/subject-role-resolution.ts"
import { PermissionGate } from "#lib/server/permission-gate.ts"
import { effectiveConsoleFlags } from "#lib/role-permission-catalogue.ts"

export type ExportAction = "view" | "read_content" | "update" | "revoke" | "delete" | "legal_hold" | "view_access_log"

export type ExportActor = {
  readonly tenantId: string
  readonly userId: string | null
  readonly email: string
  readonly isAdmin: boolean
  readonly isContentReader?: boolean
  readonly roleIds: readonly string[]
  readonly departmentId: string | null
  readonly departmentAncestry: readonly string[]
}

export type ExportRecord = {
  readonly ownerUserId: string
  readonly purpose: SessionExport.Purpose
  readonly expiresAt: Date
  readonly revokedAt: Date | null
  readonly legalHold: boolean
}

export type ExportGrant = {
  readonly subjectType: "user" | "role" | "department"
  readonly subjectId: string
  readonly includeSubDepartments: boolean
  readonly access: SessionExport.Access
}

export type AccessPolicy = Pick<
  SessionExport.Policy,
  "supportRoleIds" | "ownerCanDelete" | "adminContentAccess" | "audience"
>

export type AccessDecision = { readonly allowed: boolean; readonly via: "owner" | "admin" | "grant" | null }

const DENY: AccessDecision = { allowed: false, via: null }
const OWNER: AccessDecision = { allowed: true, via: "owner" }
const ADMIN: AccessDecision = { allowed: true, via: "admin" }
const GRANT: AccessDecision = { allowed: true, via: "grant" }

const ExportIdSchema = z.string().uuid()

export const NOT_FOUND_MESSAGE = "Session export not found"

export function exportNotFound(): ApiError {
  return new ApiError(404, NOT_FOUND_MESSAGE)
}

export function parseExportId(raw: string | null | undefined): string {
  const parsed = ExportIdSchema.safeParse(raw)
  if (!parsed.success) throw exportNotFound()
  return parsed.data
}

export function isLive(record: Pick<ExportRecord, "expiresAt" | "revokedAt">, now: Date): boolean {
  return record.revokedAt === null && record.expiresAt.getTime() > now.getTime()
}

function grantAppliesToActor(grant: ExportGrant, actor: ExportActor, policy: AccessPolicy): boolean {
  if (grant.subjectType === "user") return policy.audience.users && actor.userId === grant.subjectId
  if (grant.subjectType === "role") return policy.audience.roles && actor.roleIds.includes(grant.subjectId)
  if (!policy.audience.departments || actor.departmentId === null) return false
  if (actor.departmentId === grant.subjectId) return true
  return (
    grant.includeSubDepartments &&
    policy.audience.includeSubDepartments &&
    actor.departmentAncestry.includes(grant.subjectId)
  )
}

function grantIsEffective(grant: ExportGrant, record: ExportRecord, policy: AccessPolicy): boolean {
  if (record.purpose !== "support") return true
  return grant.subjectType === "role" && policy.supportRoleIds.includes(grant.subjectId)
}

export function matchingGrants(
  actor: ExportActor,
  record: ExportRecord,
  grants: readonly ExportGrant[],
  policy: AccessPolicy,
): ExportGrant[] {
  return grants.filter((grant) => grantIsEffective(grant, record, policy) && grantAppliesToActor(grant, actor, policy))
}

function adminMayReadContent(record: ExportRecord, policy: AccessPolicy): boolean {
  if (policy.adminContentAccess === "full") return true
  return record.purpose === "support" || record.legalHold
}

export function canAccessExport(
  actor: ExportActor,
  record: ExportRecord,
  grants: readonly ExportGrant[],
  action: ExportAction,
  policy: AccessPolicy,
  now: Date = new Date(nowMs()),
): AccessDecision {
  const isOwner = actor.userId !== null && actor.userId === record.ownerUserId
  const live = isLive(record, now)
  const granted = live ? matchingGrants(actor, record, grants, policy) : []

  switch (action) {
    case "view":
      if (isOwner) return OWNER
      if (actor.isAdmin) return ADMIN
      return granted.length > 0 ? GRANT : DENY
    case "read_content":
      if (!live) return actor.isAdmin && actor.isContentReader === true && record.legalHold ? ADMIN : DENY
      if (isOwner) return OWNER
      if (granted.length > 0) return GRANT
      return actor.isAdmin && actor.isContentReader === true && adminMayReadContent(record, policy) ? ADMIN : DENY
    case "update":
      if (!live) return DENY
      if (isOwner) return OWNER
      return actor.isAdmin ? ADMIN : DENY
    case "revoke":
      if (record.revokedAt !== null) return DENY
      if (isOwner) return OWNER
      return actor.isAdmin ? ADMIN : DENY
    case "delete":
      if (actor.isAdmin) return ADMIN
      return isOwner && policy.ownerCanDelete ? OWNER : DENY
    case "legal_hold":
      return actor.isAdmin ? ADMIN : DENY
    case "view_access_log":
      if (isOwner) return OWNER
      return actor.isAdmin ? ADMIN : DENY
  }
}

export type GatewayDeleteVerdict = "delete" | "held" | "deny"

export function gatewayDeleteVerdict(
  actor: ExportActor,
  record: ExportRecord,
  decision: AccessDecision,
): GatewayDeleteVerdict {
  const isOwner = actor.userId !== null && actor.userId === record.ownerUserId
  if (record.legalHold && (isOwner || decision.allowed)) return "held"
  return decision.allowed ? "delete" : "deny"
}

export function departmentAncestryFromPath(path: string): string[] {
  return path.split("/").filter((segment) => segment.length > 0)
}

async function resolveDepartment(
  tenantId: string,
  userId: string,
  now: Date,
): Promise<{ departmentId: string | null; ancestry: string[] }> {
  const rows = await db()
    .select({
      departmentId: userDepartmentMembershipTable.departmentId,
      isPrimary: userDepartmentMembershipTable.isPrimary,
      effectiveFrom: userDepartmentMembershipTable.effectiveFrom,
      effectiveTo: userDepartmentMembershipTable.effectiveTo,
      path: departmentTable.path,
      status: departmentTable.status,
    })
    .from(userDepartmentMembershipTable)
    .innerJoin(departmentTable, eq(userDepartmentMembershipTable.departmentId, departmentTable.id))
    .where(and(eq(userDepartmentMembershipTable.tenantId, tenantId), eq(userDepartmentMembershipTable.userId, userId)))
  const selected = selectPrimaryMembershipAt(rows, now)
  if (!selected || selected.status !== "active") return { departmentId: null, ancestry: [] }
  return { departmentId: selected.departmentId, ancestry: departmentAncestryFromPath(selected.path) }
}

export function exportAuthority(
  roles: readonly { readonly permissions: unknown }[],
): Pick<ExportActor, "isAdmin" | "isContentReader"> {
  const flags = effectiveConsoleFlags(PermissionGate.mergedFlags(roles))
  return { isAdmin: flags.manage_platform === true, isContentReader: flags.view_observability_content === true }
}

export async function resolveSubjectActor(input: {
  tenantId: string
  subjectId: string
  caller: SubjectCaller
  email: string
  groups: readonly string[]
  now?: Date
}): Promise<ExportActor> {
  const now = input.now ?? new Date(nowMs())
  const [userId, roles] = await Promise.all([
    tenantUserIdForSubject(input.caller),
    loadTenantRolesForSubject({ tenantId: input.tenantId, subjectId: input.subjectId, groups: input.groups }),
  ])
  const department = userId
    ? await resolveDepartment(input.tenantId, userId, now)
    : { departmentId: null, ancestry: [] }
  return {
    tenantId: input.tenantId,
    userId,
    email: input.email,
    ...exportAuthority(roles),
    roleIds: roles.map((role) => role.id),
    departmentId: department.departmentId,
    departmentAncestry: department.ancestry,
  }
}

export async function resolveExportActor(auth: AuthContext): Promise<ExportActor> {
  return resolveSubjectActor({
    tenantId: auth.tenantId,
    subjectId: roleSubjectOf(auth),
    caller: auth,
    email: auth.email,
    groups: auth.roles,
  })
}
