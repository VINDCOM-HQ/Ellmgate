import { describe, expect, it } from "bun:test"
import { GatewayAuditDropped } from "./gateway-audit-dropped"

const chatEntry = {
  kind: "chat_outcome",
  reason: "outbox_full",
  dropped: 4,
  firstDroppedAt: "2026-12-01T10:00:00Z",
  lastDroppedAt: "2026-12-01T10:05:00Z",
}

const event = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: GatewayAuditDropped.ACTION,
  dropped: 5,
  firstDroppedAt: "2026-12-01T10:00:00Z",
  lastDroppedAt: "2026-12-01T10:05:00.123456Z",
  entries: [
    chatEntry,
    {
      kind: "tool_approval",
      reason: "undeliverable",
      dropped: 1,
      firstDroppedAt: "2026-12-01T10:01:00Z",
      lastDroppedAt: "2026-12-01T10:01:00Z",
    },
  ],
}

describe("GatewayAuditDropped.Event", () => {
  it("accepts the summary the gateway sends after it dropped audit events", () => {
    expect(GatewayAuditDropped.Event.safeParse(event).success).toBe(true)
  })

  it("accepts the same kind once for each reason", () => {
    const both = {
      ...event,
      dropped: 6,
      entries: [chatEntry, { ...chatEntry, reason: "undeliverable", dropped: 2 }],
    }
    expect(GatewayAuditDropped.Event.safeParse(both).success).toBe(true)
  })

  it("names the action, the resource, every outbox kind and both reasons", () => {
    expect(GatewayAuditDropped.ACTION).toBe("gateway.audit.dropped")
    expect(GatewayAuditDropped.RESOURCE).toBe("gateway_audit_outbox")
    expect(GatewayAuditDropped.KINDS).toEqual(["chat_outcome", "tool_approval", "session_delete", "session_retention"])
    expect(GatewayAuditDropped.REASONS).toEqual(["outbox_full", "undeliverable"])
  })

  it.each([
    ["an event key", { eventKey: "c3333333-3333-4333-8333-333333333333" }],
    ["a user id", { userId: "b2222222-2222-4222-8222-222222222222" }],
    ["a tenant id", { tenantId: "a1111111-1111-4111-8111-111111111111" }],
    ["content", { content: "hello" }],
  ])("rejects %s so the summary carries counts and times only", (_label, extra) => {
    expect(GatewayAuditDropped.Event.safeParse({ ...event, ...extra }).success).toBe(false)
  })

  it.each([
    ["another action", { action: "gateway.chat.success" }],
    ["no entries", { entries: [], dropped: 0 }],
    ["a zero total", { dropped: 0 }],
    ["a total that is not the sum of the entries", { dropped: 6 }],
    ["a window that ends before it starts", { lastDroppedAt: "2026-12-01T09:00:00Z" }],
    ["a timestamp with an offset", { firstDroppedAt: "2026-12-01T10:00:00+10:00" }],
    ["a repeated kind and reason", { entries: [chatEntry, { ...chatEntry, dropped: 1 }] }],
    ["an unknown kind", { entries: [{ ...chatEntry, kind: "session_download", dropped: 5 }] }],
    ["an unknown reason", { entries: [{ ...chatEntry, reason: "evicted", dropped: 5 }] }],
    [
      "an entry outside the summary window",
      { entries: [{ ...chatEntry, dropped: 5, lastDroppedAt: "2026-12-01T11:00:00Z" }] },
    ],
  ])("rejects %s", (_label, override) => {
    expect(GatewayAuditDropped.Event.safeParse({ ...event, ...override }).success).toBe(false)
  })
})
