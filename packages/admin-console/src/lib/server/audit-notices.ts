import { sql, type SQL } from "drizzle-orm"
import { z } from "zod"
import { db } from "#db"
import { auditTrailTable } from "#schema"
import { GatewayAuditDropped } from "@vindcom/platform-core/schemas/gateway-audit-dropped"

export const AUDIT_NOTICE_WINDOW_DAYS = 30
export const AUDIT_NOTICE_SCAN_LIMIT = 10_000

export type AuditNoticeExecutor = (query: SQL) => Promise<unknown>

export type GatewayDroppedByKind = {
  readonly kind: GatewayAuditDropped.Kind
  readonly reason: GatewayAuditDropped.Reason
  readonly dropped: number
}

export type GatewayDroppedNotice = {
  readonly events: number
  readonly dropped: number
  readonly firstDroppedAt: string | null
  readonly lastDroppedAt: string | null
  readonly byKind: readonly GatewayDroppedByKind[]
}

export type AuditNotices = { readonly gatewayDropped: GatewayDroppedNotice }

const Count = z.coerce.number().int().nonnegative()
const Instant = z.string().min(1).nullable()

const TotalsRow = z.object({
  events: Count,
  dropped: Count,
  first_dropped_at: Instant,
  last_dropped_at: Instant,
})

const KindRow = z.object({
  kind: GatewayAuditDropped.Kind,
  reason: GatewayAuditDropped.Reason,
  dropped: Count,
})

const COUNT_TEXT = sql.raw("'^[0-9]{1,16}$'")
const INSTANT_TEXT = sql.raw(
  "'^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\\.[0-9]{1,9})?(Z|[+-][0-9]{2}:[0-9]{2})$'",
)
const UTC_INSTANT = sql.raw(`'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`)

export function auditNoticeWindowStart(nowMs: number): Date {
  return new Date(nowMs - AUDIT_NOTICE_WINDOW_DAYS * 24 * 60 * 60 * 1000)
}

function recentDrops(tenantId: string, since: Date): SQL {
  const t = auditTrailTable
  return sql`
    WITH recent AS (
      SELECT ${t.details} AS details
      FROM ${t}
      WHERE ${t.tenantId} = ${tenantId}
        AND ${t.action} = ${GatewayAuditDropped.ACTION}
        AND ${t.createdAt} >= ${since.toISOString()}::timestamptz
      ORDER BY ${t.createdAt} DESC
      LIMIT ${AUDIT_NOTICE_SCAN_LIMIT}
    )`
}

function instantOf(key: "firstDroppedAt" | "lastDroppedAt"): SQL {
  const field = sql`details ->> ${sql.raw(`'${key}'`)}`
  return sql`CASE WHEN ${field} ~ ${INSTANT_TEXT} THEN (${field})::timestamptz END`
}

export function gatewayDroppedTotalsSql(tenantId: string, since: Date): SQL {
  return sql`${recentDrops(tenantId, since)}
    SELECT
      COUNT(*)::int AS events,
      COALESCE(SUM(CASE WHEN details ->> 'dropped' ~ ${COUNT_TEXT} THEN (details ->> 'dropped')::numeric END), 0)::bigint
        AS dropped,
      to_char(MIN(${instantOf("firstDroppedAt")}) AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS first_dropped_at,
      to_char(MAX(${instantOf("lastDroppedAt")}) AT TIME ZONE 'UTC', ${UTC_INSTANT}) AS last_dropped_at
    FROM recent`
}

export function gatewayDroppedByKindSql(tenantId: string, since: Date): SQL {
  return sql`${recentDrops(tenantId, since)}
    SELECT entry ->> 'kind' AS kind, entry ->> 'reason' AS reason, SUM((entry ->> 'dropped')::numeric)::bigint AS dropped
    FROM recent
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(details -> 'entries') = 'array' THEN details -> 'entries' ELSE '[]'::jsonb END
    ) AS entry
    WHERE jsonb_typeof(entry) = 'object' AND entry ->> 'dropped' ~ ${COUNT_TEXT}
    GROUP BY 1, 2
    ORDER BY 3 DESC, 1, 2
    LIMIT 32`
}

function rowsOf<T>(result: unknown, schema: z.ZodType<T>): T[] {
  if (!Array.isArray(result)) return []
  return result.flatMap((row: unknown) => {
    const parsed = schema.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
}

export function assembleGatewayDropped(
  totals: z.infer<typeof TotalsRow> | undefined,
  kinds: readonly z.infer<typeof KindRow>[],
): GatewayDroppedNotice {
  return {
    events: totals?.events ?? 0,
    dropped: totals?.dropped ?? 0,
    firstDroppedAt: totals?.first_dropped_at ?? null,
    lastDroppedAt: totals?.last_dropped_at ?? null,
    byKind: kinds.map((row) => ({ kind: row.kind, reason: row.reason, dropped: row.dropped })),
  }
}

const defaultExecutor: AuditNoticeExecutor = (query) => db().execute(query)

export async function readAuditNotices(
  tenantId: string,
  nowMs: number = Date.now(),
  execute: AuditNoticeExecutor = defaultExecutor,
): Promise<AuditNotices> {
  const since = auditNoticeWindowStart(nowMs)
  const [totals] = rowsOf(await execute(gatewayDroppedTotalsSql(tenantId, since)), TotalsRow)
  const kinds =
    (totals?.events ?? 0) > 0 ? rowsOf(await execute(gatewayDroppedByKindSql(tenantId, since)), KindRow) : []
  return { gatewayDropped: assembleGatewayDropped(totals, kinds) }
}
