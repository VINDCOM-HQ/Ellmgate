import { describe, expect, it } from "bun:test"
import { SessionDeleteAudit } from "./session-delete-audit"

const event = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: SessionDeleteAudit.DELETE_ACTION,
  userId: "b2222222-2222-4222-8222-222222222222",
  sessionsDeleted: 1,
  sharedCopiesRemoved: 1,
  scope: "one",
}

describe("SessionDeleteAudit.Event", () => {
  it("accepts the delete event the gateway sends for one chat and for every chat", () => {
    expect(SessionDeleteAudit.Event.safeParse(event).success).toBe(true)
    expect(SessionDeleteAudit.Event.safeParse({ ...event, scope: "all", sessionsDeleted: 40 }).success).toBe(true)
  })

  it("names the action the gateway uses", () => {
    expect(SessionDeleteAudit.DELETE_ACTION).toBe("gateway.session.delete")
    expect(SessionDeleteAudit.SCOPES).toEqual(["one", "all"])
  })

  it("rejects unknown fields so a chat title or content can never ride along", () => {
    expect(SessionDeleteAudit.Event.safeParse({ ...event, title: "Merger plan" }).success).toBe(false)
    expect(SessionDeleteAudit.Event.safeParse({ ...event, sessionId: event.requestId }).success).toBe(false)
  })

  it("rejects a tenantId because the console derives the tenant itself", () => {
    expect(
      SessionDeleteAudit.Event.safeParse({ ...event, tenantId: "a1111111-1111-4111-8111-111111111111" }).success,
    ).toBe(false)
  })

  it.each([
    ["another action", { action: "gateway.session_retention.purge" }],
    ["an unknown scope", { scope: "folder" }],
    ["a negative session count", { sessionsDeleted: -1 }],
    ["a fractional copy count", { sharedCopiesRemoved: 0.5 }],
    ["a user that is not a uuid", { userId: "someone" }],
    ["a request id that is not a uuid", { requestId: "r-1" }],
  ])("rejects %s", (_label, override) => {
    expect(SessionDeleteAudit.Event.safeParse({ ...event, ...override }).success).toBe(false)
  })
})
