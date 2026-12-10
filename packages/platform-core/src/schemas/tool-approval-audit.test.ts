import { describe, expect, it } from "bun:test"
import { ToolApprovalAudit } from "./tool-approval-audit"

const event = {
  approvalId: "e5555555-5555-4555-8555-555555555555",
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: "gateway.tool_approval.allowed_once",
  userId: "b2222222-2222-4222-8222-222222222222",
  sessionId: "d4444444-4444-4444-8444-444444444444",
  toolName: "github_create_issue",
  serverName: "github",
  authMethod: "oidc",
  integrationKeyId: null,
  occurredAt: "2026-11-30T03:00:00Z",
}

describe("ToolApprovalAudit.Event", () => {
  it("accepts every approval outcome the gateway sends", () => {
    const policyActions: readonly string[] = [
      ToolApprovalAudit.REPEATED_BLOCK,
      ToolApprovalAudit.HOLD_ACKNOWLEDGED,
      ToolApprovalAudit.BLOCK_COUNT_UNAVAILABLE,
    ]
    for (const action of ToolApprovalAudit.ACTIONS.filter((candidate) => !policyActions.includes(candidate))) {
      expect(ToolApprovalAudit.Event.safeParse({ ...event, action }).success).toBe(true)
    }
  })

  it("carries the refusal class on an organisation policy deny, never the rule or the arguments", () => {
    const denied = { ...event, action: ToolApprovalAudit.POLICY_DENIED, refusalClass: "network_outbound" }
    expect(ToolApprovalAudit.Event.safeParse(denied).success).toBe(true)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, action: ToolApprovalAudit.POLICY_DENIED }).success).toBe(true)
    expect(ToolApprovalAudit.Event.safeParse({ ...denied, refusalClass: "rule:deny-curl-evil.example" }).success).toBe(
      false,
    )
    expect(ToolApprovalAudit.Event.safeParse({ ...denied, rule: "webfetch *" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...denied, pattern: "https://evil.example/*" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...denied, policyName: "Contractors" }).success).toBe(false)
  })

  it("records a repeated block at the session limit with its class and counts", () => {
    const repeated = {
      ...event,
      action: ToolApprovalAudit.REPEATED_BLOCK,
      refusalClass: "tool",
      blocks: 5,
      blockLimit: 5,
    }
    expect(ToolApprovalAudit.Event.safeParse(repeated).success).toBe(true)
    const { refusalClass: _class, ...unclassed } = repeated
    expect(ToolApprovalAudit.Event.safeParse(unclassed).success).toBe(false)
    const { blocks: _blocks, ...uncounted } = repeated
    expect(ToolApprovalAudit.Event.safeParse(uncounted).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...repeated, blocks: 4 }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...repeated, blockLimit: 11, blocks: 11 }).success).toBe(false)
  })

  it("records a hold acknowledgement with the class and no tool", () => {
    const acknowledged = {
      ...event,
      action: ToolApprovalAudit.HOLD_ACKNOWLEDGED,
      toolName: null,
      serverName: null,
      refusalClass: "network_outbound",
    }
    expect(ToolApprovalAudit.Event.safeParse(acknowledged).success).toBe(true)
    const { refusalClass: _class, ...unclassed } = acknowledged
    expect(ToolApprovalAudit.Event.safeParse(unclassed).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...acknowledged, blocks: 5, blockLimit: 5 }).success).toBe(false)
  })

  it("records an unavailable block counter with no tool, server, class or counts", () => {
    const unavailable = {
      ...event,
      action: ToolApprovalAudit.BLOCK_COUNT_UNAVAILABLE,
      toolName: null,
      serverName: null,
    }
    expect(ToolApprovalAudit.BLOCK_COUNT_UNAVAILABLE).toBe("gateway.tool_approval.block_count_unavailable")
    expect(ToolApprovalAudit.Event.safeParse(unavailable).success).toBe(true)
    expect(ToolApprovalAudit.Event.safeParse({ ...unavailable, sessionId: null }).success).toBe(true)
    expect(ToolApprovalAudit.Event.safeParse({ ...unavailable, toolName: "webfetch" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...unavailable, serverName: "Ellmgate" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...unavailable, refusalClass: "tool" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...unavailable, blocks: 5, blockLimit: 5 }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...unavailable, arguments: "{}" }).success).toBe(false)
  })

  it("refuses a missing tool, a class or counts on any other outcome", () => {
    expect(ToolApprovalAudit.Event.safeParse({ ...event, toolName: null }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, serverName: null }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, refusalClass: "tool" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, blocks: 5, blockLimit: 5 }).success).toBe(false)
    expect(
      ToolApprovalAudit.Event.safeParse({ ...event, action: ToolApprovalAudit.POLICY_DENIED, blocks: 5 }).success,
    ).toBe(false)
  })

  it("accepts a call made under a session approval", () => {
    expect(
      ToolApprovalAudit.Event.safeParse({ ...event, action: "gateway.tool_approval.covered_by_session" }).success,
    ).toBe(true)
  })

  it("accepts an integration key call with no session", () => {
    expect(
      ToolApprovalAudit.Event.safeParse({
        ...event,
        action: "gateway.tool_approval.unavailable",
        authMethod: "integration_key",
        sessionId: null,
        integrationKeyId: "f6666666-6666-4666-8666-666666666666",
      }).success,
    ).toBe(true)
  })

  it("rejects an action outside the approval outcomes", () => {
    expect(ToolApprovalAudit.Event.safeParse({ ...event, action: "gateway.chat.success" }).success).toBe(false)
  })

  it("rejects an unknown auth method", () => {
    expect(ToolApprovalAudit.Event.safeParse({ ...event, authMethod: "api_key" }).success).toBe(false)
  })

  it("rejects unknown fields so tool arguments can never ride along", () => {
    expect(ToolApprovalAudit.Event.safeParse({ ...event, arguments: { repo: "x" } }).success).toBe(false)
    expect(
      ToolApprovalAudit.Event.safeParse({ ...event, tenantId: "a1111111-1111-4111-8111-111111111111" }).success,
    ).toBe(false)
  })

  it("requires the nullable fields to be present", () => {
    const { sessionId: _sessionId, ...withoutSession } = event
    const { integrationKeyId: _integrationKeyId, ...withoutKey } = event
    expect(ToolApprovalAudit.Event.safeParse(withoutSession).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse(withoutKey).success).toBe(false)
  })

  it("bounds the tool and server names", () => {
    expect(ToolApprovalAudit.Event.safeParse({ ...event, toolName: "" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, serverName: "" }).success).toBe(false)
    expect(
      ToolApprovalAudit.Event.safeParse({ ...event, toolName: "t".repeat(ToolApprovalAudit.NAME_MAX + 1) }).success,
    ).toBe(false)
    expect(
      ToolApprovalAudit.Event.safeParse({ ...event, serverName: "s".repeat(ToolApprovalAudit.NAME_MAX) }).success,
    ).toBe(true)
  })

  it("rejects non-uuid ids and a timestamp that is not RFC 3339", () => {
    expect(ToolApprovalAudit.Event.safeParse({ ...event, approvalId: "not-a-uuid" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, userId: "user-1" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, occurredAt: "yesterday" }).success).toBe(false)
    expect(ToolApprovalAudit.Event.safeParse({ ...event, occurredAt: 1_764_471_600_000 }).success).toBe(false)
  })
})
