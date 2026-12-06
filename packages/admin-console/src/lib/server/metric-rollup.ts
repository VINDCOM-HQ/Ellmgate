import { lt, sql } from "drizzle-orm"
import { db } from "#db"
import { metricDailyTable } from "#schema"
import { withTelemetrySystemDb } from "./telemetry-system-db"

const ROLLUP_LOCK = 7_340_219_211
export const METRIC_DAILY_RETENTION_DAYS = 365
export function rawMetricRetentionDays(raw = process.env.METRIC_SAMPLE_RETENTION_DAYS): number {
  const days = Number(raw ?? 7)
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : 7
}

function dayBounds(date: Date): { start: Date; end: Date; dateKey: string } {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  const end = new Date(start)
  end.setUTCDate(end.getUTCDate() + 1)
  const dateKey = start.toISOString().slice(0, 10)
  return { start, end, dateKey }
}

export async function rollupMetricSamplesForDate(date: Date): Promise<number> {
  const { start, end, dateKey } = dayBounds(date)

  return withTelemetrySystemDb(() =>
    db().transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${ROLLUP_LOCK}::bigint)`)
      const inserted = await tx.execute<{ count: number }>(sql`
      WITH claimed AS (
        UPDATE metric_sample SET rolled_up_at = clock_timestamp()
        WHERE timestamp >= ${start.toISOString()}::timestamptz AND timestamp < ${end.toISOString()}::timestamptz
          AND rolled_up_at IS NULL
        RETURNING tenant_id, service_name, metric_name, labels, value
      ), inserted AS (
        INSERT INTO metric_daily (tenant_id, service_name, metric_name, labels, value, date)
        SELECT tenant_id, service_name, metric_name, labels, SUM(value), ${dateKey}::date
        FROM claimed
        GROUP BY tenant_id, service_name, metric_name, labels
        ON CONFLICT (tenant_id, service_name, metric_name, labels, date)
          DO UPDATE SET value = metric_daily.value + EXCLUDED.value
        RETURNING id
      ) SELECT COUNT(*)::int AS count FROM inserted
    `)
      await tx.execute(sql`INSERT INTO metric_rollup_checkpoint(date, completed_at)
      VALUES (${dateKey}::date, transaction_timestamp())
      ON CONFLICT (date) DO UPDATE SET completed_at = EXCLUDED.completed_at`)
      return inserted[0]?.count ?? 0
    }),
  )
}

export async function catchUpMetricRollups(now = new Date()): Promise<number> {
  const today = dayBounds(now).start.toISOString()
  const pending = await withTelemetrySystemDb(() =>
    db().execute<{ date: string }>(sql`
    SELECT DISTINCT (sample.timestamp AT TIME ZONE 'UTC')::date::text AS date
    FROM metric_sample sample
    WHERE sample.timestamp < ${today}::timestamptz
      AND sample.rolled_up_at IS NULL
    ORDER BY date LIMIT 366
  `),
  )
  let rolled = 0
  for (const row of pending) rolled += await rollupMetricSamplesForDate(new Date(`${row.date}T00:00:00Z`))
  return rolled
}

export async function pruneMetricSamples(olderThanDays = rawMetricRetentionDays()): Promise<number> {
  const cutoff = new Date(Date.now() - olderThanDays * 86_400_000)
  return withTelemetrySystemDb(async () => {
    const deleted = await db().execute<{ count: number }>(sql`
      WITH deleted AS (
        DELETE FROM metric_sample WHERE id IN (
          SELECT sample.id FROM metric_sample sample
          WHERE sample.timestamp < ${cutoff.toISOString()}::timestamptz AND sample.rolled_up_at IS NOT NULL
          LIMIT 50000 FOR UPDATE OF sample SKIP LOCKED
        ) RETURNING id
      ) SELECT COUNT(*)::int AS count FROM deleted
    `)
    const historyCutoff = new Date(Date.now() - METRIC_DAILY_RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10)
    await db().delete(metricDailyTable).where(lt(metricDailyTable.date, historyCutoff))
    await db().execute(sql`DELETE FROM metric_rollup_checkpoint WHERE date < ${historyCutoff}::date`)
    return deleted[0]?.count ?? 0
  })
}

export function shouldUseDailyRollup(days: number): boolean {
  return days > rawMetricRetentionDays()
}

export async function queryDailyMetricTimeSeries(input: {
  tenantId: string
  metric: string
  serviceName?: string
  days?: number
}) {
  const days = input.days ?? 7
  const from = new Date(Date.now() - days * 86_400_000)
  const fromDate = from.toISOString().slice(0, 10)
  const dailyService = input.serviceName ? sql`AND daily.service_name = ${input.serviceName}` : sql``
  const rawService = input.serviceName ? sql`AND sample.service_name = ${input.serviceName}` : sql``
  const rows = await db().execute<{ bucket: string; value: number }>(sql`
    SELECT bucket, SUM(value)::float8 AS value FROM (
      SELECT daily.date::text AS bucket, daily.value
      FROM metric_daily daily JOIN metric_rollup_checkpoint checkpoint ON checkpoint.date = daily.date
      WHERE daily.tenant_id = ${input.tenantId}::uuid AND daily.metric_name = ${input.metric}
        AND daily.date >= ${fromDate}::date AND daily.date <= (now() AT TIME ZONE 'UTC')::date ${dailyService}
      UNION ALL
      SELECT (sample.timestamp AT TIME ZONE 'UTC')::date::text AS bucket, sample.value
      FROM metric_sample sample LEFT JOIN metric_rollup_checkpoint checkpoint
        ON checkpoint.date = (sample.timestamp AT TIME ZONE 'UTC')::date
      WHERE sample.tenant_id = ${input.tenantId}::uuid AND sample.metric_name = ${input.metric}
        AND sample.timestamp >= ${from.toISOString()}::timestamptz AND sample.timestamp <= now() ${rawService}
        AND sample.rolled_up_at IS NULL
    ) series GROUP BY bucket ORDER BY bucket
  `)
  return [...rows]
}

export async function queryGatewayChatHealth(
  tenantId: string,
  from: Date,
  to: Date,
  allowedDepartmentIds: readonly string[] | null,
) {
  const empty = { total: 0, success: 0, errors: 0, cancelled: 0, policyDenied: 0, quotaExceeded: 0, unknown: 0 }
  if (allowedDepartmentIds?.length === 0) return { ...empty, errorRate: null, complete: true }
  const scope =
    allowedDepartmentIds === null
      ? sql``
      : sql`AND labels->>'department' IN (${sql.join(
          allowedDepartmentIds.map((id) => sql`${id}`),
          sql`, `,
        )})`
  const rows = await db().execute<{ outcome: string; count: number }>(sql`
    WITH combined AS (
      SELECT daily.labels, daily.value FROM metric_daily daily
      JOIN metric_rollup_checkpoint checkpoint ON checkpoint.date = daily.date
      WHERE daily.tenant_id = ${tenantId}::uuid AND daily.metric_name = 'gateway_chat_total'
        AND daily.date::timestamp AT TIME ZONE 'UTC' >= ${from.toISOString()}::timestamptz
        AND (daily.date + 1)::timestamp AT TIME ZONE 'UTC' <= ${to.toISOString()}::timestamptz
      UNION ALL
      SELECT sample.labels, sample.value FROM metric_sample sample
      LEFT JOIN metric_rollup_checkpoint checkpoint ON checkpoint.date = (sample.timestamp AT TIME ZONE 'UTC')::date
      WHERE sample.tenant_id = ${tenantId}::uuid AND sample.metric_name = 'gateway_chat_total'
        AND sample.timestamp >= ${from.toISOString()}::timestamptz AND sample.timestamp < ${to.toISOString()}::timestamptz
        AND (sample.rolled_up_at IS NULL
          OR checkpoint.date::timestamp AT TIME ZONE 'UTC' < ${from.toISOString()}::timestamptz
          OR (checkpoint.date + 1)::timestamp AT TIME ZONE 'UTC' > ${to.toISOString()}::timestamptz)
    ) SELECT COALESCE(labels->>'outcome', 'unknown') AS outcome, SUM(value)::float8 AS count
    FROM combined WHERE true ${scope} GROUP BY labels->>'outcome'
  `)
  const counts = Object.fromEntries(rows.map((row) => [row.outcome, row.count]))
  const total = rows.reduce((sum, row) => sum + row.count, 0)
  const known = ["success", "error", "cancelled", "policy_denied", "quota_exceeded"]
  const unknown = rows.filter((row) => !known.includes(row.outcome)).reduce((sum, row) => sum + row.count, 0)
  const cutoff = Date.now() - rawMetricRetentionDays() * 86_400_000
  const partialBoundary = from.getTime() < cutoff && from.toISOString().slice(11) !== "00:00:00.000Z"
  const complete = unknown === 0 && !partialBoundary
  return {
    total,
    success: counts.success ?? 0,
    errors: counts.error ?? 0,
    cancelled: counts.cancelled ?? 0,
    policyDenied: counts.policy_denied ?? 0,
    quotaExceeded: counts.quota_exceeded ?? 0,
    unknown,
    errorRate: complete && total > 0 ? ((counts.error ?? 0) / total) * 100 : null,
    complete,
  }
}
