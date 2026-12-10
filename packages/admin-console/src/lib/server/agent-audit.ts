import z from "zod"
import type {
  AgentAuditAgentType,
  AgentAuditEventEnvelope,
} from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"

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

export type DeviceRecordDetail =
  | { readonly verification: "unsigned" }
  | { readonly verification: "invalid"; readonly problem: string }
  | {
      readonly verification: "verified"
      readonly hash: string
      readonly prev: string
      readonly key: string
      readonly link: string
      readonly line?: string
    }

export interface DeviceAuditRowEntry {
  readonly sequence: number
  readonly event: AgentAuditEventEnvelope
  readonly deviceRecord?: DeviceRecordDetail
}

export interface DeviceAuditRowBatch {
  readonly deviceId: string
  readonly agentType: AgentAuditAgentType
  readonly events: readonly DeviceAuditRowEntry[]
}

const DeviceMachine = z.object({ osVersion: z.string(), agentVersion: z.string(), agentType: z.string() })
const EventDetails = z.record(z.string(), z.unknown())

const WITHHELD_DETAIL_KEYS: ReadonlySet<string> = new Set(["email", "displayName", "ipAddress", "hostname"])

export function hasWithheldDetail(details: unknown): boolean {
  const parsed = EventDetails.safeParse(details)
  return parsed.success && Object.keys(parsed.data).some((key) => WITHHELD_DETAIL_KEYS.has(key))
}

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
  batch: DeviceAuditRowBatch,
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
      ...(entry.deviceRecord ? { deviceRecord: entry.deviceRecord } : {}),
      ...(actor.deviceScope ? { caller: actor.deviceScope.caller, enrollment: actor.deviceScope.enrollment } : {}),
    },
    createdAt: now,
  }))
}
