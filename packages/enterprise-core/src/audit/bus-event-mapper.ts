import { AuditEvent } from "./event-schema"
import { EVENT_IDS } from "./event-ids"
import { patternFingerprint } from "./pattern-fingerprint"

export namespace BusEventMapper {
  const KNOWN_SECURITY_ACTIONS = new Set(Object.keys(EVENT_IDS.security))

  export interface BusEvent {
    type: string
    properties: Record<string, unknown>
  }

  export interface Context {
    tenantId: string
    actor: AuditEvent.Actor
    machine: AuditEvent.Machine
  }

  function mapSecurityEvent(action: string, properties: Record<string, unknown>): Partial<AuditEvent.Event> | null {
    if (!KNOWN_SECURITY_ACTIONS.has(action)) return null
    return {
      category: "security",
      action,
      details: {
        sessionId: properties.sessionId as string | undefined,
        toolName: properties.toolName as string | undefined,
        matchType: (properties.matchType ?? "unknown") as string,
        matchPattern: properties.matchPattern as string | undefined,
        severity: (properties.severity ?? "medium") as "low" | "medium" | "high" | "critical",
        actionTaken: (properties.actionTaken ?? "audit") as "audit" | "redact" | "block" | "warn",
        redactedPreview: properties.redactedPreview as string | undefined,
      },
    } as Partial<AuditEvent.Event>
  }

  export function mapBusEvent(event: BusEvent): Partial<AuditEvent.Event> | null {
    const { type, properties } = event

    if (type === "auth.login") {
      return {
        category: "auth",
        action: properties.success ? "login_success" : "login_failure",
        details: {
          method: properties.method as "pkce" | "device_code" | "silent_refresh",
          errorMessage: properties.error as string | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "auth.refresh") {
      return {
        category: "auth",
        action: properties.success ? "token_refresh" : "token_refresh_failure",
        details: {
          method: "silent_refresh",
          errorMessage: properties.error as string | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.permission.allowed") {
      return {
        category: "tool_call",
        action: "allowed",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          pattern: patternFingerprint(properties.patterns),
          ruleSource: "admin",
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.permission.denied" || type === "agent.permission.denied") {
      return {
        category: "tool_call",
        action: "denied",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          pattern: patternFingerprint(properties.patterns),
          ruleSource: type === "agent.permission.denied" ? "default" : "admin",
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.tool_call.executed") {
      const outcome = properties.outcome === "error" ? "error" : "success"
      return {
        category: "tool_call",
        action: "executed",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          outcome,
          latencyMs: typeof properties.latencyMs === "number" ? properties.latencyMs : undefined,
          errorMessage: properties.errorMessage as string | undefined,
          serverName: properties.serverName as string | undefined,
          resourceUri: properties.resourceUri as string | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.permission.approved") {
      return {
        category: "tool_call",
        action: "ask_approved",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          pattern: patternFingerprint(properties.patterns),
          ruleSource: "user",
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.permission.rejected") {
      return {
        category: "tool_call",
        action: "ask_rejected",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          pattern: patternFingerprint(properties.patterns),
          ruleSource: "user",
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "auth.upn_hostname_mismatch") {
      return {
        category: "auth",
        action: "upn_hostname_mismatch",
        details: {
          hostname: properties.hostname as string,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.config.integrity_failure") {
      return {
        category: "config",
        action: "integrity_failure",
        details: {
          configVersion: properties.configVersion as string | undefined,
          source: (properties.source ?? "poll") as "bootstrap" | "poll" | "manual",
          errorMessage: properties.errorMessage as string | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type.startsWith("enterprise.session.")) {
      const action = type.replace("enterprise.session.", "")
      if (["created", "completed", "error", "shared"].includes(action)) {
        return {
          category: "session",
          action: action as "created" | "completed" | "error" | "shared",
          details: {
            sessionId: (properties.sessionId ?? "") as string,
            agentName: properties.agent as string | undefined,
            modelId: properties.model as string | undefined,
            providerId: properties.provider as string | undefined,
            sharedId: properties.sharedId as string | undefined,
            tag: properties.tag as string | undefined,
          },
        } as Partial<AuditEvent.Event>
      }
    }

    if (type === "enterprise.advisor.passed") {
      return {
        category: "advisor",
        action: "passed",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          sensitivity: properties.sensitivity as "strict" | "balanced" | "permissive" | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.advisor.intervention") {
      return {
        category: "advisor",
        action: "intervention",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          sensitivity: properties.sensitivity as "strict" | "balanced" | "permissive" | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type === "enterprise.advisor.fail_closed") {
      return {
        category: "advisor",
        action: "fail_closed",
        details: {
          sessionId: properties.sessionId as string,
          toolName: properties.toolName as string,
          sensitivity: properties.sensitivity as "strict" | "balanced" | "permissive" | undefined,
        },
      } as Partial<AuditEvent.Event>
    }

    if (type.startsWith("session.")) {
      const action = type.replace("session.", "")
      if (["created", "completed", "error"].includes(action)) {
        return {
          category: "session",
          action: action as "created" | "completed" | "error",
          details: {
            sessionId: (properties.sessionId ?? "") as string,
            agentName: properties.agent as string | undefined,
            modelId: properties.model as string | undefined,
            providerId: properties.provider as string | undefined,
          },
        } as Partial<AuditEvent.Event>
      }
    }

    if (type.startsWith("enterprise.security.")) {
      return mapSecurityEvent(type.replace("enterprise.security.", ""), properties)
    }

    return null
  }

  export function toAuditEvent(event: BusEvent, context: Context): AuditEvent.Event | null {
    const partial = mapBusEvent(event)
    if (!partial) return null
    return AuditEvent.create({
      ...partial,
      tenantId: context.tenantId,
      actor: context.actor,
      machine: context.machine,
    } as Omit<AuditEvent.Event, "eventId" | "timestamp">)
  }
}
