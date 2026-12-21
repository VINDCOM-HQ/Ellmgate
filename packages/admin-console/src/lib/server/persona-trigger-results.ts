import { and, desc, eq, inArray, sql } from "drizzle-orm"
import { db } from "#db"
import { agentPersonaTable, auditTrailTable } from "#schema"
import type { AgentHarness } from "@vindcom/platform-core/schemas/agent-harness"
import { DEVICE_AUDIT_RESOURCE } from "#lib/audit-source.ts"
import { harnessAuditActions, triggerSubjectOf, type TriggerSubject } from "#lib/harness-audit-actions.ts"
import { auditActorView } from "./audit-actor-view"

const FIRED = "agent.tool_call.trigger_fired"
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100

export namespace PersonaTriggerResults {
  export type Result = {
    readonly id: string
    readonly at: string
    readonly outcome: "fired" | "refused"
    readonly subject: TriggerSubject
    readonly code: string | null
    readonly actor: string
  }

  const REMINDER_NAME = "reminder"

  function subjectOf(trigger: AgentHarness.Trigger): string {
    const action = trigger.action
    const name = action.kind === "run_script" ? action.script : action.kind === "delegate_check" ? action.persona : REMINDER_NAME
    return `${trigger.event}:${action.kind}:${name}`
  }

  export function subjects(harness: AgentHarness.Definition | null): readonly string[] {
    return [...new Set((harness?.triggers ?? []).map(subjectOf))]
  }

  const toolName = sql<string | null>`${auditTrailTable.details} -> 'eventDetails' ->> 'toolName'`
  const outcomeCode = sql<string | null>`${auditTrailTable.details} -> 'eventDetails' ->> 'class'`

  function resultOf(
    row: { id: string; action: string; createdAt: Date; actorId: string; actorEmail: string | null; toolName: string | null; code: string | null },
    tenantId: string,
  ): Result[] {
    const subject = triggerSubjectOf(row.toolName ?? "")
    if (!subject) return []
    return [
      {
        id: row.id,
        at: row.createdAt.toISOString(),
        outcome: row.action === FIRED ? "fired" : "refused",
        subject,
        code: row.code && row.code.length > 0 ? row.code : null,
        actor: auditActorView(row, tenantId).label,
      },
    ]
  }

  export function readRecord(personaId: string | null) {
    return {
      forceLog: true,
      resource: "audit_trail",
      action: "read",
      details: { filters: ["persona_triggers"], ...(personaId ? { personaId } : {}) },
    }
  }

  export type PersonaHarness = { readonly name: string; readonly harness: AgentHarness.Definition | null }

  export async function personaFor(tenantId: string, personaId: string): Promise<PersonaHarness | null> {
    const [row] = await db()
      .select({ name: agentPersonaTable.name, harness: agentPersonaTable.harness })
      .from(agentPersonaTable)
      .where(and(eq(agentPersonaTable.tenantId, tenantId), eq(agentPersonaTable.id, personaId)))
      .limit(1)
    return row ? { name: row.name, harness: row.harness ?? null } : null
  }

  export async function forHarness(
    tenantId: string,
    harness: AgentHarness.Definition | null,
    limit: number = DEFAULT_LIMIT,
  ): Promise<Result[]> {
    const wanted = subjects(harness)
    if (wanted.length === 0) return []
    const rows = await db()
      .select({
        id: auditTrailTable.id,
        action: auditTrailTable.action,
        createdAt: auditTrailTable.createdAt,
        actorId: auditTrailTable.actorId,
        actorEmail: auditTrailTable.actorEmail,
        toolName,
        code: outcomeCode,
      })
      .from(auditTrailTable)
      .where(
        and(
          eq(auditTrailTable.tenantId, tenantId),
          eq(auditTrailTable.resource, DEVICE_AUDIT_RESOURCE),
          inArray(auditTrailTable.action, [...harnessAuditActions("harness_triggers")]),
          inArray(toolName, [...wanted]),
        ),
      )
      .orderBy(desc(auditTrailTable.createdAt), desc(auditTrailTable.id))
      .limit(Math.min(Math.max(1, limit), MAX_LIMIT))
    return rows.flatMap((row) => resultOf(row, tenantId))
  }
}
