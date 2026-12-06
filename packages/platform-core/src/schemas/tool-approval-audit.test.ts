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
    for (const action of ToolApprovalAudit.ACTIONS) {
      expect(ToolApprovalAudit.Event.safeParse({ ...event, action }).success).toBe(true)
    }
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
