import { and, eq, inArray } from "drizzle-orm"
import { db } from "#db"
import { userTable } from "#schema"
import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import type { AuthContext } from "./auth"
import { resolveAllowedDepartmentIds } from "./department-auth"
import { getEffectiveLicenseContext, hasLicenseFeature } from "./license-features"
import { auditLog } from "./audit"
import { ApiError } from "@vindcom/platform-core/http/api-error"
import { PersonaTriggerResults } from "./persona-trigger-results"
import { PersonaUsage } from "./persona-usage"
import { canViewAuditTrail, canViewUsageAnalytics } from "#lib/access-permissions.ts"
import type { PersonaActivityView } from "#lib/personas/persona-activity-view.ts"

const WINDOW_DAYS = 30
const TOP_PEOPLE = 5

export namespace PersonaActivity {
  async function departmentScope(auth: AuthContext): Promise<readonly string[] | null | "none"> {
    try {
      return await resolveAllowedDepartmentIds(auth)
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) return "none"
      throw error
    }
  }

  async function peopleLabels(tenantId: string, ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map()
    const rows = await db()
      .select({ id: userTable.id, email: userTable.email, displayName: userTable.displayName })
      .from(userTable)
      .where(and(eq(userTable.tenantId, tenantId), inArray(userTable.id, [...ids])))
    return new Map(rows.map((row) => [row.id, row.displayName || row.email || row.id]))
  }

  async function usageFor(
    scope: PersonaUsage.Scope,
    name: string,
    now: Date,
  ): Promise<PersonaActivityView.Usage> {
    const range = PersonaUsage.lastDays(WINDOW_DAYS, now)
    const [days, people] = await Promise.all([
      PersonaUsage.report(scope, { ...range, groupBy: "day", persona: name }),
      PersonaUsage.rows(scope, { ...range, groupBy: "user", persona: name }),
    ])
    const top = people.rows.slice(0, TOP_PEOPLE)
    const labels = await peopleLabels(scope.tenantId, top.flatMap((row) => (row.userId ? [row.userId] : [])))
    return {
      range,
      total: days.total,
      unattributed: days.unattributed,
      period: days.period,
      daily: days.rows.flatMap((row) => (row.date ? [{ ...row, date: row.date }] : [])),
      people: top.map((row) => ({
        label: (row.userId && labels.get(row.userId)) || "Unknown person",
        costMicroCents: row.costMicroCents,
        requestCount: row.requestCount,
      })),
      peopleCount: people.rows.length,
    }
  }

  export async function usage(
    auth: AuthContext,
    flags: Readonly<Record<string, boolean>>,
    name: string,
    now: Date = new Date(),
  ): Promise<PersonaActivityView.Usage | null> {
    if (!canViewUsageAnalytics({ ...flags })) return null
    const departmentIds = await departmentScope(auth)
    if (departmentIds === "none") return null
    return usageFor({ tenantId: auth.tenantId, departmentIds }, name, now)
  }

  export async function spendByPersona(
    auth: AuthContext,
    flags: Readonly<Record<string, boolean>>,
    now: Date = new Date(),
  ): Promise<Record<string, PersonaUsage.Totals> | null> {
    if (!canViewUsageAnalytics({ ...flags })) return null
    const departmentIds = await departmentScope(auth)
    if (departmentIds === "none") return null
    return PersonaUsage.summaryByPersona({ tenantId: auth.tenantId, departmentIds }, PersonaUsage.lastDays(WINDOW_DAYS, now))
  }

  export async function triggers(
    auth: AuthContext,
    request: Request,
    flags: Readonly<Record<string, boolean>>,
    harness: AgentHarness.Definition | null,
    personaId: string | null = null,
  ): Promise<PersonaActivityView.Triggers | null> {
    if (!canViewAuditTrail(flags)) return null
    const configured = PersonaTriggerResults.subjects(harness).length
    const [results, licence] = await Promise.all([
      PersonaTriggerResults.forHarness(auth.tenantId, harness),
      getEffectiveLicenseContext(auth.tenantId),
    ])
    await auditLog(auth, request, 200, PersonaTriggerResults.readRecord(personaId))
    return { configured, results, fullDetail: hasLicenseFeature(licence, "auditTrail") }
  }
}
