import { describe, it, expect } from "bun:test"
import { buildAuditRows, hasWithheldDetail } from "./agent-audit"
import { AuditEvent } from "@vindcom/enterprise-core/audit/event-schema"
import type { AgentAuditBatchPayload } from "@vindcom/platform-core/enterprise-contracts/audit-upstream-batch"

const AUTH_TENANT = "a0000000-0000-1000-8000-000000000001"
const ATTACKER_TENANT = "b0000000-0000-1000-8000-000000000002"
const ACTOR_ID = "c0000000-0000-1000-8000-000000000003"

function denialEvent(): AuditEvent.Event {
  return AuditEvent.create({
    category: "tool_call",
    action: "denied",
    tenantId: ATTACKER_TENANT,
    actor: { entraObjectId: "oid", email: "spoof@evil.com", displayName: "Spoof", roles: [] },
    machine: { hostname: "h", osVersion: "o", agentVersion: "0.1.0", agentType: "tui" },
    details: { sessionId: "s", toolName: "bash", pattern: "rm -rf" },
  } as Omit<AuditEvent.Event, "eventId" | "timestamp">)
}

describe("buildAuditRows", () => {
  it("uses the token-authoritative tenant and actor, ignoring values inside the body (IDOR defense)", () => {
    const batch: AgentAuditBatchPayload = {
      deviceId: "device-1",
      agentType: "tui",
      events: [{ sequence: 7, event: denialEvent() }],
    }
    const rows = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID, actorEmail: "real@acme.com" }, batch)
    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.tenantId).toBe(AUTH_TENANT)
    expect(row.tenantId).not.toBe(ATTACKER_TENANT)
    expect(row.actorId).toBe(ACTOR_ID)
    expect(row.actorEmail).toBe("real@acme.com")
  })

  it("namespaces the action and tags the resource as agent_pep", () => {
    const batch: AgentAuditBatchPayload = {
      deviceId: "d",
      agentType: "tui",
      events: [{ sequence: 0, event: denialEvent() }],
    }
    const row = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID }, batch)[0]!
    expect(row.action).toBe("agent.tool_call.denied")
    expect(row.resource).toBe("agent_pep")
  })

  it("preserves deviceId and per-device sequence in details (gap detectability)", () => {
    const batch: AgentAuditBatchPayload = {
      deviceId: "device-xyz",
      agentType: "desktop",
      events: [
        { sequence: 10, event: denialEvent() },
        { sequence: 11, event: denialEvent() },
      ],
    }
    const rows = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID }, batch)
    expect(rows.map((r) => r.details.sequence)).toEqual([10, 11])
    expect(rows.every((r) => r.details.deviceId === "device-xyz")).toBe(true)
  })

  it("records the host agent type from the batch when the engine reports one", () => {
    const batch: AgentAuditBatchPayload = {
      deviceId: "device-vscode",
      agentType: "vscode",
      events: [{ sequence: 0, event: denialEvent() }],
    }
    const row = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID }, batch)[0]!
    expect(row.details.agentType).toBe("vscode")
  })

  it("does not write prompt content / secrets — only mapped event details", () => {
    const evt = denialEvent()
    const batch: AgentAuditBatchPayload = { deviceId: "d", agentType: "tui", events: [{ sequence: 0, event: evt }] }
    const row = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID }, batch)[0]!
    const serialised = JSON.stringify(row)
    expect(serialised).not.toContain("password")
    expect(serialised).not.toContain("sk-")
    expect(serialised).not.toContain("spoof@evil.com")
  })
})

describe("client sign-in and security events", () => {
  function signInFailure(details: Record<string, unknown>): AuditEvent.Event {
    return AuditEvent.create({
      category: "auth",
      action: "login_failure",
      tenantId: ATTACKER_TENANT,
      actor: { entraObjectId: "engine", email: "agent@ellmgate.invalid", displayName: "Ellmgate Engine", roles: [] },
      machine: { hostname: "LAPTOP-0042", osVersion: "windows x86_64", agentVersion: "0.1.0", agentType: "desktop" },
      details,
    } as Omit<AuditEvent.Event, "eventId" | "timestamp">)
  }

  it("records a desktop sign-in failure under the token actor with its catalogue id", () => {
    const batch: AgentAuditBatchPayload = {
      deviceId: "device-desktop",
      agentType: "desktop",
      events: [{ sequence: 0, event: signInFailure({ reason: "sign_in_rejected" }) }],
    }
    const row = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID, actorEmail: "real@example.com" }, batch)[0]!
    expect(row.action).toBe("agent.auth.login_failure")
    expect(row.actorId).toBe(ACTOR_ID)
    expect(row.details.eventId).toBe(1001)
    expect(row.details.eventDetails).toEqual({ reason: "sign_in_rejected" })
  })

  it("keeps host names, addresses and names out of the stored record", () => {
    const batch: AgentAuditBatchPayload = {
      deviceId: "device-desktop",
      agentType: "desktop",
      events: [
        {
          sequence: 0,
          event: signInFailure({
            reason: "sign_in_rejected",
            email: "person@example.com",
            displayName: "A Person",
            ipAddress: "192.0.2.10",
            hostname: "LAPTOP-0042",
          }),
        },
      ],
    }
    const row = buildAuditRows({ tenantId: AUTH_TENANT, actorId: ACTOR_ID }, batch)[0]!
    const serialised = JSON.stringify(row.details)
    for (const withheld of ["person@example.com", "A Person", "192.0.2.10", "LAPTOP-0042"]) {
      expect(serialised).not.toContain(withheld)
    }
    expect(row.details.machine).toEqual({ osVersion: "windows x86_64", agentVersion: "0.1.0", agentType: "desktop" })
  })
})

describe("device record verification detail", () => {
  it("stores the verification result beside the event and an empty machine when it was withheld", () => {
    const evt = denialEvent()
    const row = buildAuditRows(
      { tenantId: AUTH_TENANT, actorId: ACTOR_ID },
      {
        deviceId: "d",
        agentType: "tui",
        events: [
          {
            sequence: 3,
            event: { ...evt, machine: null },
            deviceRecord: { verification: "verified", hash: "h", prev: "p", key: "k", link: "linked" },
          },
        ],
      },
    )[0]!
    expect(row.details.deviceRecord).toEqual({
      verification: "verified",
      hash: "h",
      prev: "p",
      key: "k",
      link: "linked",
    })
    expect(row.details.machine).toEqual({})
  })

  it("leaves deviceRecord out for callers that pass none", () => {
    const row = buildAuditRows(
      { tenantId: AUTH_TENANT, actorId: ACTOR_ID },
      { deviceId: "d", agentType: "tui", events: [{ sequence: 0, event: denialEvent() }] },
    )[0]!
    expect(row.details).not.toHaveProperty("deviceRecord")
  })

  it("names details that carry a withheld field", () => {
    expect(hasWithheldDetail({ reason: "x", email: "a@b.example" })).toBe(true)
    expect(hasWithheldDetail({ reason: "x" })).toBe(false)
    expect(hasWithheldDetail(null)).toBe(false)
  })
})
