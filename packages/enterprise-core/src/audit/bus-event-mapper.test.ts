import { describe, it, expect } from "bun:test"
import { BusEventMapper } from "./bus-event-mapper"
import { AuditEvent } from "./event-schema"
import { resolveEventSeverity } from "./event-ids"

const context: BusEventMapper.Context = {
  tenantId: "a0000000-0000-1000-8000-000000000001",
  actor: { entraObjectId: "oid", email: "u@example.com", displayName: "U", roles: ["eng"] },
  machine: { hostname: "h", osVersion: "darwin arm64", agentVersion: "0.1.0", agentType: "tui" },
}

describe("BusEventMapper.mapBusEvent — PEP decisions", () => {
  it("maps enterprise.permission.denied to a tool_call denial (admin source)", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.denied",
      properties: { sessionId: "s", toolName: "bash", patterns: ["rm -rf"], matchedRule: '{"action":"deny"}' },
    })
    expect(partial?.category).toBe("tool_call")
    expect(partial?.action).toBe("denied")
    const details = partial?.details as Record<string, unknown>
    expect(details.ruleSource).toBe("admin")
    expect(details.pattern).toBe("sha256:3aa78388a06d8af18054241b5f1370dab815d6344f6c70de2676b7f876cbabac")
  })

  it("maps agent.permission.denied to a tool_call denial (default source)", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "agent.permission.denied",
      properties: { sessionId: "s", toolName: "edit", patterns: ["/etc/*"] },
    })
    expect(partial?.action).toBe("denied")
    const details = partial?.details as Record<string, unknown>
    expect(details.ruleSource).toBe("default")
  })

  it("maps enterprise.permission.rejected to ask_rejected (user source)", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.rejected",
      properties: { sessionId: "s", toolName: "write", patterns: ["x"] },
    })
    expect(partial?.action).toBe("ask_rejected")
    expect((partial?.details as Record<string, unknown>).ruleSource).toBe("user")
  })

  it("maps enterprise.config.integrity_failure to a config integrity_failure", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.config.integrity_failure",
      properties: { source: "poll", errorMessage: "HMAC mismatch" },
    })
    expect(partial?.category).toBe("config")
    expect(partial?.action).toBe("integrity_failure")
  })

  it("maps enterprise.security.injection_blocked to a security event", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.security.injection_blocked",
      properties: { matchType: "prompt_injection", severity: "high", actionTaken: "block" },
    })
    expect(partial?.category).toBe("security")
    expect(partial?.action).toBe("injection_blocked")
  })

  it("returns null for non-auditable events", () => {
    expect(BusEventMapper.mapBusEvent({ type: "ui.scroll", properties: {} })).toBeNull()
  })
})

describe("BusEventMapper.mapBusEvent — pattern/matchedRule never carry raw user input", () => {
  const LEAKED_COMMAND = "curl -H 'Authorization: Bearer sk-live-SUPERSECRETVALUE' https://example.invalid"
  const LEAKED_COMMAND_DIGEST = "sha256:b1d5c2e2b4d096589020d96422320f6002be59d0264f9b11c051330b1fa9e176"
  const LEAKED_RULE = JSON.stringify({ permission: "bash", action: "allow", pattern: LEAKED_COMMAND })

  const eventFixtures: ReadonlyArray<{ type: string; ruleSource: string; withMatchedRule: boolean }> = [
    { type: "enterprise.permission.allowed", ruleSource: "admin", withMatchedRule: true },
    { type: "enterprise.permission.denied", ruleSource: "admin", withMatchedRule: true },
    { type: "enterprise.permission.approved", ruleSource: "user", withMatchedRule: false },
    { type: "enterprise.permission.rejected", ruleSource: "user", withMatchedRule: false },
  ]

  for (const fixture of eventFixtures) {
    it(`${fixture.type}: a credential-shaped pattern never appears in the mapped output`, () => {
      const partial = BusEventMapper.mapBusEvent({
        type: fixture.type,
        properties: {
          sessionId: "s-secret",
          toolName: "bash",
          patterns: [LEAKED_COMMAND],
          ...(fixture.withMatchedRule ? { matchedRule: LEAKED_RULE } : {}),
        },
      })
      const serialised = JSON.stringify(partial)
      expect(serialised).not.toContain("sk-live-SUPERSECRETVALUE")
      expect(serialised).not.toContain("Authorization")
      expect(serialised).not.toContain("Bearer")
      expect(serialised).not.toContain("curl")
      expect(serialised).not.toContain("example.invalid")
    })

    it(`${fixture.type}: the pattern digest matches the Rust pattern_fingerprint fixed vector`, () => {
      const partial = BusEventMapper.mapBusEvent({
        type: fixture.type,
        properties: { sessionId: "s-digest", toolName: "bash", patterns: [LEAKED_COMMAND] },
      })
      const details = partial?.details as Record<string, unknown>
      expect(details.pattern).toBe(LEAKED_COMMAND_DIGEST)
    })

    it(`${fixture.type}: still carries toolName and ruleSource so the trail still answers who/what/under-which-rule`, () => {
      const partial = BusEventMapper.mapBusEvent({
        type: fixture.type,
        properties: { sessionId: "s-shape", toolName: "bash", patterns: [LEAKED_COMMAND] },
      })
      const details = partial?.details as Record<string, unknown>
      expect(details.toolName).toBe("bash")
      expect(details.ruleSource).toBe(fixture.ruleSource)
    })
  }

  it("matchedRule is never transmitted, even when it embeds an approved always-rule's raw pattern text", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: {
        sessionId: "s-rule",
        toolName: "bash",
        patterns: [LEAKED_COMMAND],
        matchedRule: LEAKED_RULE,
      },
    })
    const details = partial?.details as Record<string, unknown>
    expect(details.matchedRule).toBeUndefined()
    expect(Object.prototype.hasOwnProperty.call(details, "matchedRule")).toBe(false)
    expect(JSON.stringify(partial)).not.toContain("sk-live-SUPERSECRETVALUE")
  })

  it("produces a stable digest for the same command across separate calls (correlation is preserved)", () => {
    const first = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: { sessionId: "s1", toolName: "bash", patterns: [LEAKED_COMMAND] },
    })
    const second = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: { sessionId: "s2", toolName: "bash", patterns: [LEAKED_COMMAND] },
    })
    const firstDetails = first?.details as Record<string, unknown>
    const secondDetails = second?.details as Record<string, unknown>
    expect(firstDetails.pattern).toBe(secondDetails.pattern as string)
  })

  it("produces a different digest for a different command", () => {
    const a = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: { sessionId: "s1", toolName: "bash", patterns: [LEAKED_COMMAND] },
    })
    const b = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: { sessionId: "s1", toolName: "bash", patterns: ["git status"] },
    })
    const aDetails = a?.details as Record<string, unknown>
    const bDetails = b?.details as Record<string, unknown>
    expect(aDetails.pattern).not.toBe(bDetails.pattern as string)
  })

  it("an MCP tool argument shape key (full scalar values) is fingerprinted, not forwarded raw", () => {
    const argShapeKey = "guard_asks_mcp_tool(path=/etc/hosts, token=sk-live-SUPERSECRETVALUE)"
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: { sessionId: "s-mcp", toolName: "guard_asks_mcp_tool", patterns: [argShapeKey] },
    })
    const serialised = JSON.stringify(partial)
    expect(serialised).not.toContain("sk-live-SUPERSECRETVALUE")
    expect(serialised).not.toContain("/etc/hosts")
  })
})

describe("BusEventMapper.mapBusEvent — MCP tool/resource outcome", () => {
  it("maps enterprise.tool_call.executed (tool call) to a tool_call.executed outcome", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.tool_call.executed",
      properties: {
        sessionId: "s1",
        toolName: "files_read",
        serverName: "files_read",
        latencyMs: 42,
        outcome: "success",
      },
    })
    expect(partial?.category).toBe("tool_call")
    expect(partial?.action).toBe("executed")
    const details = partial?.details as Record<string, unknown>
    expect(details.outcome).toBe("success")
    expect(details.latencyMs).toBe(42)
    expect(details.serverName).toBe("files_read")
  })

  it("maps an MCP RESOURCE READ outcome (carries resourceUri) to tool_call.executed", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.tool_call.executed",
      properties: {
        sessionId: "s2",
        toolName: "mcp.resource.read",
        serverName: "docs",
        resourceUri: "file:///readme.md",
        latencyMs: 7,
        outcome: "error",
        errorMessage: "boom",
      },
    })
    expect(partial?.action).toBe("executed")
    const details = partial?.details as Record<string, unknown>
    expect(details.outcome).toBe("error")
    expect(details.resourceUri).toBe("file:///readme.md")
    expect(details.errorMessage).toBe("boom")
  })

  it("the outcome event parses against the canonical AuditEvent schema (survives central ingest)", () => {
    const event = BusEventMapper.toAuditEvent(
      {
        type: "enterprise.tool_call.executed",
        properties: { sessionId: "s", toolName: "t", serverName: "srv", latencyMs: 5, outcome: "success" },
      },
      context,
    ) as AuditEvent.Event
    expect(event.eventId).toBe(2004)
    const parsed = AuditEvent.Event.parse(event)
    expect(parsed.category).toBe("tool_call")
    expect(parsed.action).toBe("executed")
  })

  it("the outcome event never carries arguments or result content (PCI Req 3.4)", () => {
    const event = BusEventMapper.toAuditEvent(
      {
        type: "enterprise.tool_call.executed",
        properties: {
          sessionId: "s",
          toolName: "t",
          serverName: "srv",
          latencyMs: 5,
          outcome: "success",
          args: { secret: "sk-leak" },
          resultContent: "TOOL RESULT BODY",
        },
      },
      context,
    ) as AuditEvent.Event
    const serialised = JSON.stringify(event)
    expect(serialised).not.toContain("sk-leak")
    expect(serialised).not.toContain("TOOL RESULT BODY")
  })

  it("does NOT wire raw mcp.* bus types into the central pipeline (no naive double-coverage)", () => {
    expect(BusEventMapper.mapBusEvent({ type: "mcp.tool.call", properties: { toolName: "x" } })).toBeNull()
    expect(BusEventMapper.mapBusEvent({ type: "mcp.resource.read", properties: { serverName: "x" } })).toBeNull()
  })

  it("one tool invocation yields one DECISION + one OUTCOME — never two decisions (no double-log)", () => {
    const decision = BusEventMapper.mapBusEvent({
      type: "enterprise.permission.allowed",
      properties: { sessionId: "s", toolName: "srv_tool", patterns: ["srv_tool(a=1)"], matchedRule: "{}" },
    })
    const outcome = BusEventMapper.mapBusEvent({
      type: "enterprise.tool_call.executed",
      properties: { sessionId: "s", toolName: "srv_tool", serverName: "srv_tool", latencyMs: 3, outcome: "success" },
    })
    expect(decision?.action).toBe("allowed")
    expect(outcome?.action).toBe("executed")
    expect(decision?.action).not.toBe(outcome?.action)
  })
})

describe("BusEventMapper.mapBusEvent — advisor events", () => {
  it("maps enterprise.advisor.passed to advisor.passed", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.advisor.passed",
      properties: { sessionId: "s", toolName: "bash", sensitivity: "balanced" },
    })
    expect(partial?.category).toBe("advisor")
    expect(partial?.action).toBe("passed")
  })

  it("maps enterprise.advisor.intervention to advisor.intervention", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.advisor.intervention",
      properties: { sessionId: "s", toolName: "write", sensitivity: "strict" },
    })
    expect(partial?.action).toBe("intervention")
  })

  it("maps enterprise.advisor.fail_closed to advisor.fail_closed", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.advisor.fail_closed",
      properties: { sessionId: "s", toolName: "edit", sensitivity: "permissive" },
    })
    expect(partial?.action).toBe("fail_closed")
  })

  it("maps enterprise.session.shared to session.shared", () => {
    const partial = BusEventMapper.mapBusEvent({
      type: "enterprise.session.shared",
      properties: { sessionId: "sess_1", sharedId: "share_1", tag: "review" },
    })
    expect(partial?.category).toBe("session")
    expect(partial?.action).toBe("shared")
    const details = partial?.details as Record<string, unknown>
    expect(details.sharedId).toBe("share_1")
    expect(details.tag).toBe("review")
  })
})

describe("BusEventMapper.toAuditEvent", () => {
  it("produces a fully-formed AuditEvent with eventId, timestamp, tenant and actor", () => {
    const event = BusEventMapper.toAuditEvent(
      {
        type: "enterprise.permission.denied",
        properties: { sessionId: "s", toolName: "bash", patterns: ["x"] },
      },
      context,
    ) as AuditEvent.Event
    expect(event.eventId).toBe(2001)
    expect(event.tenantId).toBe(context.tenantId)
    expect(event.actor.email).toBe("u@example.com")
    expect(typeof event.timestamp).toBe("string")
  })

  it("returns null when the bus event is not auditable", () => {
    expect(BusEventMapper.toAuditEvent({ type: "noop", properties: {} }, context)).toBeNull()
  })

  it("never leaks prompt content — only mapped metadata fields are present", () => {
    const event = BusEventMapper.toAuditEvent(
      {
        type: "enterprise.permission.denied",
        properties: {
          sessionId: "s",
          toolName: "bash",
          patterns: ["x"],
          promptText: "SECRET PROMPT CONTENT",
          apiKey: "sk-leak",
        },
      },
      context,
    ) as AuditEvent.Event
    const serialised = JSON.stringify(event)
    expect(serialised).not.toContain("SECRET PROMPT CONTENT")
    expect(serialised).not.toContain("sk-leak")
  })
})

describe("BusEventMapper.mapBusEvent — session events", () => {
  it("reads the session id only from sessionId", () => {
    for (const type of ["session.created", "enterprise.session.created"]) {
      const current = BusEventMapper.mapBusEvent({ type, properties: { sessionId: "sn-current" } })
      expect((current?.details as Record<string, unknown>).sessionId).toBe("sn-current")
      const retired = BusEventMapper.mapBusEvent({ type, properties: { sessionID: "sn-retired", id: "sn-id" } })
      expect((retired?.details as Record<string, unknown>).sessionId).toBe("")
    }
  })
})

describe("BusEventMapper — UPN to hostname mismatch", () => {
  const mismatch = {
    type: "auth.upn_hostname_mismatch",
    properties: { hostname: "ws-17.corp.example", email: "jane.doe@other.example", displayName: "Jane Doe" },
  }

  it("records the mismatch as a Warning-level auth event", () => {
    const partial = BusEventMapper.mapBusEvent(mismatch)
    expect(partial?.category).toBe("auth")
    expect(partial?.action).toBe("upn_hostname_mismatch")
    expect(resolveEventSeverity("auth", "upn_hostname_mismatch")).toBe("Warning")
  })

  it("keeps the hostname and never carries the email or display name into the record", () => {
    const event = BusEventMapper.toAuditEvent(mismatch, context)
    expect(event?.details).toEqual({ hostname: "ws-17.corp.example" })
    const serialised = JSON.stringify(event)
    expect(serialised).not.toContain("jane.doe")
    expect(serialised).not.toContain("Jane Doe")
  })
})
