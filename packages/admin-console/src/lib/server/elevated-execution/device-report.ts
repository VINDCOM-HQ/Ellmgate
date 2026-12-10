import { and, eq, gt } from "drizzle-orm"
import type { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import type { AuthContext } from "#lib/server/auth.ts"
import { auditLog } from "#lib/server/audit.ts"
import { roleSubjectOf } from "#lib/server/role-subject.ts"
import { resolveMatchedRoleIdsForSubject } from "#lib/server/subject-role-resolution.ts"
import { logger } from "#lib/server/server-logger.ts"
import { proofOf, type ProvedEnrollment } from "./device"
import { resolveElevatedExecution } from "./resolve"

export const ELEVATED_WITHOUT_EXCEPTION_ACTION = "elevated_execution_without_exception"
export const ALERT_WINDOW_MS = 24 * 60 * 60 * 1000

export type ExecutionReport = {
  readonly auth: AuthContext
  readonly request: Request
  readonly userId: string
  readonly agentId: string | null
  readonly enrollment: ProvedEnrollment
  readonly execution: ElevatedExecution.Reported | undefined
  readonly reportedHostname: string
  readonly now: Date
}

type DeviceKey = { readonly id: string; readonly resource: "enrollment_activation" | "agent_registration" }

function deviceKeyOf(report: ExecutionReport): DeviceKey | null {
  const activationId = proofOf(report.enrollment).activationId
  if (activationId !== null) return { id: activationId, resource: "enrollment_activation" }
  return report.agentId === null ? null : { id: report.agentId, resource: "agent_registration" }
}

async function alertedSince(tenantId: string, deviceId: string, since: Date): Promise<boolean> {
  const [row] = await db()
    .select({ id: auditTrailTable.id })
    .from(auditTrailTable)
    .where(
      and(
        eq(auditTrailTable.tenantId, tenantId),
        eq(auditTrailTable.action, ELEVATED_WITHOUT_EXCEPTION_ACTION),
        eq(auditTrailTable.resourceId, deviceId),
        gt(auditTrailTable.createdAt, since),
      ),
    )
    .limit(1)
  return row !== undefined
}

async function refusedHere(report: ExecutionReport): Promise<boolean> {
  const roleIds = await resolveMatchedRoleIdsForSubject({
    tenantId: report.auth.tenantId,
    subjectId: roleSubjectOf(report.auth),
    groups: report.auth.roles,
  })
  const resolved = await resolveElevatedExecution({
    tenantId: report.auth.tenantId,
    subject: report.userId,
    userId: report.userId,
    roleIds,
    enrollment: report.enrollment,
    reportedHostname: report.reportedHostname,
  })
  return resolved.managed.mode === "refuse"
}

export async function alertElevatedWithoutException(report: ExecutionReport): Promise<boolean> {
  if (report.execution?.elevated !== true) return false
  const device = deviceKeyOf(report)
  if (device === null) return false
  try {
    if (!(await refusedHere(report))) return false
    const since = new Date(report.now.getTime() - ALERT_WINDOW_MS)
    if (await alertedSince(report.auth.tenantId, device.id, since)) return false
    await auditLog(report.auth, report.request, 200, {
      action: ELEVATED_WITHOUT_EXCEPTION_ACTION,
      resource: device.resource,
      resourceId: device.id,
      details: {
        kinds: report.execution.kinds,
        ...(report.agentId === null ? {} : { agentRegistrationId: report.agentId }),
      },
    })
    return true
  } catch (error) {
    logger.error("elevated execution report could not be checked", {
      error: error instanceof Error ? error.name : typeof error,
    })
    return false
  }
}

