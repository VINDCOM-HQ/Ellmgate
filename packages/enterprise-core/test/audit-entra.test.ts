import { test, expect, describe } from "bun:test"
import { AuditEvent } from "../src/audit/event-schema"
import { EVENT_IDS, EVENT_SEVERITY, resolveEventSeverity } from "../src/audit/event-ids"

const UUID_A = "a0000000-0000-1000-8000-000000000001"
const NOW = new Date().toISOString()

const SAMPLE_ACTOR: AuditEvent.Actor = {
  entraObjectId: UUID_A,
  email: "user@acme.com",
  displayName: "Test User",
  roles: ["developer"],
}

const SAMPLE_MACHINE: AuditEvent.Machine = {
  hostname: "DEV-PC",
  osVersion: "Windows 11",
  agentVersion: "1.0.0",
  agentType: "desktop",
}

describe("EVENT_IDS", () => {
  test("auth events are in 1000-1099 range", () => {
    for (const id of Object.values(EVENT_IDS.auth)) {
      expect(id).toBeGreaterThanOrEqual(1000)
      expect(id).toBeLessThan(1100)
    }
  })

  test("tool_call events are in 2000-2099 range", () => {
    for (const id of Object.values(EVENT_IDS.tool_call)) {
      expect(id).toBeGreaterThanOrEqual(2000)
      expect(id).toBeLessThan(2100)
    }
  })

  test("config events are in 3000-3099 range", () => {
    for (const id of Object.values(EVENT_IDS.config)) {
      expect(id).toBeGreaterThanOrEqual(3000)
      expect(id).toBeLessThan(3100)
    }
  })

  test("session events are in 4000-4099 range", () => {
    for (const id of Object.values(EVENT_IDS.session)) {
      expect(id).toBeGreaterThanOrEqual(4000)
      expect(id).toBeLessThan(4100)
    }
  })

  test("model_access events are in 5000-5099 range", () => {
    for (const id of Object.values(EVENT_IDS.model_access)) {
      expect(id).toBeGreaterThanOrEqual(5000)
      expect(id).toBeLessThan(5100)
    }
  })
})

describe("resolveEventSeverity()", () => {
  test("returns correct severity for known events", () => {
    expect(resolveEventSeverity("auth", "login_success")).toBe("Information")
    expect(resolveEventSeverity("auth", "login_failure")).toBe("Warning")
    expect(resolveEventSeverity("config", "config_error")).toBe("Error")
    expect(resolveEventSeverity("session", "error")).toBe("Error")
    expect(resolveEventSeverity("tool_call", "denied")).toBe("Warning")
  })

  test("returns Information for unknown action", () => {
    expect(resolveEventSeverity("auth", "unknown_action")).toBe("Information")
  })
})

describe("AuditEvent", () => {
  describe("Event schema (discriminated union)", () => {
    test("validates auth event", () => {
      const event = {
        eventId: 1000,
        timestamp: NOW,
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "auth" as const,
        action: "login_success" as const,
        details: { method: "pkce" as const },
      }
      expect(AuditEvent.Event.safeParse(event).success).toBe(true)
    })

    test("validates tool_call event", () => {
      const event = {
        eventId: 2000,
        timestamp: NOW,
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "tool_call" as const,
        action: "allowed" as const,
        details: { sessionId: "sess-1", toolName: "bash" },
      }
      expect(AuditEvent.Event.safeParse(event).success).toBe(true)
    })

    test("validates config event", () => {
      const event = {
        eventId: 3001,
        timestamp: NOW,
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "config" as const,
        action: "config_updated" as const,
        details: { configVersion: "v2", source: "poll" as const },
      }
      expect(AuditEvent.Event.safeParse(event).success).toBe(true)
    })

    test("validates session event", () => {
      const event = {
        eventId: 4000,
        timestamp: NOW,
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "session" as const,
        action: "created" as const,
        details: { sessionId: "sess-1", modelId: "gpt-4o" },
      }
      expect(AuditEvent.Event.safeParse(event).success).toBe(true)
    })

    test("validates model_access event", () => {
      const event = {
        eventId: 5000,
        timestamp: NOW,
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "model_access" as const,
        action: "model_used" as const,
        details: { modelId: "gpt-4o", providerId: "openai", tokensUsed: 1500 },
      }
      expect(AuditEvent.Event.safeParse(event).success).toBe(true)
    })

    test("rejects invalid category", () => {
      const event = {
        eventId: 9999,
        timestamp: NOW,
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "invalid",
        action: "unknown",
        details: {},
      }
      expect(AuditEvent.Event.safeParse(event).success).toBe(false)
    })
  })

  describe("resolveEventId()", () => {
    test("resolves known event IDs", () => {
      expect(AuditEvent.resolveEventId("auth", "login_success")).toBe(1000)
      expect(AuditEvent.resolveEventId("tool_call", "denied")).toBe(2001)
      expect(AuditEvent.resolveEventId("session", "completed")).toBe(4001)
    })

    test("returns 9999 for unknown action", () => {
      expect(AuditEvent.resolveEventId("auth", "unknown")).toBe(9999)
    })
  })

  describe("create()", () => {
    test("auto-resolves eventId and timestamp", () => {
      const event = AuditEvent.create({
        tenantId: UUID_A,
        actor: SAMPLE_ACTOR,
        machine: SAMPLE_MACHINE,
        category: "auth" as const,
        action: "login_success" as const,
        details: { method: "pkce" as const },
      })
      expect(event.eventId).toBe(1000)
      expect(event.timestamp).toBeDefined()
      expect(new Date(event.timestamp).getTime()).toBeGreaterThan(0)
    })
  })
})
