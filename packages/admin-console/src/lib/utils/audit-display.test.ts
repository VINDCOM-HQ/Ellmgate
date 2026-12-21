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
    expect(auditActionLabel("gateway.tool_approval.policy_denied")).toBe("Tool call blocked by organisation policy")
    expect(auditActionLabel("gateway.tool_approval.block_count_unavailable")).toBe(
      "Session block limit not applying: block counter unavailable",
    )
    expect(auditActionLabel("gateway.chat.success")).toBeUndefined()
  })

  it.each([
    ["oidc.token_grant", "Tokens issued to a client"],
    ["session_export.gateway_view", "Shared chat audience viewed in the web app"],
    ["session_export.gateway_update", "Shared chat audience changed in the web app"],
    ["gateway.session.download", "Chat downloaded from the web app"],
    ["gateway.session.delete", "Chat deleted in the web app"],
    ["audit_trail.fingerprint_key_rotated", "Audit fingerprint key rotated"],
    ["audit_trail.fingerprint_lookup", "Audit fingerprints computed for a lookup"],
    ["gateway.audit.dropped", "Gateway audit events dropped before recording"],
    ["agent.audit.chain_break", "Device audit record chain broken"],
    ["agent.audit.key_changed", "Device audit signing key changed"],
    ["agent.audit.record_invalid", "Device audit record failed verification"],
    ["agent.audit.report_gap", "Device OS log report does not continue the chain"],
    ["agent.audit.report_unverified", "Device OS log report was not signed by the device key"],
    ["agent.audit.os_log_report", "Device reported audit records kept in its OS log"],
  ])("labels %s", (action, label) => {
    expect(auditActionLabel(action)).toBe(label)
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action,
        resource: "x",
        createdAt: "2026-12-01T00:00:00Z",
      }),
    ).toBe(label)
  })

  it("shows the dropped count of a gateway audit drop summary as a security event", () => {
    const entry = {
      id: "1",
      actorId: "00000000-0000-0000-0000-000000000000",
      action: "gateway.audit.dropped",
      resource: "gateway_audit_outbox",
      details: { dropped: 3, entries: [{ kind: "chat_outcome", reason: "outbox_full", dropped: 3 }] },
      createdAt: "2026-12-01T00:00:00Z",
    }
    expect(formatAuditDetail(entry)).toStartWith("3 events dropped")
    expect(auditVisualKind(entry)).toBe("security")
  })

  it("marks device audit chain findings as security events and leaves OS log reports plain", () => {
    const base = {
      id: "1",
      actorId: "c3fd92b2-0000-4000-8000-000000000001",
      resource: "agent_audit",
      createdAt: "2026-12-09T00:00:00Z",
    }
    for (const action of [
      "agent.audit.chain_break",
      "agent.audit.key_changed",
      "agent.audit.record_invalid",
      "agent.audit.report_gap",
      "agent.audit.report_unverified",
    ]) {
      expect(auditVisualKind({ ...base, action })).toBe("security")
    }
    expect(auditVisualKind({ ...base, action: "agent.audit.os_log_report" })).toBe("default")
  })

  it("shows the record count of an OS log report and the expected sequence of a report gap", () => {
    const base = {
      id: "1",
      actorId: "c3fd92b2-0000-4000-8000-000000000001",
      resource: "agent_audit",
      createdAt: "2026-12-09T00:00:00Z",
    }
    expect(formatAuditDetail({ ...base, action: "agent.audit.os_log_report", details: { records: 5 } })).toBe(
      "5 records in the OS log",
    )
    expect(
      formatAuditDetail({
        ...base,
        action: "agent.audit.report_gap",
        details: { expectedSequence: 10, firstSequence: 12 },
      }),
    ).toBe("expected sequence 10, reported from 12")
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

  it.each([
    ["agent.tool_call.trigger_fired", "Harness trigger ran its action"],
    ["agent.tool_call.trigger_refused", "Harness trigger action refused or not run"],
    ["agent.tool_call.loop_started", "Improvement loop started"],
    ["agent.tool_call.loop_candidate", "Improvement loop candidate finished"],
    ["agent.tool_call.loop_selected", "Improvement loop chose a result"],
    ["agent.tool_call.loop_finished", "Improvement loop ended"],
    ["agent.tool_call.lesson_stored", "Lesson stored"],
    ["agent.tool_call.lesson_refused", "Lesson refused by a screen"],
    ["agent.tool_call.lesson_retired", "Lesson retired"],
  ])("labels the harness action %s", (action, label) => {
    expect(auditActionLabel(action)).toBe(label)
    expect(
      formatAuditTitle({
        id: "1",
        actorId: "c3fd92b2-0000-4000-8000-000000000001",
        action,
        resource: "agent_pep",
        createdAt: "2026-12-18T00:00:00Z",
      }),
    ).toBe(label)
  })

  it("shows a trigger record's subject and outcome code in its detail", () => {
    const entry = {
      id: "1",
      actorId: "c3fd92b2-0000-4000-8000-000000000001",
      action: "agent.tool_call.trigger_refused",
      resource: "agent_pep",
      createdAt: "2026-12-18T00:00:00Z",
      details: { eventDetails: { sessionId: "ses_1", toolName: "before_finish:run_script:lint", class: "digest_mismatch" } },
    }
    expect(formatAuditDetail(entry)).toBe("before_finish:run_script:lint · digest_mismatch")
  })

  it("keeps other agent tool call actions on the generic title", () => {
    expect(auditActionLabel("agent.tool_call.denied")).toBeUndefined()
  })
})
