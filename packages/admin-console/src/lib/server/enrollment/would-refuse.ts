import { and, eq, gt, sql } from "drizzle-orm"
import { EnrollmentUserKeyAdmin } from "@vindcom/platform-core/schemas/enrollment-user-key-admin"
import { db } from "#db"
import { auditTrailTable } from "#schema"

const DAY_MS = 86_400_000
const WOULD_REFUSE_ACTION = "enrolled_device_would_refuse"

type Reason = EnrollmentUserKeyAdmin.WouldRefuseReason
type Reasons = EnrollmentUserKeyAdmin.WouldRefuse["reasons"]
type ReasonRow = { readonly reason: string | null; readonly users: number }

const nonNegative = (value: number): number => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0)

function isReason(value: string | null): value is Reason {
  return value !== null && (EnrollmentUserKeyAdmin.WOULD_REFUSE_REASONS as readonly string[]).includes(value)
}

export function summariseWouldRefuse(
  rows: readonly ReasonRow[],
  users: number,
  windowDays: number,
): EnrollmentUserKeyAdmin.WouldRefuse {
  const empty: Reasons = { noProof: 0, asserted: 0, attestationStale: 0, noMak: 0, machineProof: 0 }
  const reasons = rows.reduce<Reasons>(
    (counts, row) =>
      isReason(row.reason)
        ? { ...counts, [EnrollmentUserKeyAdmin.WOULD_REFUSE_REASON_KEYS[row.reason]]: nonNegative(row.users) }
        : counts,
    empty,
  )
  return { windowDays, users: nonNegative(users), reasons }
}

export async function wouldRefuseCounts(
  tenantId: string,
  now: Date,
  windowDays: number,
): Promise<EnrollmentUserKeyAdmin.WouldRefuse> {
  const a = auditTrailTable
  const since = new Date(now.getTime() - windowDays * DAY_MS)
  const scope = and(eq(a.tenantId, tenantId), eq(a.action, WOULD_REFUSE_ACTION), gt(a.createdAt, since))
  const reason = sql<string | null>`${a.details}->>'reason'`
  const subjects = sql<number>`count(distinct ${a.details}->>'subject')::int`
  const [rows, totals] = await Promise.all([
    db().select({ reason, users: subjects }).from(a).where(scope).groupBy(reason),
    db().select({ users: subjects }).from(a).where(scope),
  ])
  return summariseWouldRefuse(rows, totals[0]?.users ?? 0, windowDays)
}
