import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm"
import z from "zod"
import { nowMs } from "@vindcom/admin-console-core/clock"
import { ElevatedExecution } from "@vindcom/platform-core/schemas/elevated-execution"
import { db } from "#db"
import { agentRegistrationTable, auditTrailTable, enrollmentActivationTable, userTable } from "#schema"
import { loadMatchedRoleIdsByUser } from "#lib/server/user-role-matches.ts"
import { callerDevice } from "./device"
import { loadEntries } from "./entries"

export const REPORT_WINDOW_DAYS = 7
export const REFUSAL_WINDOW_DAYS = 30
export const REPORT_LIMIT = 200
export const REFUSAL_LIMIT = 50
export const ELEVATED_REFUSED_ACTION = "agent.tool_call.elevated_refused"

const DAY_MS = 86_400_000

export type ElevatedDeviceReport = {
  readonly registrationId: string
  readonly userId: string
  readonly userName: string | null
  readonly userEmail: string | null
  readonly hostname: string
  readonly agentType: string
  readonly kinds: readonly string[]
  readonly reportedAt: string
  readonly activationId: string | null
  readonly mode: ElevatedExecution.Mode
  readonly decidedBy: string | null
}

export type ElevatedRefusal = {
  readonly id: string
  readonly at: string
  readonly userEmail: string | null
  readonly toolName: string | null
  readonly agentType: string | null
  readonly activationId: string | null
  readonly deviceHostname: string | null
}

const RefusalDetails = z.object({
  agentType: z.string().optional(),
  enrollment: z.string().optional(),
  eventDetails: z.object({ toolName: z.string().optional() }).passthrough().optional(),
})

const ACTIVATION_KEY = /^activation:([0-9a-f-]{36})$/

async function reportRows(tenantId: string, since: Date) {
  return db()
    .select({
      registrationId: agentRegistrationTable.id,
      userId: agentRegistrationTable.userId,
      userName: userTable.displayName,
      userEmail: userTable.email,
      hostname: agentRegistrationTable.hostname,
      agentType: agentRegistrationTable.agentType,
      kinds: agentRegistrationTable.executionKinds,
      reportedAt: agentRegistrationTable.executionReportedAt,
      activationId: agentRegistrationTable.enrollmentActivationId,
    })
    .from(agentRegistrationTable)
    .leftJoin(userTable, and(eq(userTable.id, agentRegistrationTable.userId), eq(userTable.tenantId, tenantId)))
    .where(
      and(
        eq(agentRegistrationTable.tenantId, tenantId),
        eq(agentRegistrationTable.executionElevated, true),
        gt(agentRegistrationTable.executionReportedAt, since),
        isNull(agentRegistrationTable.revokedAt),
      ),
    )
    .orderBy(desc(agentRegistrationTable.executionReportedAt))
    .limit(REPORT_LIMIT)
}

export async function listElevatedReports(
  tenantId: string,
  now: Date = new Date(nowMs()),
): Promise<ElevatedDeviceReport[]> {
  const rows = await reportRows(tenantId, new Date(now.getTime() - REPORT_WINDOW_DAYS * DAY_MS))
  if (rows.length === 0) return []
  const [entries, rolesByUser] = await Promise.all([loadEntries(tenantId), loadMatchedRoleIdsByUser(tenantId)])
  return Promise.all(
    rows.map(async (row) => {
      const device = await callerDevice(tenantId, row.activationId, row.hostname, now)
      const caller = { userId: row.userId, roleIds: rolesByUser.get(row.userId) ?? [], device }
      const resolution = ElevatedExecution.resolve(entries, caller, now)
      return {
        registrationId: row.registrationId,
        userId: row.userId,
        userName: row.userName,
        userEmail: row.userEmail,
        hostname: row.hostname,
        agentType: row.agentType,
        kinds: row.kinds ?? [],
        reportedAt: row.reportedAt?.toISOString() ?? now.toISOString(),
        activationId: row.activationId,
        mode: resolution.mode,
        decidedBy: resolution.decidedBy,
      }
    }),
  )
}

async function activationHostnames(tenantId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map()
  const rows = await db()
    .select({ id: enrollmentActivationTable.id, hostname: enrollmentActivationTable.hostname })
    .from(enrollmentActivationTable)
    .where(and(eq(enrollmentActivationTable.tenantId, tenantId), inArray(enrollmentActivationTable.id, [...ids])))
  return new Map(rows.flatMap((row) => (row.hostname === null ? [] : [[row.id, row.hostname] as const])))
}

function activationOf(enrollment: string | undefined): string | null {
  return ACTIVATION_KEY.exec(enrollment ?? "")?.[1] ?? null
}

export async function listRecentRefusals(tenantId: string, now: Date = new Date(nowMs())): Promise<ElevatedRefusal[]> {
  const rows = await db()
    .select({
      id: auditTrailTable.id,
      createdAt: auditTrailTable.createdAt,
      actorEmail: auditTrailTable.actorEmail,
      details: auditTrailTable.details,
    })
    .from(auditTrailTable)
    .where(
      and(
        eq(auditTrailTable.tenantId, tenantId),
        eq(auditTrailTable.action, ELEVATED_REFUSED_ACTION),
        gt(auditTrailTable.createdAt, new Date(now.getTime() - REFUSAL_WINDOW_DAYS * DAY_MS)),
      ),
    )
    .orderBy(desc(auditTrailTable.createdAt))
    .limit(REFUSAL_LIMIT)
  const parsed = rows.map((row) => ({ row, details: RefusalDetails.safeParse(row.details ?? {}) }))
  const activationIds = [
    ...new Set(parsed.flatMap(({ details }) => {
      const id = details.success ? activationOf(details.data.enrollment) : null
      return id === null ? [] : [id]
    })),
  ]
  const hostnames = await activationHostnames(tenantId, activationIds)
  return parsed.map(({ row, details }) => {
    const data: z.infer<typeof RefusalDetails> = details.success ? details.data : {}
    const activationId = activationOf(data.enrollment)
    return {
      id: row.id,
      at: row.createdAt.toISOString(),
      userEmail: row.actorEmail ?? null,
      toolName: data.eventDetails?.toolName ?? null,
      agentType: data.agentType ?? null,
      activationId,
      deviceHostname: activationId === null ? null : (hostnames.get(activationId) ?? null),
    }
  })
}
