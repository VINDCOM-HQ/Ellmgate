import type { AuditEvent } from "./event-schema"

export type StoredDeviceEvent = {
  readonly eventId: number
  readonly timestamp: string
  readonly category: AuditEvent.Event["category"]
  readonly action: string
  readonly machine: AuditEvent.Machine | null
  readonly details: Readonly<Record<string, unknown>>
}

type Details = Readonly<Record<string, unknown>>

const ENTERPRISE_TOOL_CALL_ACTIONS: ReadonlySet<string> = new Set([
  "allowed",
  "executed",
  "trigger_fired",
  "loop_candidate",
  "lesson_stored",
  "lesson_retired",
])

const ENTERPRISE_CATEGORIES: ReadonlySet<string> = new Set(["advisor"])

const COMMUNITY_DEVICE_DETAILS: Readonly<Partial<Record<AuditEvent.Event["category"], ReadonlySet<string>>>> = {
  tool_call: new Set(["sessionId", "toolName", "ruleSource"]),
  session: new Set(["sessionId", "modelId", "providerId"]),
  model_access: new Set(["sessionId", "modelId", "providerId"]),
  security: new Set(["reason", "sessionId", "toolName", "matchType", "severity", "actionTaken"]),
  auth: new Set(["reason", "method"]),
}

const COMMUNITY_GATEWAY_CHAT_DETAILS: ReadonlySet<string> = new Set([
  "modelId",
  "providerId",
  "authMethod",
  "integrationKeyId",
  "sessionId",
])

const ENTERPRISE_TOOL_APPROVAL_DETAILS: ReadonlySet<string> = new Set(["serverName"])

function keepOnly(details: Details, allowed: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(details).filter(([key]) => allowed.has(key)))
}

function dropKeys(details: Details, removed: ReadonlySet<string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(details).filter(([key]) => !removed.has(key)))
}

export function isEnterpriseDeviceEvent(event: Pick<AuditEvent.Event, "category" | "action">): boolean {
  if (ENTERPRISE_CATEGORIES.has(event.category)) return true
  return event.category === "tool_call" && ENTERPRISE_TOOL_CALL_ACTIONS.has(event.action)
}

function storedEvent(event: AuditEvent.Event, machine: AuditEvent.Machine | null, details: Details): StoredDeviceEvent {
  return {
    eventId: event.eventId,
    timestamp: event.timestamp,
    category: event.category,
    action: event.action,
    machine,
    details,
  }
}

export function reduceDeviceEvent(event: AuditEvent.Event, full: boolean): StoredDeviceEvent | null {
  if (full) return storedEvent(event, event.machine, event.details)
  if (isEnterpriseDeviceEvent(event)) return null
  const allowed = COMMUNITY_DEVICE_DETAILS[event.category]
  const details: Details = allowed ? keepOnly(event.details, allowed) : { ...event.details }
  return storedEvent(event, null, details)
}

export function reduceGatewayChatDetails(details: Details, full: boolean): Record<string, unknown> {
  return full ? { ...details } : keepOnly(details, COMMUNITY_GATEWAY_CHAT_DETAILS)
}

export function reduceToolApprovalDetails(details: Details, full: boolean): Record<string, unknown> {
  return full ? { ...details } : dropKeys(details, ENTERPRISE_TOOL_APPROVAL_DETAILS)
}
