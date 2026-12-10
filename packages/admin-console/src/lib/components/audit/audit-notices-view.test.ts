import { describe, expect, it } from "bun:test"
import {
  droppedByReason,
  droppedHeadline,
  droppedWindowText,
  hasGatewayDrops,
  readGatewayDropped,
  type GatewayDropped,
} from "./audit-notices-view"

const NOTICE: GatewayDropped = {
  events: 2,
  dropped: 1250,
  firstDroppedAt: "2026-12-01T00:00:00.000Z",
  lastDroppedAt: "2026-12-02T00:00:00.000Z",
  byKind: [
    { kind: "tool_approval", reason: "undeliverable", dropped: 50 },
    { kind: "chat_outcome", reason: "outbox_full", dropped: 1000 },
    { kind: "session_delete", reason: "outbox_full", dropped: 200 },
  ],
}

describe("readGatewayDropped", () => {
  it("reads the notices reply and refuses one outside the contract", () => {
    expect(readGatewayDropped({ data: { gatewayDropped: NOTICE } })).toEqual(NOTICE)
    expect(readGatewayDropped({ data: { gatewayDropped: { ...NOTICE, dropped: -1 } } })).toBeNull()
    expect(readGatewayDropped({ data: {} })).toBeNull()
    expect(readGatewayDropped(null)).toBeNull()
  })
})

describe("gateway drop notice", () => {
  it("shows only when events were dropped", () => {
    expect(hasGatewayDrops(NOTICE)).toBe(true)
    expect(hasGatewayDrops({ ...NOTICE, dropped: 0, events: 0, byKind: [] })).toBe(false)
    expect(hasGatewayDrops(null)).toBe(false)
  })

  it("says how many events were dropped in the window", () => {
    expect(droppedHeadline(NOTICE)).toBe(
      "The gateway dropped 1,250 audit events before the console recorded them in the last 30 days.",
    )
    expect(droppedHeadline({ ...NOTICE, dropped: 1 })).toBe(
      "The gateway dropped 1 audit event before the console recorded it in the last 30 days.",
    )
    expect(droppedWindowText(NOTICE)).toContain("from 2 drop reports")
    expect(droppedWindowText({ ...NOTICE, firstDroppedAt: null })).toBeNull()
  })

  it("groups the drops by reason, outbox full first, with the kinds behind each", () => {
    const reasons = droppedByReason(NOTICE)
    expect(reasons.map((entry) => [entry.label, entry.dropped, entry.kinds])).toEqual([
      ["Outbox full", 1200, "1,000 chat outcomes, 200 chat deletions"],
      ["Undeliverable", 50, "50 tool approvals"],
    ])
    expect(reasons[0]?.explanation).toContain("outbox was full")
    expect(reasons[1]?.explanation).toContain("7 days")
  })
})
