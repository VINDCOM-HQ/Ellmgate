import { describe, expect, it } from "bun:test"
import { UsageProvisionalAudit } from "./usage-provisional-audit"

const event = {
  entryId: "c3333333-3333-4333-8333-333333333333",
  userId: "b2222222-2222-4222-8222-222222222222",
  action: UsageProvisionalAudit.DEAD_LETTER_ACTION,
  initiatedBy: UsageProvisionalAudit.SYSTEM_INITIATOR,
  attempts: 12,
  entryState: "open",
  createdAt: "2026-10-17T03:00:00Z",
}

describe("UsageProvisionalAudit.Event", () => {
  it("accepts the dead-letter event the gateway sends", () => {
    expect(UsageProvisionalAudit.Event.safeParse(event).success).toBe(true)
  })

  it("names the action and initiator the gateway uses", () => {
    expect(UsageProvisionalAudit.DEAD_LETTER_ACTION).toBe("gateway.usage_provisional.dead_lettered")
    expect(UsageProvisionalAudit.SYSTEM_INITIATOR).toBe("system")
  })

  it("rejects unknown fields so sealed payload content can never ride along", () => {
    expect(UsageProvisionalAudit.Event.safeParse({ ...event, payload: "x" }).success).toBe(false)
  })

  it("rejects a tenantId because the console derives the tenant itself", () => {
    expect(
      UsageProvisionalAudit.Event.safeParse({ ...event, tenantId: "a1111111-1111-4111-8111-111111111111" }).success,
    ).toBe(false)
  })

  it("only accepts entries that were still owed accounting", () => {
    expect(UsageProvisionalAudit.Event.safeParse({ ...event, entryState: "finalized" }).success).toBe(true)
    expect(UsageProvisionalAudit.Event.safeParse({ ...event, entryState: "dead" }).success).toBe(false)
  })
})
