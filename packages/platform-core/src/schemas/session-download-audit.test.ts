import { describe, expect, it } from "bun:test"
import { SessionDownloadAudit } from "./session-download-audit"

const event = {
  requestId: "c3333333-3333-4333-8333-333333333333",
  action: SessionDownloadAudit.DOWNLOAD_ACTION,
  userId: "b2222222-2222-4222-8222-222222222222",
  sessionId: "d4444444-4444-4444-8444-444444444444",
  messages: 12,
  format: "markdown",
}

describe("SessionDownloadAudit.Event", () => {
  it("accepts the download event the gateway sends", () => {
    expect(SessionDownloadAudit.Event.safeParse(event).success).toBe(true)
    expect(SessionDownloadAudit.Event.safeParse({ ...event, messages: 0 }).success).toBe(true)
  })

  it("names the action the gateway uses", () => {
    expect(SessionDownloadAudit.DOWNLOAD_ACTION).toBe("gateway.session.download")
    expect(SessionDownloadAudit.FORMATS).toEqual(["markdown"])
  })

  it("rejects unknown fields so a chat title or content can never ride along", () => {
    expect(SessionDownloadAudit.Event.safeParse({ ...event, title: "Merger plan" }).success).toBe(false)
    expect(SessionDownloadAudit.Event.safeParse({ ...event, content: "secret" }).success).toBe(false)
  })

  it("rejects a tenantId because the console derives the tenant itself", () => {
    expect(
      SessionDownloadAudit.Event.safeParse({ ...event, tenantId: "a1111111-1111-4111-8111-111111111111" }).success,
    ).toBe(false)
  })

  it.each([
    ["another action", { action: "gateway.session.delete" }],
    ["an unknown format", { format: "pdf" }],
    ["a negative message count", { messages: -1 }],
    ["a fractional message count", { messages: 1.5 }],
    ["a user that is not a uuid", { userId: "someone" }],
    ["a session that is not a uuid", { sessionId: "chat-1" }],
    ["a request id that is not a uuid", { requestId: "r-1" }],
  ])("rejects %s", (_label, override) => {
    expect(SessionDownloadAudit.Event.safeParse({ ...event, ...override }).success).toBe(false)
  })
})
