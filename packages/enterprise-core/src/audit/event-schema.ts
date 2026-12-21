import z from "zod"
import { EVENT_IDS, type EventCategory } from "./event-ids"

export namespace AuditEvent {
  export const Reason = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/)

  export const Actor = z
    .object({
      entraObjectId: z.string(),
      email: z.string().email(),
      displayName: z.string(),
      roles: z.array(z.string()),
    })
    .meta({ ref: "AuditActor" })

  export type Actor = z.infer<typeof Actor>

  export const Machine = z
    .object({
      hostname: z.string(),
      osVersion: z.string(),
      agentVersion: z.string(),
      agentType: z.enum(["desktop", "tui", "cli", "vscode"]),
    })
    .meta({ ref: "AuditMachine" })

  export type Machine = z.infer<typeof Machine>

  const Base = z.object({
    eventId: z.number().int(),
    timestamp: z.string().datetime(),
    tenantId: z.string().uuid(),
    actor: Actor,
    machine: Machine,
  })

  export const AuthEvent = Base.extend({
    category: z.literal("auth"),
    action: z.enum([
      "login_success",
      "login_failure",
      "token_refresh",
      "token_refresh_failure",
      "logout",
      "upn_hostname_mismatch",
    ]),
    details: z.object({
      reason: Reason.optional(),
      method: z.enum(["pkce", "device_code", "silent_refresh"]).optional(),
      errorMessage: z.string().optional(),
      ipAddress: z.string().optional(),
      hostname: z.string().optional(),
      email: z.string().optional(),
      displayName: z.string().optional(),
    }),
  }).meta({ ref: "AuthAuditEvent" })

  export const ToolCallEvent = Base.extend({
    category: z.literal("tool_call"),
    action: z.enum([
      "allowed",
      "denied",
      "ask_approved",
      "ask_rejected",
      "executed",
      "repeated_block",
      "elevated_refused",
      "elevated_session",
      "trigger_fired",
      "trigger_refused",
      "loop_started",
      "loop_candidate",
      "loop_selected",
      "loop_finished",
      "lesson_stored",
      "lesson_refused",
      "lesson_retired",
    ]),
    details: z.object({
      sessionId: z.string(),
      toolName: z.string(),
      pattern: z.string().optional(),
      ruleSource: z.enum(["admin", "user", "default"]).optional(),
      matchedRule: z.string().optional(),
      outcome: z.enum(["success", "error", "cancelled"]).optional(),
      latencyMs: z.number().int().nonnegative().optional(),
      errorMessage: z.string().optional(),
      serverName: z.string().optional(),
      resourceUri: z.string().optional(),
      class: z.string().optional(),
      blocks: z.number().int().nonnegative().optional(),
      limit: z.number().int().nonnegative().optional(),
      index: z.number().int().nonnegative().optional(),
      costMicroUsd: z.number().int().nonnegative().optional(),
      tokens: z.number().int().nonnegative().optional(),
    }),
  }).meta({ ref: "ToolCallAuditEvent" })

  export const ConfigEvent = Base.extend({
    category: z.literal("config"),
    action: z.enum(["config_loaded", "config_updated", "config_error", "policy_applied", "integrity_failure"]),
    details: z.object({
      reason: Reason.optional(),
      firstSequence: z.number().int().nonnegative().optional(),
      lastSequence: z.number().int().nonnegative().optional(),
      droppedCount: z.number().int().nonnegative().optional(),
      configVersion: z.string().optional(),
      previousVersion: z.string().optional(),
      source: z.enum(["bootstrap", "poll", "manual"]).optional(),
      errorMessage: z.string().optional(),
    }),
  }).meta({ ref: "ConfigAuditEvent" })

  export const SessionEvent = Base.extend({
    category: z.literal("session"),
    action: z.enum(["created", "completed", "error", "compacted", "shared"]),
    details: z.object({
      sessionId: z.string(),
      agentName: z.string().optional(),
      modelId: z.string().optional(),
      providerId: z.string().optional(),
      durationMs: z.number().int().optional(),
      tokenCount: z.number().int().optional(),
      toolCallCount: z.number().int().optional(),
      errorMessage: z.string().optional(),
      sharedId: z.string().optional(),
      tag: z.string().optional(),
    }),
  }).meta({ ref: "SessionAuditEvent" })

  export const ModelAccessEvent = Base.extend({
    category: z.literal("model_access"),
    action: z.enum(["model_used", "model_denied", "provider_error"]),
    details: z.object({
      sessionId: z.string().optional(),
      modelId: z.string(),
      providerId: z.string(),
      errorMessage: z.string().optional(),
      tokensUsed: z.number().int().optional(),
    }),
  }).meta({ ref: "ModelAccessAuditEvent" })

  export const AdvisorEvent = Base.extend({
    category: z.literal("advisor"),
    action: z.enum(["passed", "intervention", "fail_closed", "provider_error"]),
    details: z.object({
      sessionId: z.string(),
      toolName: z.string(),
      sensitivity: z.enum(["strict", "balanced", "permissive"]).optional(),
      latencyMs: z.number().int().nonnegative().optional(),
    }),
  }).meta({ ref: "AdvisorAuditEvent" })

  export const SecurityEvent = Base.extend({
    category: z.literal("security"),
    action: z.enum([
      "secret_detected",
      "secret_redacted",
      "injection_detected",
      "injection_blocked",
      "vulnerability_detected",
      "vulnerability_blocked",
      "canary_leaked",
      "policy_violation",
      "term_masked",
      "pci_detected",
      "pci_redacted",
    ]),
    details: z.object({
      reason: Reason.optional(),
      sessionId: z.string().optional(),
      toolName: z.string().optional(),
      matchType: z.string(),
      matchPattern: z.string().optional(),
      severity: z.enum(["low", "medium", "high", "critical"]),
      actionTaken: z.enum(["audit", "redact", "block", "warn"]),
      redactedPreview: z.string().optional(),
    }),
  }).meta({ ref: "SecurityAuditEvent" })

  export const Event = z
    .discriminatedUnion("category", [
      AuthEvent,
      ToolCallEvent,
      ConfigEvent,
      SessionEvent,
      ModelAccessEvent,
      SecurityEvent,
      AdvisorEvent,
    ])
    .meta({ ref: "AuditEvent" })

  export type Event = z.infer<typeof Event>

  export function resolveEventId(category: EventCategory, action: string): number {
    const categoryMap = EVENT_IDS[category]
    if (!categoryMap) return 9999
    const id = (categoryMap as Record<string, number>)[action]
    return id ?? 9999
  }

  export function create<T extends Event>(event: Omit<T, "eventId" | "timestamp">): T {
    const eventId = resolveEventId(event.category as EventCategory, event.action)
    return {
      ...event,
      eventId,
      timestamp: new Date().toISOString(),
    } as T
  }
}
