import { nowMs } from "@vindcom/admin-console-core/clock"
import { and, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm"
import { db } from "#db"
import {
  departmentTable,
  tokenLimitTable,
  tokenUsageDailyTable,
  tokenUsageEventTable,
  tokenLimitReservationTable,
} from "#schema"
import { TokenLimit } from "@vindcom/platform-core/schemas/token-limit"
import { getDepartmentSubtreeIds, resolvePrimaryDepartmentAt } from "#lib/server/department-utils.ts"
import { pathMatchesSubtree } from "#lib/server/department-logic.ts"
import { formatUsageCostUsd } from "#lib/server/usage-cost.ts"

export type TokenLimitRow = typeof tokenLimitTable.$inferSelect

export interface LimitSubject {
  tenantId: string
  userId: string
  roleIds: readonly string[]
  departmentId: string | null
  departmentLineageIds?: readonly string[]
}

export interface BlockingLimit {
  name: string
  kind: TokenLimit.ExceededKind
  blockedUntil: string | null
  message: string
}

export interface LimitEvaluation {
  usageLimits: TokenLimit.Managed[]
  blocked: boolean
  blocking: BlockingLimit | null
  remainingTokens: number | null
}

export interface LimitUsage {
  tokens: number
  costMicroCents: number
  unpricedRequests?: number
}

export type LimitUsageReader = (
  limit: TokenLimitRow,
  subject: LimitSubject,
  bounds: PeriodWindow,
) => Promise<LimitUsage>

export interface PeriodWindow {
  periodStart: string
  periodEnd: string
}

const SUPPORTED_PERIODS = new Set<string>(TokenLimit.Period.options)

export function limitAppliesToSubject(limit: TokenLimitRow, subject: LimitSubject, now: Date): boolean {
  if (limit.tenantId !== subject.tenantId) return false
  if (!SUPPORTED_PERIODS.has(limit.period)) return false
  if (!TokenLimit.isActiveAt(limit, now)) return false
  if (limit.target === "global") return true
  if (limit.target === "role") return limit.roleId !== null && subject.roleIds.includes(limit.roleId)
  if (limit.target === "department") {
    if (limit.departmentId === null || subject.departmentId === null) return false
    const lineage = subject.departmentLineageIds ?? [subject.departmentId]
    return lineage.includes(limit.departmentId)
  }
  return false
}

export function effectiveUsageWindow(limit: Pick<TokenLimitRow, "startsAt">, window: PeriodWindow): PeriodWindow {
  const startMs = limit.startsAt.getTime()
  const periodStartMs = new Date(window.periodStart).getTime()
  return startMs > periodStartMs ? { periodStart: limit.startsAt.toISOString(), periodEnd: window.periodEnd } : window
}

export function toLimitInfo(limit: TokenLimitRow): TokenLimit.Info {
  return {
    id: limit.id,
    tenantId: limit.tenantId,
    name: limit.name,
    target: TokenLimit.LimitTarget.parse(limit.target),
    roleId: limit.roleId ?? undefined,
    departmentId: limit.departmentId ?? undefined,
    period: TokenLimit.Period.parse(limit.period),
    limitType: TokenLimit.LimitType.parse(limit.limitType),
    maxTokens: limit.maxTokens ?? undefined,
    maxCostMicroCents: limit.maxCostMicroCents ?? undefined,
    startsAt: limit.startsAt.toISOString(),
    endsAt: limit.endsAt?.toISOString(),
    enabled: limit.enabled,
    createdAt: limit.createdAt.toISOString(),
    updatedAt: limit.updatedAt.toISOString(),
  }
}

export function blockedUntilFor(limit: TokenLimitRow, window: PeriodWindow): string {
  if (limit.endsAt && limit.endsAt.getTime() < new Date(window.periodEnd).getTime()) {
    return limit.endsAt.toISOString()
  }
  return window.periodEnd
}

export function describeBlockingLimit(
  managed: TokenLimit.Managed,
  name: string,
  kind: TokenLimit.ExceededKind,
  blockedUntil: string | null,
  target: string = "global",
): string {
  const resets = blockedUntil ? ` It resets at ${blockedUntil}.` : ""
  if (target === "department") {
    const label = kind === "tokens" ? "Department token limit" : "Department spend limit"
    return `${label} "${name}" reached.${resets}`
  }
  if (kind === "tokens") {
    return `Token limit "${name}" reached: ${managed.currentTokens.toLocaleString("en-US")} of ${(managed.maxTokens ?? 0).toLocaleString("en-US")} tokens used.${resets}`
  }
  return `Spend limit "${name}" reached: ${formatUsageCostUsd(managed.currentCostMicroCents)} of ${formatUsageCostUsd(managed.maxCostMicroCents ?? 0)} used.${resets}`
}

export async function usageScopeFor(limit: TokenLimitRow, subject: LimitSubject): Promise<SQL | null> {
  if (limit.target !== "department") return eq(tokenUsageDailyTable.userId, subject.userId)
  if (!limit.departmentId) return null
  const subtree = await getDepartmentSubtreeIds(subject.tenantId, limit.departmentId)
  return subtree.length > 0 ? inArray(tokenUsageDailyTable.departmentId, subtree) : null
}

export async function readLimitUsage(
  limit: TokenLimitRow,
  subject: LimitSubject,
  window: PeriodWindow,
): Promise<LimitUsage> {
  const subtree =
    limit.target === "department" && limit.departmentId
      ? await getDepartmentSubtreeIds(subject.tenantId, limit.departmentId)
      : null
  if (subtree?.length === 0) return { tokens: 0, costMicroCents: 0, unpricedRequests: 0 }
  const scope = subtree
    ? inArray(tokenUsageEventTable.departmentId, subtree)
    : eq(tokenUsageEventTable.userId, subject.userId)

  const [row] = await db()
    .select({
      tokens: sql<string>`COALESCE(SUM(${tokenUsageEventTable.inputTokens}::bigint + ${tokenUsageEventTable.outputTokens} + ${tokenUsageEventTable.cacheWriteTokens}), 0)::bigint`,
      cost: sql<string>`COALESCE(SUM(${tokenUsageEventTable.costMicroCents}), 0)::bigint`,
      unpriced: sql<number>`COUNT(*) FILTER (WHERE ${tokenUsageEventTable.pricingStatus} = 'unpriced')::int`,
    })
    .from(tokenUsageEventTable)
    .where(
      and(
        eq(tokenUsageEventTable.tenantId, subject.tenantId),
        scope,
        gte(tokenUsageEventTable.eventTime, new Date(window.periodStart)),
        lt(tokenUsageEventTable.eventTime, new Date(window.periodEnd)),
        sql`(${tokenUsageEventTable.reservationId} IS NULL OR ${tokenUsageEventTable.measurementSource} = 'reported')`,
      ),
    )

  const reservationScope = subtree
    ? inArray(tokenLimitReservationTable.departmentId, subtree)
    : eq(tokenLimitReservationTable.userId, subject.userId)
  const [held] = await db()
    .select({
      tokens: sql<string>`COALESCE(SUM(COALESCE(${tokenLimitReservationTable.actualInputTokens}, ${tokenLimitReservationTable.reservedInputTokens}) + COALESCE(${tokenLimitReservationTable.actualOutputTokens}, ${tokenLimitReservationTable.reservedOutputTokens})), 0)::bigint`,
      cost: sql<string>`COALESCE(SUM(COALESCE(${tokenLimitReservationTable.actualCostMicroCents}, ${tokenLimitReservationTable.reservedCostMicroCents})), 0)::bigint`,
      unpriced: sql<number>`COUNT(*) FILTER (WHERE COALESCE(${tokenLimitReservationTable.actualCostMicroCents}, ${tokenLimitReservationTable.reservedCostMicroCents}) IS NULL)::int`,
    })
    .from(tokenLimitReservationTable)
    .where(
      and(
        eq(tokenLimitReservationTable.tenantId, subject.tenantId),
        reservationScope,
        gte(tokenLimitReservationTable.createdAt, new Date(window.periodStart)),
        lt(tokenLimitReservationTable.createdAt, new Date(window.periodEnd)),
        sql`NOT EXISTS (SELECT 1 FROM ${tokenUsageEventTable} e WHERE e.tenant_id = ${tokenLimitReservationTable.tenantId} AND e.user_id = ${tokenLimitReservationTable.userId} AND e.reservation_id = ${tokenLimitReservationTable.id} AND e.measurement_source = 'reported')`,
      ),
    )

  return {
    tokens: Number(row?.tokens ?? 0) + Number(held?.tokens ?? 0),
    costMicroCents: Math.max(0, Number(row?.cost ?? 0) + Number(held?.cost ?? 0)),
    unpricedRequests: Number(row?.unpriced ?? 0) + Number(held?.unpriced ?? 0),
  }
}

export async function loadEnabledTokenLimits(tenantId: string): Promise<TokenLimitRow[]> {
  return db()
    .select()
    .from(tokenLimitTable)
    .where(and(eq(tokenLimitTable.tenantId, tenantId), eq(tokenLimitTable.enabled, true)))
}

export async function buildLimitSubject(
  tenantId: string,
  userId: string,
  roleIds: readonly string[],
  now: Date = new Date(nowMs()),
): Promise<LimitSubject> {
  const department = await resolvePrimaryDepartmentAt(tenantId, userId, now)
  const departmentId = department?.departmentId ?? null
  const departmentLineageIds = departmentId ? await resolveDepartmentLineage(tenantId, departmentId) : []
  return { tenantId, userId, roleIds, departmentId, departmentLineageIds }
}

export async function resolveDepartmentLineage(tenantId: string, departmentId: string): Promise<string[]> {
  const rows = await db()
    .select({ id: departmentTable.id, path: departmentTable.path })
    .from(departmentTable)
    .where(eq(departmentTable.tenantId, tenantId))
  const own = rows.find((row) => row.id === departmentId)
  if (!own) return [departmentId]
  return rows.filter((row) => pathMatchesSubtree(own.path, row.path)).map((row) => row.id)
}

export async function evaluateLimitRow(
  limit: TokenLimitRow,
  subject: LimitSubject,
  now: Date,
  readUsage: LimitUsageReader = readLimitUsage,
): Promise<{ managed: TokenLimit.Managed; window: PeriodWindow; usageWindow: PeriodWindow }> {
  const window = TokenLimit.periodBounds(TokenLimit.Period.parse(limit.period), now)
  const usageWindow = effectiveUsageWindow(limit, window)
  const usage = await readUsage(limit, subject, usageWindow)
  const managed = TokenLimit.toManaged(
    toLimitInfo(limit),
    usage.tokens,
    usage.costMicroCents,
    usageWindow.periodStart,
    usageWindow.periodEnd,
  )
  return { managed, window, usageWindow }
}

export async function evaluateTokenLimits(
  subject: LimitSubject,
  now: Date = new Date(nowMs()),
  options: { rows?: readonly TokenLimitRow[]; readUsage?: LimitUsageReader } = {},
): Promise<LimitEvaluation> {
  const rows = options.rows ?? (await loadEnabledTokenLimits(subject.tenantId))
  const readUsage = options.readUsage ?? readLimitUsage
  const applicable = rows.filter((limit) => limitAppliesToSubject(limit, subject, now))

  const usageLimits: TokenLimit.Managed[] = []
  let blocking: BlockingLimit | null = null
  let remainingTokens: number | null = null

  for (const limit of applicable) {
    const { managed, window } = await evaluateLimitRow(limit, subject, now, readUsage)
    usageLimits.push(managed)

    if (managed.maxTokens !== undefined && managed.limitType !== "cost") {
      const remaining = Math.max(0, managed.maxTokens - managed.currentTokens)
      remainingTokens = remainingTokens === null ? remaining : Math.min(remainingTokens, remaining)
    }

    const kind = TokenLimit.exceededKind(managed)
    if (kind) {
      const blockedUntil = blockedUntilFor(limit, window)
      if (blocking?.blockedUntil && new Date(blocking.blockedUntil).getTime() >= new Date(blockedUntil).getTime())
        continue
      blocking = {
        name: limit.name,
        kind,
        blockedUntil,
        message: describeBlockingLimit(managed, limit.name, kind, blockedUntil, limit.target),
      }
    }
  }

  return { usageLimits, blocked: blocking !== null, blocking, remainingTokens }
}

export function toHeartbeatBlockState(evaluation: LimitEvaluation): {
  usageLimits: TokenLimit.Managed[]
  blocked: boolean
  blockedUntil?: string
} {
  return {
    usageLimits: evaluation.usageLimits,
    blocked: evaluation.blocked,
    blockedUntil: evaluation.blocking?.blockedUntil ?? undefined,
  }
}
