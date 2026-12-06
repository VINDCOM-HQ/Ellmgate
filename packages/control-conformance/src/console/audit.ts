import postgres from "postgres"
import { z } from "zod"
import { renderText, renderValue, type RenderScope } from "../case/render"
import type { ControlCase } from "../case/schema"
import { type ConsoleClient, pick } from "../stack/console-client"
import { databaseUrl, postgresAdminUrl } from "../stack/services"
import { CONSOLE_DATABASE, type StackState } from "../stack/state"
import { matchesSubset } from "./checks"

export const AuditRow = z.object({
  id: z.string(),
  actorId: z.string().nullable(),
  actorEmail: z.string().nullable(),
  action: z.string(),
  resource: z.string(),
  resourceId: z.string().nullable(),
  details: z.record(z.string(), z.unknown()).nullable(),
})
export type AuditRow = z.infer<typeof AuditRow>

export type AuditReader = () => Promise<readonly AuditRow[]>

export const ANONYMOUS_ACTOR = ""

const AUDIT_WINDOW = 200
const LICENCE_REFUSALS = [402, 403, 404]

async function fromApi(owner: ConsoleClient): Promise<readonly AuditRow[] | null> {
  const result = await owner.call("GET", `/api/v1/audit-trail?limit=${AUDIT_WINDOW}`)
  if (LICENCE_REFUSALS.includes(result.status)) return null
  if (result.status !== 200) throw new Error(`the audit trail API answered ${result.status}`)
  const data = pick(result.body, "data")
  return z.array(AuditRow.passthrough()).parse(Array.isArray(data) ? data : [])
}

async function fromDatabase(state: StackState): Promise<readonly AuditRow[]> {
  const sql = postgres(databaseUrl(postgresAdminUrl(state), CONSOLE_DATABASE), { max: 1, onnotice: () => undefined })
  try {
    const rows = await sql<
      {
        id: string
        actor_id: string | null
        actor_email: string | null
        action: string
        resource: string
        resource_id: string | null
        details: Record<string, unknown> | null
      }[]
    >`
      SELECT a.id, a.actor_id, a.actor_email, a.action, a.resource, a.resource_id, a.details
      FROM audit_trail a JOIN tenant t ON t.id = a.tenant_id
      WHERE t.is_deployment_tenant
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT ${AUDIT_WINDOW}
    `
    return rows.map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      actorEmail: row.actor_email,
      action: row.action,
      resource: row.resource,
      resourceId: row.resource_id,
      details: row.details,
    }))
  } finally {
    await sql.end({ timeout: 1 })
  }
}

export function auditReader(owner: ConsoleClient, state: StackState): AuditReader {
  return async () => (await fromApi(owner)) ?? fromDatabase(state)
}

export function newRows(before: readonly AuditRow[], after: readonly AuditRow[]): AuditRow[] {
  const seen = new Set(before.map((row) => row.id))
  return after.filter((row) => !seen.has(row.id))
}

function rowMatches(
  check: ControlCase.AuditCheck,
  row: AuditRow,
  actorEmail: string | null,
  scope: RenderScope,
): boolean {
  if (check.action !== undefined && row.action !== check.action) return false
  if (check.resource !== undefined && row.resource !== check.resource) return false
  if (check.resourceId !== undefined && row.resourceId !== renderText(check.resourceId, scope)) return false
  if (actorEmail === ANONYMOUS_ACTOR && (row.actorEmail ?? "").length > 0) return false
  if (
    actorEmail !== null &&
    actorEmail !== ANONYMOUS_ACTOR &&
    (row.actorEmail ?? "").toLowerCase() !== actorEmail.toLowerCase()
  )
    return false
  const details = renderValue(check.detailsInclude, scope)
  const wanted = details !== null && typeof details === "object" ? Object.fromEntries(Object.entries(details)) : {}
  return Object.keys(wanted).length === 0 || matchesSubset(row.details ?? {}, wanted)
}

export function describeAudit(check: ControlCase.AuditCheck): string {
  const parts = [
    check.action === undefined ? null : `action ${check.action}`,
    check.resource === undefined ? null : `resource ${check.resource}`,
    check.resourceId === undefined ? null : `resource id ${check.resourceId}`,
    check.actor === undefined ? null : `by ${check.actor}`,
  ].filter((part) => part !== null)
  return parts.length === 0 ? "any audit row" : `an audit row with ${parts.join(", ")}`
}

export function auditFailures(
  checks: readonly ControlCase.AuditCheck[],
  rows: readonly AuditRow[],
  actorEmailOf: (caller: string) => string | null,
  scope: RenderScope,
): string[] {
  return checks.flatMap((check) => {
    const actorEmail = check.actor === undefined ? null : actorEmailOf(check.actor)
    const found = rows.some((row) => rowMatches(check, row, actorEmail, scope))
    if (check.absent) return found ? [`${describeAudit(check)} was written, which the case forbids`] : []
    return found ? [] : [`${describeAudit(check)} was not written`]
  })
}
