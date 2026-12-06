import { describe, it, expect } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import z from "zod"
import { AgentAuditBatch } from "./agent-audit-batch"
import { AuditEvent } from "./event-schema"

const TENANT = "a0000000-0000-1000-8000-000000000001"

function makeToolDenial(sequence: number): AgentAuditBatch.Entry {
  const event = AuditEvent.create({
    category: "tool_call",
    action: "denied",
    tenantId: TENANT,
    actor: {
      entraObjectId: "oid-123",
      email: "user@example.com",
      displayName: "Test User",
      roles: ["engineer"],
    },
    machine: {
      hostname: "dev-box",
      osVersion: "darwin arm64",
      agentVersion: "0.1.0",
      agentType: "tui",
    },
    details: {
      sessionId: "ses_1",
      toolName: "bash",
      pattern: "rm -rf *",
      ruleSource: "admin",
      matchedRule: '{"action":"deny"}',
    },
  } as Omit<AuditEvent.Event, "eventId" | "timestamp">)
  return { sequence, event }
}

describe("AgentAuditBatch.Batch schema", () => {
  it("accepts a valid batch and resolves the canonical event id", () => {
    const entry = makeToolDenial(0)
    expect(entry.event.eventId).toBe(2001)
    const parsed = AgentAuditBatch.Batch.parse({ deviceId: "machine-abc", agentType: "tui", events: [entry] })
    expect(parsed.events).toHaveLength(1)
    expect(parsed.events[0]!.sequence).toBe(0)
    expect(parsed.events[0]!.event.action).toBe("denied")
  })

  it("rejects an empty event list", () => {
    const result = AgentAuditBatch.Batch.safeParse({ deviceId: "m", agentType: "tui", events: [] })
    expect(result.success).toBe(false)
  })

  it("rejects a batch larger than MAX_BATCH_SIZE", () => {
    const events = Array.from({ length: AgentAuditBatch.MAX_BATCH_SIZE + 1 }, (_, i) => makeToolDenial(i))
    const result = AgentAuditBatch.Batch.safeParse({ deviceId: "m", agentType: "tui", events })
    expect(result.success).toBe(false)
  })

  it("rejects a missing deviceId", () => {
    const result = AgentAuditBatch.Batch.safeParse({ agentType: "tui", events: [makeToolDenial(0)] })
    expect(result.success).toBe(false)
  })

  it("rejects a negative sequence", () => {
    const result = AgentAuditBatch.Batch.safeParse({
      deviceId: "m",
      agentType: "tui",
      events: [{ sequence: -1, event: makeToolDenial(0).event }],
    })
    expect(result.success).toBe(false)
  })

  it("rejects an event with an unknown action (invalid discriminated union member)", () => {
    const bad = { ...makeToolDenial(0).event, action: "exfiltrate" }
    const result = AgentAuditBatch.Batch.safeParse({
      deviceId: "m",
      agentType: "tui",
      events: [{ sequence: 0, event: bad }],
    })
    expect(result.success).toBe(false)
  })

  it("refuses a tenantId at the batch envelope level (tenant is token-authoritative)", () => {
    const result = AgentAuditBatch.Batch.safeParse({
      deviceId: "m",
      agentType: "tui",
      tenantId: "attacker-tenant",
      events: [makeToolDenial(0)],
    })
    expect(result.success).toBe(false)
  })

  it("accepts a config integrity_failure event", () => {
    const event = AuditEvent.create({
      category: "config",
      action: "integrity_failure",
      tenantId: TENANT,
      actor: { entraObjectId: "o", email: "u@example.com", displayName: "U", roles: [] },
      machine: { hostname: "h", osVersion: "o", agentVersion: "0.1.0", agentType: "cli" },
      details: { source: "poll", errorMessage: "HMAC mismatch" },
    } as Omit<AuditEvent.Event, "eventId" | "timestamp">)
    expect(event.eventId).toBe(3004)
    const result = AgentAuditBatch.Batch.safeParse({
      deviceId: "m",
      agentType: "tui",
      events: [{ sequence: 5, event }],
    })
    expect(result.success).toBe(true)
  })

  it("accepts each host agent type at the batch level and requires one", () => {
    for (const agentType of ["tui", "desktop", "vscode"] as const) {
      const parsed = AgentAuditBatch.Batch.parse({ deviceId: "m", agentType, events: [makeToolDenial(0)] })
      expect(parsed.agentType).toBe(agentType)
    }
    expect(AgentAuditBatch.Batch.safeParse({ deviceId: "m", events: [makeToolDenial(0)] }).success).toBe(false)
    expect(
      AgentAuditBatch.Batch.safeParse({ deviceId: "m", agentType: "cli", events: [makeToolDenial(0)] }).success,
    ).toBe(false)
  })

  it("rejects an unknown batch agent type", () => {
    const result = AgentAuditBatch.Batch.safeParse({ deviceId: "m", agentType: "webui", events: [makeToolDenial(0)] })
    expect(result.success).toBe(false)
  })

  it("accepts an event reported by the vscode host", () => {
    const base = makeToolDenial(0).event
    const event = { ...base, machine: { ...base.machine, agentType: "vscode" } }
    const result = AgentAuditBatch.Batch.safeParse({
      deviceId: "m",
      agentType: "vscode",
      events: [{ sequence: 0, event }],
    })
    expect(result.success).toBe(true)
  })
})

const SHARED = z
  .strictObject({
    maxBatchSize: z.number().int(),
    valid: z.array(z.strictObject({ name: z.string(), value: z.unknown() })).min(1),
    invalid: z.array(z.strictObject({ name: z.string(), value: z.unknown() })).min(1),
  })
  .parse(
    JSON.parse(
      readFileSync(
        path.join(import.meta.dir, "../../../platform-core/test/fixtures/device-api/audit-batch.json"),
        "utf8",
      ),
    ),
  )

describe("AgentAuditBatch shared device API fixture", () => {
  it("names the same batch cap as the schema", () => {
    expect(AgentAuditBatch.MAX_BATCH_SIZE).toBe(SHARED.maxBatchSize)
  })

  it("accepts every valid case unchanged", () => {
    for (const testCase of SHARED.valid) {
      const parsed: unknown = AgentAuditBatch.Batch.parse(testCase.value)
      expect({ name: testCase.name, parsed }).toEqual({ name: testCase.name, parsed: testCase.value })
    }
  })

  it("refuses every invalid case", () => {
    for (const testCase of SHARED.invalid) {
      expect({ name: testCase.name, success: AgentAuditBatch.Batch.safeParse(testCase.value).success }).toEqual({
        name: testCase.name,
        success: false,
      })
    }
  })
})

describe("AgentAuditBatch.firstMismatchedEventId", () => {
  const signInFailure = AuditEvent.create({
    category: "auth",
    action: "login_failure",
    tenantId: "00000000-0000-0000-0000-000000000000",
    actor: { entraObjectId: "engine", email: "agent@ellmgate.invalid", displayName: "Ellmgate Engine", roles: [] },
    machine: { hostname: "redacted", osVersion: "windows x86_64", agentVersion: "0.1.0", agentType: "desktop" },
    details: { reason: "sign_in_rejected" },
  } as Omit<AuditEvent.Event, "eventId" | "timestamp">)

  it("accepts every event whose id is its catalogue id", () => {
    expect(
      AgentAuditBatch.firstMismatchedEventId({
        deviceId: "d",
        agentType: "desktop",
        events: [{ sequence: 0, event: signInFailure }],
      }),
    ).toBe(-1)
  })

  it("finds the first event whose id names another action", () => {
    expect(
      AgentAuditBatch.firstMismatchedEventId({
        deviceId: "d",
        agentType: "desktop",
        events: [
          { sequence: 0, event: signInFailure },
          { sequence: 1, event: { ...signInFailure, eventId: 1000 } },
        ],
      }),
    ).toBe(1)
  })

  it("accepts the reason code and refuses free text in sign-in details", () => {
    const parse = (reason: string) =>
      AgentAuditBatch.Batch.safeParse({
        deviceId: "d",
        agentType: "desktop",
        events: [{ sequence: 0, event: { ...signInFailure, details: { reason } } }],
      }).success
    expect(parse("token_rejected")).toBe(true)
    expect(parse("Rejected for someone@example.test")).toBe(false)
  })
})
