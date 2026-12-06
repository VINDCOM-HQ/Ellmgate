import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, gt, inArray, ne, sql, type SQL } from "drizzle-orm"
import { db, withTenantDbTransaction } from "#db"
import { agentRegistrationTable, auditTrailTable, enrollmentActivationTable } from "#schema"
import { INTEGRATION_AGENT_TYPE } from "#lib/server/integration-service-user.ts"
import { getCommandClient } from "#lib/server/redis.ts"
import { logger } from "#lib/server/server-logger.ts"
import { notBotReplica } from "./fleet-scope"
import { auditRow, systemActor } from "./user-key-audit"
import { signAuditRow } from "#lib/server/audit-signing.ts"

export const CLONE_WINDOW_HOURS = 24
export const CLONE_DEDUPE_SECONDS = CLONE_WINDOW_HOURS * 3600
export const CLONE_DEDUPE_KEY_PREFIX = "enrollment:clone-suspected:"
export const CLONE_DETECTION_INTERVAL_MS = 60 * 60 * 1000
export const CLONE_DETECTION_BATCH = 1_000
export const MAX_AUDITED_REGISTRATIONS = 20

const HOUR_MS = 3_600_000
const ENCRYPTED_HOSTNAME = "^[A-Za-z0-9+/]{24,}=*$"
const CLONE_AUDIT_ACTION = "enrollment_mak_duplicate_suspected"

export type CloneVerdict = "first" | "duplicate" | "unavailable"
export type CloneDedupe = (activationId: string) => Promise<CloneVerdict>

export type SuspectedClone = {
  readonly tenantId: string
  readonly activationId: string
  readonly makThumbprint: string | null
  readonly hostnameCount: number
  readonly registrationIds: readonly string[]
}

const state: { intervalId: ReturnType<typeof setInterval> | null; running: boolean } = {
  intervalId: null,
  running: false,
}

const hostnameKey = sql`lower(${agentRegistrationTable.hostname})`
const hostnameCount = sql<number>`count(DISTINCT ${hostnameKey})::int`

function windowFilters(since: Date): Array<SQL | undefined> {
  const r = agentRegistrationTable
  const a = enrollmentActivationTable
  return [
    eq(a.status, "active"),
    notBotReplica(),
    gt(r.lastHeartbeatAt, since),
    ne(r.agentType, INTEGRATION_AGENT_TYPE),
    sql`${r.hostname} !~ ${ENCRYPTED_HOSTNAME}`,
  ]
}

async function suspectedRows(since: Date, scope: SQL[], limit: number): Promise<SuspectedClone[]> {
  const r = agentRegistrationTable
  const a = enrollmentActivationTable
  const rows = await db()
    .select({
      tenantId: a.tenantId,
      activationId: a.id,
      makThumbprint: a.makThumbprint,
      hostnameCount,
      registrationIds: sql<string[]>`array_agg(${r.id}::text ORDER BY ${r.id})`,
    })
    .from(r)
    .innerJoin(a, and(eq(a.id, r.enrollmentActivationId), eq(a.tenantId, r.tenantId)))
    .where(and(...windowFilters(since), ...scope))
    .groupBy(a.tenantId, a.id, a.makThumbprint)
    .having(sql`${hostnameCount} >= 2`)
    .orderBy(a.id)
    .limit(limit)
  return rows.map((row) => ({ ...row, hostnameCount: Number(row.hostnameCount) }))
}

export async function findSuspectedClones(now: Date, limit = CLONE_DETECTION_BATCH): Promise<SuspectedClone[]> {
  return suspectedRows(new Date(now.getTime() - CLONE_WINDOW_HOURS * HOUR_MS), [], limit)
}

export async function suspectedCloneIds(
  tenantId: string,
  activationIds: readonly string[],
  now: Date = new Date(nowMs()),
): Promise<ReadonlySet<string>> {
  if (activationIds.length === 0) return new Set()
  const rows = await suspectedRows(
    new Date(now.getTime() - CLONE_WINDOW_HOURS * HOUR_MS),
    [eq(enrollmentActivationTable.tenantId, tenantId), inArray(enrollmentActivationTable.id, [...activationIds])],
    activationIds.length,
  )
  return new Set(rows.map((row) => row.activationId))
}

export async function redisCloneDedupe(activationId: string): Promise<CloneVerdict> {
  try {
    const redis = await getCommandClient()
    if (!redis) return "unavailable"
    const claimed = await redis.set(`${CLONE_DEDUPE_KEY_PREFIX}${activationId}`, "1", "EX", CLONE_DEDUPE_SECONDS, "NX")
    return claimed === "OK" ? "first" : "duplicate"
  } catch {
    return "unavailable"
  }
}

export function cloneAuditDetails(clone: SuspectedClone): Record<string, unknown> {
  return {
    activationId: clone.activationId,
    makThumbprint: clone.makThumbprint,
    hostnameCount: clone.hostnameCount,
    windowHours: CLONE_WINDOW_HOURS,
    registrationIds: clone.registrationIds.slice(0, MAX_AUDITED_REGISTRATIONS),
  }
}

async function auditedSince(clone: SuspectedClone, since: Date): Promise<boolean> {
  const t = auditTrailTable
  const [row] = await db()
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.tenantId, clone.tenantId),
        eq(t.action, CLONE_AUDIT_ACTION),
        eq(t.resourceId, clone.activationId),
        gt(t.createdAt, since),
      ),
    )
    .limit(1)
  return row !== undefined
}

export async function flagSuspectedClone(clone: SuspectedClone, now: Date, dedupe: CloneDedupe): Promise<boolean> {
  const verdict = await dedupe(clone.activationId)
  if (verdict === "duplicate") return false
  if (
    verdict === "unavailable" &&
    (await auditedSince(clone, new Date(now.getTime() - CLONE_WINDOW_HOURS * HOUR_MS)))
  ) {
    return false
  }
  await withTenantDbTransaction(clone.tenantId, async (tx) =>
    tx.insert(auditTrailTable).values(
      await signAuditRow(
        auditRow({
          tenantId: clone.tenantId,
          actor: systemActor(null),
          action: CLONE_AUDIT_ACTION,
          resource: "enrollment_activation",
          resourceId: clone.activationId,
          details: cloneAuditDetails(clone),
        }),
      ),
    ),
  )
  logger.warn("possible cloned enrolment", {
    event: "enrollment",
    outcome: "clone_suspected",
    activationId: clone.activationId,
    hostnameCount: clone.hostnameCount,
    dedupe: verdict === "first" ? "redis" : "audit_trail",
  })
  return true
}

export type CloneDetectionResult = { readonly suspected: number; readonly flagged: number }

export async function runCloneDetection(
  now: Date = new Date(nowMs()),
  dedupe: CloneDedupe = redisCloneDedupe,
): Promise<CloneDetectionResult> {
  const suspected = await findSuspectedClones(now)
  const outcomes = await suspected.reduce<Promise<boolean[]>>(
    async (done, clone) => [...(await done), await flagSuspectedClone(clone, now, dedupe)],
    Promise.resolve([]),
  )
  return { suspected: suspected.length, flagged: outcomes.filter(Boolean).length }
}

async function runOnce(): Promise<void> {
  if (state.running) return
  state.running = true
  try {
    await runCloneDetection()
  } catch (error) {
    logger.error("clone detection failed", { error: error instanceof Error ? error.message : String(error) })
  } finally {
    state.running = false
  }
}

export function startCloneDetectionScheduler(): void {
  if (state.intervalId) return
  void runOnce()
  state.intervalId = setInterval(() => void runOnce(), CLONE_DETECTION_INTERVAL_MS)
}

export function stopCloneDetectionScheduler(): void {
  if (state.intervalId) clearInterval(state.intervalId)
  state.intervalId = null
}
