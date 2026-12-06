import { describe, it, expect } from "bun:test"
import { ToolApprovalAudit } from "@vindcom/platform-core/schemas/tool-approval-audit"
import {
  auditActionLabel,
  auditVisualKind,
  formatAuditActor,
  formatAuditDetail,
  formatAuditTitle,
} from "./audit-display"

describe("audit-display", () => {
  it("gives every gateway tool approval action a friendly label", () => {
    const labels = ToolApprovalAudit.ACTIONS.map((action) => auditActionLabel(action))
    for (const label of labels) expect(label).toBeString()
    expect(new Set(labels).size).toBe(ToolApprovalAudit.ACTIONS.length)
    expect(auditActionLabel("gateway.tool_approval.allowed_once")).toBe("Tool call approved once")
    expect(auditActionLabel("gateway.tool_approval.covered_by_session")).toBe("Tool call ran under a session approval")
    expect(auditActionLabel("gateway.tool_approval.unavailable")).toBe(
      "Tool call refused: approval needs a client that can ask",
    )
    expect(auditActionLabel("gateway.chat.success")).toBeUndefined()
  })

  it("uses the tool approval label as the activity title", () => {
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action: "gateway.tool_approval.denied",
        resource: "mcp_tool",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    ).toBe("Tool call denied by the person asked")
  })

  it("humanizes auth events", () => {
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action: "login",
        resource: "auth",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("Signed in to admin console")
  })

  it("humanizes signing secret access via request path", () => {
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action: "get",
        resource: "tenant",
        details: { path: "/api/v1/tenant/signing-secret" },
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("Viewed config signing secret")
  })

  it("humanizes CRUD on resources", () => {
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "x",
        action: "create",
        resource: "policies",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("Created policy")
  })

  it("prefers actor email over id", () => {
    expect(
      formatAuditActor({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        actorEmail: "admin@example.com",
        action: "login",
        resource: "auth",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("admin@example.com")
  })

  it("shows the actor label from the audit list so an old row never shows its tenant id", () => {
    const tenantId = "a1000000-0000-4000-8000-000000000001"
    const label = formatAuditActor({
      id: "1",
      actorId: tenantId,
      actorEmail: null,
      actor: { id: null, label: "System" },
      action: "update",
      resource: "roles",
      createdAt: "2026-06-11T00:00:00Z",
    })
    expect(label).toBe("System")
    expect(label).not.toContain(tenantId.slice(0, 8))
  })

  it("builds detail line with ip address", () => {
    expect(
      formatAuditDetail({
        id: "1",
        actorId: "x",
        action: "login",
        resource: "auth",
        ipAddress: "10.0.0.5",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("10.0.0.5")
  })

  it("classifies auth events", () => {
    expect(
      auditVisualKind({
        id: "1",
        actorId: "x",
        action: "logout",
        resource: "auth",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("auth")
  })

  it("humanizes session crypto purge events", () => {
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action: "gateway.session_crypto.purge",
        resource: "gateway_session_crypto",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("Purged unreadable chat sessions")
    expect(
      auditVisualKind({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action: "gateway.session_crypto.scan",
        resource: "gateway_session_crypto",
        createdAt: "2026-06-11T00:00:00Z",
      }),
    ).toBe("security")
  })

  it("surfaces a dead-lettered usage accounting entry for operator review", () => {
    const entry = {
      id: "1",
      actorId: "00000000-0000-0000-0000-000000000000",
      action: "gateway.usage_provisional.dead_lettered",
      resource: "gateway_usage_provisional",
      resourceId: "c3333333-3333-4333-8333-333333333333",
      ipAddress: "system",
      details: { initiatedBy: "system", attempts: 12, entryState: "open" },
      createdAt: "2026-10-17T00:00:00Z",
    }
    expect(formatAuditTitle(entry)).toBe("Usage accounting entry needs review")
    expect(auditVisualKind(entry)).toBe("security")
    expect(formatAuditDetail(entry)).toContain("12 settlement attempts")
  })
})
