import { describe, it, expect } from "bun:test"
import {
  ALLOW_SESSION_CHOICE,
  APPROVE_CHOICE,
  REJECT_CHOICE,
  mapChoiceToReply,
  toPermissionRequest,
} from "./permission-choice"

describe("mapChoiceToReply", () => {
  it("maps Approve to allow_once", () => {
    expect(mapChoiceToReply(APPROVE_CHOICE)).toBe("allow_once")
  })

  it("maps the session choice to allow_always, which the engine scopes to the session", () => {
    expect(ALLOW_SESSION_CHOICE).toContain("Session")
    expect(mapChoiceToReply(ALLOW_SESSION_CHOICE)).toBe("allow_always")
  })

  it("maps Reject to deny", () => {
    expect(mapChoiceToReply(REJECT_CHOICE)).toBe("deny")
  })

  it("defaults an undefined (dismissed) choice to deny", () => {
    expect(mapChoiceToReply(undefined)).toBe("deny")
  })
})

describe("toPermissionRequest", () => {
  it("returns undefined without an approval carrying a string id", () => {
    expect(toPermissionRequest({})).toBeUndefined()
    expect(toPermissionRequest({ approval: { id: 5 } })).toBeUndefined()
  })

  it("reads the approval of an approval.requested event", () => {
    const request = toPermissionRequest({
      approval: {
        id: "ap_01jcz8k3m5n6p7q8r9s0t00001",
        sessionId: "sn_01jcz8k3m5n6p7q8r9s0t00001",
        permission: "edit",
        patterns: ["src/a.ts"],
        metadata: { mcp: false, severity: "normal", sessionApproval: false },
        alwaysPatterns: [],
        toolCall: { messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001", callId: "tc_1" },
      },
    })
    expect(request).toMatchObject({
      id: "ap_01jcz8k3m5n6p7q8r9s0t00001",
      permission: "edit",
      toolCall: { messageId: "mg_01jcz8k3m5n6p7q8r9s0t00001" },
    })
  })
})
