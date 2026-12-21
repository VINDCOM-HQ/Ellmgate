import { eq } from "drizzle-orm"
import { db } from "#db"
import { roleTable, tenantTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { getEffectiveLicenseContext, type EffectiveLicenseContext } from "#lib/server/license-features.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { matchRolesForTenantSubject } from "#lib/server/subject-role-resolution.ts"
import { resolveAgentsMdForCaller } from "#lib/server/agents-md/caller.ts"
import type { EffectiveAgentsMd } from "#lib/server/agents-md/resolve.ts"
import { computeAgentConfigEtag } from "./managed-config-builder"
import { PersonaAvailability } from "./persona-availability"
import { callerDepartmentIds } from "./caller-departments"
import { findCallerUser } from "./caller-user"
import { resolveDeviceAuditRecording, type ResolvedAuditRecording } from "./managed-config-audit-recording"
import type { DeviceGroupEnrollment } from "./device-audit-group"
import type { ProvedEnrollment } from "#lib/server/elevated-execution/device.ts"
import {
  resolveElevatedExecution,
  type ResolvedElevatedExecution,
} from "#lib/server/elevated-execution/resolve.ts"

type RoleRow = typeof roleTable.$inferSelect

export type ResolvedConfigCaller = {
  readonly tenant: typeof tenantTable.$inferSelect
  readonly user: { readonly id: string; readonly idpUserId: string | null } | undefined
  readonly matchedRoles: readonly RoleRow[]
  readonly agentsMd: EffectiveAgentsMd | null
  readonly licenseCtx: EffectiveLicenseContext
  readonly auditRecording: ResolvedAuditRecording
  readonly elevatedExecution: ResolvedElevatedExecution
  readonly departmentIds: readonly string[]
  readonly etag: string
}

export type ConfigCallerEnrollment = DeviceGroupEnrollment & ProvedEnrollment

export async function resolveConfigCaller(
  auth: AuthContext,
  enrollment?: ConfigCallerEnrollment,
  reportedHostname?: string,
): Promise<ResolvedConfigCaller | null> {
  const tenantId = auth.tenantId
  const [licenseCtx, tenants, roles, user] = await Promise.all([
    getEffectiveLicenseContext(tenantId),
    db().select().from(tenantTable).where(eq(tenantTable.id, tenantId)).limit(1),
    db().select().from(roleTable).where(eq(roleTable.tenantId, tenantId)),
    findCallerUser(tenantId, auth.userId, auth.subjectSpace),
  ])
  const tenant = tenants[0]
  if (!tenant) return null
  const subjectId = roleSubjectOf(auth)
  const matchedRoles = await matchRolesForTenantSubject({ tenantId, subjectId, groups: auth.roles, roles })
  const agentsMd = await resolveAgentsMdForCaller({
    tenantId,
    userId: user?.id ?? null,
    matchedRoleIds: matchedRoles.map((role) => role.id),
  })
  const [auditRecording, elevatedExecution, departmentIds] = await Promise.all([
    resolveDeviceAuditRecording(tenantId, licenseCtx, enrollment),
    resolveElevatedExecution({
      tenantId,
      subject: user?.id ?? auth.userId,
      userId: user?.id ?? null,
      roleIds: matchedRoles.map((role) => role.id),
      enrollment,
      reportedHostname: reportedHostname ?? null,
    }),
    callerDepartmentIds(tenantId, user?.id),
  ])
  const audience = PersonaAvailability.etagPart({
    tenantId,
    userId: user?.id ?? null,
    roleIds: matchedRoles.map((role) => role.id),
    departmentIds,
  })
  const etag = await computeAgentConfigEtag(
    tenantId,
    licenseCtx,
    agentsMd,
    auditRecording,
    elevatedExecution.etagPart,
    audience,
  )
  return { tenant, user, matchedRoles, agentsMd, licenseCtx, auditRecording, elevatedExecution, departmentIds, etag }
}
