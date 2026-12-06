import z from "zod"
import type { AgentAuditBatchPayload } from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"

export interface AuditActorContext {
  tenantId: string
  actorId: string
  actorEmail?: string
  deviceScope?: { readonly caller: string; readonly enrollment: string }
}

export interface AuditTrailRow {
  tenantId: string
  actorId: string
  actorEmail: string | undefined
  action: string
  resource: string
  resourceId: undefined
  details: Record<string, unknown>
  createdAt: Date
}

const DeviceMachine = z.object({ osVersion: z.string(), agentVersion: z.string(), agentType: z.string() })
const EventDetails = z.record(z.string(), z.unknown())

const WITHHELD_DETAIL_KEYS: ReadonlySet<string> = new Set(["email", "displayName", "ipAddress", "hostname"])

function withheldDetails(details: unknown): Record<string, unknown> {
  const parsed = EventDetails.safeParse(details)
  if (!parsed.success) return {}
  return Object.fromEntries(Object.entries(parsed.data).filter(([key]) => !WITHHELD_DETAIL_KEYS.has(key)))
}

function deviceMachine(machine: unknown): Record<string, unknown> {
  const parsed = DeviceMachine.safeParse(machine)
  return parsed.success ? parsed.data : {}
}

export function buildAuditRows(
  actor: AuditActorContext,
  batch: AgentAuditBatchPayload,
  now: Date = new Date(),
): AuditTrailRow[] {
  return batch.events.map((entry) => ({
    tenantId: actor.tenantId,
    actorId: actor.actorId,
    actorEmail: actor.actorEmail || undefined,
    action: `agent.${entry.event.category}.${entry.event.action}`,
    resource: "agent_pep",
    resourceId: undefined,
    details: {
      deviceId: batch.deviceId,
      agentType: batch.agentType,
      sequence: entry.sequence,
      occurredAt: entry.event.timestamp,
      eventId: entry.event.eventId,
      category: entry.event.category,
      eventAction: entry.event.action,
      machine: deviceMachine(entry.event.machine),
      eventDetails: withheldDetails(entry.event.details),
      ...(actor.deviceScope ? { caller: actor.deviceScope.caller, enrollment: actor.deviceScope.enrollment } : {}),
    },
    createdAt: now,
  }))
}
